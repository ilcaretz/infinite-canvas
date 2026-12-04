'use strict';
const $ = (id) => document.getElementById(id);
let data = null, tab = 'projects', sel = null, creating = false;

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}

// ---- time ----
function ms(t) { return t < 1e12 ? t * 1000 : t; }
function span(d) {
  const m = Math.round(d / 60000);
  if (m < 1) return 'less than a minute';
  if (m < 60) return m + (m === 1 ? ' minute' : ' minutes');
  const hr = Math.round(m / 60);
  if (hr < 24) return hr + (hr === 1 ? ' hour' : ' hours');
  const dd = Math.round(hr / 24);
  if (dd < 60) return dd + (dd === 1 ? ' day' : ' days');
  const mo = Math.round(dd / 30);
  return mo + ' months';
}
function ago(t) { if (!t) return 'never'; const d = Date.now() - ms(t); return d < 60000 ? 'just now' : span(d) + ' ago'; }
function expires(t) { const d = ms(t) - Date.now(); return d <= 0 ? 'expired ' + span(-d) + ' ago' : 'expires in ' + span(d); }

// ---- api ----
function showError(msg) { const e = $('err'); e.textContent = msg || ''; e.classList.toggle('show', !!msg); }
async function api(method, path, body) {
  try {
    const r = await fetch('/api/' + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { showError(j.error || 'Something went wrong'); return null; }
    showError('');
    return j;
  } catch { showError("Can't reach the manager — is its window still open?"); return null; }
}
async function load() {
  const j = await api('GET', 'overview');
  if (j) { data = j; if (!data.boards.some((b) => b.id === sel)) sel = data.boards[0]?.id || null; }
  render();
}
async function act(method, path, body) { const j = await api(method, path, body); if (j) await load(); return j; }

// ---- dialogs ----
function dialog(title, content, buttons) {
  const d = $('dlg');
  d.replaceChildren(h('h3', {}, title), ...content, h('div', { class: 'actions' }, buttons.map(([label, cls, fn]) =>
    h('button', { class: 'btn ' + (cls || ''), onclick: () => { if (fn) fn(); if (label !== 'Email it' && label !== 'Copy link') d.close(); } }, label))));
  if (!d.open) d.showModal();
}
function linkDialog({ title, text, url, email, subject, body, mailLabel }) {
  const box = h('input', { type: 'text', class: 'linkbox', value: url, readonly: true });
  let copy;
  const buttons = [
    ['Close', '', null],
    ['Copy link', '', async () => {
      try { await navigator.clipboard.writeText(url); } catch { box.select(); document.execCommand('copy'); }
      copy.textContent = 'Copied';
    }],
    ['Email it', 'primary', () => {
      const q = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(email || '')}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      window.open(q, '_blank', 'noopener');
    }],
  ];
  dialog(title, [h('div', { class: 'dim' }, text), box], buttons);
  copy = [...$('dlg').querySelectorAll('button')].find((b) => b.textContent === 'Copy link');
  box.focus(); box.select();
}
function inviteDialog(res, email, boardId) {
  const proj = data.boards.find((b) => b.id === boardId)?.name || 'a project';
  if (res.added) {
    const url = res.boardUrl;
    linkDialog({
      title: `${res.name} now has access`, text: `${res.name} can already open ${proj}. Send them the link.`, url, email,
      subject: `You now have access to ${proj} on Infinite Canvas`,
      body: `Hi,\n\nYou now have access to ${proj} on Infinite Canvas:\n${url}\n\nSign in with your usual name and password.`,
    });
  } else {
    linkDialog({
      title: 'Invite ready', text: `Send this link to ${res.invite?.email || email}. It works once and expires in 7 days.`, url: res.url, email: res.invite?.email || email,
      subject: `You're invited to ${proj} on Infinite Canvas`,
      body: `Hi,\n\nYou're invited to join ${proj} on Infinite Canvas.\n\n${res.url}\n\nThe link works once and expires in 7 days.`,
    });
  }
}
function confirmBox(title, text, yes, fn) { dialog(title, [h('div', { class: 'dim', style: 'margin-bottom:22px' }, text)], [['Cancel', '', null], [yes, 'danger', fn]]); }

// ---- views ----
function renameInline(el, board) {
  const inp = h('input', { type: 'text', value: board.name, style: 'font-size:22px;font-weight:600;width:100%' });
  let done = false;
  const finish = (save) => {
    if (done) return; done = true;
    const v = inp.value.trim();
    if (save && v && v !== board.name) act('PATCH', 'boards/' + board.id, { name: v }); else render();
  };
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
  inp.addEventListener('blur', () => finish(true));
  el.replaceWith(inp); inp.focus(); inp.select();
}

function projectsView() {
  const left = h('div', {});
  const list = h('div', { class: 'list' });
  for (const b of data.boards) {
    list.append(h('div', { class: 'item' + (b.id === sel ? ' on' : ''), onclick: () => { sel = b.id; render(); } },
      h('span', {}, b.name), h('small', {}, b.members.length)));
  }
  left.append(list);
  if (creating) {
    const inp = h('input', { type: 'text', placeholder: 'Project name', style: 'width:100%' });
    let done = false;
    const finish = async (save) => {
      if (done) return; done = true; creating = false;
      const v = inp.value.trim();
      if (save && v) { const j = await act('POST', 'boards', { name: v }); if (j?.board) { sel = j.board.id; render(); } } else render();
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
    inp.addEventListener('blur', () => finish(true));
    left.append(h('div', { class: 'new' }, inp));
    setTimeout(() => inp.focus());
  } else {
    left.append(h('div', { class: 'new' }, h('button', { class: 'btn', onclick: () => { creating = true; render(); } }, 'New project')));
  }

  const right = h('div', {});
  const b = data.boards.find((x) => x.id === sel);
  if (!b) right.append(h('div', { class: 'empty' }, 'No projects yet. Create one on the left.'));
  else {
    const title = h('h2', { title: 'Click to rename' }, b.name);
    title.addEventListener('click', () => renameInline(title, b));
    right.append(title, h('div', { class: 'sub' }, h('a', { class: 'link', href: `${data.origin}/b/${b.id}`, target: '_blank', rel: 'noopener' }, 'Open board')));
    const accounts = new Map(data.accounts.map((a) => [a.name, a]));
    if (!b.members.length) right.append(h('div', { class: 'empty' }, 'Nobody has been added yet.'));
    for (const name of b.members) {
      const a = accounts.get(name);
      right.append(h('div', { class: 'row' },
        h('div', { class: 'main' }, h('span', {}, name), h('span', { class: 'dim' }, `${a ? a.email : ''}${a ? ' · last seen ' + ago(a.lastLoginAt) : ''}`)),
        h('button', { class: 'x', title: 'Remove from project', onclick: () => confirmBox(`Remove ${name}?`, `${name} will no longer be able to open ${b.name}.`, 'Remove',
          () => act('DELETE', 'members', { boardId: b.id, name })) }, '×')));
    }
    for (const i of data.invites.filter((x) => x.boardId === b.id && x.kind === 'invite' && (x.status === 'pending' || x.status === 'expired'))) {
      right.append(h('div', { class: 'row pending' },
        h('div', { class: 'main' }, h('span', {}, i.email), h('span', { class: 'dim' }, `invited · ${expires(i.expiresAt)}`)),
        h('button', { class: 'link', onclick: async () => { const j = await act('POST', `invites/${i.id}/resend`); if (j) inviteDialog({ ...j, added: false }, i.email, b.id); } }, 'Resend'),
        h('button', { class: 'link', onclick: () => act('POST', `invites/${i.id}/cancel`) }, 'Cancel')));
    }
    const email = h('input', { type: 'email', placeholder: 'Email address', autocomplete: 'off' });
    const go = async () => {
      const v = email.value.trim();
      if (!v) return;
      const j = await act('POST', 'invites', { email: v, boardId: b.id });
      if (j) inviteDialog(j, v, b.id);
    };
    email.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    right.append(h('div', { class: 'add' }, email, h('button', { class: 'btn primary', onclick: go }, 'Invite')));
  }
  return h('div', { class: 'split' }, left, right);
}

function peopleView() {
  const v = h('div', {});
  if (data.admins.length) {
    v.append(h('div', { class: 'group' }, 'Owners'));
    for (const n of data.admins) v.append(h('div', { class: 'row' }, h('div', { class: 'main' }, h('span', {}, n)), h('span', { class: 'tag' }, 'owner')));
  }
  v.append(h('div', { class: 'group' }, 'People'));
  if (!data.accounts.length) v.append(h('div', { class: 'empty' }, 'Nobody has joined yet. Invite someone from a project.'));
  const names = new Map(data.boards.map((b) => [b.id, b.name]));
  for (const a of data.accounts) {
    const projects = a.boards.map((id) => names.get(id)).filter(Boolean).join(', ') || 'no projects';
    const sw = h('input', { type: 'checkbox', title: a.disabled ? 'Off — click to turn on' : 'On — click to turn off' });
    sw.checked = !a.disabled;
    sw.addEventListener('change', () => act('PATCH', 'accounts/' + encodeURIComponent(a.name), { disabled: !sw.checked }));
    v.append(h('div', { class: 'row' + (a.disabled ? ' off' : '') },
      h('label', { class: 'sw' }, sw, h('i')),
      h('div', { class: 'main' }, h('span', {}, a.name), h('span', { class: 'dim' }, `${a.email} · ${projects} · last seen ${ago(a.lastLoginAt)}`)),
      h('button', { class: 'link', onclick: async () => {
        const j = await act('POST', `accounts/${encodeURIComponent(a.name)}/reset`);
        if (j) linkDialog({
          title: 'Password reset ready', text: `Send this link to ${a.name}. It works once and expires in 7 days.`, url: j.url, email: a.email,
          subject: 'Reset your Infinite Canvas password',
          body: `Hi ${a.name},\n\nUse this link to set a new password:\n\n${j.url}\n\nThe link works once and expires in 7 days.`,
        });
      } }, 'Reset password'),
      h('button', { class: 'link', style: 'color:var(--bad)', onclick: () => confirmBox(`Delete ${a.name}?`,
        `${a.name} will lose their login and access to every project. Their work stays on the board.`, 'Delete', () => act('DELETE', 'accounts/' + encodeURIComponent(a.name))) }, 'Delete')));
  }
  return v;
}

function render() {
  $('t-projects').classList.toggle('on', tab === 'projects');
  $('t-people').classList.toggle('on', tab === 'people');
  const view = $('view');
  if (!data) { view.replaceChildren(); return; }
  view.replaceChildren(tab === 'projects' ? projectsView() : peopleView());
}
$('t-projects').onclick = () => { tab = 'projects'; render(); };
$('t-people').onclick = () => { tab = 'people'; render(); };
load();
