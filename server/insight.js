// Works out what a mail wants from you, with plain rules that run on this computer.
const DAY = 864e5;

/** What the sender wrote, without quoted replies, forwarded mail or a signature. */
export function ownWords(text) {
  let t = (text || '').slice(0, 20_000).replace(/\r/g, '');
  t = t.replace(/^On [\s\S]{5,240}?\bwrote:[ \t]*\n+(?=>)/gm, '').split('\n').filter((l) => !l.startsWith('>')).join('\n');
  const cut = [/^On [\s\S]{5,240}?\bwrote:/m, /^-{2,} ?(?:Original|Forwarded) /m, /^From: .+\n(?:Sent|Date|To): /m, /^_{8,}/m, /^-- ?$/m]
    .map((re) => t.search(re)).filter((i) => i >= 0);
  return (cut.length ? t.slice(0, Math.min(...cut)) : t).trim();
}

const ASKS = /\b(?:let me know|get back to me|waiting (?:for|to hear)|look(?:ing)? forward to (?:hearing|your)|(?:please|kindly) (?:reply|respond|confirm|send|share|check|review|let|advise|tell|fill|provide|submit)|could you|can you|would you|rsvp|reply with|your (?:thoughts|feedback|availability))\b/i;
export const asks = (words) => /\?(?=[\s"”')]|$)/.test(words.replace(/https?:\/\/\S+/g, ' ')) || ASKS.test(words);

export const isRobot = (address) => /no[-_.]?reply|do[-_.]?not[-_.]?reply/i.test(address)
  || /^(?:notif\w*|alerts?|news(?:letters?)?|updates?|mailer(?:-daemon)?|postmaster|marketing|promo\w*|deals|offers|billing|receipts?|security|automated)(?:[-+._]\w+)*@/i.test(address);
/** Designed mail from a company, for senders that leave out the mailing list header. */
export const isMailing = (text) => /\bunsubscribe\b|\bunmonitored (?:inbox|mailbox|address)\b|\bdo not reply to this (?:e-?mail|message)\b/i.test(text) || (text.match(/\[https?:\/\/[^\]\s]+\]/g) || []).length >= 8;
export const isBounce = (address) => /^(?:mailer-daemon|postmaster)@/i.test(address);
export const isAutoReply = (subject) => /^(?:automatic reply|auto(?:matic)?[- ]?(?:reply|response)|out of office)\b/i.test(subject);

const PARCEL = /\b(?:out for delivery|arriv(?:es|ing) (?:today|tomorrow)|(?:has|have|been|was) (?:shipped|dispatched)|ready for (?:pick-?up|collection)|delivery (?:is )?(?:today|tomorrow|scheduled))\b/i;
export const isParcel = (subject, words) => PARCEL.test(`${subject}\n${words.slice(0, 600)}`);

// --- Dates ---------------------------------------------------------------------
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'], DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MON = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';
const WD = 'Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:rs?(?:day)?)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?';
const DATE = new RegExp([
  `\\b(?:(?:${WD}),?\\s+)?(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MON})\\b\\.?(?:,?\\s+(20\\d\\d)\\b)?|(${MON})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(20\\d\\d)\\b)?)`,
  '\\b(20\\d\\d)-(\\d\\d)-(\\d\\d)\\b', '\\b(\\d{1,2})[/.](\\d{1,2})[/.](20\\d\\d)\\b',
  `\\b(?:(next)\\s+)?(${WD})\\b`, '\\b([Tt]oday|[Tt]onight|[Tt]omorrow)\\b', '\\bend of (?:the |this )?(day|week|month)\\b',
].join('|'), 'g');
// "by" and "before" must sit right next to the date; "deadline" may be a few words away.
const NEAR = /\b(?:by|before|until|till|no later than)\b[\s:]*(?:(?:the|this|next|coming|on|midnight|noon|of|\d{1,2}(?::\d\d)?\s*(?:am|pm))[\s,]+)*$/i;
const LOOSE = /\b(?:due|deadline|last (?:date|day)|expires?|expiring|ends?|closes?|closing|moved to|scheduled|interview|exam|meeting|appointment|viva|defen[cs]e|presentation|starts?|begins?|rsvp|submit)\b[^,;]{0,30}$/i;
const AFTER = /^\s*(?:is|are)? ?(?:the )?(?:deadline|last (?:date|day)|due)\b/i;
// Mailing lists and automatic senders are full of dates, so they have to be clearer about it.
const STRONG = /\b(?:deadline|due|submi\w+|assignment|exam|interview|last (?:date|day)|pay(?:able|ment)? (?:by|before)|expires?|appointment|viva|defen[cs]e)\b/i;
const PROMO = /\d ?% ?off|\b(?:sale|offers?|discount|deals?|coupon|voucher|save \d+|free trial|subscribe)\b/i;

const tidy = (text) => text.replace(new RegExp(`\\b(${MON})-(\\d{1,2})\\b`, 'g'), '$1 $2').replace(new RegExp(`\\b(\\d{1,2})-(${MON})\\b-?`, 'g'), '$1 $2 ') // Dec-21 and 21-Dec-2026
  .replace(/\b([ap])\.m\b\.?/gi, '$1m')
  .replace(/\b(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|april|june|july|august|september|october|november|december)\b/gi, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
  .replace(/[ \t]*\n[ \t]*/g, '\n').replace(/([^\n])\n(?!\n)/g, '$1 ').replace(/\n+/g, '\n');

function dayOf(m, base) {
  const make = (y, mo, d) => { const t = new Date(y, mo, d); return t.getMonth() === mo && t.getDate() === d ? t : null; };
  const plus = (n) => new Date(base.getFullYear(), base.getMonth(), base.getDate() + n);
  const thisYear = base.getFullYear(), sane = (y) => y >= thisYear && y <= thisYear + 1; // also skips Bikram Sambat years
  const month = m[2] || m[4];
  if (month) {
    const mo = MONTHS.indexOf(month.slice(0, 3).toLowerCase()), d = Number(m[1] || m[5]), y = Number(m[3] || m[6]);
    if (y) return sane(y) ? make(y, mo, d) : null;
    const t = make(thisYear, mo, d), next = make(thisYear + 1, mo, d);
    if (t && t >= base - 7 * DAY) return t;
    return next && next - base < 183 * DAY ? next : null; // long past, rather than almost a year away
  }
  if (m[7]) return sane(+m[7]) ? make(+m[7], m[8] - 1, +m[9]) : null;
  if (m[12]) {
    let [d, mo] = [+m[10], +m[11]];
    if (mo > 12) [d, mo] = [mo, d]; else if (d <= 12 && d !== mo) return null; // 3/4 could be March or April
    return sane(+m[12]) ? make(+m[12], mo - 1, d) : null;
  }
  if (m[14]) {
    const ahead = (DAYS.indexOf(m[14].slice(0, 3).toLowerCase()) - base.getDay() + 7) % 7 || 7;
    const sunday = (7 - base.getDay()) % 7; // days left in this week, Monday to Sunday
    return plus(m[13] && ahead <= sunday ? ahead + 7 : ahead);
  }
  if (m[15]) return plus(/tomorrow/i.test(m[15]) ? 1 : 0);
  if (m[16] === 'month') return new Date(thisYear, base.getMonth() + 1, 0);
  return plus(m[16] === 'week' ? (5 - base.getDay() + 7) % 7 : 0);
}
const TIME_LABEL = new RegExp(`^[\\])*\\s]*(?:,?\\s*(?:${WD})\\b)?[\\s*,•-]*(?:due |closing |end )?time\\s*:[\\s*]*`, 'i'); // “Due date: 21 Dec, Due time: 4 pm”
function timeOf(before, after) {
  after = after.replace(TIME_LABEL, ' at ');
  const a = after.match(/^,?\s*(?:(at|@|by|from|before|-|–)\s*)?(\d{1,2})(?:[:.](\d\d))?\s*(am|pm)?\b/i);
  const b = before.match(/(?:^|\s)()(\d{1,2})(?::(\d\d))?\s*(am|pm)\s*(?:on|this|,)?\s*(?:the\s+)?$/i);
  const t = a && (a[3] || a[4] || /^(?:at|@)$/i.test(a[1] || '')) ? a : b;
  if (!t) return null;
  let h = Number(t[2]);
  const min = Number(t[3] || 0), half = t[4]?.toLowerCase();
  if (half) h = (h % 12) + (half === 'pm' ? 12 : 0); else if (h > 0 && h < 7) h += 12; // "at 1" is after lunch
  return h < 24 && min < 60 ? { h, min } : null;
}

/** Deadlines and appointments: [{ at, timed, text }]. Relative days count from when the mail was sent. */
export function findDates(text, sentAt, strict = false) {
  const s = tidy(text), base = new Date(sentAt), out = [];
  for (const m of s.matchAll(DATE)) {
    const day = dayOf(m, base);
    if (!day) continue;
    const i = m.index, end = i + m[0].length;
    const from = Math.max(...['. ', '! ', '? ', '\n'].map((x) => { const k = s.lastIndexOf(x, i - 1); return k < 0 || i === 0 ? 0 : k + x.length; }));
    const stop = s.slice(end).search(/[.!?](?=\s|$)|\n/), sentence = s.slice(from, stop < 0 ? undefined : end + stop + 1).trim();
    const before = s.slice(Math.max(from, i - 70), i), after = s.slice(end, end + 60), time = timeOf(before, after);
    if (!(NEAR.test(before) || LOOSE.test(before) || AFTER.test(after) || (time && !strict))) continue;
    if (strict && (!STRONG.test(sentence) || PROMO.test(sentence))) continue;
    if (time) day.setHours(time.h, time.min);
    const at = day.getTime();
    if (time ? at <= sentAt : at + DAY <= sentAt) continue;
    out.push({ at, timed: !!time, text: sentence.length > 160 ? `${sentence.slice(0, 159)}…` : sentence });
  }
  return out;
}
