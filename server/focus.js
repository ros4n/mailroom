// The three lists that say what needs doing: new senders, sent mail without an answer, and Today.
// They are worked out from the stored mail each time. Only the user's own decisions are saved.
import { classroom, isClassroom, noticeOf, toDo } from './classroom.js';
import { db, getSetting, prefs, q, setSetting } from './db.js';
import { asks, findDates, isAutoReply, isBounce, isMailing, isParcel, isRobot, ownWords } from './insight.js';

const DAY = 864e5;
const dayStart = (t) => new Date(t).setHours(0, 0, 0, 0);
const keyOf = (r) => `${r.account_id}/${r.thrid}`;
const plain = (a) => { const [l, d = ''] = a.toLowerCase().split('@'); return /^(gmail|googlemail)\.com$/.test(d) ? `${l.split('+')[0].replace(/\./g, '')}@gmail.com` : `${l}@${d}`; };
const own = () => new Set(q('SELECT email FROM accounts').all().map((a) => plain(a.email)));
const read = (json) => JSON.parse(json).map((p) => p.address).filter(Boolean);

// --- New senders ---------------------------------------------------------------
// Conversations from people who have never written before. They stay out of the inbox until allowed.
db.exec('CREATE TEMP TABLE IF NOT EXISTS held (account_id INTEGER, thrid TEXT, PRIMARY KEY (account_id, thrid))');
const SHARED = /^(?:gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|proton|protonmail|gmx|aol|zoho|mail)\./;
const domainOf = (a) => a.toLowerCase().split('@')[1] || '';

export const startScreening = () => setSetting('screenSince', Date.now());
let written = { mark: '' };
/** Everyone the user has written to, and the companies they work for. */
function writtenTo() {
  const s = q('SELECT count(*) n, max(id) m FROM messages WHERE sent = 1').get(), mark = `${s.n}/${s.m}`;
  if (written.mark !== mark) {
    const people = new Set(q('SELECT to_json, cc_json FROM messages WHERE sent = 1').all().flatMap((m) => [...read(m.to_json), ...read(m.cc_json)]).map((a) => a.toLowerCase()));
    written = { mark, people, domains: new Set([...people].map(domainOf).filter((d) => d && !SHARED.test(d))) };
  }
  return written;
}
let shown = '';
export function holdNew() {
  let rows = [];
  if (prefs().screen) {
    const since = getSetting('screenSince') || (startScreening(), Date.now());
    const start = (a) => `(CASE WHEN ${a}.auth = 'demo' THEN ${a}.created_at ELSE max(?, ${a}.created_at) END)`;
    const fresh = q(`SELECT DISTINCT lower(m.from_addr) addr FROM messages m JOIN accounts a ON a.id = m.account_id
      WHERE m.box = 'all' AND m.sent = 0 AND m.draft = 0 AND m.inbox = 1 AND m.date > ${start('a')}
        AND NOT EXISTS (SELECT 1 FROM senders s WHERE s.addr = m.from_addr)
        AND NOT EXISTS (SELECT 1 FROM messages o JOIN accounts b ON b.id = o.account_id WHERE o.from_addr = m.from_addr AND o.box <> 'spam' AND o.date <= ${start('b')})`).all(since, since);
    if (fresh.length) {
      const { people, domains } = writtenTo(), mine = own();
      const list = fresh.map((r) => r.addr).filter((a) => !people.has(a) && !domains.has(domainOf(a)) && !mine.has(plain(a)) && domainOf(a) !== 'accounts.google.com');
      // Sign-in codes always come through, and so does a conversation that someone known is part of.
      rows = q(`SELECT account_id, thrid FROM messages WHERE box = 'all' AND draft = 0 GROUP BY 1, 2
        HAVING max(inbox) = 1 AND max(sent) = 0 AND max(otp IS NOT NULL) = 0 AND min(lower(from_addr) IN (SELECT value FROM json_each(?))) = 1`).all(JSON.stringify(list));
    }
  }
  const now = JSON.stringify(rows);
  if (now === shown) return;
  q('DELETE FROM held').run();
  for (const r of rows) q('INSERT INTO held VALUES (?, ?)').run(r.account_id, r.thrid);
  shown = now;
}
export const isHeld = (account, thread) => { holdNew(); return !!q('SELECT 1 FROM held WHERE account_id = ? AND thrid = ?').get(account, thread); };
export const heldFrom = (address) => { holdNew(); return q('SELECT DISTINCT m.account_id account, m.thrid thread FROM held h JOIN messages m ON m.account_id = h.account_id AND m.thrid = h.thrid WHERE m.from_addr = ?').all(address); };
/** state: 'allow', 'block' or null for no decision. Returns what it was before. */
export function setSender(address, state) {
  const old = q('SELECT state FROM senders WHERE addr = ?').get(address)?.state || null;
  if (state) q('INSERT INTO senders VALUES (?, ?, ?) ON CONFLICT (addr) DO UPDATE SET state = excluded.state, at = excluded.at').run(address, state, Date.now());
  else q('DELETE FROM senders WHERE addr = ?').run(address);
  return old;
}

// --- Decisions about one conversation --------------------------------------------
// A mark belongs to the newest mail at that moment, so anything newer cancels it by itself.
export function setMark(account, thread, kind, until) {
  const old = q('SELECT msg, until FROM marks WHERE account_id = ? AND thrid = ? AND kind = ?').get(account, thread, kind);
  const last = q(`SELECT id FROM messages WHERE account_id = ? AND thrid = ? AND box = 'all' AND draft = 0 ${kind === 'wait' ? 'AND sent = 1' : ''} ORDER BY date DESC, id DESC LIMIT 1`).get(account, thread);
  if (last) putMark(account, thread, kind, { msg: last.id, until });
  return old ? { msg: old.msg, until: old.until } : null;
}
export function putMark(account, thread, kind, m) {
  if (m) q('INSERT INTO marks VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET msg = excluded.msg, until = excluded.until').run(account, thread, kind, m.msg, m.until);
  else q('DELETE FROM marks WHERE account_id = ? AND thrid = ? AND kind = ?').run(account, thread, kind);
}
const marksOf = (kind) => new Map(q('SELECT * FROM marks WHERE kind = ?').all(kind).map((m) => [keyOf(m), m]));

// --- Reading the mail --------------------------------------------------------------
/** Conversations with mail from the last two months, oldest mail first. */
function conversations() {
  const by = new Map();
  for (const m of q(`SELECT id, account_id, thrid, date, from_name, from_addr, to_json, cc_json, subject, inbox, sent, otp, unsub IS NOT NULL bulk, body_state FROM messages
    WHERE box = 'all' AND draft = 0 AND (account_id, thrid) IN (SELECT account_id, thrid FROM messages WHERE box = 'all' AND date > ?) ORDER BY date, id`).all(Date.now() - 60 * DAY)) {
    const k = keyOf(m);
    by.has(k) ? by.get(k).push(m) : by.set(k, [m]);
  }
  return by;
}
const notes = new Map();
/** What one mail asks for, worked out once. A deleted mail's number can be used again, so the date is checked too. */
function noteOn(m) {
  let n = notes.get(m.id);
  if (n?.state !== m.body_state || n.date !== m.date) {
    const text = q('SELECT text FROM messages WHERE id = ?').get(m.id)?.text || '', words = ownWords(text), mailing = !m.sent && isMailing(text);
    n = { state: m.body_state, date: m.date, mailing, asks: asks(words), parcel: isParcel(m.subject, words), dates: m.sent ? [] : findDates(`${m.subject}\n\n${words}`, m.date, !!m.bulk || mailing || isRobot(m.from_addr)) };
    if (notes.size > 20_000) notes.clear();
    notes.set(m.id, n);
  }
  return n;
}

// --- Waiting for an answer -----------------------------------------------------------
/** Sent mail nobody has answered: [{ account_id, thrid, d, wait }], the most overdue-looking first. */
export function waiting(all = conversations()) {
  const marks = marksOf('wait'), mine = own(), now = Date.now(), days = prefs().followDays, out = [];
  for (const [k, t] of all) {
    // "We got your application" from a no-reply address is not an answer. A bounce is.
    const real = t.filter((m) => m.sent || isBounce(m.from_addr) || !(isRobot(m.from_addr) || isAutoReply(m.subject))), last = real.at(-1);
    if (!last?.sent) continue;
    const mark = marks.get(k)?.msg === last.id ? marks.get(k) : null;
    if (mark && !mark.until) continue;
    if (!mark) {
      const to = [...read(last.to_json), ...read(last.cc_json)].filter((a) => !mine.has(plain(a)) && !isRobot(a));
      if (!to.length || now - last.date > 45 * DAY || /^(?:unsubscribe|(?:accepted|declined|tentative):.*)$/i.test(last.subject.trim())) continue;
      const opened = real.every((m) => m.sent) && !/^fwd?:/i.test(last.subject);
      if (!opened && !noteOn(last).asks) continue; // "Thanks!" does not need an answer
      if (q("SELECT 1 FROM messages WHERE sent = 0 AND unsub IS NULL AND box <> 'spam' AND date > ? AND from_addr IN (SELECT value FROM json_each(?)) LIMIT 1").get(last.date, JSON.stringify(to))) continue;
    }
    const due = mark?.until || last.date + days * DAY;
    out.push({ account_id: last.account_id, thrid: last.thrid, d: last.date, wait: { due, over: due <= now, days: Math.floor((now - last.date) / DAY) } });
  }
  return out.sort((a, b) => b.wait.over - a.wait.over || (a.wait.over ? b.d - a.d : a.wait.due - b.wait.due));
}
export const waitOf = (account, thread) => waiting().find((w) => w.account_id === account && w.thrid === thread)?.wait || null;

// --- Today ---------------------------------------------------------------------------
const GROUPS = { code: 'Sign-in codes', date: 'Dates to keep', class: 'Homework', reply: 'Reply to these', wait: 'No answer yet', parcel: 'Parcels and pick-ups' };
const ORDER = Object.keys(GROUPS), WAIT_SHOWN = 5;

/** Everything that wants something from the user: [{ account_id, thrid, d, todo, group, due?, wait? }] */
export function today(account = null) {
  holdNew();
  const all = conversations(), done = marksOf('today'), mine = own(), now = Date.now(), midnight = new Date().setHours(0, 0, 0, 0), out = [];
  const away = new Set(q('SELECT account_id, thrid FROM snoozes UNION SELECT account_id, thrid FROM held').all().map(keyOf));
  for (const [k, t] of all) {
    const last = t.at(-1);
    if ((account && last.account_id !== account) || away.has(k) || !t.some((m) => m.inbox) || done.get(k)?.msg === last.id || t.every((m) => isClassroom(m.from_addr) && noticeOf(m).kind !== 'post')) continue;
    const add = (todo, more) => out.push({ account_id: last.account_id, thrid: last.thrid, d: last.date, todo, group: GROUPS[todo], ...more });
    const wrote = t.some((m) => m.sent); // someone the user writes with is a person, whatever their mail looks like
    const person = t.findLast((m) => m.sent || !(m.bulk || isRobot(m.from_addr) || isAutoReply(m.subject) || (!wrote && noteOn(m).mailing)));
    const owed = person && !person.sent && now - person.date < 21 * DAY && read(person.to_json).some((a) => mine.has(plain(a))) && noteOn(person).asks;
    // The newest mail that names a date wins, because plans move.
    const dates = noteOn(t.findLast((m) => !m.sent && noteOn(m).dates.length) || last).dates;
    const due = dates.filter((d) => (d.timed ? d.at > now - 36e5 : d.at >= midnight) && d.at < midnight + 15 * DAY).sort((a, b) => dayStart(a.at) - dayStart(b.at) || b.timed - a.timed || a.at - b.at)[0]; // “Sunday, 10:15” says more than “Sunday”
    if (t.some((m) => m.otp && now - m.date < 36e5)) add('code');
    else if (due) add('date', { due, owed });
    else if (owed) add('reply');
    else if (t.some((m) => !m.sent && now - m.date < 5 * DAY && noteOn(m).parcel)) add('parcel');
  }
  // Homework stays until it is ticked, also when its mail is archived.
  for (const w of toDo(classroom(account).work)) if (w.work.state === 'due' && w.due.at < midnight + 15 * DAY && !away.has(keyOf(w))) out.push({ ...w, todo: 'class', group: GROUPS.class });
  const taken = new Set(out.map(keyOf)), late = waiting(all).filter((w) => w.wait.over && (!account || w.account_id === account) && !taken.has(keyOf(w)));
  const group = late.length > WAIT_SHOWN ? `${GROUPS.wait} (${WAIT_SHOWN} of ${late.length})` : GROUPS.wait;
  out.push(...late.slice(0, WAIT_SHOWN).map((w) => ({ ...w, todo: 'wait', group })));
  return out.sort((a, b) => ORDER.indexOf(a.todo) - ORDER.indexOf(b.todo) || (a.due ? a.due.at - b.due.at : b.d - a.d));
}
