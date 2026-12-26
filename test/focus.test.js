// New senders, waiting and Today, on mail put straight into the database.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { tempData } from './helpers.js';
process.env.MAILROOM_DATA = tempData();
const { q, saveBody, setSetting, upsertMessage } = await import('../server/db.js');
const { putMark, setMark, setSender, today, waiting } = await import('../server/focus.js');
const { counts, listThreads } = await import('../server/views.js');
after(() => setTimeout(() => process.exit(), 100));

const DAY = 864e5, now = Date.now(), SINCE = now - 30 * DAY;
const account = (email) => Number(q("INSERT INTO accounts (email, color, auth, created_at) VALUES (?, '#112233', 'password', ?)").run(email, SINCE).lastInsertRowid);
const me = account('me.name@gmail.com'), two = account('two@college.example');
setSetting('screenSince', SINCE);
let n = 0;
function mail(o) {
  const id = ++n, sent = o.sent ? 1 : 0;
  const r = upsertMessage({ account_id: o.account || me, gmid: `g${id}`, thrid: o.th || `t${id}`, box: o.box || 'all', remote_box: 'all', uid: id, date: now - (o.ago ?? 1) * DAY, from_name: '', from_addr: sent ? 'me.name@gmail.com' : o.from,
    reply_to: '[]', to_json: JSON.stringify((o.to || (sent ? [] : ['me.name@gmail.com'])).map((address) => ({ name: '', address }))), cc_json: '[]', subject: o.subject || `Mail ${id}`, message_id: '', refs: '',
    seen: 1, starred: 0, inbox: sent || o.archived ? 0 : 1, sent, draft: 0, important: 0, labels: '[]', size: 1, attachments: '[]', unsub: o.bulk ? '{}' : null });
  saveBody(r.id, { text: o.text || 'Hello.', otp: o.otp });
  return `t${id}`;
}
const known = (...l) => l.forEach((a) => setSender(a, 'allow'));
const subjects = (folder, extra = {}) => listThreads({ folder, ...extra }).threads.map((t) => t.subject);
const reset = () => { for (const t of ['messages', 'senders', 'marks', 'snoozes']) q(`DELETE FROM ${t}`).run(); };

test('only people who never wrote before are held back', () => {
  reset();
  mail({ from: 'old@a.example', ago: 40, subject: 'Long ago' });
  mail({ from: 'old@a.example', subject: 'Known' });
  mail({ from: 'OLD@a.example', subject: 'Known, in capitals' });
  mail({ from: 'new@b.example', subject: 'Stranger' });
  mail({ from: 'code@c.example', subject: 'Code', otp: '123456' });
  mail({ from: 'no-reply@accounts.google.com', subject: 'Security alert' });
  mail({ sent: 1, to: ['asha@firm.example', 'ravi@gmail.com'], ago: 3, subject: 'Application' });
  mail({ from: 'hr@firm.example', subject: 'Colleague of someone I wrote to' });
  mail({ from: 'other@gmail.com', subject: 'Also on Gmail, still a stranger' });
  assert.deepEqual(subjects('screen').sort(), ['Also on Gmail, still a stranger', 'Stranger']);
  assert.equal(subjects('inbox').length, 6);
  assert.equal(counts()[me].screen, 2);
  assert.ok(subjects('all').includes('Stranger'), 'still in All mail');
  assert.equal(listThreads({ query: 'subject:stranger' }).threads.length, 2, 'and in search');
  known('new@b.example');
  assert.ok(subjects('inbox').includes('Stranger'));
  setSetting('prefs', { screen: false });
  assert.deepEqual(subjects('screen'), []);
  setSetting('prefs', {});
});
test('someone who has written to one account is known to all of them', () => {
  reset();
  mail({ account: two, from: 'x@d.example', ago: 60 });
  mail({ from: 'x@d.example', subject: 'Hello again' });
  assert.deepEqual(subjects('screen'), []);
});
test('waiting: a question or a first mail, until a person answers', () => {
  reset();
  const app = mail({ sent: 1, to: ['hr@firm.example'], ago: 6, subject: 'Application' });
  mail({ from: 'no-reply@firm.example', th: app, ago: 5.9, subject: 'We got your application', text: 'Thank you!' });
  mail({ sent: 1, to: ['kim@e.example'], ago: 2, subject: 'Still early' });
  mail({ from: 'lee@e.example', th: 'chat', ago: 8, subject: 'Chat' });
  mail({ sent: 1, th: 'chat', to: ['lee@e.example'], ago: 7, subject: 'Re: Chat', text: 'Thanks!\n\nOn Mon, Lee wrote:\n> Is that fine?' });
  mail({ from: 'lee@e.example', th: 'ask', ago: 8, subject: 'Ask' });
  mail({ sent: 1, th: 'ask', to: ['lee@e.example'], ago: 7, subject: 'Re: Ask', text: 'Which day suits you?' });
  mail({ sent: 1, to: ['me.name+notes@gmail.com', 'two@college.example'], ago: 6, subject: 'Note to self' });
  mail({ sent: 1, to: ['no-reply@f.example'], ago: 6, subject: 'To a robot' });
  mail({ sent: 1, to: ['far@g.example'], ago: 50, subject: 'Too long ago' });
  mail({ sent: 1, to: ['dan@h.example'], ago: 6, subject: 'Answered in a new mail' });
  mail({ from: 'dan@h.example', ago: 5, subject: 'About your mail' });
  mail({ sent: 1, to: ['bad@i.example'], ago: 6, th: 'bounce', subject: 'Bounced' });
  mail({ from: 'mailer-daemon@googlemail.com', ago: 5.9, th: 'bounce', subject: 'Delivery failed' });
  const list = listThreads({ folder: 'waiting' }).threads;
  assert.deepEqual(list.map((t) => [t.subject, t.group]), [['Application', 'Time to follow up'], ['Ask', 'Time to follow up'], ['Still early', 'Still early']]);
  assert.equal(counts()[me].waiting, 2);
  // Stop, undo, wait longer.
  const old = setMark(me, app, 'wait', 0);
  assert.equal(waiting().length, 2);
  putMark(me, app, 'wait', old);
  assert.equal(waiting().length, 3);
  setMark(me, app, 'wait', now + 3 * DAY);
  assert.equal(waiting().find((w) => w.thrid === app).wait.over, false);
  // The user asked for a reminder on something that would not count by itself.
  setMark(me, 'chat', 'wait', now - 1);
  assert.ok(waiting().find((w) => w.thrid === 'chat').wait.over);
  mail({ from: 'lee@e.example', th: 'chat', ago: 0, subject: 'Re: Chat' });
  assert.equal(waiting().find((w) => w.thrid === 'chat'), undefined, 'answered');
});
test('today: codes, dates, replies owed, silence, parcels, each mail once', () => {
  reset();
  known('a@x.example', 'b@x.example', 'no-reply@x.example', 'shop@x.example');
  const plain = (d) => new Date(now + d * DAY).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  mail({ from: 'no-reply@x.example', ago: 0.01, subject: 'Code', otp: '111222' });
  const both = mail({ from: 'a@x.example', subject: 'Date and question', text: `Can you send it by ${plain(3)}?` });
  mail({ from: 'a@x.example', th: 'moved', ago: 3, subject: 'Meeting', text: `The meeting is on ${plain(2)}.` });
  mail({ from: 'a@x.example', th: 'moved', ago: 2, subject: `Re: Meeting moved to ${plain(5)}`, text: `The meeting has moved to ${plain(5)}, 10:15 am.` });
  mail({ from: 'a@x.example', subject: 'Far away', text: `Due ${plain(40)}.` });
  const ask = mail({ from: 'b@x.example', subject: 'Question', text: 'Do you still have the blue tent?' });
  mail({ from: 'b@x.example', subject: 'Not to me', text: 'Do you agree?', to: ['group@x.example'] });
  mail({ from: 'b@x.example', subject: 'Archived', text: 'Do you agree?', archived: 1 });
  mail({ from: 'stranger@y.example', subject: 'Held', text: 'Do you agree?' });
  mail({ from: 'shop@x.example', subject: 'Your order has shipped', bulk: 1 });
  mail({ from: 'shop@x.example', subject: 'Big sale', bulk: 1, text: `40% off, ends ${plain(1)}. Ready?` });
  mail({ sent: 1, to: ['c@z.example'], ago: 9, subject: 'Silence' });
  const get = () => listThreads({ folder: 'today' }).threads.map((t) => [t.todo, t.subject]);
  // The list shows the subject of the first mail.
  const want = [['code', 'Code'], ['date', 'Date and question'], ['date', 'Meeting'], ['reply', 'Question'], ['wait', 'Silence'], ['parcel', 'Your order has shipped']];
  assert.deepEqual(get(), want);
  assert.equal(today().find((t) => t.thrid === both).owed, true);
  assert.equal(new Date(today().find((t) => t.thrid === 'moved').due.at).toDateString(), new Date(now + 5 * DAY).toDateString(), 'the newer date');
  assert.equal(today().find((t) => t.thrid === 'moved').due.timed, true, 'with its time');
  assert.equal(counts()[me].today, 5);
  assert.deepEqual(today(two), []);
  // Done goes away, comes back with a new mail, and snoozed mail waits.
  setMark(me, ask, 'today', 1);
  assert.deepEqual(get(), want.filter((x) => x[1] !== 'Question'));
  mail({ from: 'b@x.example', th: ask, ago: 0, subject: 'Re: Question', text: 'So, do you?' });
  assert.equal(get().length, want.length);
  q('INSERT INTO snoozes VALUES (?, ?, ?)').run(me, ask, now + DAY);
  assert.equal(get().length, want.length - 1);
});
test('a long silence does not fill the whole page', () => {
  reset();
  for (let i = 0; i < 9; i++) mail({ sent: 1, to: [`p${i}@z.example`], ago: 6 + i });
  const list = listThreads({ folder: 'today' }).threads;
  assert.equal(list.length, 5); assert.equal(list[0].group, 'No answer yet (5 of 9)');
});
