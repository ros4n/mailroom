import { EventEmitter } from 'node:events';
import { ImapFlow } from 'imapflow';
import { q, tx, unseal, upsertMessage, saveBody } from './db.js';
import { parseSource, listAttachments, readHeaders, readUnsubscribe } from './parse.js';
import { accessTokenFor } from './oauth.js';
import { isHeld } from './focus.js';

export const bus = new EventEmitter();
bus.setMaxListeners(100);

export const IMAP = {
  host: process.env.MAILROOM_IMAP_HOST || 'imap.gmail.com',
  port: Number(process.env.MAILROOM_IMAP_PORT || 993),
  secure: process.env.MAILROOM_IMAP_SECURE !== '0',
  // A connection that says nothing for this long is asked for a sign of life, and dropped without
  // one. Otherwise a dead connection holds up new mail for minutes.
  socketTimeout: Number(process.env.MAILROOM_IMAP_TIMEOUT || 45_000),
  connectionTimeout: 20_000,
};
const FIRST_SYNC = { all: 1000, spam: 100, trash: 100 };
const CHUNK = 200;
const PREFETCH_COUNT = 600;
const PREFETCH_MAX_SIZE = 1_500_000;
const POLL_MS = 3 * 60_000;
const META = {
  uid: true, flags: true, labels: true, threadId: true, envelope: true, internalDate: true, size: true,
  bodyStructure: true, headers: ['list-unsubscribe', 'list-unsubscribe-post', 'references', 'reply-to'],
};

export async function credentials(account) {
  if (account.auth === 'oauth') return { user: account.email, accessToken: await accessTokenFor(account) };
  return { user: account.email, pass: unseal(account.secret).password };
}
const newClient = (auth) => new ImapFlow({
  ...IMAP, auth, logger: false, maxIdleTime: 9 * 60_000, clientInfo: { name: 'Mailroom' },
  // Only the local test server runs without TLS.
  ...(IMAP.secure ? {} : { doSTARTTLS: false }),
});

/** Turns library errors into something a person can act on. */
export function explain(err) {
  const raw = `${err?.responseText || ''} ${err?.message || ''}`;
  if (err?.needsLogin) return err.message;
  if (err?.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials|EAUTH|Username and Password not accepted/i.test(raw)) {
    if (/Application-specific password required/i.test(raw)) return 'Google wants an app password here, not your normal password.';
    return 'Google did not accept this sign-in. Check the address and the app password, or create a new one.';
  }
  if (/ENOTFOUND|EAI_AGAIN|ENETUNREACH|ETIMEDOUT|ECONNRE|EHOSTUNREACH|timeout|Connection not available|Unexpected close|fetch failed/i.test(`${raw} ${err?.code || ''}`)) {
    return 'Can’t reach Gmail. Check your internet connection.';
  }
  return (err?.responseText || err?.message || 'Something went wrong').slice(0, 200);
}

/** Checks a login before an account is saved. */
export async function testLogin(auth) {
  const c = newClient(auth);
  c.on('error', () => {});
  await c.connect();
  try {
    if (!c.capabilities.has('X-GM-EXT-1')) throw new Error('This address is not a Gmail or Google Workspace mailbox.');
    findBoxes(await c.list());
  } finally { c.logout().catch(() => {}); }
}

function findBoxes(list) {
  const by = (use) => list.find((b) => b.specialUse === use)?.path;
  const boxes = { all: by('\\All'), spam: by('\\Junk'), trash: by('\\Trash') };
  if (!boxes.all || !boxes.trash) {
    throw new Error('Mailroom can’t see your “All Mail” or “Bin” folder. In Gmail on the web open Settings, then Labels, and tick “Show in IMAP” for both.');
  }
  return boxes;
}

const compress = (uids) => {
  const s = [...uids].sort((a, b) => a - b), out = [];
  for (let i = 0; i < s.length;) {
    let j = i;
    while (s[j + 1] === s[j] + 1) j++;
    out.push(i === j ? `${s[i]}` : `${s[i]}:${s[j]}`);
    i = j + 1;
  }
  return out.join(',');
};
const chunks = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const addr = (l) => JSON.stringify((l || []).filter((a) => a.address).map((a) => ({ name: a.name || '', address: a.address })));
const isNetwork = (e) => !!(e?.code && /^(E[A-Z]+|NoConnection|ConnectionClosed)$/.test(e.code) && !e.responseStatus) || /Connection|timeout|fetch failed/i.test(e?.message || '');

/** Applies a change to the local copy. The same shapes are queued for Gmail. */
export function applyLocal(kind, value, ids) {
  const run = (sql, ...a) => { for (const id of ids) q(sql).run(...a, id); };
  if (kind === 'seen') run('UPDATE messages SET seen = ? WHERE id = ?', value ? 1 : 0);
  else if (kind === 'star') run('UPDATE messages SET starred = ? WHERE id = ?', value ? 1 : 0);
  else if (kind === 'inbox') run('UPDATE messages SET inbox = ? WHERE id = ?', value ? 1 : 0);
  else if (kind === 'move') run("UPDATE messages SET box = ?, inbox = 0 WHERE id = ?", value);
  else if (kind === 'delete') run('DELETE FROM messages WHERE id = ?');
  else if (kind === 'label') {
    for (const id of ids) {
      const m = q('SELECT labels FROM messages WHERE id = ?').get(id);
      if (!m) continue;
      const set = new Set(JSON.parse(m.labels));
      value.on ? set.add(value.name) : set.delete(value.name);
      q('UPDATE messages SET labels = ? WHERE id = ?').run(JSON.stringify([...set]), id);
    }
  } else throw new Error(`Unknown change: ${kind}`);
}

export class GmailEngine {
  constructor(id) {
    this.id = id;
    this.state = 'connecting';
    this.error = null;
    this.stopped = false;
    this.pending = new Map(); // message id -> queued changes
    this.touched = new Map(); // message id -> when Gmail last confirmed a change
    this.queue = [];
    this.fails = 0;
    this.retryAt = null; // when the next try is due, while Gmail can't be reached
    for (const o of q('SELECT ids FROM ops WHERE account_id = ?').all(id)) this.#hold(JSON.parse(o.ids), 1);
  }
  get account() { return q('SELECT * FROM accounts WHERE id = ?').get(this.id); }

  start() {
    this.stopped = false;
    this.sync(true);
    this.poll = setInterval(() => this.sync(true), POLL_MS);
  }
  stop() {
    this.stopped = true;
    clearInterval(this.poll); clearTimeout(this.retry); clearTimeout(this.nudge); clearTimeout(this.opsRetry);
    for (const c of [this.syncClient, this.workClient]) c?.close();
    this.syncClient = this.workClient = null;
    for (const j of this.queue.splice(0)) j.reject(new Error('Account closed'));
  }
  /** The user does not want to wait for the next try. */
  retryNow() { this.fails = 0; return this.sync(true); }
  /** After the computer slept, the old connections can look open while nothing comes through them. */
  wake() {
    if (this.stopped) return;
    this.fails = 0;
    for (const role of ['syncClient', 'workClient']) { const c = this[role]; this[role] = null; c?.close(); }
    this.sync(true);
  }
  setState(state, error = null) {
    if (this.stopped || (this.state === state && this.error === error)) return;
    this.state = state; this.error = error;
    bus.emit('changed');
  }

  // --- Connections: one listens for new mail, one does the work the user asked for.
  async #connect(role) {
    if (this[role]?.usable) return this[role];
    const c = newClient(await credentials(this.account));
    c.on('error', () => {});
    c.on('close', () => {
      if (this[role] !== c) return; // closed on purpose, or never got ready
      this[role] = null;
      if (role === 'syncClient' && !this.stopped && this.state === 'ready') this.#later();
    });
    await c.connect();
    if (this.stopped) { c.close(); throw new Error('Account closed'); }
    if (role === 'syncClient') for (const ev of ['exists', 'expunge', 'flags']) c.on(ev, () => this.#nudge());
    return (this[role] = c);
  }
  #later() {
    if (this.stopped) return;
    clearTimeout(this.retry);
    const wait = Math.min(2500 * 2 ** this.fails, 120_000); // 5 s after the first failure, then 10, 20...
    this.retryAt = Date.now() + wait;
    this.retry = setTimeout(() => this.sync(true), wait);
    bus.emit('changed');
  }
  #nudge() {
    if (this.syncing) { this.again = true; return; } // looked at right after this sync
    clearTimeout(this.nudge);
    this.nudge = setTimeout(() => this.sync(false), 700);
  }

  // --- Sync ---------------------------------------------------------------
  async sync(full = true) {
    if (this.stopped) return;
    if (this.syncing) { this.again = true; return this.syncing; }
    this.syncing = this.#sync(full).finally(() => {
      this.syncing = null;
      if (this.again) { this.again = false; this.#nudge(); }
    });
    return this.syncing;
  }
  async #sync(full) {
    clearTimeout(this.retry);
    if (this.retryAt) { this.retryAt = null; bus.emit('changed'); }
    const first = !this.account?.synced_at;
    if (first) this.setState('syncing');
    try {
      const c = await this.#connect('syncClient');
      const list = await c.list();
      const paths = findBoxes(list);
      const stored = JSON.parse(this.account.boxes);
      const boxes = Object.fromEntries(Object.entries(paths).filter(([, p]) => p)
        .map(([k, p]) => [k, { path: p, validity: stored[k]?.path === p ? stored[k].validity : null }]));
      const labels = list.filter((b) => !b.specialUse && b.path !== 'INBOX' && !b.flags?.has('\\Noselect') && !/^\[(Gmail|Google Mail)\]/.test(b.path)).map((b) => b.path);
      q('UPDATE accounts SET boxes = ?, labels = ? WHERE id = ?').run(JSON.stringify(boxes), JSON.stringify(labels), this.id);

      const fresh = [], gone = [];
      const one = async (box) => { if (boxes[box]) await this.#syncBox(c, box, boxes, { fresh, gone }); };
      await one('all');
      if (full || gone.length) { await one('spam'); await one('trash'); }
      // A message missing from one folder may just have moved, so only delete
      // what no other folder claimed.
      tx(() => { for (const g of gone) q('DELETE FROM messages WHERE account_id = ? AND remote_box = ? AND uid = ?').run(this.id, g.box, g.uid); });
      q('UPDATE accounts SET synced_at = ? WHERE id = ?').run(Date.now(), this.id);
      // Mail that came while other folders were open caused no signal, so look once more.
      const next = Number((await c.mailboxOpen(boxes.all.path)).uidNext) || 0;
      const newest = q("SELECT max(uid) m FROM messages WHERE account_id = ? AND remote_box = 'all'").get(this.id).m || 0;
      if (next > (this.nextSeen || 0) && next > newest + 1) this.again = true;
      this.nextSeen = next;
      this.fails = 0;
      this.setState('ready');
      if (!first) { this.#turnAway(fresh); await this.#announce(fresh); }
      bus.emit('changed');
      this.runOps();
      this.prefetch();
      // Listen for new mail right away; any later command ends the wait by itself.
      if (c.usable && !this.again) c.idle().catch(() => {});
    } catch (err) {
      if (this.stopped) return;
      this.syncClient?.close(); this.syncClient = null;
      this.fails++;
      const auth = err.authenticationFailed || err.needsLogin;
      this.setState(auth ? 'login' : 'offline', explain(err));
      if (!auth) this.#later();
    }
  }
  #busy(id, since) { return this.pending.get(id) > 0 || (this.touched.get(id) || 0) >= since; }

  async #syncBox(c, box, boxes, { fresh, gone }) {
    const since = Date.now();
    const lock = await c.getMailboxLock(boxes[box].path);
    try {
      const validity = String(c.mailbox.uidValidity);
      if (boxes[box].validity && boxes[box].validity !== validity) {
        q('UPDATE messages SET uid = NULL WHERE account_id = ? AND remote_box = ?').run(this.id, box);
      }
      boxes[box].validity = validity;
      q('UPDATE accounts SET boxes = ? WHERE id = ?').run(JSON.stringify(boxes), this.id);

      const known = q('SELECT id, uid, seen, starred, labels, inbox FROM messages WHERE account_id = ? AND remote_box = ? AND uid IS NOT NULL').all(this.id, box);
      if (!known.length) {
        const total = c.mailbox.exists;
        const stop = Math.max(1, total - FIRST_SYNC[box] + 1);
        for (let hi = total; hi >= stop; hi -= CHUNK) {
          const rows = await c.fetchAll(`${Math.max(stop, hi - CHUNK + 1)}:${hi}`, META);
          this.#store(rows, box, since, fresh);
          bus.emit('changed');
        }
        return;
      }
      const remote = new Map();
      for (const part of chunks(known.map((k) => k.uid).sort((a, b) => a - b), 1500)) {
        for (const m of await c.fetchAll(compress(part), { uid: true, flags: true, labels: true }, { uid: true })) remote.set(m.uid, m);
      }
      tx(() => {
        for (const k of known) {
          if (this.#busy(k.id, since)) continue;
          const m = remote.get(k.uid);
          if (!m) { gone.push({ box, uid: k.uid }); continue; }
          const s = this.#stateOf(m, box);
          if (s.seen !== k.seen || s.starred !== k.starred || s.inbox !== k.inbox || s.labels !== k.labels) {
            q('UPDATE messages SET box = ?, seen = ?, starred = ?, inbox = ?, labels = ?, sent = ?, important = ?, draft = ? WHERE id = ?')
              .run(box, s.seen, s.starred, s.inbox, s.labels, s.sent, s.important, s.draft, k.id);
          }
        }
      });
      const max = known.reduce((a, k) => Math.max(a, k.uid), 0);
      // uidNext is not updated while a folder stays open, so always ask.
      if (c.mailbox.exists) {
        const rows = (await c.fetchAll(`${max + 1}:*`, META, { uid: true })).filter((m) => m.uid > max);
        this.#store(rows, box, since, fresh);
      }
    } finally { lock.release(); }
  }
  #stateOf(m, box) {
    const has = (n) => (m.labels?.has(n) || m.flags?.has(n) ? 1 : 0);
    return {
      seen: has('\\Seen'), starred: has('\\Flagged') || has('\\Starred'), inbox: box === 'all' ? has('\\Inbox') : 0,
      sent: has('\\Sent'), draft: has('\\Draft') || has('\\Drafts'), important: has('\\Important'),
      labels: JSON.stringify([...(m.labels || [])].filter((l) => !l.startsWith('\\')).sort()),
    };
  }
  #store(rows, box, since, fresh) {
    const ids = [];
    tx(() => {
      for (const m of rows) {
        const gmid = m.emailId || `${box}-${m.uid}`;
        const old = q('SELECT id FROM messages WHERE account_id = ? AND gmid = ?').get(this.id, gmid);
        if (old && this.#busy(old.id, since)) { ids.push(old.id); continue; }
        const e = m.envelope || {}, h = readHeaders(m.headers), from = e.from?.[0] || {};
        const date = new Date(m.internalDate || e.date || Date.now()).getTime();
        const r = upsertMessage({
          account_id: this.id, gmid, thrid: m.threadId || gmid, box, remote_box: box, uid: m.uid,
          date: Number.isFinite(date) ? date : Date.now(),
          from_name: from.name || '', from_addr: from.address || '', reply_to: addr(e.replyTo),
          to_json: addr(e.to), cc_json: addr(e.cc), subject: e.subject || '', message_id: e.messageId || '',
          refs: h.references || e.inReplyTo || '', size: m.size || 0,
          attachments: JSON.stringify(listAttachments(m.bodyStructure)), unsub: readUnsubscribe(h),
          ...this.#stateOf(m, box),
        });
        ids.push(r.id);
        if (r.isNew) fresh.push(r.id);
      }
    });
    return ids;
  }
  /** New mail from a blocked sender goes straight to the bin, in Gmail too. */
  #turnAway(fresh) {
    this.change('move', 'trash', fresh.filter((id) => q("SELECT 1 FROM messages m JOIN senders s ON s.addr = m.from_addr WHERE m.id = ? AND m.box = 'all' AND m.sent = 0 AND s.state = 'block'").get(id)));
  }
  async #announce(fresh) {
    const recent = fresh.map((id) => q('SELECT * FROM messages WHERE id = ?').get(id))
      .filter((m) => m && m.inbox && !m.sent && Date.now() - m.date < 864e5);
    for (const m of recent) q('DELETE FROM snoozes WHERE account_id = ? AND thrid = ?').run(m.account_id, m.thrid);
    const unread = recent.filter((m) => !m.seen);
    for (const m of unread.slice(-5)) {
      if (m.size < PREFETCH_MAX_SIZE) await this.body(m.id).catch(() => {});
      announce(m.id);
    }
  }

  // --- Work queue: 0 = the user is waiting, 1 = queued changes, 2 = background
  // Reading can safely be done twice, so with { again } it gets a second try on a new connection.
  #work(priority, fn, { again = false } = {}) {
    return new Promise((resolve, reject) => {
      this.queue.push({ priority, fn, resolve, reject, again });
      this.queue.sort((a, b) => a.priority - b.priority);
      this.#drain();
    });
  }
  async #drain() {
    if (this.working) return;
    this.working = true;
    try {
      for (let job; !this.stopped && (job = this.queue.shift());) {
        try { job.resolve(await job.fn(await this.#connect('workClient'))); }
        catch (e) {
          if (!job.again || this.stopped || !isNetwork(e)) { job.reject(e); continue; }
          job.again = false;
          const c = this.workClient; this.workClient = null; c?.close();
          await new Promise((r) => setTimeout(r, 1000));
          if (this.stopped) job.reject(e); else this.queue.unshift(job);
        }
      }
    } finally { this.working = false; }
  }
  async #inBox(c, box, fn) {
    const path = JSON.parse(this.account.boxes)[box]?.path;
    if (!path) throw new Error('This account has not finished its first sync yet.');
    const lock = await c.getMailboxLock(path);
    try { return await fn(path); } finally { lock.release(); }
  }

  // --- Changes made in the app, repeated in Gmail
  #hold(ids, n) {
    for (const id of ids) {
      const v = (this.pending.get(id) || 0) + n;
      v > 0 ? this.pending.set(id, v) : this.pending.delete(id);
    }
  }
  change(kind, value, ids) {
    if (!ids.length) return;
    // Deleting removes the local row, so remember where Gmail has the message.
    const target = kind === 'delete'
      ? { rows: ids.map((id) => q('SELECT remote_box, uid FROM messages WHERE id = ?').get(id)).filter((r) => r?.uid) } : value;
    tx(() => {
      q('INSERT INTO ops (account_id, kind, value, ids) VALUES (?, ?, ?, ?)').run(this.id, kind, JSON.stringify(target ?? null), JSON.stringify(ids));
      applyLocal(kind, value, ids);
    });
    this.#hold(ids, 1);
    this.runOps();
  }
  async runOps() {
    if (this.runningOps || this.stopped || this.state === 'login') return;
    this.runningOps = true;
    try {
      for (let op; !this.stopped && (op = q('SELECT * FROM ops WHERE account_id = ? ORDER BY id LIMIT 1').get(this.id));) {
        const ids = JSON.parse(op.ids);
        try {
          await this.#work(1, (c) => this.#perform(c, op.kind, JSON.parse(op.value), ids));
        } catch (err) {
          if (this.stopped) return;
          if (isNetwork(err) || err.authenticationFailed || err.needsLogin) {
            clearTimeout(this.opsRetry);
            this.opsRetry = setTimeout(() => this.runOps(), 15_000);
            return; // kept on disk, tried again later
          }
          if (op.tries < 2) { q('UPDATE ops SET tries = tries + 1 WHERE id = ?').run(op.id); continue; }
          bus.emit('problem', { account: this.id, text: `Gmail refused a change: ${explain(err)}` });
        }
        q('DELETE FROM ops WHERE id = ?').run(op.id);
        this.#hold(ids, -1);
        for (const id of ids) this.touched.set(id, Date.now());
        if (this.touched.size > 5000) this.touched.clear();
      }
    } finally { this.runningOps = false; }
  }
  async #perform(c, kind, value, ids) {
    const groups = {};
    const rows = kind === 'delete' ? value.rows : ids.map((id) => q('SELECT id, remote_box, uid FROM messages WHERE id = ?').get(id));
    for (const r of rows) if (r?.uid) (groups[r.remote_box] ||= []).push(r);
    for (const [box, list] of Object.entries(groups)) {
      const range = compress(list.map((r) => r.uid)), uid = { uid: true };
      const flag = (on, flags, opt = uid) => (on ? c.messageFlagsAdd(range, flags, opt) : c.messageFlagsRemove(range, flags, opt));
      await this.#inBox(c, box, async () => {
        if (kind === 'seen') await flag(value, ['\\Seen']);
        else if (kind === 'star') await flag(value, ['\\Flagged']);
        else if (kind === 'delete') await c.messageDelete(range, uid);
        else if (kind === 'inbox' && box === 'all') await flag(value, ['\\Inbox'], { uid: true, useLabels: true });
        else if (kind === 'label' && box === 'all') await flag(value.on, [value.name], { uid: true, useLabels: true });
        else if (kind === 'move' && box !== value) {
          const dest = JSON.parse(this.account.boxes)[value]?.path;
          if (!dest) throw new Error(`No ${value} folder in this account`);
          const res = await c.messageMove(range, dest, uid);
          if (!res) throw new Error('The message could not be moved');
          tx(() => { for (const r of list) q('UPDATE messages SET remote_box = ?, uid = ? WHERE id = ?').run(value, res.uidMap?.get(r.uid) ?? null, r.id); });
        }
      });
    }
  }
  createLabel(name) {
    return this.#work(0, async (c) => {
      await c.mailboxCreate(name);
      const labels = new Set([...JSON.parse(this.account.labels), name]);
      q('UPDATE accounts SET labels = ? WHERE id = ?').run(JSON.stringify([...labels].sort()), this.id);
    });
  }

  // --- Reading
  source(id, priority = 0) {
    return this.#work(priority, async (c) => {
      const m = q('SELECT remote_box, uid FROM messages WHERE id = ?').get(id);
      if (!m?.uid) throw new Error('This message is still moving. Try again in a moment.');
      return this.#inBox(c, m.remote_box, async () => {
        const r = await c.fetchOne(String(m.uid), { source: true }, { uid: true });
        if (!r?.source) throw new Error('This message is no longer in Gmail.');
        return r.source;
      });
    }, { again: true });
  }
  async body(id) { saveBody(id, await parseSource(await this.source(id))); }
  async attachment(id, i) {
    const { parsed } = await parseSource(await this.source(id));
    return parsed.attachments[i];
  }
  async prefetch() {
    if (this.prefetching) return;
    this.prefetching = true;
    try {
      for (;;) {
        // Classroom mail is always read, however old, because its list is made from the text.
        const rows = q(`SELECT id, uid, remote_box, size FROM messages WHERE account_id = ? AND uid IS NOT NULL AND body_state = 0 AND (from_addr = 'no-reply@classroom.google.com'
          OR id IN (SELECT id FROM messages WHERE account_id = ? AND uid IS NOT NULL ORDER BY date DESC LIMIT ${PREFETCH_COUNT})) ORDER BY date DESC LIMIT 40`).all(this.id, this.id);
        if (!rows.length || this.stopped) return;
        const batch = [];
        let size = 0;
        for (const r of rows) {
          if (r.size > PREFETCH_MAX_SIZE) { q('UPDATE messages SET body_state = 2 WHERE id = ?').run(r.id); continue; }
          if (batch.length && (r.remote_box !== batch[0].remote_box || size + r.size > 3_000_000 || batch.length >= 15)) break;
          batch.push(r); size += r.size;
        }
        if (!batch.length) continue;
        const got = await this.#work(2, (c) => this.#inBox(c, batch[0].remote_box, () =>
          c.fetchAll(compress(batch.map((b) => b.uid)), { uid: true, source: true }, { uid: true })));
        const byUid = new Map(got.map((g) => [g.uid, g.source]));
        for (const b of batch) {
          const src = byUid.get(b.uid);
          try { if (!src) throw 0; saveBody(b.id, await parseSource(src)); }
          catch { q('UPDATE messages SET body_state = 2 WHERE id = ?').run(b.id); } // opened on demand instead
        }
        bus.emit('changed');
      }
    } catch { /* connection problem: the next sync starts this again */ } finally { this.prefetching = false; }
  }

  // --- Mail older than what is stored here
  #fetchUids(c, uids, box) {
    return (async () => {
      const have = new Map(q('SELECT uid, id FROM messages WHERE account_id = ? AND remote_box = ? AND uid IS NOT NULL').all(this.id, box).map((r) => [r.uid, r.id]));
      const ids = uids.filter((u) => have.has(u)).map((u) => have.get(u));
      for (const part of chunks(uids.filter((u) => !have.has(u)), CHUNK)) {
        ids.push(...this.#store(await c.fetchAll(compress(part), META, { uid: true }), box, Date.now(), []));
      }
      return ids;
    })();
  }
  search(query) {
    return this.#work(0, (c) => this.#inBox(c, 'all', async () => {
      const uids = (await c.search({ gmraw: query }, { uid: true })) || [];
      return this.#fetchUids(c, uids.sort((a, b) => b - a).slice(0, 80), 'all');
    }), { again: true });
  }
  async older(n = 500) {
    const r = await this.#work(0, (c) => this.#inBox(c, 'all', async () => {
      const min = q("SELECT min(uid) m FROM messages WHERE account_id = ? AND remote_box = 'all'").get(this.id).m;
      if (!min || min <= 1) return { added: 0, more: false };
      const uids = (await c.search({ uid: `1:${min - 1}` }, { uid: true })) || [];
      const pick = uids.sort((a, b) => b - a).slice(0, n);
      await this.#fetchUids(c, pick, 'all');
      return { added: pick.length, more: uids.length > pick.length };
    }), { again: true });
    bus.emit('changed');
    return r;
  }
}

/** Calls back when the clock has jumped, which means the computer was asleep. */
export function onWake(fn, every = 5000, jump = 30_000) {
  let last = Date.now();
  return setInterval(() => { const now = Date.now(), slept = now - last > every + jump; last = now; if (slept) fn(); }, every);
}

export function announce(id) {
  const m = q('SELECT m.*, a.notify, a.email FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.id = ?').get(id);
  if (m) bus.emit('mail', { id: m.id, account: m.account_id, thread: m.thrid, to: m.email, from: m.from_name || m.from_addr, subject: m.subject, snippet: m.snippet, otp: m.otp, notify: !!m.notify && !isHeld(m.account_id, m.thrid) });
}
