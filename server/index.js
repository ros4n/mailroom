import { download, googlePhoto, peoplePhotos } from './photo.js';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR, DEFAULTS, db, prefs, q, seal, setSetting, tx } from './db.js';
import { bus, explain, GmailEngine, onWake, testLogin } from './engine.js';
import { DemoEngine, addDemo, removeDemo } from './demo.js';
import { contacts, counts, listThreads, publicMessage } from './views.js';
import { heldFrom, isHeld, putMark, setMark, setSender, startScreening, waitOf } from './focus.js';
import { setHanded } from './classroom.js';
import { checkPayload, startOutbox } from './send.js';
import { oneClick } from './unsubscribe.js';
import * as oauth from './oauth.js';

const PORT = Number(process.env.PORT || 4815);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'web', 'dist');
const COLORS = ['#1F5FBF', '#C2183C', '#0E7C66', '#7A3FA8', '#A85A00', '#0B7A99', '#4B5A1E', '#A3307E'];

const engines = new Map();
function startEngine(a) {
  engines.get(a.id)?.stop();
  const e = a.auth === 'demo' ? new DemoEngine(a.id) : new GmailEngine(a.id);
  engines.set(a.id, e);
  e.start();
}

const app = express();
app.disable('x-powered-by');

// --- Only this computer, only this page ----------------------------------------
// The Host check stops DNS rebinding. The custom header cannot be sent by another
// website without a CORS preflight, which is never answered.
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
app.use((req, res, next) => {
  if (!HOSTS.has(req.headers.host)) return res.status(403).send('Open Mailroom at http://localhost:' + PORT);
  res.set({
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; connect-src 'self'; manifest-src 'self'; frame-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cross-Origin-Opener-Policy': 'same-origin',
  });
  if (req.path.startsWith('/api/')) {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return res.status(403).json({ error: 'Blocked' });
    if (req.method !== 'GET' && req.headers['x-mailroom'] !== '1') return res.status(403).json({ error: 'Blocked' });
    res.set('Cache-Control', 'no-store');
  }
  next();
});
app.use('/api', express.json({ limit: '40mb' }));

class Oops extends Error { constructor(m, status = 400) { super(m); this.status = status; } }
const h = (fn) => async (req, res) => { const r = await fn(req, res); if (!res.headersSent) res.json(r ?? { ok: true }); };
const accountOf = (id) => { const a = q('SELECT * FROM accounts WHERE id = ?').get(Number(id)); if (!a) throw new Oops('That account is not here any more.', 404); return a; };
const messageOf = (id) => { const m = q('SELECT * FROM messages WHERE id = ?').get(Number(id)); if (!m) throw new Oops('That message is not here any more.', 404); return m; };
const engineOf = (id) => engines.get(accountOf(id).id);

// --- State ---------------------------------------------------------------------
app.get('/api/state', h(() => {
  const n = counts();
  return {
    accounts: q('SELECT * FROM accounts ORDER BY id').all().map((a) => ({
      photo: q('SELECT data FROM account_photos WHERE account_id = ?').get(a.id)?.data ?? null, // '' when the user wants none
      id: a.id, email: a.email, name: a.name, color: a.color, auth: a.auth, signature: a.signature, notify: !!a.notify,
      labels: JSON.parse(a.labels), state: engines.get(a.id)?.state, error: engines.get(a.id)?.error, retryAt: engines.get(a.id)?.retryAt ?? null, counts: n[a.id] || {}, syncedAt: a.synced_at,
    })),
    settings: prefs(), googleReady: oauth.oauthReady(),
  };
}));
app.patch('/api/settings', h((req) => {
  const next = prefs();
  for (const k of Object.keys(DEFAULTS)) if (typeof req.body[k] === typeof DEFAULTS[k]) next[k] = req.body[k];
  next.undoSeconds = Math.min(60, Math.max(0, next.undoSeconds));
  next.followDays = Math.min(60, Math.max(1, Math.round(next.followDays)));
  if (next.screen && !prefs().screen) startScreening(); // whoever wrote while it was off is known now
  setSetting('prefs', next);
}));

app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }).flushHeaders();
  let timer = null;
  const send = (ev, data = {}) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
  const on = {
    changed: () => { timer ||= setTimeout(() => { timer = null; send('changed'); }, 250); },
    mail: (d) => send('mail', d), sent: (d) => send('sent', d), problem: (d) => send('problem', d),
  };
  for (const [k, f] of Object.entries(on)) bus.on(k, f);
  const beat = setInterval(() => res.write(':\n\n'), 25_000);
  send('hello');
  req.on('close', () => { clearInterval(beat); clearTimeout(timer); for (const [k, f] of Object.entries(on)) bus.off(k, f); });
});

// --- Accounts --------------------------------------------------------------------
async function saveAccount(email, auth, secret) {
  const old = oauth.accountExists(email);
  if (old && old.auth !== 'demo') {
    q('UPDATE accounts SET auth = ?, secret = ? WHERE id = ?').run(auth, seal(secret), old.id);
    oauth.forgetToken(old.id);
    startEngine(accountOf(old.id));
    return old.id;
  }
  dropDemo();
  const used = new Set(q('SELECT color FROM accounts').all().map((r) => r.color));
  const color = COLORS.find((c) => !used.has(c)) || COLORS[q('SELECT count(*) n FROM accounts').get().n % COLORS.length];
  const { lastInsertRowid } = q('INSERT INTO accounts (email, color, auth, secret) VALUES (?, ?, ?, ?)').run(email, color, auth, seal(secret));
  startEngine(accountOf(lastInsertRowid));
  bus.emit('changed');
  return Number(lastInsertRowid);
}
function dropDemo() {
  for (const a of q("SELECT id FROM accounts WHERE auth = 'demo'").all()) { engines.get(a.id)?.stop(); engines.delete(a.id); }
  removeDemo();
}
app.post('/api/accounts', h(async (req) => {
  const email = String(req.body.email || '').trim().toLowerCase(), password = String(req.body.password || '').replace(/\s+/g, '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Oops('Enter the full email address.');
  if (!password) throw new Oops('Paste the 16-letter app password.');
  try { await testLogin({ user: email, pass: password }); } catch (e) { throw new Oops(explain(e)); }
  return { id: await saveAccount(email, 'password', { password }) };
}));
app.patch('/api/accounts/:id', h((req) => {
  const a = accountOf(req.params.id), b = req.body;
  q('UPDATE accounts SET name = ?, color = ?, signature = ?, notify = ? WHERE id = ?').run(
    typeof b.name === 'string' ? b.name.slice(0, 100) : a.name, /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : a.color,
    typeof b.signature === 'string' ? b.signature.slice(0, 5000) : a.signature, typeof b.notify === 'boolean' ? +b.notify : a.notify, a.id);
  bus.emit('changed');
}));
app.put('/api/accounts/:id/photo', h((req) => {
  const a = accountOf(req.params.id), data = String(req.body.data || '');
  if (data.length > 300_000 || !/^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/]+=*$/.test(data)) throw new Oops('That file is not a picture Mailroom can use.');
  q('INSERT INTO account_photos VALUES (?, ?) ON CONFLICT (account_id) DO UPDATE SET data = excluded.data').run(a.id, data);
  bus.emit('changed');
}));
// An empty picture means "none, thank you", so Google's is not brought back by itself.
app.delete('/api/accounts/:id/photo', h((req) => { q("INSERT INTO account_photos VALUES (?, '') ON CONFLICT (account_id) DO UPDATE SET data = ''").run(accountOf(req.params.id).id); bus.emit('changed'); }));
app.get('/api/accounts/:id/google-photo', async (req, res) => {
  const a = q("SELECT * FROM accounts WHERE id = ? AND auth <> 'demo'").get(Number(req.params.id)), p = a && await googlePhoto(q, a).catch(() => null);
  if (!p) return res.status(404).json({ error: 'No photo found. Mailroom looks for it in the security alerts Google has mailed to this account.' });
  res.set({ 'Content-Type': p.type, 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-origin' }).send(p.data);
});
app.delete('/api/accounts/:id', h((req) => {
  const a = accountOf(req.params.id);
  engines.get(a.id)?.stop(); engines.delete(a.id); oauth.forgetToken(a.id);
  q('DELETE FROM accounts WHERE id = ?').run(a.id);
  bus.emit('changed');
}));
app.post('/api/accounts/:id/older', h((req) => engineOf(req.params.id).older()));
app.post('/api/accounts/:id/labels', h(async (req) => {
  const name = String(req.body.name || '').trim().slice(0, 200);
  if (!name) throw new Oops('Give the label a name.');
  await engineOf(req.params.id).createLabel(name);
  bus.emit('changed');
}));
app.post('/api/refresh', h(() => { for (const e of engines.values()) e.retryNow?.(); }));
app.post('/api/accounts/:id/retry', h((req) => { engineOf(req.params.id).retryNow?.(); }));
// The browser noticed that the internet is back.
app.post('/api/online', h(() => reconnect()));
app.post('/api/demo', h(() => {
  if (q("SELECT 1 FROM accounts WHERE auth <> 'demo'").get()) throw new Oops('Sample mail is only for trying Mailroom before you add an account.');
  dropDemo(); addDemo();
  for (const a of q('SELECT * FROM accounts').all()) startEngine(a);
  bus.emit('changed');
}));
app.delete('/api/demo', h(() => { dropDemo(); bus.emit('changed'); }));

// --- Google sign-in ----------------------------------------------------------------
app.post('/api/oauth', h((req) => {
  const { id = '', secret = '' } = req.body;
  if (!/\.apps\.googleusercontent\.com$/.test(id.trim())) throw new Oops('The client ID should end in .apps.googleusercontent.com.');
  if (!secret.trim()) throw new Oops('Paste the client secret too.');
  oauth.saveOauthClient(id, secret);
}));
const REDIRECT = `http://localhost:${PORT}/oauth/callback`;
app.post('/api/oauth/start', h((req) => ({ url: oauth.startUrl(REDIRECT, typeof req.body.email === 'string' ? req.body.email : '') })));
app.get('/oauth/callback', async (req, res) => {
  try {
    if (req.query.error) throw new Error(req.query.error === 'access_denied' ? 'Sign-in was cancelled.' : `Google said: ${req.query.error}`);
    const r = await oauth.finish(String(req.query.state || ''), String(req.query.code || ''));
    await testLogin({ user: r.email, accessToken: r.access }).catch((e) => { throw new Error(explain(e)); });
    await saveAccount(r.email, 'oauth', { refresh: r.refresh });
    res.redirect('/?added=' + encodeURIComponent(r.email));
  } catch (e) { res.redirect('/?problem=' + encodeURIComponent(e.message)); }
});

// --- Reading -----------------------------------------------------------------------
app.get('/api/threads', h((req) => {
  const { account, folder, filter, label, q: query, limit } = req.query;
  return listThreads({ account: Number(account) || null, folder, filter, label, query: query?.trim(), limit: Number(limit) || 60 });
}));
app.post('/api/search', h(async (req) => {
  // Asks Gmail itself, which also covers mail older than the copy kept here.
  const query = String(req.body.q || '').trim();
  if (!query) throw new Oops('Type something to search for.');
  const list = req.body.account ? [engineOf(req.body.account)] : [...engines.values()];
  const results = await Promise.allSettled(list.map((e) => e.search(query)));
  const ids = results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  const failed = list.filter((_, i) => results[i].status === 'rejected').map((e) => accountOf(e.id).email);
  if (failed.length === list.length) throw new Oops(explain(results[0].reason));
  return { ...listThreads({ ids, limit: 300 }), failed };
}));
app.get('/api/thread/:account/:thread', h(async (req) => {
  const a = accountOf(req.params.account), box = ['spam', 'trash'].includes(req.query.box) ? req.query.box : 'all';
  const get = () => q('SELECT * FROM messages WHERE account_id = ? AND thrid = ? AND box = ? AND draft = 0 ORDER BY date').all(a.id, req.params.thread, box);
  let problem = null;
  await Promise.all(get().filter((m) => m.body_state !== 1).map((m) => engines.get(a.id).body(m.id).catch((e) => { problem = explain(e); })));
  return { messages: get().map(publicMessage), problem, held: box === 'all' && isHeld(a.id, req.params.thread), wait: box === 'all' ? waitOf(a.id, req.params.thread) : null };
}));
app.get('/api/messages/:id/files/:i', h(async (req, res) => {
  const m = messageOf(req.params.id), f = await engines.get(m.account_id).attachment(m.id, Number(req.params.i));
  if (!f) throw new Oops('That file is not in the message.', 404);
  const picture = /^image\/(png|jpe?g|gif|webp)$/.test(f.contentType);
  res.set({
    'Content-Type': picture ? f.contentType : 'application/octet-stream', 'Content-Security-Policy': "default-src 'none'; sandbox",
    'Content-Disposition': `${picture && req.query.show ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent((f.filename || 'file').replace(/[\r\n/\\]/g, '_')).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16))}`,
  });
  res.send(f.content);
}));
app.post('/api/images', h((req) => { if (req.body.address) q('INSERT OR IGNORE INTO image_senders VALUES (?)').run(String(req.body.address)); }));
const ownPhotos = () => new Map(q("SELECT lower(email) email, data FROM accounts JOIN account_photos ON account_id = id WHERE data <> ''").all().map((r) => [r.email, r.data]));
app.get('/api/people', h(() => [...new Set([...ownPhotos().keys(), ...peoplePhotos(q).keys()])]));
app.get('/api/people/photo', async (req, res) => {
  const who = String(req.query.address || '').toLowerCase(), own = ownPhotos().get(who), link = peoplePhotos(q).get(who);
  const p = own ? { type: own.slice(5, own.indexOf(';')), data: Buffer.from(own.slice(own.indexOf(',') + 1), 'base64') } : link && await download(link).catch(() => null);
  if (!p) return res.status(404).end();
  res.set({ 'Content-Type': p.type, 'Cache-Control': `private, max-age=${own ? 60 : 86400}`, 'Cross-Origin-Resource-Policy': 'same-origin' }).send(p.data);
});
app.get('/api/contacts', h((req) => contacts(String(req.query.q || '').trim())));

// --- Actions -----------------------------------------------------------------------
const pick = (where) => (a, t, box) => q(`SELECT id FROM messages WHERE account_id = ? AND thrid = ? AND draft = 0 AND ${where}`).all(...(where.includes('?') ? [a, t, box] : [a, t])).map((r) => r.id);
const inHere = pick('box = ?'), inInbox = pick("box = 'all' AND inbox = 1"), unread = pick('box = ? AND seen = 0'), starred = pick('box = ? AND starred = 1');
const received = pick("box = 'all' AND sent = 0");

/** Returns the changes to make: [kind, value, ids, undo value] */
function plan(action, value, a, t, box) {
  switch (action) {
    case 'read': return [['seen', true, unread(a, t, box), false]];
    case 'unread': { const ids = inHere(a, t, box).slice(-1); return [['seen', false, ids, true]]; }
    case 'star': return [['star', true, inHere(a, t, box).slice(-1), false]];
    case 'unstar': return [['star', false, starred(a, t, box), true]];
    case 'archive': return [['inbox', false, inInbox(a, t), true]];
    case 'inbox': return [['inbox', true, received(a, t).slice(-1), false]];
    case 'trash': case 'spam': {
      if (box === action) return [];
      const ids = inHere(a, t, box), was = box === 'all' ? inInbox(a, t) : [];
      // On undo the last entry runs first, so the move back comes before the inbox mark.
      return [['inbox', undefined, was, true], ['move', action, ids, box]];
    }
    case 'restore': {
      const ids = inHere(a, t, box), mine = ids.filter((id) => q('SELECT sent FROM messages WHERE id = ?').get(id).sent);
      return box === 'all' ? [] : [['move', 'all', ids, box], ['inbox', true, ids.filter((id) => !mine.includes(id)), undefined]];
    }
    case 'delete': return ['trash', 'spam'].includes(box) ? [['delete', null, inHere(a, t, box), undefined]] : [];
    case 'label': case 'unlabel': { const on = action === 'label'; return [['label', { name: String(value), on }, inHere(a, t, 'all'), { name: String(value), on: !on }]]; }
    default: throw new Oops('Unknown action');
  }
}
function carryOut(changes, account, undo) {
  for (const [kind, val, ids, back] of changes) {
    if (!ids.length) continue;
    if (val !== undefined) engines.get(account).change(kind, val, ids);
    if (back !== undefined) undo.push({ account, kind, value: back, ids });
  }
}
app.post('/api/actions', h((req) => {
  const { action, value, threads } = req.body, undo = [];
  for (const t of threads || []) {
    const a = accountOf(t.account), box = ['spam', 'trash'].includes(t.box) ? t.box : 'all';
    if (action === 'snooze' || action === 'unsnooze') {
      const old = q('SELECT until FROM snoozes WHERE account_id = ? AND thrid = ?').get(a.id, t.thread)?.until;
      setSnooze(a.id, t.thread, action === 'snooze' ? Number(value) : null);
      undo.push({ snooze: { account: a.id, thread: t.thread, until: old || null } });
      continue;
    }
    const mark = { done: ['today', 1], stopwait: ['wait', 0], waitmore: ['wait', Number(value) || 0] }[action];
    if (mark) { undo.push({ mark: { account: a.id, thread: t.thread, kind: mark[0], old: setMark(a.id, String(t.thread), ...mark) } }); continue; }
    carryOut(plan(action, value, a.id, t.thread, box), a.id, undo);
  }
  bus.emit('changed');
  return { undo: undo.reverse() };
}));
function setSnooze(account, thread, until) {
  if (until > Date.now()) q('INSERT INTO snoozes VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET until = excluded.until').run(account, thread, until);
  else q('DELETE FROM snoozes WHERE account_id = ? AND thrid = ?').run(account, thread);
}
app.post('/api/undo', h((req) => {
  for (const u of req.body.undo || []) {
    if (u.snooze) { setSnooze(accountOf(u.snooze.account).id, String(u.snooze.thread), u.snooze.until); continue; }
    if (u.sender) { setSender(String(u.sender.address), ['allow', 'block'].includes(u.sender.state) ? u.sender.state : null); continue; }
    if (u.handed) { setHanded(accountOf(u.handed.account).id, String(u.handed.item), !!u.handed.on); continue; }
    if (u.mark) {
      const { account, thread, kind, old } = u.mark;
      if (['today', 'wait'].includes(kind)) putMark(accountOf(account).id, String(thread), kind, old && { msg: Number(old.msg), until: Number(old.until) });
      continue;
    }
    if (!['seen', 'star', 'inbox', 'move', 'label'].includes(u.kind)) throw new Oops('That can’t be undone.');
    const ids = u.ids.filter((id) => q('SELECT 1 FROM messages WHERE id = ? AND account_id = ?').get(Number(id), Number(u.account)));
    engineOf(u.account).change(u.kind, u.value, ids);
  }
  bus.emit('changed');
}));
app.post('/api/classroom/handed', h((req) => {
  const a = accountOf(req.body.account), item = String(req.body.item || ''), on = !!req.body.on;
  if (!item) throw new Oops('That work is not here any more.', 404);
  setHanded(a.id, item, on);
  bus.emit('changed');
  return { undo: [{ handed: { account: a.id, item, on: !on } }] };
}));
// Letting a new sender in, or turning them away. What a blocked sender wrote goes to the bin, now and later.
app.get('/api/senders', h(() => ({ blocked: q("SELECT addr FROM senders WHERE state = 'block' ORDER BY addr").all().map((r) => r.addr) })));
app.post('/api/senders', h((req) => {
  const { addresses, state } = req.body, undo = [];
  if (!Array.isArray(addresses) || !['allow', 'block', null].includes(state)) throw new Oops('Choose Allow or Block.');
  for (const address of new Set(addresses.map((a) => String(a).toLowerCase()).filter(Boolean))) {
    const threads = state === 'block' ? heldFrom(address) : [];
    undo.push({ sender: { address, state: setSender(address, state) } });
    for (const t of threads) carryOut(plan('trash', undefined, t.account, t.thread, 'all'), t.account, undo);
  }
  bus.emit('changed');
  return { undo: undo.reverse() };
}));
app.post('/api/messages/:id/unsubscribe', h(async (req) => {
  const m = messageOf(req.params.id), u = m.unsub && JSON.parse(m.unsub);
  if (!u) throw new Oops('This sender did not include an unsubscribe option.');
  if (accountOf(m.account_id).auth !== 'demo') {
    if (u.oneClick) { try { await oneClick(u.http); } catch (e) { throw new Oops(e.message); } }
    else if (u.mailto) {
      const mail = new URL(u.mailto), to = decodeURIComponent(mail.pathname).split(',')[0].trim();
      const p = { to: [{ address: to }], subject: (mail.searchParams.get('subject') || 'unsubscribe').slice(0, 300), html: 'unsubscribe' };
      checkPayload(p);
      q('INSERT INTO outbox (account_id, payload, send_at) VALUES (?, ?, ?)').run(m.account_id, JSON.stringify(p), Date.now());
    } else return { open: u.http };
  }
  q('UPDATE messages SET unsub_done = 1 WHERE account_id = ? AND from_addr = ?').run(m.account_id, m.from_addr);
  bus.emit('changed');
}));

// --- Writing ------------------------------------------------------------------------
app.post('/api/send', h((req) => {
  const { payload, account, draft, at } = req.body;
  const a = accountOf(account);
  try { checkPayload(payload); } catch (e) { throw new Oops(e.message); }
  if (payload.forwardOf && messageOf(payload.forwardOf).account_id !== a.id) delete payload.forwardOf;
  const scheduled = Number(at) > Date.now();
  const sendAt = scheduled ? Number(at) : Date.now() + prefs().undoSeconds * 1000;
  return tx(() => {
    const r = q('INSERT INTO outbox (account_id, payload, send_at, scheduled) VALUES (?, ?, ?, ?)').run(a.id, JSON.stringify(payload), sendAt, +scheduled);
    if (draft) q('DELETE FROM drafts WHERE id = ?').run(Number(draft));
    bus.emit('changed');
    return { id: Number(r.lastInsertRowid), sendAt };
  });
}));
const outRow = (r) => ({ id: r.id, account: r.account_id, payload: JSON.parse(r.payload), sendAt: r.send_at, scheduled: !!r.scheduled, state: r.state, error: r.error });
app.get('/api/outbox', h(() => q("SELECT * FROM outbox WHERE scheduled = 1 OR state = 'failed' ORDER BY send_at").all().map(outRow)));
app.post('/api/outbox/:id/cancel', h((req) => {
  // Takes the mail back and hands it over as a draft again.
  const r = q("DELETE FROM outbox WHERE id = ? AND state <> 'sending' RETURNING *").get(Number(req.params.id));
  if (!r) throw new Oops('Too late, it has already been sent.', 409);
  const d = q('INSERT INTO drafts (account_id, payload, updated_at) VALUES (?, ?, ?)').run(r.account_id, r.payload, Date.now());
  bus.emit('changed');
  return { draft: Number(d.lastInsertRowid), account: r.account_id, payload: JSON.parse(r.payload) };
}));
app.post('/api/outbox/:id/retry', h((req) => { q("UPDATE outbox SET state = 'waiting', send_at = ?, error = NULL WHERE id = ? AND state <> 'sending'").run(Date.now(), Number(req.params.id)); }));
app.get('/api/drafts', h(() => [
  ...q('SELECT * FROM drafts').all().map((d) => ({ id: d.id, account: d.account_id, payload: JSON.parse(d.payload), date: d.updated_at })),
  ...q("SELECT * FROM messages WHERE draft = 1 AND box = 'all'").all().map((m) => ({
    gmail: m.id, account: m.account_id, date: m.date, snippet: m.snippet,
    payload: { to: JSON.parse(m.to_json), cc: JSON.parse(m.cc_json), subject: m.subject },
  })),
].sort((a, b) => b.date - a.date)));
app.get('/api/drafts/gmail/:id', h(async (req) => {
  let m = messageOf(req.params.id);
  if (m.body_state !== 1) { await engines.get(m.account_id).body(m.id); m = messageOf(m.id); }
  return publicMessage(m);
}));
app.post('/api/drafts', h((req) => {
  const { id, account, payload } = req.body, a = accountOf(account), json = JSON.stringify(payload);
  if (id && q('UPDATE drafts SET account_id = ?, payload = ?, updated_at = ? WHERE id = ?').run(a.id, json, Date.now(), Number(id)).changes) return { id };
  if (id) return { id: null }; // sent or thrown away meanwhile
  const r = q('INSERT INTO drafts (account_id, payload, updated_at) VALUES (?, ?, ?)').run(a.id, json, Date.now());
  bus.emit('changed');
  return { id: Number(r.lastInsertRowid) };
}));
app.delete('/api/drafts/:id', h((req) => { q('DELETE FROM drafts WHERE id = ?').run(Number(req.params.id)); bus.emit('changed'); }));
app.delete('/api/drafts/gmail/:id', h((req) => { const m = messageOf(req.params.id); if (m.draft) engines.get(m.account_id).change('move', 'trash', [m.id]); bus.emit('changed'); }));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use(express.static(DIST));
app.get('/', (req, res) => res.status(500).send('The page has not been built yet. Run: npm run build'));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (!(err instanceof Oops)) console.error(err.message);
  const status = err.status || 500;
  res.status(status).json({ error: err.type === 'entity.too.large' ? 'The attachments are too big. Gmail allows 25 MB per mail.' : err instanceof Oops ? err.message : explain(err) });
});

// --- Go --------------------------------------------------------------------------
for (const a of q('SELECT * FROM accounts').all()) startEngine(a);
const ticker = startOutbox(engines);
const snoozer = setInterval(() => {
  // A snoozed conversation comes back unread, so it is noticed.
  for (const s of q('SELECT * FROM snoozes WHERE until <= ?').all(Date.now())) {
    q('DELETE FROM snoozes WHERE account_id = ? AND thrid = ?').run(s.account_id, s.thrid);
    const ids = received(s.account_id, s.thrid).slice(-1);
    engines.get(s.account_id)?.change('inbox', true, ids);
    engines.get(s.account_id)?.change('seen', false, ids);
    bus.emit('changed');
  }
}, 10_000);

function reconnect() { for (const e of engines.values()) e.wake?.(); }
onWake(reconnect);
const server = app.listen(PORT, '127.0.0.1', (err) => {
  if (err) { console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Mailroom may already be running: http://localhost:${PORT}` : err.message); process.exit(1); }
  console.log(`Mailroom is running at http://localhost:${PORT}\nMail is stored in ${DATA_DIR}`);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => {
  clearInterval(ticker); clearInterval(snoozer);
  for (const e of engines.values()) e.stop();
  server.close(); db.close(); process.exit(0);
});
