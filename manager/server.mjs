// Local admin manager. Plain Node, no dependencies. Listens on 127.0.0.1 only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.MANAGER_PORT) || 5190;
const ENV_FILE = process.env.MANAGER_ENV || path.join(here, '.env.local');
const RECORDS = process.env.MANAGER_RECORDS || path.join(here, 'records');
const DEFAULT_WORKER = 'https://infinite-canvas.infinite-canvas-cloud.workers.dev';
const URL_LOCAL = `http://127.0.0.1:${PORT}`;
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://127.0.0.1:${PORT}`, `http://localhost:${PORT}`]);
const MSG_NET = "Can't reach the board — check your internet";
const MSG_KEY = 'Not connected yet: the online board needs the new update first (Claude installs it when you say go).';

// ---------- config ----------
function loadConfig() {
  if (!fs.existsSync(ENV_FILE)) {
    fs.mkdirSync(path.dirname(ENV_FILE), { recursive: true });
    const token = crypto.randomBytes(48).toString('base64url');
    fs.writeFileSync(ENV_FILE, `WORKER_URL=${DEFAULT_WORKER}\nADMIN_TOKEN=${token}\n`, { mode: 0o600 });
    console.log('New admin key created in manager/.env.local — it must be installed on the board once (Claude does this).');
  }
  const cfg = {};
  for (const line of fs.readFileSync(ENV_FILE, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) cfg[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  cfg.WORKER_URL = (cfg.WORKER_URL || DEFAULT_WORKER).replace(/\/+$/, '');
  return cfg;
}
const cfg = loadConfig();

// ---------- records (never any codes, links, tokens or passwords) ----------
const SECRET_KEYS = /^(url|code|token|password|pw|codehash|adminToken)$/i;
function scrub(v) {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === 'object') {
    const o = {};
    for (const [k, val] of Object.entries(v)) if (!SECRET_KEYS.test(k)) o[k] = scrub(val);
    return o;
  }
  return v;
}
function today() { return new Date().toISOString().slice(0, 10); }
function writeOverview(ov) {
  try {
    fs.mkdirSync(RECORDS, { recursive: true });
    fs.writeFileSync(path.join(RECORDS, `overview-${today()}.json`), JSON.stringify(scrub(ov), null, 2));
  } catch (e) { console.error('Could not write records:', e.code || e.message); }
}
function logActivity(action, target) {
  try {
    fs.mkdirSync(RECORDS, { recursive: true });
    const t = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    const clean = String(target || '').replace(/[\r\n]+/g, ' ');
    fs.appendFileSync(path.join(RECORDS, 'activity.log'), `${t}  ${action}  ${clean}\n`);
  } catch (e) { console.error('Could not write records:', e.code || e.message); }
}

// ---------- worker calls ----------
async function callWorker(method, apiPath, body) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const headers = { Authorization: `Bearer ${cfg.ADMIN_TOKEN || ''}`, Accept: 'application/json' };
    const init = { method, headers, signal: ctrl.signal };
    if (body !== undefined && method !== 'GET') { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    const res = await fetch(`${cfg.WORKER_URL}/api/admin/${apiPath}`, init);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    if (res.status === 401) return { status: 401, json: { error: MSG_KEY } };
    if (res.status === 404 && !(json && typeof json.error === 'string' && !/^not found$/i.test(json.error))) {
      return { status: 404, json: { error: MSG_KEY } };
    }
    if (!json) return { status: res.ok ? 502 : res.status, json: { error: `The board answered with an error (${res.status})` } };
    return { status: res.status, json };
  } catch {
    return { status: 502, json: { error: MSG_NET } };
  } finally { clearTimeout(timer); }
}

let lastOverview = null;
async function refreshOverview() {
  const r = await callWorker('GET', 'overview');
  if (r.status === 200) { lastOverview = r.json; writeOverview(r.json); }
  return r;
}
const boardName = (id) => lastOverview?.boards?.find((b) => b.id === id)?.name || id || '';
const inviteOf = (id) => lastOverview?.invites?.find((i) => i.id === id);

function describe(method, p, body, out) {
  const parts = p.split('/').filter(Boolean);
  const [a, b, c] = parts;
  body = body || {};
  if (a === 'boards' && method === 'POST') return ['project-create', body.name];
  if (a === 'boards' && method === 'PATCH') return ['project-rename', `${boardName(b)} -> ${body.name}`];
  if (a === 'invites' && !b && method === 'POST') {
    return out?.added ? ['member-add', `${out.name} -> ${boardName(body.boardId)}`] : ['invite', `${body.email} -> ${boardName(body.boardId)}`];
  }
  if (a === 'invites' && c === 'resend') { const i = inviteOf(b); return ['resend', i ? `${i.email} -> ${i.boardName || boardName(i.boardId)}` : 'invite']; }
  if (a === 'invites' && c === 'cancel') { const i = inviteOf(b); return ['cancel-invite', i ? `${i.email} -> ${i.boardName || boardName(i.boardId)}` : 'invite']; }
  if (a === 'members') return [method === 'DELETE' ? 'member-remove' : 'member-add', `${body.name} -> ${boardName(body.boardId)}`];
  if (a === 'accounts' && !b) return ['account-create', body.name];
  if (a === 'accounts' && c === 'reset') return ['reset-password', decodeURIComponent(b)];
  if (a === 'accounts' && method === 'DELETE') return ['account-delete', decodeURIComponent(b)];
  if (a === 'accounts' && method === 'PATCH') {
    const n = decodeURIComponent(b);
    if (typeof body.disabled === 'boolean') return [body.disabled ? 'account-off' : 'account-on', n];
    return ['account-update', n];
  }
  return [method.toLowerCase(), parts.join('/')];
}

// ---------- http ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > 1e6) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function send(res, status, obj) {
  const data = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data);
}
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};

const server = http.createServer(async (req, res) => {
  try {
    if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase())) { res.writeHead(403); return res.end('Forbidden'); }
    if (req.method !== 'GET' && req.method !== 'HEAD' && !ALLOWED_ORIGINS.has(String(req.headers.origin || ''))) {
      res.writeHead(403); return res.end('Forbidden');
    }
    const u = new URL(req.url, URL_LOCAL);
    if (!u.pathname.startsWith('/api/')) {
      const f = STATIC[u.pathname];
      if (!f || req.method !== 'GET') { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, {
        'Content-Type': f[1], 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      });
      return res.end(fs.readFileSync(path.join(here, f[0])));
    }
    const p = u.pathname.slice(5);
    if (!/^[A-Za-z0-9._~%\/-]+$/.test(p) || p.includes('..')) return send(res, 400, { error: 'Bad request' });
    if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) return send(res, 405, { error: 'Not allowed' });
    let body;
    if (req.method !== 'GET') {
      const raw = await readBody(req);
      if (raw) { try { body = JSON.parse(raw); } catch { return send(res, 400, { error: 'Bad request' }); } }
    }
    if (req.method === 'GET' && p === 'overview') {
      const r = await refreshOverview();
      return send(res, r.status, r.json);
    }
    if (req.method !== 'GET' && !lastOverview) await refreshOverview();
    const r = await callWorker(req.method, p, body);
    if (req.method !== 'GET' && r.status >= 200 && r.status < 300) {
      const [action, target] = describe(req.method, p, body, r.json);
      logActivity(action, target);
      await refreshOverview();
    }
    send(res, r.status, r.json);
  } catch {
    send(res, 500, { error: 'Something went wrong in the manager' });
  }
});

function openBrowser() {
  if (process.env.NO_OPEN === '1') return;
  const cmd = process.platform === 'win32' ? `start "" "${URL_LOCAL}"` : process.platform === 'darwin' ? `open "${URL_LOCAL}"` : `xdg-open "${URL_LOCAL}"`;
  exec(cmd, { windowsHide: true }, () => {});
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`The manager is already running — open ${URL_LOCAL}`);
    openBrowser();
    setTimeout(() => process.exit(0), 300);
  } else { console.error(e.message); process.exit(1); }
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Manager running at ${URL_LOCAL}  (leave this window open; close it to stop)`);
  openBrowser();
});
