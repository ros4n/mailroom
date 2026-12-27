// Google Classroom, put together from the mail it sends: what to hand in, posts and marks.
// Classroom sends no mail when work is handed in, so that is the user's own tick.
import { q } from './db.js';
import { findDates } from './insight.js';

const DAY = 864e5, SENDER = 'no-reply@classroom.google.com';
const PAST = 14 * DAY, UNDATED = 30 * DAY; // how long unticked work stays on the to-do list
const decoded = (s) => { try { return decodeURIComponent(s); } catch { return ''; } };
export const isClassroom = (address) => address.toLowerCase() === SENDER;

/** What one mail says. kind: 'work' (new, or due tomorrow), 'mark' or 'post'. */
export function readNotice({ subject, text, date }) {
  const kind = /^(?:due\b|new (?:assignment|question|quiz))/i.test(subject) ? 'work' : /^(?:marked|graded|returned)\b/i.test(subject) ? 'mark' : 'post';
  const [, heading = '', short = subject] = subject.match(/^([^:"']+):\s*(.+)$/) || [];
  const all = (text || '').split(/^Google LLC\b/m)[0], raw = all.split('\n');
  const at = raw.findIndex((l) => l.includes('classroom.google.com/c/'));
  const lines = raw.map((l) => l.replace(/<https?:[^>]*>+/g, '').trim());
  const rest = at < 0 ? [] : lines.slice(at + 1).filter(Boolean);
  if (rest[0]?.toLowerCase() === heading.toLowerCase()) rest.shift();
  const title = rest.shift(), stop = rest.findIndex((l) => /^(?:see details|view (?:assignment|question|mark|grade)|marked|graded|returned|posted on .+)$/i.test(l));
  const words = stop < 0 ? rest : rest.slice(0, stop), dueLine = kind === 'work' ? words.find((l) => /^due\b/i.test(l) && findDates(l, date).length) : null;
  // The link is built again from its parts, so nothing in a mail can send the user elsewhere.
  const [, course, type, item] = all.match(/classroom\.google\.com\/c\/([\w-]+)\/([a-z]+)\/([\w-]+)/) || [];
  return {
    kind, title: title || short.replace(/^["“'](.*)["”']$/, '$1'), full: !!title, course: at < 0 ? '' : lines[at], item: item || null,
    path: item ? `/c/${course}/${type}/${item}${type === 'p' ? '' : '/details'}` : '', email: decoded(all.match(/&Email=([\w.+%@-]+)/)?.[1] || ''),
    due: dueLine ? findDates(dueLine, date)[0] : null, mark: rest.join('\n').match(/^(?:mark|grade|score):\s*(.+)$/im)?.[1] || null, words: words.filter((l) => l !== dueLine).join(' '),
  };
}
const read = new Map();
export function noticeOf(m) {
  let n = read.get(m.id);
  if (n?.state !== m.body_state || n.date !== m.date) {
    n = { ...readNotice({ subject: m.subject, date: m.date, text: q('SELECT text FROM messages WHERE id = ?').get(m.id)?.text }), state: m.body_state, date: m.date };
    if (read.size > 5000) read.clear();
    read.set(m.id, n);
  }
  return n;
}
const link = (n, email) => n.path && `https://accounts.google.com/AccountChooser?${new URLSearchParams({ continue: `https://classroom.google.com${n.path}`, Email: n.email || email })}`;
const endOf = (due) => (due.timed ? due.at : due.at + DAY);

/** { work, posts }. Every mail about the same assignment becomes one piece of work, shown through its newest mail. */
export function classroom(account = null) {
  const done = new Set(q('SELECT account_id, item FROM handed').all().map((h) => `${h.account_id}/${h.item}`)), work = new Map(), posts = [], now = Date.now();
  for (const m of q(`SELECT m.id, m.account_id, m.thrid, m.date, m.from_name, m.subject, m.body_state, a.email FROM messages m JOIN accounts a ON a.id = m.account_id
    WHERE m.from_addr = ? AND m.box = 'all' ORDER BY m.date, m.id`).all(SENDER)) {
    if ((account && m.account_id !== account) || !m.body_state) continue; // without its text the class and the due date are unknown
    const n = noticeOf(m), id = n.item || `${n.course}: ${n.title}`, key = `${m.account_id}/${id}`;
    const here = { account_id: m.account_id, thrid: m.thrid, d: m.date }, about = { id, course: n.course, title: n.title, teacher: m.from_name.replace(/ \(Classroom\)$/, ''), link: link(n, m.email), words: n.words };
    if (n.kind === 'post') { posts.push({ ...here, work: { ...about, state: 'post' } }); continue; }
    const old = work.get(key), w = old || { posted: m.date, due: null, marked: false, mark: null };
    work.set(key, {
      ...here, posted: w.posted, due: n.due || w.due, marked: w.marked || n.kind === 'mark', mark: n.mark || w.mark,
      work: { ...about, title: n.full || !old ? n.title : old.work.title, words: n.words || old?.work.words || '' },
    });
  }
  for (const [key, w] of work) {
    const late = w.due && endOf(w.due) <= now;
    w.work.state = w.marked ? 'marked' : done.has(key) ? 'handed' : late ? 'late' : w.due ? 'due' : 'undated';
    if (w.marked) w.work.mark = w.mark;
  }
  return { work: [...work.values()], posts: posts.reverse() };
}

const GROUPS = { due: 'To hand in', undated: 'No due date', late: 'Due date has passed' }, ORDER = Object.keys(GROUPS);
/** Work that still wants something: with a due date ahead, new without one, or due in the last two weeks. */
export const toDo = (work) => work.filter((w) => w.work.state === 'due' || (w.work.state === 'undated' && Date.now() - w.posted < UNDATED) || (w.work.state === 'late' && Date.now() - w.due.at < PAST))
  .map((w) => ({ ...w, group: GROUPS[w.work.state] }))
  .sort((a, b) => ORDER.indexOf(a.work.state) - ORDER.indexOf(b.work.state) || (a.work.state === 'due' ? a.due.at - b.due.at : a.due ? b.due.at - a.due.at : b.d - a.d));

/** show: 'posts', 'work' for everything by class, or what is left to do. */
export function classroomList(show, account) {
  const { work, posts } = classroom(account);
  if (show === 'posts') return posts;
  if (show !== 'work') return toDo(work);
  const newest = new Map();
  for (const w of work) newest.set(w.work.course, Math.max(newest.get(w.work.course) || 0, w.posted));
  return work.map((w) => ({ ...w, group: w.work.course || 'Other' })).sort((a, b) => newest.get(b.work.course) - newest.get(a.work.course) || a.group.localeCompare(b.group) || b.posted - a.posted);
}

/** Ticks work as handed in, or takes the tick away. */
export function setHanded(account, item, on) {
  if (on) q('INSERT OR IGNORE INTO handed VALUES (?, ?, ?)').run(account, item, Date.now());
  else q('DELETE FROM handed WHERE account_id = ? AND item = ?').run(account, item);
}
