import { q, db } from './db.js';
import { classroom, classroomList, toDo } from './classroom.js';
import { holdNew, today, waiting } from './focus.js';

const FOLDERS = {
  inbox: "m.box = 'all' AND m.inbox = 1 AND NOT EXISTS (SELECT 1 FROM snoozes s WHERE s.account_id = m.account_id AND s.thrid = m.thrid) AND NOT EXISTS (SELECT 1 FROM held h WHERE h.account_id = m.account_id AND h.thrid = m.thrid)",
  screen: "m.box = 'all' AND EXISTS (SELECT 1 FROM held h WHERE h.account_id = m.account_id AND h.thrid = m.thrid)",
  starred: "m.box = 'all' AND m.starred = 1",
  snoozed: "m.box = 'all' AND EXISTS (SELECT 1 FROM snoozes s WHERE s.account_id = m.account_id AND s.thrid = m.thrid)",
  sent: "m.box = 'all' AND m.sent = 1",
  all: "m.box = 'all'",
  spam: "m.box = 'spam'",
  trash: "m.box = 'trash'",
};
const FILTERS = {
  unread: 'm.seen = 0',
  files: "m.attachments <> '[]'",
  newsletters: 'm.unsub IS NOT NULL',
  people: 'm.unsub IS NULL AND m.from_addr NOT LIKE \'%no%reply%\' AND m.from_addr NOT LIKE \'%notif%\'',
};

/** "from:asha is:unread invoice" -> SQL conditions + full-text query */
export function parseQuery(text) {
  const where = [], args = [], words = [];
  const quote = (w) => `"${w.replace(/"/g, '')}"*`;
  for (const [, neg, op, quoted, bare] of text.matchAll(/(-?)(?:(\w+):)?(?:"([^"]*)"|(\S+))/g)) {
    const v = (quoted ?? bare ?? '').trim();
    if (!v) continue;
    const not = neg ? 'NOT ' : '';
    const match = (col) => { where.push(`${not}m.id IN (SELECT rowid FROM fts WHERE fts MATCH ?)`); args.push(`${col}: ${quote(v)}`); };
    const day = () => { const t = new Date(v.replace(/\//g, '-') + 'T00:00').getTime(); return Number.isFinite(t) ? t : null; };
    switch ((op || '').toLowerCase()) {
      case 'from': match('sender'); break;
      case 'to': case 'cc': match('recipients'); break;
      case 'subject': match('subject'); break;
      case 'label': where.push(`${not}EXISTS (SELECT 1 FROM json_each(m.labels) WHERE lower(value) = lower(?))`); args.push(v); break;
      case 'is': { const c = { unread: 'm.seen = 0', read: 'm.seen = 1', starred: 'm.starred = 1', important: 'm.important = 1' }[v.toLowerCase()]; if (c) where.push(`${not}(${c})`); break; }
      case 'has': if (/^attach/i.test(v)) where.push(`${not}(m.attachments <> '[]')`); break;
      case 'after': if (day()) { where.push('m.date >= ?'); args.push(day()); } break;
      case 'before': if (day()) { where.push('m.date < ?'); args.push(day()); } break;
      default: {
        const w = op ? `${op}:${v}` : v;
        if (!/[\p{L}\p{N}]/u.test(w)) break;
        if (neg) { where.push('m.id NOT IN (SELECT rowid FROM fts WHERE fts MATCH ?)'); args.push(quote(w)); } else words.push(quote(w));
      }
    }
  }
  if (words.length) { where.push('m.id IN (SELECT rowid FROM fts WHERE fts MATCH ?)'); args.push(words.join(' ')); }
  return { where, args };
}

export function listThreads({ account, folder = 'inbox', filter, label, query, ids, limit = 60 }) {
  holdNew();
  if (!ids && !query && !label && ['today', 'waiting', 'classroom'].includes(folder)) return focusList(folder, account, filter);
  const where = ['m.draft = 0'], args = [];
  if (ids) { where.push(`m.id IN (SELECT value FROM json_each(?))`); args.push(JSON.stringify(ids)); }
  else if (query) { const p = parseQuery(query); if (!p.where.length) return { threads: [], more: false }; where.push("m.box <> 'spam'", ...p.where); args.push(...p.args); }
  else if (label) { where.push("m.box = 'all'", 'EXISTS (SELECT 1 FROM json_each(m.labels) WHERE value = ?)'); args.push(label); }
  else where.push(FOLDERS[folder] || FOLDERS.inbox);
  if (FILTERS[filter]) where.push(FILTERS[filter]);
  if (account) { where.push('m.account_id = ?'); args.push(account); }
  const n = Math.min(Math.max(1, limit | 0), 2000);
  const hits = q(`SELECT m.account_id, m.thrid, max(m.date) d FROM messages m WHERE ${where.join(' AND ')}
    GROUP BY m.account_id, m.thrid ORDER BY d DESC LIMIT ?`).all(...args, n + 1);
  const boxes = ['spam', 'trash'].includes(folder) && !query && !label && !ids ? [folder] : ['all'];
  const threads = hits.slice(0, n).map((h) => summary(h, boxes[0]) || summary(h, 'trash')).filter(Boolean);
  if (folder === 'screen' && !ids && !query && !label) for (const t of threads) t.todo = 'new';
  return { threads, more: hits.length > n };
}

/** Today, Waiting and Classroom: conversations with the reason they are listed. */
function focusList(folder, account, filter) {
  const rows = folder === 'today' ? today(account) : folder === 'classroom' ? classroomList(filter, account) : waiting().filter((w) => !account || w.account_id === account)
    .map((w) => ({ ...w, todo: 'wait', group: w.wait.over ? 'Time to follow up' : 'Still early' }));
  const threads = rows.map(({ account_id, thrid, d, ...why }) => { const t = summary({ account_id, thrid, d }, 'all'); return t && { ...t, ...why }; });
  return { threads: threads.filter(Boolean), more: false };
}

function summary({ account_id, thrid, d }, box) {
  const ms = q(`SELECT id, date, from_name, from_addr, to_json, subject, snippet, seen, starred, inbox, sent, labels, otp,
    attachments <> '[]' files, unsub IS NOT NULL bulk, box FROM messages WHERE account_id = ? AND thrid = ? AND box = ? AND draft = 0 ORDER BY date`).all(account_id, thrid, box);
  if (!ms.length) return null;
  const last = ms.at(-1), names = [];
  for (const m of ms) {
    const n = m.sent ? 'me' : (m.from_name || m.from_addr);
    if (!names.includes(n)) names.push(n);
  }
  const to = JSON.parse(last.to_json);
  const code = ms.findLast((m) => m.otp && Date.now() - m.date < 36e5);
  return {
    account: account_id, thread: thrid, id: last.id, box, date: d, last: last.date, count: ms.length,
    names, sender: ms.find((m) => !m.sent)?.from_addr || '', to: to.map((t) => t.name || t.address), onlySent: ms.every((m) => m.sent),
    subject: ms[0].subject || last.subject, snippet: last.snippet, unread: ms.some((m) => !m.seen), starred: ms.some((m) => m.starred),
    inbox: ms.some((m) => m.inbox), files: ms.some((m) => m.files), bulk: !!last.bulk,
    labels: [...new Set(ms.flatMap((m) => JSON.parse(m.labels)))], otp: code?.otp || null,
    snoozed: q('SELECT until FROM snoozes WHERE account_id = ? AND thrid = ?').get(account_id, thrid)?.until || null,
  };
}

export function publicMessage(m) {
  return {
    id: m.id, account: m.account_id, thread: m.thrid, box: m.box, date: m.date, from: { name: m.from_name, address: m.from_addr },
    replyTo: JSON.parse(m.reply_to), to: JSON.parse(m.to_json), cc: JSON.parse(m.cc_json), subject: m.subject, messageId: m.message_id, refs: m.refs,
    seen: !!m.seen, starred: !!m.starred, sent: !!m.sent, inbox: !!m.inbox, labels: JSON.parse(m.labels), snippet: m.snippet,
    attachments: JSON.parse(m.attachments), unsub: m.unsub ? JSON.parse(m.unsub) : null, unsubDone: !!m.unsub_done, otp: m.otp,
    loaded: m.body_state === 1, html: m.html || '', text: m.text || '',
    images: !!q('SELECT 1 x FROM image_senders WHERE addr = ?').get(m.from_addr),
  };
}

export function counts() {
  holdNew();
  const by = {};
  const add = (key, rows) => { for (const r of rows) (by[r.a] ||= {})[key] = r.n; };
  add('inbox', q(`SELECT m.account_id a, count(DISTINCT m.thrid) n FROM messages m WHERE m.draft = 0 AND m.seen = 0 AND ${FOLDERS.inbox} GROUP BY 1`).all());
  add('snoozed', q('SELECT account_id a, count(*) n FROM snoozes GROUP BY 1').all());
  add('spam', q("SELECT account_id a, count(DISTINCT thrid) n FROM messages WHERE box = 'spam' AND seen = 0 GROUP BY 1").all());
  add('drafts', q("SELECT a, sum(n) n FROM (SELECT account_id a, count(*) n FROM drafts GROUP BY 1 UNION ALL SELECT account_id, count(*) FROM messages WHERE draft = 1 AND box = 'all' GROUP BY 1) GROUP BY 1").all());
  add('outbox', q('SELECT account_id a, count(*) n FROM outbox WHERE scheduled = 1 OR state = \'failed\' GROUP BY 1').all());
  const tally = (key, rows) => { for (const r of rows) { const c = (by[r.account_id] ||= {}); c[key] = (c[key] || 0) + 1; } };
  tally('screen', q('SELECT account_id FROM held').all());
  tally('waiting', waiting().filter((w) => w.wait.over));
  const { work, posts } = classroom();
  tally('classes', [...work, ...posts]); // Classroom is only offered to people who get its mail
  tally('classroom', toDo(work).filter((w) => w.work.state !== 'late'));
  tally('today', today().filter((t) => t.todo !== 'wait')); // those are counted under Waiting
  return by;
}

export function contacts(text) {
  const like = `%${text.replace(/[%_]/g, '')}%`;
  return db.prepare(`SELECT address, max(name) name, sum(w) w FROM (
      SELECT from_addr address, from_name name, 1 w FROM messages WHERE sent = 0 AND unsub IS NULL AND box = 'all'
      UNION ALL SELECT json_extract(j.value, '$.address'), json_extract(j.value, '$.name'), 5 FROM messages m, json_each(m.to_json) j WHERE m.sent = 1)
    WHERE address <> '' AND (address LIKE ? OR name LIKE ?) GROUP BY lower(address) ORDER BY w DESC LIMIT 7`).all(like, like);
}
