import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const serverPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server.mjs');
const TOKEN = 'T'.repeat(48);
const SECRET_URL_CODE = 'SECRETCODE123';

// ---- fake admin API ----
const db = {
  boards: [{ id: 'b1', name: 'Mithology001', createdAt: 1, updatedAt: 2, itemCount: 3, members: [] }],
  accounts: [], invites: [],
};
const seen = [];
let mode = 'ok'; // 'ok' | 'nokey' | 'badkey'
function overview() {
  return { origin: 'http://fake', admins: ['andrea'], boards: db.boards, accounts: db.accounts, invites: db.invites };
}
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    const out = (s, o, type = 'application/json') => { res.writeHead(s, { 'Content-Type': type }); res.end(typeof o === 'string' ? o : JSON.stringify(o)); };
    if (mode === 'nokey') return out(404, 'Not found', 'text/plain');
    if (mode === 'badkey') return out(401, { error: 'admin key rejected' });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return out(401, { error: 'admin key rejected' });
    const u = req.url.replace('/api/admin/', '');
    if (req.method === 'GET' && u === 'overview') return out(200, overview());
    if (req.method === 'POST' && u === 'boards') { const b = { id: 'b' + (db.boards.length + 1), name: body.name, createdAt: 1, updatedAt: 1, itemCount: 0, members: [] }; db.boards.push(b); return out(200, { board: b }); }
    if (req.method === 'POST' && u === 'invites') {
      const inv = { id: 'i1', kind: 'invite', email: body.email, boardId: body.boardId, boardName: 'Mithology001', name: '', createdAt: 1, expiresAt: 9e12, usedAt: null, usedBy: null, status: 'pending' };
      db.invites.push(inv);
      return out(200, { added: false, invite: inv, url: `http://fake/invite/${SECRET_URL_CODE}` });
    }
    if (req.method === 'POST' && u === 'members') return body.boardId === 'nope' ? out(404, { error: 'no such board' }) : out(200, { ok: true });
    out(404, { error: 'no such thing' });
  });
});

// ---- helpers ----
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
function req(port, method, p, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const h = { Host: `127.0.0.1:${port}`, ...headers };
    if (data) { h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      let t = ''; res.on('data', (c) => (t += c)); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch {} resolve({ status: res.statusCode, text: t, json: j }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
function start(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverPath], { env: { ...process.env, NO_OPEN: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const on = (c) => { out += c; if (out.includes('Manager running') || out.includes('already running')) resolve({ child, get out() { return out; } }); };
    child.stdout.on('data', on); child.stderr.on('data', (c) => (out += c));
    child.on('exit', (code) => reject(new Error('exited ' + code + ': ' + out)));
  });
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mgr-'));
const recDir = path.join(tmp, 'records');
let fakePort, port, mgr;

before(async () => {
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  fakePort = fake.address().port;
  port = await freePort();
  fs.writeFileSync(path.join(tmp, 'env'), `WORKER_URL=http://127.0.0.1:${fakePort}\nADMIN_TOKEN=${TOKEN}\n`);
  mgr = await start({ MANAGER_ENV: path.join(tmp, 'env'), MANAGER_RECORDS: recDir, MANAGER_PORT: String(port) });
});
after(() => { mgr?.child.removeAllListeners('exit'); mgr?.child.kill(); fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('first run creates the env file with a fresh key and prints one line', async () => {
  const envPath = path.join(tmp, 'sub', 'first.env');
  const p = await freePort();
  const m = await start({ MANAGER_ENV: envPath, MANAGER_RECORDS: path.join(tmp, 'r2'), MANAGER_PORT: String(p) });
  try {
    const txt = fs.readFileSync(envPath, 'utf8');
    assert.match(txt, /^WORKER_URL=https:\/\/infinite-canvas\.infinite-canvas-cloud\.workers\.dev$/m);
    const tok = txt.match(/^ADMIN_TOKEN=(.+)$/m)[1];
    assert.equal(Buffer.from(tok, 'base64url').length, 48);
    assert.match(m.out, /New admin key created in manager\/\.env\.local — it must be installed on the board once \(Claude does this\)\./);
    assert.ok(!m.out.includes(tok), 'token must not be printed');
  } finally { m.child.removeAllListeners('exit'); m.child.kill(); }
});

test('serves the page, with no external dependencies', async () => {
  const r = await req(port, 'GET', '/');
  assert.equal(r.status, 200);
  assert.ok(!/https?:\/\//.test(r.text.replace(/http:\/\/www\.w3\.org[^"']*/g, '')), 'index.html has no external URLs');
  assert.equal((await req(port, 'GET', '/app.js')).status, 200);
});

test('rejects a wrong Host, and non-GET with a wrong or missing Origin', async () => {
  assert.equal((await req(port, 'GET', '/api/overview', { headers: { Host: 'evil.com' } })).status, 403);
  assert.equal((await req(port, 'GET', '/', { headers: { Host: `127.0.0.1:${port + 1}` } })).status, 403);
  assert.equal((await req(port, 'POST', '/api/boards', { body: { name: 'x' } })).status, 403);
  assert.equal((await req(port, 'POST', '/api/boards', { headers: { Origin: 'http://evil.com' }, body: { name: 'x' } })).status, 403);
  assert.equal((await req(port, 'GET', '/api/overview', { headers: { Host: `localhost:${port}` } })).status, 200);
});

test('forwards with the bearer header, and the token never reaches the page', async () => {
  seen.length = 0;
  const r = await req(port, 'GET', '/api/overview');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.admins, ['andrea']);
  assert.equal(seen[0].url, '/api/admin/overview');
  assert.equal(seen[0].auth, `Bearer ${TOKEN}`);
  assert.ok(!r.text.includes(TOKEN));
  const origin = `http://127.0.0.1:${port}`;
  const c = await req(port, 'POST', '/api/boards', { headers: { Origin: origin }, body: { name: 'Second' } });
  assert.equal(c.json.board.name, 'Second');
  assert.deepEqual(seen.find((s) => s.method === 'POST' && s.url === '/api/admin/boards').body, { name: 'Second' });
});

test('maps worker errors to plain messages', async () => {
  const origin = `http://127.0.0.1:${port}`;
  // a real 404 from the worker keeps its own message
  const nf = await req(port, 'POST', '/api/members', { headers: { Origin: origin }, body: { boardId: 'nope', name: 'x' } });
  assert.equal(nf.status, 404); assert.equal(nf.json.error, 'no such board');
  mode = 'nokey';
  assert.equal((await req(port, 'GET', '/api/overview')).json.error, 'Not connected yet: the online board needs the new update first (Claude installs it when you say go).');
  mode = 'badkey';
  assert.equal((await req(port, 'GET', '/api/overview')).json.error, 'Not connected yet: the online board needs the new update first (Claude installs it when you say go).');
  mode = 'ok';
  // network failure: manager pointed at a closed port
  const dead = await freePort(), p = await freePort();
  fs.writeFileSync(path.join(tmp, 'dead.env'), `WORKER_URL=http://127.0.0.1:${dead}\nADMIN_TOKEN=${TOKEN}\n`);
  const m = await start({ MANAGER_ENV: path.join(tmp, 'dead.env'), MANAGER_RECORDS: path.join(tmp, 'r3'), MANAGER_PORT: String(p) });
  try {
    const r = await req(p, 'GET', '/api/overview');
    assert.equal(r.status, 502);
    assert.equal(r.json.error, "Can't reach the board — check your internet");
  } finally { m.child.removeAllListeners('exit'); m.child.kill(); }
});

test('records: overview and activity written, without secrets', async () => {
  const origin = `http://127.0.0.1:${port}`;
  const r = await req(port, 'POST', '/api/invites', { headers: { Origin: origin }, body: { email: 'ben@x.com', boardId: 'b1' } });
  assert.equal(r.json.url, `http://fake/invite/${SECRET_URL_CODE}`); // the page still gets the link
  await req(port, 'GET', '/api/overview');
  const day = new Date().toISOString().slice(0, 10);
  const ov = fs.readFileSync(path.join(recDir, `overview-${day}.json`), 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(ov)).sort(), ['accounts', 'admins', 'boards', 'invites', 'origin']);
  const log = fs.readFileSync(path.join(recDir, 'activity.log'), 'utf8');
  assert.match(log, /^\d{4}-\d\d-\d\dT[\d:]+Z {2}invite {2}ben@x\.com -> Mithology001$/m);
  assert.match(log, / {2}project-create {2}Second$/m);
  for (const f of fs.readdirSync(recDir)) {
    const t = fs.readFileSync(path.join(recDir, f), 'utf8');
    assert.ok(!t.includes(SECRET_URL_CODE) && !t.includes(TOKEN) && !/\/invite\//.test(t), `no secrets in ${f}`);
  }
});

test('a second manager on the same port says so and exits 0', async () => {
  const code = await new Promise((resolve) => {
    const c = spawn(process.execPath, [serverPath], { env: { ...process.env, NO_OPEN: '1', MANAGER_ENV: path.join(tmp, 'env'), MANAGER_RECORDS: recDir, MANAGER_PORT: String(port) } });
    let out = ''; c.stdout.on('data', (d) => (out += d));
    c.on('exit', (cd) => resolve({ cd, out }));
  });
  assert.equal(code.cd, 0);
  assert.match(code.out, /The manager is already running — open http:\/\/127\.0\.0\.1:/);
});
