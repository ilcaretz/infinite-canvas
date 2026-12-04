import { beforeEach, describe, expect, it } from 'vitest';
import { call, loginAs, makeWorld, type World } from './helpers';

const SHA = (c: string) => c.repeat(64).slice(0, 64);
const TOKEN = 't'.repeat(40);
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
let w: World;
let admin: string;

beforeEach(async () => {
  w = await makeWorld();
  w.env.ADMIN_TOKEN = TOKEN;
  admin = await loginAs(w, 'alice');
});

/** Admin API call with the right token. */
async function adm(method: string, path: string, body?: unknown, token: string | null = TOKEN) {
  const r = await call(w, method, '/api/admin' + path, { body, headers: token ? { authorization: `Bearer ${token}` } : {} });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: r.status, body: (await r.json()) as any };
}
/** Session API call as the given cookie. */
async function api(cookie: string, method: string, path: string, body?: unknown) {
  const r = await call(w, method, path, { body, cookie });
  const isJson = (r.headers.get('content-type') ?? '').includes('json');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: r.status, body: (isJson ? await r.json() : await r.text()) as any, headers: r.headers };
}
const codeOf = (url: string) => url.split('/').pop()!;
const form = (path: string, fields: Record<string, string>, extra: Record<string, string> = {}) =>
  call(w, 'POST', path, { raw: new URLSearchParams(fields).toString(), headers: { ...FORM, ...extra } });
const count = (sql: string, ...a: unknown[]) => (w.raw.prepare(sql).get(...(a as never[])) as { c: number }).c;

async function mkBoard(name = 'Project') {
  return (await adm('POST', '/boards', { name })).body.board as { id: string; name: string };
}
/** Invite an email to a board and accept it: returns the member's cookie. */
async function join(boardId: string, email: string, name: string, password = 'long-enough-pw') {
  const inv = await adm('POST', '/invites', { email, boardId });
  const res = await form(`/invite/${codeOf(inv.body.url)}`, { name, password, password2: password });
  expect(res.status).toBe(303);
  return res.headers.get('set-cookie')!.split(';')[0];
}
const item = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'text', x: 1, y: 2, w: 100, h: 50, z: 1, name: 'n', props: { text: 'hi' }, version: 1, updatedAt: 1000, ...over });

/** Uploads a media file (init -> bucket -> complete) as the given session. */
async function upload(cookie: string, sha: string, opts: { assets?: boolean; name?: string } = {}) {
  const size = 100;
  const init = await api(cookie, 'POST', '/api/uploads/init', { filename: opts.name ?? 'a.png', size, mime: 'image/png', sha256: sha });
  if (init.body.deduped) return { id: init.body.media.id as string, done: init };
  const id = init.body.mediaId as string;
  const row = w.raw.prepare('SELECT originalKey FROM uploads WHERE id=?').get(id) as { originalKey: string };
  w.r2.set(row.originalKey, new Uint8Array(size).fill(7));
  if (opts.assets) {
    w.r2.set(`thumbs/${id}.webp`, new Uint8Array(5));
    w.r2.set(`previews/${id}.webp`, new Uint8Array(5));
  }
  const done = await api(cookie, 'POST', `/api/uploads/${id}/complete`, {
    filename: opts.name ?? 'a.png', size, meta: { sha256: sha, mime: 'image/png', kind: 'image', hasThumb: !!opts.assets, hasPreview: !!opts.assets },
  });
  return { id, done };
}

describe('admin API auth', () => {
  it('is 404 when ADMIN_TOKEN is missing or short, 401 for a wrong or absent token, never cookie-based', async () => {
    w.env.ADMIN_TOKEN = undefined;
    expect((await adm('GET', '/overview')).status).toBe(404);
    w.env.ADMIN_TOKEN = 'short';
    expect((await adm('GET', '/overview', undefined, 'short')).status).toBe(404);
    w.env.ADMIN_TOKEN = TOKEN;
    const wrong = await adm('GET', '/overview', undefined, 'x'.repeat(40));
    expect(wrong).toMatchObject({ status: 401, body: { error: 'admin key rejected' } });
    expect((await adm('GET', '/overview', undefined, null)).status).toBe(401);
    // an admin session cookie does not open the admin API
    expect((await call(w, 'GET', '/api/admin/overview', { cookie: admin })).status).toBe(401);
    expect((await adm('GET', '/overview')).status).toBe(200);
    expect((await adm('GET', '/nope')).status).toBe(404);
  });
});

describe('admin API', () => {
  it('overview lists origin, admins, boards with counts and members, accounts and invites', async () => {
    const b = await mkBoard('One');
    await api(admin, 'PUT', `/api/boards/${b.id}/items`, { upserts: [item('i1'), item('i2')] });
    await api(admin, 'PUT', `/api/boards/${b.id}/items`, { deletes: [{ id: 'i2', updatedAt: 5000 }] });
    const cookie = await join(b.id, 'Ben@X.com', 'ben');
    expect(cookie).toContain('board_session=');
    const pending = (await adm('POST', '/invites', { email: 'carl@x.com', boardId: b.id })).body.invite;
    const o = (await adm('GET', '/overview')).body;
    expect(o.origin).toBe('https://board.test');
    expect(o.admins.sort()).toEqual(['alice', 'bob']);
    expect(o.boards).toEqual([expect.objectContaining({ id: b.id, name: 'One', itemCount: 1, members: ['ben'] })]);
    expect(o.accounts).toEqual([expect.objectContaining({ name: 'ben', email: 'ben@x.com', disabled: false, boards: [b.id] })]);
    expect(o.accounts[0]).not.toHaveProperty('pw');
    expect(typeof o.accounts[0].lastLoginAt).toBe('number');
    const accepted = o.invites.find((i: { email: string }) => i.email === 'ben@x.com');
    expect(accepted).toMatchObject({ status: 'accepted', usedBy: 'ben', boardName: 'One' });
    expect(o.invites.find((i: { id: string }) => i.id === pending.id)).toMatchObject({ status: 'pending', kind: 'invite', boardName: 'One' });
  });

  it('create and rename a board', async () => {
    const b = await mkBoard('  First ');
    expect(b.name).toBe('First');
    expect((await adm('POST', '/boards', { name: ' ' })).status).toBe(400);
    expect((await adm('PATCH', `/boards/${b.id}`, { name: 'Second' })).body.board.name).toBe('Second');
    expect((await adm('PATCH', `/boards/${b.id}`, {})).status).toBe(400);
    expect((await adm('PATCH', '/boards/nope', { name: 'x' })).status).toBe(404);
  });

  it('invite: new email makes a pending invite and a link, same email+board cancels the older one', async () => {
    const b = await mkBoard();
    expect((await adm('POST', '/invites', { email: 'bad', boardId: b.id })).status).toBe(400);
    expect((await adm('POST', '/invites', { email: 'a@b.co', boardId: 'nope' })).status).toBe(404);
    const one = (await adm('POST', '/invites', { email: 'a@b.co', boardId: b.id })).body;
    expect(one.added).toBe(false);
    expect(one.url).toMatch(/^https:\/\/board\.test\/invite\/[A-Za-z0-9_-]{43}$/);
    expect(one.invite).toMatchObject({ kind: 'invite', email: 'a@b.co', boardId: b.id, boardName: 'Project', status: 'pending' });
    expect(one.invite.expiresAt - one.invite.createdAt).toBe(7 * 24 * 3600 * 1000);
    const two = (await adm('POST', '/invites', { email: 'A@b.co', boardId: b.id })).body;
    expect((await call(w, 'GET', `/invite/${codeOf(one.url)}`)).status).toBe(404);
    expect((await call(w, 'GET', `/invite/${codeOf(two.url)}`)).status).toBe(200);
    const o = (await adm('GET', '/overview')).body;
    expect(o.invites.find((i: { id: string }) => i.id === one.invite.id).status).toBe('canceled');
    // the code itself is never stored
    expect(JSON.stringify(w.raw.prepare('SELECT * FROM invites').all())).not.toContain(codeOf(two.url));
  });

  it('invite to an existing account adds the membership instead (idempotent, no invite)', async () => {
    const b1 = await mkBoard('A');
    const b2 = await mkBoard('B');
    await join(b1.id, 'ben@x.com', 'ben');
    const r = await adm('POST', '/invites', { email: 'BEN@x.com', boardId: b2.id });
    expect(r.body).toEqual({ added: true, name: 'ben', boardUrl: `https://board.test/b/${b2.id}` });
    await adm('POST', '/invites', { email: 'ben@x.com', boardId: b2.id });
    expect(count('SELECT COUNT(*) c FROM board_members WHERE name=?', 'ben')).toBe(2);
    expect(count('SELECT COUNT(*) c FROM invites WHERE usedAt IS NULL')).toBe(0);
  });

  it('resend gives a new code and invalidates the old one; works on expired, not on accepted or canceled', async () => {
    const b = await mkBoard();
    const one = (await adm('POST', '/invites', { email: 'a@b.co', boardId: b.id })).body;
    const re = (await adm('POST', `/invites/${one.invite.id}/resend`)).body;
    expect(re.invite.id).toBe(one.invite.id);
    expect(re.url).not.toBe(one.url);
    expect((await call(w, 'GET', `/invite/${codeOf(one.url)}`)).status).toBe(404);
    expect((await call(w, 'GET', `/invite/${codeOf(re.url)}`)).status).toBe(200);
    // expired -> resend revives it
    w.raw.prepare('UPDATE invites SET expiresAt=? WHERE id=?').run(Date.now() - 1000, one.invite.id);
    expect((await call(w, 'GET', `/invite/${codeOf(re.url)}`)).status).toBe(404);
    const rev = (await adm('POST', `/invites/${one.invite.id}/resend`)).body;
    expect(rev.invite.status).toBe('pending');
    expect((await call(w, 'GET', `/invite/${codeOf(rev.url)}`)).status).toBe(200);
    // canceled and accepted: 409
    expect((await adm('POST', `/invites/${one.invite.id}/cancel`)).body).toEqual({ ok: true });
    expect((await adm('POST', `/invites/${one.invite.id}/resend`)).status).toBe(409);
    await join(b.id, 'c@d.co', 'cat');
    const used = (w.raw.prepare('SELECT id FROM invites WHERE usedAt IS NOT NULL').get() as { id: string }).id;
    expect((await adm('POST', `/invites/${used}/resend`)).status).toBe(409);
    expect((await adm('POST', `/invites/${used}/cancel`)).status).toBe(409);
    expect((await adm('POST', '/invites/nope/resend')).status).toBe(404);
    expect((await adm('POST', '/invites/nope/cancel')).status).toBe(404);
  });

  it('cancel makes the link invalid', async () => {
    const b = await mkBoard();
    const one = (await adm('POST', '/invites', { email: 'a@b.co', boardId: b.id })).body;
    await adm('POST', `/invites/${one.invite.id}/cancel`);
    expect((await call(w, 'GET', `/invite/${codeOf(one.url)}`)).status).toBe(404);
    expect((await adm('GET', '/overview')).body.invites[0].status).toBe('canceled');
  });

  it('members: add, remove, 404 for a missing board or account', async () => {
    const b = await mkBoard();
    await join((await mkBoard('Other')).id, 'ben@x.com', 'ben');
    expect((await adm('POST', '/members', { boardId: b.id, name: 'ben' })).body).toEqual({ ok: true });
    expect((await adm('POST', '/members', { boardId: b.id, name: 'ben' })).body).toEqual({ ok: true });
    expect((await adm('POST', '/members', { boardId: 'nope', name: 'ben' })).status).toBe(404);
    expect((await adm('POST', '/members', { boardId: b.id, name: 'ghost' })).status).toBe(404);
    expect((await adm('POST', '/members', { boardId: b.id, name: 'alice' })).status).toBe(404); // admins are not accounts
    expect((await adm('GET', '/overview')).body.accounts[0].boards).toContain(b.id);
    expect((await adm('DELETE', '/members', { boardId: b.id, name: 'ben' })).body).toEqual({ ok: true });
    expect((await adm('GET', '/overview')).body.accounts[0].boards).not.toContain(b.id);
  });

  it('accounts: create directly (409 on name, email, or a USERS name), patch, delete', async () => {
    const mk = (over: Record<string, unknown> = {}) => adm('POST', '/accounts', { name: 'ben', email: 'ben@x.com', password: 'a-long-password', ...over });
    const a = await mk();
    expect(a.body.account).toMatchObject({ name: 'ben', email: 'ben@x.com', disabled: false, boards: [] });
    expect((await mk()).status).toBe(409);
    expect((await mk({ name: 'ben2' })).status).toBe(409); // email taken
    expect((await mk({ name: 'alice', email: 'z@z.co' })).status).toBe(409); // a USERS name
    expect((await mk({ name: 'Bob', email: 'z@z.co' })).status).toBe(409);
    expect((await mk({ name: 'x', email: 'z@z.co' })).status).toBe(400);
    expect((await mk({ name: 'ok-name', email: 'nope' })).status).toBe(400);
    expect((await mk({ name: 'ok-name', email: 'z@z.co', password: 'short' })).status).toBe(400);
    // the direct account can log in with that password
    expect((await call(w, 'POST', '/login', { body: { username: 'ben', password: 'a-long-password' } })).status).toBe(200);
    // patch
    await mk({ name: 'cat', email: 'cat@x.com' });
    expect((await adm('PATCH', '/accounts/ben', { email: 'new@x.com' })).body.account.email).toBe('new@x.com');
    expect((await adm('PATCH', '/accounts/ben', { email: 'cat@x.com' })).status).toBe(409);
    expect((await adm('PATCH', '/accounts/ben', { email: 'bad' })).status).toBe(400);
    expect((await adm('PATCH', '/accounts/ben', {})).status).toBe(400);
    expect((await adm('PATCH', '/accounts/ben', { disabled: true })).body.account.disabled).toBe(true);
    expect((await adm('PATCH', '/accounts/ghost', { disabled: true })).status).toBe(404);
    // delete removes memberships and open invites but not the boards
    const b = await mkBoard();
    await adm('POST', '/members', { boardId: b.id, name: 'cat' });
    await adm('POST', '/accounts/cat/reset');
    expect(count('SELECT COUNT(*) c FROM invites WHERE usedAt IS NULL')).toBe(1);
    expect((await adm('DELETE', '/accounts/cat')).body).toEqual({ ok: true });
    expect((await adm('DELETE', '/accounts/cat')).status).toBe(404);
    expect(count("SELECT COUNT(*) c FROM board_members WHERE name='cat'")).toBe(0);
    expect(count('SELECT COUNT(*) c FROM invites WHERE usedAt IS NULL')).toBe(0);
    expect(count('SELECT COUNT(*) c FROM boards')).toBe(1);
    expect(count('SELECT COUNT(*) c FROM accounts')).toBe(1);
  });

  it('account reset makes a reset invite and replaces an earlier one', async () => {
    await adm('POST', '/accounts', { name: 'ben', email: 'ben@x.com', password: 'a-long-password' });
    expect((await adm('POST', '/accounts/ghost/reset')).status).toBe(404);
    const one = (await adm('POST', '/accounts/ben/reset')).body;
    expect(one.url).toMatch(/^https:\/\/board\.test\/reset\//);
    expect(one.invite).toMatchObject({ kind: 'reset', name: 'ben', email: 'ben@x.com', boardId: null, status: 'pending' });
    const two = (await adm('POST', '/accounts/ben/reset')).body;
    expect((await call(w, 'GET', `/reset/${codeOf(one.url)}`)).status).toBe(404);
    expect((await call(w, 'GET', `/reset/${codeOf(two.url)}`)).status).toBe(200);
    // an invite code does not open /reset and vice versa
    const b = await mkBoard();
    const inv = (await adm('POST', '/invites', { email: 'q@q.co', boardId: b.id })).body;
    expect((await call(w, 'GET', `/reset/${codeOf(inv.url)}`)).status).toBe(404);
    expect((await call(w, 'GET', `/invite/${codeOf(two.url)}`)).status).toBe(404);
  });
});

describe('invite page', () => {
  it('valid code: title, read-only email, fields and button', async () => {
    const b = await mkBoard('Mithology <1>');
    const inv = (await adm('POST', '/invites', { email: 'ben@x.com', boardId: b.id })).body;
    const res = await call(w, 'GET', `/invite/${codeOf(inv.url)}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Join Mithology &lt;1&gt;');
    expect(html).toMatch(/value="ben@x.com"[^>]*readonly/);
    expect(html).toContain('name="name"');
    expect(html).toContain('name="password"');
    expect(html).toContain('name="password2"');
    expect(html).toContain('At least 10 characters.');
    expect(html).toContain('>Join</button>');
  });

  it('invalid, used, expired and canceled codes show the plain message', async () => {
    const b = await mkBoard();
    const msg = 'This invite link is no longer valid.';
    const bad = await call(w, 'GET', '/invite/not-a-real-code');
    expect(bad.status).toBe(404);
    expect(await bad.text()).toContain(msg);
    const mk = async (email: string) => (await adm('POST', '/invites', { email, boardId: b.id })).body;
    const used = await mk('used@x.com');
    expect((await form(`/invite/${codeOf(used.url)}`, { name: 'usedname', password: 'long-enough-pw', password2: 'long-enough-pw' })).status).toBe(303);
    expect(await (await call(w, 'GET', `/invite/${codeOf(used.url)}`)).text()).toContain(msg);
    const old = await mk('old@x.com');
    w.raw.prepare('UPDATE invites SET expiresAt=? WHERE id=?').run(Date.now() - 1, old.invite.id);
    expect(await (await call(w, 'GET', `/invite/${codeOf(old.url)}`)).text()).toContain(msg);
    const gone = await mk('gone@x.com');
    await adm('POST', `/invites/${gone.invite.id}/cancel`);
    expect(await (await call(w, 'GET', `/invite/${codeOf(gone.url)}`)).text()).toContain(msg);
    // posting to a dead code does not create anything
    const post = await form(`/invite/${codeOf(old.url)}`, { name: 'late', password: 'long-enough-pw', password2: 'long-enough-pw' });
    expect(post.status).toBe(404);
    expect((await adm('GET', '/overview')).body.accounts.map((a: { name: string }) => a.name)).toEqual(['usedname']);
  });

  it('accept creates the account, membership, cookie and redirects to the board; the new member can use the board', async () => {
    const b = await mkBoard('Mine');
    const inv = (await adm('POST', '/invites', { email: 'ben@x.com', boardId: b.id })).body;
    const res = await form(`/invite/${codeOf(inv.url)}`, { name: ' Ben ', password: 'long-enough-pw', password2: 'long-enough-pw' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/b/${b.id}`);
    const set = res.headers.get('set-cookie')!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).toMatch(/Secure/);
    const acct = w.raw.prepare('SELECT * FROM accounts').get() as { name: string; email: string; pw: string; disabled: number };
    expect(acct).toMatchObject({ name: 'ben', email: 'ben@x.com', disabled: 0 });
    expect(acct.pw).toMatch(/^pbkdf2\$\d+\$/);
    expect(w.raw.prepare('SELECT name FROM board_members WHERE boardId=?').all(b.id)).toEqual([{ name: 'ben' }]);
    expect(w.raw.prepare('SELECT usedBy FROM invites').get()).toEqual({ usedBy: 'ben' });
    const cookie = set.split(';')[0];
    expect((await api(cookie, 'GET', '/api/me')).body).toEqual({ user: 'ben', admin: false });
    expect((await api(cookie, 'GET', `/api/boards/${b.id}`)).status).toBe(200);
    // second use fails
    expect((await form(`/invite/${codeOf(inv.url)}`, { name: 'again', password: 'long-enough-pw', password2: 'long-enough-pw' })).status).toBe(404);
  });

  it('JSON post works too and answers JSON', async () => {
    const b = await mkBoard();
    const inv = (await adm('POST', '/invites', { email: 'ben@x.com', boardId: b.id })).body;
    const r = await call(w, 'POST', `/invite/${codeOf(inv.url)}`, { body: { name: 'ben', password: 'long-enough-pw' } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, user: 'ben', redirect: `/b/${b.id}` });
    expect(r.headers.get('set-cookie')).toContain('board_session=');
  });

  it('errors keep the page and the invite: name taken, bad name, short password, mismatch', async () => {
    const b = await mkBoard();
    await adm('POST', '/accounts', { name: 'taken', email: 't@x.com', password: 'a-long-password' });
    const inv = (await adm('POST', '/invites', { email: 'ben@x.com', boardId: b.id })).body;
    const path = `/invite/${codeOf(inv.url)}`;
    const ok = 'long-enough-pw';
    const taken = await form(path, { name: 'taken', password: ok, password2: ok });
    expect(taken.status).toBe(409);
    const html = await taken.text();
    expect(html).toContain('That name is taken.');
    expect(html).toContain('value="taken"');
    expect(html).toContain('Join Project');
    expect(await (await form(path, { name: 'ALICE', password: ok, password2: ok })).text()).toContain('That name is taken.'); // a USERS name
    expect(await (await form(path, { name: 'a b', password: ok, password2: ok })).text()).toContain('3 to 32');
    expect(await (await form(path, { name: 'ben', password: 'short', password2: 'short' })).text()).toContain('at least 10 characters');
    expect((await form(path, { name: 'ben', password: 'x'.repeat(201), password2: 'x'.repeat(201) })).status).toBe(400);
    expect(await (await form(path, { name: 'ben', password: ok, password2: ok + '!' })).text()).toContain("don&#39;t match");
    expect(count('SELECT COUNT(*) c FROM accounts')).toBe(1);
    // still usable afterwards
    expect((await form(path, { name: 'ben', password: ok, password2: ok })).status).toBe(303);
  });

  it('rate limits bad codes per IP (5 failures)', async () => {
    const ip = { 'cf-connecting-ip': '9.9.9.9' };
    for (let i = 0; i < 5; i++) expect((await form('/invite/wrongcode', { name: 'abc', password: 'long-enough-pw' }, ip)).status).toBe(404);
    const blocked = await form('/invite/wrongcode', { name: 'abc', password: 'long-enough-pw' }, ip);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(count("SELECT COUNT(*) c FROM login_attempts WHERE key='invite|9.9.9.9'")).toBe(5);
    // another IP is not affected
    expect((await form('/invite/wrongcode', { name: 'abc', password: 'x' }, { 'cf-connecting-ip': '8.8.8.8' })).status).toBe(404);
  });

  it('needs no session and does not redirect to /login', async () => {
    const r = await call(w, 'GET', '/invite/whatever');
    expect(r.status).toBe(404);
    expect(r.headers.get('location')).toBeNull();
  });
});

describe('reset page', () => {
  it('shows the name, sets the new password, logs in and redirects to /', async () => {
    await adm('POST', '/accounts', { name: 'ben', email: 'ben@x.com', password: 'old-password-1' });
    const r = (await adm('POST', '/accounts/ben/reset')).body;
    const page = await (await call(w, 'GET', `/reset/${codeOf(r.url)}`)).text();
    expect(page).toContain('Set a new password for ben');
    expect(page).toContain('>Save</button>');
    const path = `/reset/${codeOf(r.url)}`;
    expect(await (await form(path, { password: 'short', password2: 'short' })).text()).toContain('at least 10 characters');
    expect(await (await form(path, { password: 'new-password-2', password2: 'other-password' })).text()).toContain('match');
    const res = await form(path, { password: 'new-password-2', password2: 'new-password-2' });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/');
    const cookie = res.headers.get('set-cookie')!.split(';')[0];
    expect((await api(cookie, 'GET', '/api/me')).body.user).toBe('ben');
    expect((await call(w, 'POST', '/login', { body: { username: 'ben', password: 'old-password-1' } })).status).toBe(401);
    expect((await call(w, 'POST', '/login', { body: { username: 'ben', password: 'new-password-2' } })).status).toBe(200);
    expect((await form(path, { password: 'new-password-3', password2: 'new-password-3' })).status).toBe(404); // single use
  });

  it('is dead while the account is disabled', async () => {
    await adm('POST', '/accounts', { name: 'ben', email: 'ben@x.com', password: 'old-password-1' });
    const r = (await adm('POST', '/accounts/ben/reset')).body;
    await adm('PATCH', '/accounts/ben', { disabled: true });
    expect((await call(w, 'GET', `/reset/${codeOf(r.url)}`)).status).toBe(404);
    await adm('PATCH', '/accounts/ben', { disabled: false });
    expect((await call(w, 'GET', `/reset/${codeOf(r.url)}`)).status).toBe(200);
  });
});

describe('login and sessions for members', () => {
  it('login by name or email, lastLoginAt is set, wrong password is 401', async () => {
    const b = await mkBoard();
    await join(b.id, 'ben@x.com', 'ben', 'ben-password-1');
    w.raw.prepare('UPDATE accounts SET lastLoginAt=NULL').run();
    for (const who of ['ben', 'BEN', 'Ben@X.com']) {
      const r = await call(w, 'POST', '/login', { body: { username: who, password: 'ben-password-1' } });
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ ok: true, user: 'ben' });
    }
    expect(typeof (w.raw.prepare('SELECT lastLoginAt FROM accounts').get() as { lastLoginAt: number }).lastLoginAt).toBe('number');
    expect((await call(w, 'POST', '/login', { body: { username: 'ben', password: 'nope' } })).status).toBe(401);
    expect((await call(w, 'POST', '/login', { body: { username: 'ghost@x.com', password: 'nope' } })).status).toBe(401);
    // admins do not log in by email
    expect((await call(w, 'POST', '/login', { body: { username: 'alice@x.com', password: 'pw-alice' } })).status).toBe(401);
  });

  it('a disabled account loses its session at once and cannot log in; turning it on restores it', async () => {
    const b = await mkBoard();
    const cookie = await join(b.id, 'ben@x.com', 'ben', 'ben-password-1');
    expect((await api(cookie, 'GET', '/api/boards')).status).toBe(200);
    await adm('PATCH', '/accounts/ben', { disabled: true });
    expect((await api(cookie, 'GET', '/api/boards')).status).toBe(401);
    expect((await call(w, 'POST', '/login', { body: { username: 'ben', password: 'ben-password-1' } })).status).toBe(401);
    await adm('PATCH', '/accounts/ben', { disabled: false });
    expect((await api(cookie, 'GET', '/api/boards')).status).toBe(200);
  });

  it('a deleted account loses its session', async () => {
    const b = await mkBoard();
    const cookie = await join(b.id, 'ben@x.com', 'ben');
    await adm('DELETE', '/accounts/ben');
    expect((await api(cookie, 'GET', '/api/me')).status).toBe(401);
  });

  it('a name moved from USERS to accounts keeps its cookie (and stops being admin)', async () => {
    const bob = await loginAs(w, 'bob');
    expect((await api(bob, 'GET', '/api/me')).body).toEqual({ user: 'bob', admin: true });
    w.env.USERS = w.env.USERS.split(',').filter((u) => !u.startsWith('bob:')).join(',');
    expect((await api(bob, 'GET', '/api/me')).status).toBe(401); // in neither list yet
    await adm('POST', '/accounts', { name: 'bob', email: 'bob@x.com', password: 'a-long-password' });
    expect((await api(bob, 'GET', '/api/me')).body).toEqual({ user: 'bob', admin: false });
  });
});

describe('access rules', () => {
  let b1: { id: string }, b2: { id: string };
  let ben: string;
  beforeEach(async () => {
    b1 = await mkBoard('Ben board');
    b2 = await mkBoard('Secret board');
    ben = await join(b1.id, 'ben@x.com', 'ben');
  });

  it('a member sees only their boards; admins see all; config and me carry admin', async () => {
    expect((await api(ben, 'GET', '/api/boards')).body.boards.map((b: { id: string }) => b.id)).toEqual([b1.id]);
    expect((await api(admin, 'GET', '/api/boards')).body.boards).toHaveLength(2);
    expect((await api(ben, 'GET', '/api/config')).body).toMatchObject({ admin: false, user: 'ben' });
    expect((await api(admin, 'GET', '/api/config')).body.admin).toBe(true);
    expect((await api(admin, 'GET', '/api/me')).body).toEqual({ user: 'alice', admin: true });
  });

  it('board create / rename / delete are admin only (403), even for a board the member belongs to', async () => {
    expect(await api(ben, 'POST', '/api/boards', { name: 'x' })).toMatchObject({ status: 403, body: { error: 'admin only' } });
    expect((await api(ben, 'PATCH', `/api/boards/${b1.id}`, { name: 'x' })).status).toBe(403);
    expect((await api(ben, 'DELETE', `/api/boards/${b1.id}`)).status).toBe(403);
    expect((await api(ben, 'DELETE', `/api/boards/${b2.id}`)).status).toBe(403);
    expect((await api(admin, 'PATCH', `/api/boards/${b1.id}`, { name: 'Renamed' })).status).toBe(200);
    expect((await api(admin, 'POST', '/api/boards', { name: 'x' })).status).toBe(200);
  });

  it('other boards are 404 for every board route', async () => {
    const g = async (method: string, path: string, body?: unknown) => (await api(ben, method, path, body)).status;
    expect(await g('GET', `/api/boards/${b2.id}`)).toBe(404);
    expect(await g('GET', `/api/boards/${b2.id}/trash`)).toBe(404);
    expect(await g('PUT', `/api/boards/${b2.id}/items`, { upserts: [item('x')] })).toBe(404);
    expect(await g('POST', `/api/boards/${b2.id}/comments`, { author: 'ben', text: 't', x: 1, y: 1 })).toBe(404);
    expect(await g('GET', '/api/boards/does-not-exist')).toBe(404);
    expect(count("SELECT COUNT(*) c FROM items WHERE id='x'")).toBe(0);
    // own board works
    expect(await g('GET', `/api/boards/${b1.id}`)).toBe(200);
    expect(await g('PUT', `/api/boards/${b1.id}/items`, { upserts: [item('mine')] })).toBe(200);
  });

  it('items and comments of other boards are 404 (restore, trash delete, original, comment routes)', async () => {
    await api(admin, 'PUT', `/api/boards/${b2.id}/items`, { upserts: [item('s1')] });
    await api(admin, 'PUT', `/api/boards/${b2.id}/items`, { deletes: [{ id: 's1', updatedAt: 5000 }] });
    const cm = (await api(admin, 'POST', `/api/boards/${b2.id}/comments`, { author: 'alice', text: 'secret', x: 1, y: 2 })).body.comment;
    const g = async (method: string, path: string, body?: unknown) => (await api(ben, method, path, body)).status;
    expect(await g('POST', '/api/items/s1/restore')).toBe(404);
    expect(await g('DELETE', '/api/items/s1/trash')).toBe(404);
    expect(await g('GET', '/api/items/s1/original')).toBe(404);
    expect(await g('POST', `/api/comments/${cm.id}/messages`, { author: 'ben', text: 'hi' })).toBe(404);
    expect(await g('PATCH', `/api/comments/${cm.id}`, { resolved: true })).toBe(404);
    expect(await g('DELETE', `/api/comments/${cm.id}`)).toBe(404);
    // nothing changed, and the admin still can
    expect((w.raw.prepare("SELECT deletedAt FROM items WHERE id='s1'").get() as { deletedAt: number | null }).deletedAt).not.toBeNull();
    expect((await api(admin, 'POST', '/api/items/s1/restore')).status).toBe(200);
    expect((await api(admin, 'PATCH', `/api/comments/${cm.id}`, { resolved: true })).status).toBe(200);
  });

  it("a member's own board: trash, restore and comments work", async () => {
    await api(ben, 'PUT', `/api/boards/${b1.id}/items`, { upserts: [item('m1')] });
    await api(ben, 'PUT', `/api/boards/${b1.id}/items`, { deletes: [{ id: 'm1', updatedAt: 5000 }] });
    expect((await api(ben, 'GET', `/api/boards/${b1.id}/trash`)).body.items).toHaveLength(1);
    expect((await api(ben, 'POST', '/api/items/m1/restore')).status).toBe(200);
    const cm = (await api(ben, 'POST', `/api/boards/${b1.id}/comments`, { author: 'ben', text: 'hello', x: 1, y: 2 })).body.comment;
    expect((await api(ben, 'POST', `/api/comments/${cm.id}/messages`, { author: 'ben', text: 'again' })).status).toBe(200);
    expect((await api(ben, 'DELETE', `/api/comments/${cm.id}`)).status).toBe(200);
  });

  it('media: 404 on every route unless seen; the listing is filtered; board membership grants sight', async () => {
    const id = (await upload(admin, SHA('a'), { assets: true })).id;
    const routes: Array<[string, string]> = [
      ['GET', `/api/media/${id}/info`], ['GET', `/api/media/${id}/workflow`], ['POST', `/api/media/${id}/open-in-comfy`],
      ['GET', `/api/media/${id}/document`], ['PUT', `/api/media/${id}/document`], ['POST', `/api/media/${id}/document/restore`],
      ['GET', `/api/media/${id}/download`], ['GET', `/api/media/${id}/original`], ['GET', `/api/media/${id}/preview`],
      ['GET', `/api/media/${id}/thumb`], ['GET', `/api/media/${id}/poster`],
    ];
    for (const [m, path] of routes) {
      const r = await api(ben, m, path, m === 'GET' ? undefined : {});
      expect([path, r.status, r.body.error]).toEqual([path, 404, 'no such media']);
    }
    expect((await api(admin, 'GET', `/api/media/${id}/info`)).status).toBe(200);
    expect((await api(ben, 'GET', `/api/media?ids=${id}`)).body.media).toEqual([]);
    expect((await api(admin, 'GET', `/api/media?ids=${id}`)).body.media).toHaveLength(1);
    // files by key
    expect((await api(ben, 'GET', `/api/files/thumbs/${id}.webp`)).status).toBe(404);
    expect((await api(admin, 'GET', `/api/files/thumbs/${id}.webp`)).status).toBe(302);
    // once an item with this media sits on Ben's board, he can see it all (trashed items count)
    await api(admin, 'PUT', `/api/boards/${b1.id}/items`, { upserts: [item('im', { kind: 'image', mediaId: id })] });
    await api(admin, 'PUT', `/api/boards/${b1.id}/items`, { deletes: [{ id: 'im', updatedAt: 5000 }] });
    expect((await api(ben, 'GET', `/api/media/${id}/info`)).status).toBe(200);
    expect((await api(ben, 'GET', `/api/media/${id}/thumb`)).status).toBe(302);
    expect((await api(ben, 'GET', `/api/files/thumbs/${id}.webp`)).status).toBe(302);
    expect((await api(ben, 'GET', `/api/files/previews/${id}.webp`)).status).toBe(302);
    expect((await api(ben, 'GET', `/api/media?ids=${id}`)).body.media).toHaveLength(1);
    // the key of another media stays closed
    const other = await upload(admin, SHA('b'), { assets: true });
    expect((await api(ben, 'GET', `/api/files/thumbs/${other.id}.webp`)).status).toBe(404);
    expect((await api(ben, 'GET', '/api/files/originals/xx/y.png')).status).toBe(404);
  });

  it('media on a board the member does not belong to stays hidden', async () => {
    const u = await upload(admin, SHA('a'));
    await api(admin, 'PUT', `/api/boards/${b2.id}/items`, { upserts: [item('im', { kind: 'image', mediaId: u.id })] });
    expect((await api(ben, 'GET', `/api/media/${u.id}/info`)).status).toBe(404);
    expect((await api(ben, 'GET', '/api/items/im/original')).status).toBe(404);
  });

  it("a member's own upload is visible to them; others' uploads are blocked on uploads/:id routes", async () => {
    const mine = await upload(ben, SHA('c'));
    expect(mine.done.status).toBe(200);
    expect(w.raw.prepare('SELECT uploadedBy FROM media WHERE id=?').get(mine.id)).toEqual({ uploadedBy: 'ben' });
    expect((await api(ben, 'GET', `/api/media/${mine.id}/info`)).status).toBe(200);
    expect((await api(ben, 'POST', `/api/uploads/${mine.id}/complete`, {})).status).toBe(200); // idempotent retry
    // someone else's in-flight upload
    const init = await api(admin, 'POST', '/api/uploads/init', { filename: 'z.png', size: 50, mime: 'image/png', sha256: SHA('d') });
    const zid = init.body.mediaId as string;
    for (const op of ['resume', 'abort', 'complete']) {
      expect([op, (await api(ben, 'POST', `/api/uploads/${zid}/${op}`, { size: 50, uploadId: 'u' })).status]).toEqual([op, 404]);
    }
    expect(count('SELECT COUNT(*) c FROM uploads WHERE id=?', zid)).toBe(1);
    expect((await api(admin, 'POST', `/api/uploads/${zid}/abort`, {})).status).toBe(200); // admin: any
    // an upload id that never existed is 404 for a member
    expect((await api(ben, 'POST', `/api/uploads/${crypto.randomUUID()}/complete`, {})).status).toBe(404);
  });

  it('dedupe grants access: at init and at complete (not for admins)', async () => {
    const a = await upload(admin, SHA('e'));
    expect((await api(ben, 'GET', `/api/media/${a.id}/info`)).status).toBe(404);
    // init with the same hash: deduped, granted
    const init = await api(ben, 'POST', '/api/uploads/init', { filename: 'a.png', size: 100, mime: 'image/png', sha256: SHA('e') });
    expect(init.body).toMatchObject({ deduped: true, media: { id: a.id } });
    expect((await api(ben, 'GET', `/api/media/${a.id}/info`)).status).toBe(200);
    expect(w.raw.prepare('SELECT name FROM media_grants WHERE mediaId=?').all(a.id)).toEqual([{ name: 'ben' }]);
    // complete path: hash not given at init, equal at complete
    const i2 = await api(ben, 'POST', '/api/uploads/init', { filename: 'f.png', size: 100, mime: 'image/png' });
    const id2 = i2.body.mediaId as string;
    const row = w.raw.prepare('SELECT originalKey FROM uploads WHERE id=?').get(id2) as { originalKey: string };
    w.r2.set(row.originalKey, new Uint8Array(100));
    const other = await upload(admin, SHA('f'));
    expect((await api(ben, 'GET', `/api/media/${other.id}/info`)).status).toBe(404);
    const done = await api(ben, 'POST', `/api/uploads/${id2}/complete`, { size: 100, meta: { sha256: SHA('f'), kind: 'image' } });
    expect(done.body).toMatchObject({ deduped: true, media: { id: other.id } });
    expect((await api(ben, 'GET', `/api/media/${other.id}/info`)).status).toBe(200);
    // an admin's dedupe leaves no grant row
    w.raw.exec('DELETE FROM media_grants');
    await api(admin, 'POST', '/api/uploads/init', { filename: 'a.png', size: 100, mime: 'image/png', sha256: SHA('e') });
    expect(count('SELECT COUNT(*) c FROM media_grants')).toBe(0);
  });

  it('from-url media is owned by the member', async () => {
    w.external.set('files.example.com', () => new Response(new Uint8Array(64), { headers: { 'content-type': 'image/png', 'content-length': '64' } }));
    const r = await api(ben, 'POST', '/api/media/from-url', { url: 'https://files.example.com/p.png' });
    expect(r.status).toBe(200);
    expect(w.raw.prepare('SELECT uploadedBy FROM media WHERE id=?').get(r.body.media.id)).toEqual({ uploadedBy: 'ben' });
    expect((await api(ben, 'GET', `/api/media/${r.body.media.id}/info`)).status).toBe(200);
  });

  it('PUT items: members get `forbidden` for media they cannot see, admins never do, media already on the board passes', async () => {
    const hidden = await upload(admin, SHA('a'));
    const shared = await upload(admin, SHA('b'));
    // `shared` sits on Ben's board (placed by the admin): fine for him to re-use; `hidden` is not
    await api(admin, 'PUT', `/api/boards/${b1.id}/items`, { upserts: [item('s', { kind: 'image', mediaId: shared.id })] });
    const mine = await upload(ben, SHA('c'));
    const put = await api(ben, 'PUT', `/api/boards/${b1.id}/items`, {
      upserts: [
        item('h', { kind: 'image', mediaId: hidden.id }), item('s2', { kind: 'image', mediaId: shared.id }),
        item('m', { kind: 'image', mediaId: mine.id }), item('ghost', { kind: 'image', mediaId: 'no-such-media' }), item('t'),
      ],
    });
    expect(put.body).toEqual({ ok: true, rejected: [], forbidden: ['h', 'ghost'] });
    const saved = (w.raw.prepare('SELECT id FROM items WHERE boardId=? ORDER BY id').all(b1.id) as Array<{ id: string }>).map((r) => r.id);
    expect(saved).toEqual(['m', 's', 's2', 't']);
    // a trashed item's media on this board still counts as "already used"
    await api(admin, 'PUT', `/api/boards/${b1.id}/items`, { upserts: [item('tr', { kind: 'image', mediaId: hidden.id })] });
    await api(admin, 'PUT', `/api/boards/${b1.id}/items`, { deletes: [{ id: 'tr', updatedAt: 5000 }] });
    expect((await api(ben, 'PUT', `/api/boards/${b1.id}/items`, { upserts: [item('h2', { kind: 'image', mediaId: hidden.id })] })).body.forbidden).toEqual([]);
    // admin: no change, and `forbidden` is always present
    const adminPut = await api(admin, 'PUT', `/api/boards/${b2.id}/items`, { upserts: [item('a1', { kind: 'image', mediaId: hidden.id })] });
    expect(adminPut.body).toEqual({ ok: true, rejected: [], forbidden: [] });
    expect(w.raw.prepare("SELECT mediaId FROM items WHERE id='a1'").get()).toEqual({ mediaId: hidden.id });
  });

  it('GET /api/boards/:id serves the media of the member boards', async () => {
    const m = await upload(admin, SHA('a'));
    await api(admin, 'PUT', `/api/boards/${b1.id}/items`, { upserts: [item('s', { kind: 'image', mediaId: m.id })] });
    const g = await api(ben, 'GET', `/api/boards/${b1.id}`);
    expect(g.body.items[0].media.id).toBe(m.id);
  });
});

describe('names', () => {
  it('USERS names can never become accounts (invite, admin create, case-insensitive)', async () => {
    const b = await mkBoard();
    const inv = (await adm('POST', '/invites', { email: 'x@x.co', boardId: b.id })).body;
    const r = await form(`/invite/${codeOf(inv.url)}`, { name: 'Bob', password: 'long-enough-pw', password2: 'long-enough-pw' });
    expect(r.status).toBe(409);
    expect((await adm('POST', '/accounts', { name: 'bob', email: 'b@b.co', password: 'a-long-password' })).status).toBe(409);
    expect(count('SELECT COUNT(*) c FROM accounts')).toBe(0);
  });
});
