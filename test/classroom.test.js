// Classroom, worked out from its mail.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { tempData } from './helpers.js';
process.env.MAILROOM_DATA = tempData();
const { q, saveBody, upsertMessage } = await import('../server/db.js');
const { readNotice, setHanded } = await import('../server/classroom.js');
const { counts, listThreads } = await import('../server/views.js');
after(() => setTimeout(() => process.exit(), 100));

const DAY = 864e5, now = Date.now();
const me = Number(q("INSERT INTO accounts (email, color, auth, created_at) VALUES ('me@gmail.com', '#112233', 'password', 0)").run().lastInsertRowid);
const day = (n) => new Date(now + n * DAY).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const url = (path) => `<https://accounts.google.com/AccountChooser?continue=https://classroom.google.com${path}?email%3Dme@gmail.com&Email=me@gmail.com>`;
const body = (head, title, path, ...rest) => `Notification settings ${url('/s')}\nNetworks BCT ${url('/c/C1')}\n${head}\n\n${title}\n${rest.join('\n')}\nSee details ${url(path)}\nPosted on 6:33 pm by Asha Rai\n\nGoogle LLC 1600 Amphitheatre Parkway`;
let n = 0;
function mail(subject, ago, text, o = {}) {
  const id = ++n, r = upsertMessage({ account_id: me, gmid: `g${id}`, thrid: `t${id}`, box: o.box || 'all', remote_box: 'all', uid: id, date: now - ago * DAY, from_name: 'Asha Rai (Classroom)', from_addr: o.from || 'no-reply@classroom.google.com',
    reply_to: '[]', to_json: '[]', cc_json: '[]', subject, message_id: '', refs: '', seen: 1, starred: 0, inbox: o.archived ? 0 : 1, sent: 0, draft: 0, important: 0, labels: '[]', size: 1, attachments: '[]', unsub: null });
  if (text !== null) saveBody(r.id, { text });
}
const list = (filter, folder = 'classroom') => listThreads({ folder, filter }).threads;
const titles = (l) => l.map((t) => [t.group, t.work.title]);

test('each kind of mail is read, with the full title and a link built from its parts', () => {
  const date = new Date(2026, 7, 4, 10).getTime();
  const a = readNotice({ subject: 'New assignment: "Lab 6 - Logistic…"', date, text: body('New assignment', 'Lab 6 - Logistic Regression', '/c/C1/a/A6/details', 'Due 14 Aug', 'Use the template.') });
  assert.deepEqual([a.kind, a.course, a.title, a.item, a.path, a.words, a.email], ['work', 'Networks BCT', 'Lab 6 - Logistic Regression', 'A6', '/c/C1/a/A6/details', 'Use the template.', 'me@gmail.com']);
  assert.equal(new Date(a.due.at).toDateString(), new Date(2026, 7, 14).toDateString());
  // Just after midnight “due tomorrow” means today, so the date in the text counts.
  const r = readNotice({ subject: "Due tomorrow: 'Lab 5'", date: new Date(2026, 7, 1, 0, 3).getTime(), text: body('Due tomorrow', 'Lab 5', '/c/C1/a/A5/submissions/by-status/and-sort-last-name/all', 'Due 1 Aug') });
  assert.equal(new Date(r.due.at).getDate(), 1);
  assert.equal(r.path, '/c/C1/a/A5/details');
  const m = readNotice({ subject: 'Marked: "Lab 5…"', date, text: `Networks BCT ${url('/c/C1')}\n\nLab 5 - CSP\n${url('/c/C1/a/A5/submissions')}\nMarked\n\nMark: 4/5\nAsha Rai marked your work.` });
  assert.deepEqual([m.kind, m.title, m.mark, m.due, m.words], ['mark', 'Lab 5 - CSP', '4/5', null, '']);
  const p = readNotice({ subject: 'New announcement: "Due dates…"', date, text: body('New announcement', 'Due dates have moved', '/c/C1/p/P1') });
  assert.deepEqual([p.kind, p.title, p.path], ['post', 'Due dates have moved', '/c/C1/p/P1']);
  const bare = readNotice({ subject: 'New assignment: "Essay"', date, text: '' });
  assert.deepEqual([bare.kind, bare.title, bare.item, bare.path], ['work', 'Essay', null, '']);
});
test('mails about one assignment become one entry, sorted by what is due', () => {
  mail('New assignment: "Two…"', 5, body('New assignment', 'Two weeks', '/c/C1/a/A1/details', `Due ${day(4)}`));
  mail('New assignment: "One"', 5, body('New assignment', 'One', '/c/C1/a/A2/details', `Due ${day(3)}`), { archived: 1 });
  mail("Due tomorrow: 'One'", 0.1, body('Due tomorrow', 'One', '/c/C1/a/A2/submissions/all', `Due ${day(1)}`));
  mail('New assignment: "Open"', 2, body('New assignment', 'Open', '/c/C1/a/A3/details'));
  mail('New assignment: "Missed"', 9, body('New assignment', 'Missed', '/c/C1/a/A4/details', `Due ${day(-3)}`));
  mail('New assignment: "Old"', 60, body('New assignment', 'Old', '/c/C1/a/A5/details', `Due ${day(-50)}`));
  mail('New assignment: "Graded"', 9, body('New assignment', 'Graded', '/c/C1/a/A6/details', `Due ${day(2)}`));
  mail('Marked: "Graded"', 1, body('', 'Graded', '/c/C1/a/A6/submissions', 'Marked', 'Mark: 5/5'));
  mail('New material: "Slides"', 1, body('New material', 'Slides', '/c/C1/m/M1/details'));
  mail('New assignment: "Not read yet"', 1, null);
  mail('New assignment: "Fake"', 1, body('New assignment', 'Fake', '/c/C1/a/A9/details'), { from: 'no-reply@classroom.google.com.evil.example' });
  mail('New assignment: "Spam"', 1, body('New assignment', 'Spam', '/c/C1/a/A8/details'), { box: 'spam' });
  assert.deepEqual(titles(list('')), [['To hand in', 'One'], ['To hand in', 'Two weeks'], ['No due date', 'Open'], ['Due date has passed', 'Missed']]);
  assert.equal(new Date(list('')[0].due.at).toDateString(), new Date(now + DAY).toDateString(), 'the newest date wins');
  assert.deepEqual(list('posts').map((t) => t.work.title), ['Slides']);
  const all = list('work');
  assert.equal(all.length, 6);
  assert.deepEqual([all.find((t) => t.work.title === 'Graded').work.state, all.find((t) => t.work.title === 'Graded').work.mark], ['marked', '5/5']);
  assert.equal(new URL(all[0].work.link).host, 'accounts.google.com');
  assert.deepEqual([counts()[me].classroom, counts()[me].classes], [3, 7]);
});
test('homework is in Today once, and leaves when it is ticked', () => {
  const homework = () => list(undefined, 'today').filter((t) => t.todo === 'class').map((t) => t.work.title);
  assert.deepEqual(homework(), ['One', 'Two weeks']);
  assert.deepEqual(list(undefined, 'today').filter((t) => t.todo === 'date'), [], 'not a second time as a date');
  setHanded(me, 'A2', true);
  assert.deepEqual(homework(), ['Two weeks']);
  assert.equal(list('work').find((t) => t.work.id === 'A2').work.state, 'handed');
  assert.equal(counts()[me].classroom, 2);
  setHanded(me, 'A2', false);
  assert.deepEqual(homework(), ['One', 'Two weeks']);
});
