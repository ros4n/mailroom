import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The app was first called Hulak. A data folder from then is used as it is, so nobody has to sign in again.
const share = (name) => path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), name);
export const DATA_DIR = process.env.MAILROOM_DATA || (!fs.existsSync(share('mailroom')) && fs.existsSync(share('hulak')) ? share('hulak') : share('mailroom'));
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(DATA_DIR, 0o700);

// --- Secrets -----------------------------------------------------------------
// Passwords and tokens are encrypted with a key kept in a separate 0600 file, so
// a copy of the database alone does not give anyone access to the mail accounts.
const keyFile = path.join(DATA_DIR, 'secret.key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(32), { mode: 0o600 });
const KEY = fs.readFileSync(keyFile);

export function seal(value) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function unseal(text) {
  const b = Buffer.from(text, 'base64');
  const d = createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

// --- Schema ------------------------------------------------------------------
const dbFile = ['mailroom.db', 'hulak.db'].map((f) => path.join(DATA_DIR, f)).find((f) => fs.existsSync(f)) || path.join(DATA_DIR, 'mailroom.db');
export const db = new DatabaseSync(dbFile);
fs.chmodSync(dbFile, 0o600);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 4000;

CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL,
  auth TEXT NOT NULL,               -- 'password' | 'oauth' | 'demo'
  secret TEXT,
  signature TEXT NOT NULL DEFAULT '',
  notify INTEGER NOT NULL DEFAULT 1,
  boxes TEXT NOT NULL DEFAULT '{}', -- real Gmail folder paths + uidvalidity
  labels TEXT NOT NULL DEFAULT '[]',
  synced_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS account_photos (
  account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  data TEXT NOT NULL                -- a small picture as a data: address
);

-- "box" is where the app shows the message; "remote_box" + "uid" is where Gmail
-- has it right now. They differ while a queued change has not reached Gmail yet.
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  gmid TEXT NOT NULL,
  thrid TEXT NOT NULL,
  box TEXT NOT NULL,                -- 'all' | 'spam' | 'trash'
  remote_box TEXT NOT NULL,
  uid INTEGER,
  date INTEGER NOT NULL,
  from_name TEXT NOT NULL DEFAULT '',
  from_addr TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
  reply_to TEXT NOT NULL DEFAULT '[]',
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  refs TEXT NOT NULL DEFAULT '',
  seen INTEGER NOT NULL DEFAULT 0,
  starred INTEGER NOT NULL DEFAULT 0,
  inbox INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  draft INTEGER NOT NULL DEFAULT 0,
  important INTEGER NOT NULL DEFAULT 0,
  labels TEXT NOT NULL DEFAULT '[]',
  size INTEGER NOT NULL DEFAULT 0,
  attachments TEXT NOT NULL DEFAULT '[]',
  unsub TEXT,
  unsub_done INTEGER NOT NULL DEFAULT 0,
  snippet TEXT NOT NULL DEFAULT '',
  otp TEXT,
  body_state INTEGER NOT NULL DEFAULT 0, -- 0 not fetched, 1 fetched, 2 too big to prefetch
  text TEXT,
  html TEXT,
  UNIQUE (account_id, gmid)
);
CREATE INDEX IF NOT EXISTS m_thread ON messages(account_id, thrid, date);
CREATE INDEX IF NOT EXISTS m_uid ON messages(account_id, remote_box, uid);
CREATE INDEX IF NOT EXISTS m_inbox ON messages(inbox, box, date);
CREATE INDEX IF NOT EXISTS m_date ON messages(box, date);
CREATE INDEX IF NOT EXISTS m_from ON messages(from_addr, date);
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(
  subject, sender, recipients, body,
  content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 1');
CREATE TRIGGER IF NOT EXISTS m_del AFTER DELETE ON messages BEGIN
  DELETE FROM fts WHERE rowid = old.id;
END;

CREATE TABLE IF NOT EXISTS snoozes (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  thrid TEXT NOT NULL,
  until INTEGER NOT NULL,
  PRIMARY KEY (account_id, thrid)
);
-- Changes waiting to be made in Gmail. Kept on disk so they survive a restart.
CREATE TABLE IF NOT EXISTS ops (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  value TEXT,
  ids TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  payload TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  payload TEXT NOT NULL,
  send_at INTEGER NOT NULL,
  scheduled INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'waiting', -- waiting | sending | failed
  error TEXT
);
CREATE TABLE IF NOT EXISTS image_senders (addr TEXT PRIMARY KEY COLLATE NOCASE);
-- People the user let in, or turned away, the first time they wrote.
CREATE TABLE IF NOT EXISTS senders (addr TEXT PRIMARY KEY COLLATE NOCASE, state TEXT NOT NULL, at INTEGER NOT NULL);
-- What the user decided about a conversation: kind 'today' is done with, kind 'wait' is when to remind (0 for never).
CREATE TABLE IF NOT EXISTS marks (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  thrid TEXT NOT NULL,
  kind TEXT NOT NULL,
  msg INTEGER NOT NULL,             -- the newest mail at the time; a newer one cancels the decision
  until INTEGER NOT NULL,
  PRIMARY KEY (account_id, thrid, kind)
);
-- Classroom work the user ticked as handed in.
CREATE TABLE IF NOT EXISTS handed (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  item TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (account_id, item)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

const cache = new Map();
export function q(sql) {
  let s = cache.get(sql);
  if (!s) {
    cache.set(sql, (s = db.prepare(sql)));
    // The search index leaves huge internal row numbers behind, which run() would
    // refuse to return as plain numbers. Writes therefore report BigInts.
    if (!/^\s*(SELECT|WITH)|RETURNING/i.test(sql)) s.setReadBigInts(true);
  }
  return s;
}
export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const getSetting = (k, d = null) => {
  const r = q('SELECT value FROM settings WHERE key = ?').get(k);
  return r ? JSON.parse(r.value) : d;
};
export const setSetting = (k, v) =>
  q('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));

export const DEFAULTS = { theme: 'auto', undoSeconds: 10, blockImages: true, notifications: false, density: 'comfortable', screen: true, followDays: 4 };
export const prefs = () => ({ ...DEFAULTS, ...getSetting('prefs', {}) });

// --- Messages ----------------------------------------------------------------
const people = (json) => JSON.parse(json).map((p) => `${p.name || ''} ${p.address || ''}`).join(' ');

export function reindex(id) {
  const m = q('SELECT id, subject, from_name, from_addr, to_json, cc_json, text FROM messages WHERE id = ?').get(id);
  if (!m) return;
  q('DELETE FROM fts WHERE rowid = ?').run(id);
  q('INSERT INTO fts(rowid, subject, sender, recipients, body) VALUES (?, ?, ?, ?, ?)')
    .run(id, m.subject, `${m.from_name} ${m.from_addr}`, `${people(m.to_json)} ${people(m.cc_json)}`, (m.text || '').slice(0, 60000));
}

const COLS = ['account_id', 'gmid', 'thrid', 'box', 'remote_box', 'uid', 'date', 'from_name', 'from_addr', 'reply_to',
  'to_json', 'cc_json', 'subject', 'message_id', 'refs', 'seen', 'starred', 'inbox', 'sent', 'draft', 'important',
  'labels', 'size', 'attachments', 'unsub'];
const MUTABLE = ['box', 'remote_box', 'uid', 'seen', 'starred', 'inbox', 'sent', 'draft', 'important', 'labels'];

/** Insert or refresh one message. Returns { id, isNew }. */
export function upsertMessage(m) {
  const old = q('SELECT id FROM messages WHERE account_id = ? AND gmid = ?').get(m.account_id, m.gmid);
  if (old) {
    q(`UPDATE messages SET ${MUTABLE.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...MUTABLE.map((c) => m[c]), old.id);
    return { id: old.id, isNew: false };
  }
  const r = q(`INSERT INTO messages (${COLS.join(', ')}) VALUES (${COLS.map(() => '?').join(', ')})`).run(...COLS.map((c) => m[c] ?? null));
  const id = Number(r.lastInsertRowid);
  reindex(id);
  return { id, isNew: true };
}

export function saveBody(id, { text, html, snippet, attachments, otp }) {
  q('UPDATE messages SET text = ?, html = ?, snippet = ?, attachments = ?, otp = ?, body_state = 1 WHERE id = ?')
    .run(text || '', html || '', snippet || '', JSON.stringify(attachments || []), otp || null, id);
  reindex(id);
}
