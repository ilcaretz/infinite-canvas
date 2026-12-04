import {
  clearFails, cleanEmail, cookieHeader, deadLinkPage, invitePage, NAME_RE, newCode, parseUsers, passwordHash, passwordProblem,
  recordFail, resetPage, retryAfter, safeEqual, SESSION_DAYS, sha256Hex, signSession, validEmail,
} from './auth';
import type { Env } from './env';
import { Repo, type AccountRow, type InviteRow } from './repo';
import { err, HttpError, json, readForm, readJson } from './util';

export const INVITE_DAYS = 7;
const INVITE_MS = INVITE_DAYS * 24 * 3600 * 1000;
const htmlHeaders = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' };

type Status = 'pending' | 'accepted' | 'expired' | 'canceled';
/** canceled > accepted > expired > pending */
export const inviteStatus = (i: InviteRow, now = Date.now()): Status =>
  i.canceledAt ? 'canceled' : i.usedAt ? 'accepted' : now > i.expiresAt ? 'expired' : 'pending';

export const inviteDto = (i: InviteRow) => ({
  id: i.id, kind: i.kind, email: i.email, boardId: i.boardId, boardName: i.boardName, name: i.name,
  createdAt: i.createdAt, expiresAt: i.expiresAt, usedAt: i.usedAt, usedBy: i.usedBy, status: inviteStatus(i),
});

// ---------------------------------------------------------------------------------------------
// public pages: /invite/<code> and /reset/<code> (no session)

/** Why a name cannot be used for a new account ('' = free). Admins (USERS) and accounts share one namespace. */
async function nameProblem(env: Env, repo: Repo, name: string): Promise<string> {
  if (!NAME_RE.test(name)) return 'Use 3 to 32 letters or numbers (. _ - are fine).';
  if (parseUsers(env.USERS).has(name) || (await repo.getAccount(name))) return 'That name is taken.';
  return '';
}

export async function invitePages(req: Request, env: Env, kind: 'invite' | 'reset', code: string, secure: boolean): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'POST') return err(405, 'method not allowed');
  const repo = new Repo(env.DB);
  const row = await repo.getInviteByHash(await sha256Hex(code));
  const live = row && row.kind === kind && inviteStatus(row) === 'pending' ? row : null;
  const account = live && kind === 'reset' ? await repo.getAccount(live.name) : null;
  const usable = live && (kind === 'invite' || (account && !account.disabled)) ? live : null;
  const form = (error?: string, name?: string) =>
    kind === 'invite' ? invitePage({ code, board: usable!.boardName, email: usable!.email, name, error }) : resetPage({ code, name: usable!.name, error });
  const html = (body: string, status = 200, h: Record<string, string> = {}) => new Response(body, { status, headers: { ...htmlHeaders, ...h } });

  if (req.method !== 'POST') return usable ? html(form()) : html(deadLinkPage(kind), 404);

  const b = await readForm(req);
  const wantsJson = (req.headers.get('accept') ?? '').includes('application/json') || (req.headers.get('content-type') ?? '').includes('json');
  const fail = (status: number, error: string, name?: string, h: Record<string, string> = {}) =>
    wantsJson ? json({ error }, status, h) : usable ? html(form(error, name), status, h) : html(deadLinkPage(kind), status, h);
  const limitKey = `invite|${req.headers.get('cf-connecting-ip') ?? 'local'}`;
  const wait = await retryAfter(env, limitKey);
  if (wait) return fail(429, `Too many attempts. Try again in ${Math.ceil(wait / 60)} min.`, undefined, { 'retry-after': String(wait) });
  if (!usable) {
    await recordFail(env, limitKey);
    return fail(404, 'This link is no longer valid.');
  }

  const name = String(b.name ?? '').trim().toLowerCase();
  const pw = b.password;
  const again = b.password2 ?? b.repeat;
  const bad = (kind === 'invite' ? await nameProblem(env, repo, name) : '') || passwordProblem(pw) || (again !== undefined && again !== pw ? "The passwords don't match." : '');
  if (bad) return fail(bad === 'That name is taken.' ? 409 : 400, bad, name);
  const hash = await passwordHash(pw as string);

  let who = usable.name;
  let to = '/';
  if (kind === 'invite') {
    who = name;
    to = `/b/${usable.boardId}`;
    try {
      await repo.acceptInvite(usable.id, { name, email: usable.email, pw: hash }, usable.boardId);
    } catch (e) {
      if (!/UNIQUE/i.test((e as Error).message)) throw e;
      // the name was taken a moment ago, or the email got an account meanwhile
      if (await repo.getAccount(name)) return fail(409, 'That name is taken.', name);
      return fail(409, 'This link is no longer valid.');
    }
  } else {
    await repo.acceptReset(usable.id, who, hash);
  }
  await clearFails(env, limitKey);
  const cookie = cookieHeader(await signSession(env.SESSION_SECRET, who), SESSION_DAYS * 24 * 3600, secure);
  return wantsJson
    ? json({ ok: true, user: who, redirect: to }, 200, { 'set-cookie': cookie })
    : new Response(null, { status: 303, headers: { location: to, 'set-cookie': cookie, 'cache-control': 'no-store' } });
}

// ---------------------------------------------------------------------------------------------
// admin API for the local manager: Bearer ADMIN_TOKEN, never cookies

interface AdminCtx { req: Request; env: Env; url: URL; p: string[]; repo: Repo; origin: string }
type AdminHandler = (c: AdminCtx) => Promise<Response> | Response;
const adminRoutes: Array<[string, RegExp, AdminHandler]> = [];
const aRoute = (method: string, path: string, h: AdminHandler) =>
  adminRoutes.push([method, new RegExp('^' + path.replace(/:[a-z]+/gi, '([^/]+)') + '$'), h]);

const accountDto = (a: AccountRow, members: Array<{ boardId: string; name: string }>) => ({
  name: a.name, email: a.email, createdAt: a.createdAt, lastLoginAt: a.lastLoginAt, disabled: !!a.disabled,
  boards: members.filter((m) => m.name === a.name).map((m) => m.boardId),
});
const accountOut = async (repo: Repo, name: string) => accountDto((await repo.getAccount(name))!, await repo.allMembers());
const boardName = (v: unknown) => String(v ?? '').trim().slice(0, 120);

/** Makes a fresh code, lets `store` save its hash (returns the invite id), answers with the invite and its link. */
async function issue(c: AdminCtx, kind: string, store: (codeHash: string) => Promise<string>) {
  const code = newCode();
  const invite = (await c.repo.getInvite(await store(await sha256Hex(code))))!;
  return { invite: inviteDto(invite), url: `${c.origin}/${kind === 'reset' ? 'reset' : 'invite'}/${code}` };
}

aRoute('GET', '/api/admin/overview', async (c) => {
  const [boards, accounts, members, counts, invites] = await Promise.all([c.repo.listBoards(), c.repo.listAccounts(), c.repo.allMembers(), c.repo.itemCounts(), c.repo.listInvites(200)]);
  return json({
    origin: c.origin,
    admins: [...parseUsers(c.env.USERS).keys()],
    boards: boards.map((b) => ({ ...b, itemCount: counts.get(b.id) ?? 0, members: members.filter((m) => m.boardId === b.id).map((m) => m.name) })),
    accounts: accounts.map((a) => accountDto(a, members)),
    invites: invites.map(inviteDto),
  });
});

aRoute('POST', '/api/admin/boards', async (c) => {
  const name = boardName((await readJson(c.req)).name);
  if (!name) return err(400, 'name required');
  return json({ board: await c.repo.createBoard(name) });
});
aRoute('PATCH', '/api/admin/boards/:id', async (c) => {
  const name = boardName((await readJson(c.req)).name);
  if (!name) return err(400, 'name required');
  if (!(await c.repo.renameBoard(c.p[0], name))) return err(404, 'no such board');
  return json({ board: await c.repo.getBoard(c.p[0]) });
});

aRoute('POST', '/api/admin/invites', async (c) => {
  const b = await readJson(c.req);
  const email = cleanEmail(b.email);
  if (!validEmail(email)) return err(400, 'a valid email is required');
  const boardId = String(b.boardId ?? '');
  if (!(await c.repo.getBoard(boardId))) return err(404, 'no such board');
  const account = await c.repo.getAccountByEmail(email);
  if (account) {
    await c.repo.addMember(boardId, account.name);
    return json({ added: true, name: account.name, boardUrl: `${c.origin}/b/${boardId}` });
  }
  await c.repo.cancelPendingInvites(email, boardId);
  const made = await issue(c, 'invite', (codeHash) => c.repo.createInvite({ kind: 'invite', codeHash, email, boardId, name: '', expiresAt: Date.now() + INVITE_MS }));
  return json({ added: false, ...made });
});
aRoute('POST', '/api/admin/invites/:id/resend', async (c) => {
  const inv = await c.repo.getInvite(c.p[0]);
  if (!inv) return err(404, 'no such invite');
  const s = inviteStatus(inv);
  if (s !== 'pending' && s !== 'expired') return err(409, `this invite is ${s}`);
  return json(await issue(c, inv.kind, async (codeHash) => {
    await c.repo.setInviteCode(inv.id, codeHash, Date.now() + INVITE_MS);
    return inv.id;
  }));
});
aRoute('POST', '/api/admin/invites/:id/cancel', async (c) => {
  const inv = await c.repo.getInvite(c.p[0]);
  if (!inv) return err(404, 'no such invite');
  if (inv.usedAt) return err(409, 'this invite was already accepted');
  await c.repo.cancelInvite(inv.id);
  return json({ ok: true });
});

aRoute('POST', '/api/admin/members', async (c) => {
  const b = await readJson(c.req);
  const boardId = String(b.boardId ?? '');
  const name = String(b.name ?? '').trim().toLowerCase();
  if (!(await c.repo.getBoard(boardId))) return err(404, 'no such board');
  if (!(await c.repo.getAccount(name))) return err(404, 'no such account');
  await c.repo.addMember(boardId, name);
  return json({ ok: true });
});
aRoute('DELETE', '/api/admin/members', async (c) => {
  const b = await readJson(c.req);
  await c.repo.removeMember(String(b.boardId ?? ''), String(b.name ?? '').trim().toLowerCase());
  return json({ ok: true });
});

aRoute('POST', '/api/admin/accounts', async (c) => {
  const b = await readJson(c.req);
  const name = String(b.name ?? '').trim().toLowerCase();
  const email = cleanEmail(b.email);
  if (!NAME_RE.test(name)) return err(400, 'name must be 3 to 32 characters: a-z 0-9 . _ -');
  if (!validEmail(email)) return err(400, 'a valid email is required');
  const pwBad = passwordProblem(b.password);
  if (pwBad) return err(400, pwBad);
  if (parseUsers(c.env.USERS).has(name) || (await c.repo.getAccount(name))) return err(409, 'that name is taken');
  if (await c.repo.getAccountByEmail(email)) return err(409, 'that email already has an account');
  await c.repo.createAccount({ name, email, pw: await passwordHash(b.password as string) });
  return json({ account: await accountOut(c.repo, name) });
});
aRoute('PATCH', '/api/admin/accounts/:name', async (c) => {
  const name = c.p[0].toLowerCase();
  if (!(await c.repo.getAccount(name))) return err(404, 'no such account');
  const b = await readJson(c.req);
  const patch: { disabled?: boolean; email?: string } = {};
  if (b.disabled !== undefined) {
    if (typeof b.disabled !== 'boolean') return err(400, 'disabled must be true or false');
    patch.disabled = b.disabled;
  }
  if (b.email !== undefined) {
    const email = cleanEmail(b.email);
    if (!validEmail(email)) return err(400, 'a valid email is required');
    const other = await c.repo.getAccountByEmail(email);
    if (other && other.name !== name) return err(409, 'that email already has an account');
    patch.email = email;
  }
  if (!Object.keys(patch).length) return err(400, 'nothing to change');
  await c.repo.updateAccount(name, patch);
  return json({ account: await accountOut(c.repo, name) });
});
aRoute('POST', '/api/admin/accounts/:name/reset', async (c) => {
  const a = await c.repo.getAccount(c.p[0].toLowerCase());
  if (!a) return err(404, 'no such account');
  await c.repo.cancelPendingResets(a.name);
  return json(await issue(c, 'reset', (codeHash) => c.repo.createInvite({ kind: 'reset', codeHash, email: a.email, boardId: null, name: a.name, expiresAt: Date.now() + INVITE_MS })));
});
aRoute('DELETE', '/api/admin/accounts/:name', async (c) => {
  const a = await c.repo.getAccount(c.p[0].toLowerCase());
  if (!a) return err(404, 'no such account');
  await c.repo.deleteAccount(a);
  return json({ ok: true });
});

export async function adminApi(req: Request, env: Env, url: URL): Promise<Response> {
  const token = env.ADMIN_TOKEN;
  if (!token || token.length < 32) return err(404, 'not found');
  const got = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? '';
  if (!got || !(await safeEqual(got, token))) return err(401, 'admin key rejected');
  const repo = new Repo(env.DB);
  try {
    for (const [method, re, h] of adminRoutes) {
      const m = method === req.method ? re.exec(url.pathname) : null;
      if (m) return await h({ req, env, url, p: m.slice(1), repo, origin: url.origin });
    }
    return err(404, 'not found');
  } catch (e) {
    if (e instanceof HttpError) return err(e.status, e.message);
    console.error('[admin]', e);
    return err(500, (e as Error).message || 'internal error');
  }
}
