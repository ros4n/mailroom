import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { fakeGmail, raw, tempData, until } from './helpers.js';

let g, M, engine, id;
const L = (...l) => ({ 'X-GM-LABELS': l });
const YATRA = '&CS8JPgkkCU0JMAk+-'; // यात्रा in the encoding Gmail uses
before(async () => {
  const t = Date.now();
  g = await fakeGmail({
    labels: ['Bills', YATRA],
    all: [
      { raw: raw({ subject: 'Old', date: t - 9e8 }), internaldate: new Date(t - 9e8), flags: ['\\Seen'], ...L('\\Inbox') },
      { raw: raw({ subject: 'Trek plan', body: 'Bring the blue tent' }), ...L('\\Inbox', YATRA), 'X-GM-THRID': '500' },
      { raw: raw({ subject: 'Re: Trek plan', from: 'me@gmail.com', to: 'asha@example.org' }), flags: ['\\Seen'], ...L('\\Sent'), 'X-GM-THRID': '500' },
      { raw: raw({ subject: 'Bill', headers: ['List-Unsubscribe: <https://x.example/u>', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click'] }), flags: ['\\Flagged'], ...L('\\Inbox', 'Bills') },
    ],
    spam: [{ raw: raw({ subject: 'Prize' }) }],
  });
  Object.assign(process.env, { MAILROOM_DATA: tempData(), MAILROOM_IMAP_HOST: '127.0.0.1', MAILROOM_IMAP_PORT: g.imapPort, MAILROOM_IMAP_SECURE: '0', MAILROOM_SMTP_HOST: '127.0.0.1', MAILROOM_SMTP_PORT: g.smtpPort, MAILROOM_SMTP_SECURE: '0' });
  M = { ...(await import('../server/db.js')), ...(await import('../server/engine.js')), ...(await import('../server/views.js')), ...(await import('../server/send.js')) };
  id = Number(M.q('INSERT INTO accounts (email, color, auth, secret) VALUES (?, ?, ?, ?)').run('me@gmail.com', '#112233', 'password', M.seal({ password: 'abcdabcdabcdabcd' })).lastInsertRowid);
  engine = new M.GmailEngine(id);
  engine.start();
  await until(() => engine.state === 'ready' && !M.q('SELECT 1 FROM messages WHERE body_state = 0').get(), 'first sync').catch((e) => { throw new Error(`${e.message}: ${engine.state} ${engine.error} ${JSON.stringify(M.q('SELECT subject, box, uid, body_state FROM messages').all())}`); });
});
after(() => { engine.stop(); g.close(); setTimeout(() => process.exit(), 200); });
const msg = (subject) => M.q('SELECT * FROM messages WHERE subject = ?').get(subject);
const remote = (box, subject) => g.box(box).messages.find((m) => String(m.raw).includes(`Subject: ${subject}\r\n`));
const settled = () => until(() => !M.q('SELECT 1 FROM ops').get() && !engine.runningOps, 'changes to reach Gmail');

test('passwords are not readable in the database', () => {
  assert.ok(!M.q('SELECT secret FROM accounts').get().secret.includes('abcd'));
});
test('first sync brings folders, threads, labels and text', () => {
  const { threads } = M.listThreads({ folder: 'inbox' });
  assert.equal(threads.length, 3);
  const trek = threads.find((t) => t.subject === 'Trek plan');
  assert.equal(trek.count, 2);
  assert.deepEqual(trek.names, ['Asha Rai', 'me']);
  assert.deepEqual(trek.labels, ['यात्रा']);
  assert.ok(trek.unread);
  assert.equal(threads.at(-1).subject, 'Old');
  assert.equal(M.listThreads({ folder: 'spam' }).threads.length, 1);
  assert.equal(M.listThreads({ folder: 'sent' }).threads.length, 1);
  assert.equal(M.listThreads({ folder: 'starred' }).threads[0].subject, 'Bill');
  assert.equal(M.listThreads({ folder: 'inbox', filter: 'newsletters' }).threads[0].subject, 'Bill');
  assert.equal(M.listThreads({ label: 'यात्रा' }).threads.length, 1);
  assert.deepEqual(M.counts()[id].inbox, 2);
});
test('search covers body text and operators', () => {
  const find = (query) => M.listThreads({ query }).threads.map((t) => t.subject);
  assert.deepEqual(find('blue tent'), ['Trek plan']);
  assert.deepEqual(find('from:asha is:starred'), ['Bill']);
  assert.deepEqual(find('subject:trek -tent'), ['Trek plan']); // the reply still matches
  assert.deepEqual(find('label:bills'), ['Bill']);
  assert.deepEqual(find('"* ("'), [], 'punctuation alone finds nothing');
  assert.doesNotThrow(() => find('" OR NOT ( subject: * a"b -'), 'search syntax cannot break the query');
});
test('read, star, archive and label reach Gmail', async () => {
  const m = msg('Bill');
  engine.change('seen', true, [m.id]);
  engine.change('star', false, [m.id]);
  engine.change('inbox', false, [m.id]);
  engine.change('label', { name: 'यात्रा', on: true }, [m.id]);
  assert.equal(msg('Bill').inbox, 0, 'changes locally at once');
  await settled();
  const r = remote('[Gmail]/All Mail', 'Bill');
  assert.ok(r.flags.includes('\\Seen') && !r.flags.includes('\\Flagged'));
  assert.ok(!r['X-GM-LABELS'].includes('\\Inbox') && r['X-GM-LABELS'].includes(YATRA));
  await engine.sync(true);
  assert.equal(msg('Bill').inbox, 0);
  assert.deepEqual(JSON.parse(msg('Bill').labels).sort(), ['Bills', 'यात्रा']);
});
test('trash moves the message and undo brings it back', async () => {
  const m = msg('Old');
  engine.change('move', 'trash', [m.id]);
  await settled();
  assert.ok(remote('[Gmail]/Trash', 'Old') && !remote('[Gmail]/All Mail', 'Old'));
  await engine.sync(true);
  assert.equal(msg('Old').box, 'trash');
  assert.equal(msg('Old').id, m.id, 'same message, not a copy');
  engine.change('move', 'all', [m.id]);
  engine.change('inbox', true, [m.id]);
  await settled();
  await engine.sync(true);
  assert.equal(msg('Old').box, 'all');
  assert.equal(msg('Old').inbox, 1);
  assert.ok(remote('[Gmail]/All Mail', 'Old')['X-GM-LABELS'].includes('\\Inbox'));
});
test('delete forever removes only that message', async () => {
  engine.change('delete', null, [msg('Prize').id]);
  await settled();
  assert.equal(g.box('[Gmail]/Spam').messages.length, 0);
  assert.ok(g.box('[Gmail]/All Mail').messages.length >= 4);
});
test('changes made elsewhere show up here', async () => {
  const r = remote('[Gmail]/All Mail', 'Trek plan');
  r.flags.push('\\Seen');
  r['X-GM-LABELS'] = r['X-GM-LABELS'].filter((l) => l !== '\\Inbox');
  await engine.sync(true);
  assert.equal(msg('Trek plan').seen, 1);
  assert.equal(msg('Trek plan').inbox, 0);
});
test('new mail arrives by push, with its code, and wakes a snoozed thread', async () => {
  M.q('INSERT INTO snoozes VALUES (?, ?, ?)').run(id, '500', Date.now() + 1e9);
  const got = [];
  M.bus.on('mail', (m) => got.push(m));
  const add = (subject, body, extra) => g.server.appendMessage(g.box('[Gmail]/All Mail'), [], new Date(), raw({ subject, body }), false, extra);
  add('Your login', 'Your verification code is 664201', { 'X-GM-LABELS': ['\\Inbox'], 'X-GM-THRID': '500' });
  await until(() => got.length, 'the push', 8000);
  assert.equal(got[0].otp, '664201');
  assert.equal(got[0].from, 'Asha Rai');
  assert.ok(!M.q('SELECT 1 FROM snoozes').get());
});
test('a new sender causes no notification, and a blocked one lands in the bin in Gmail too', async () => {
  const got = [];
  M.bus.on('mail', (m) => got.push(m));
  M.setSetting('screenSince', Date.now() - 6e4);
  M.q('UPDATE accounts SET created_at = ?').run(Date.now() - 6e4);
  const add = (subject, from) => g.server.appendMessage(g.box('[Gmail]/All Mail'), [], new Date(), raw({ subject, from }), false, { 'X-GM-LABELS': ['\\Inbox'] });
  add('Stranger one', 'New Person <new@stranger.example>');
  await until(() => got.length, 'the push', 8000);
  assert.equal(got[0].notify, false);
  assert.deepEqual(M.listThreads({ folder: 'screen' }).threads.map((t) => t.subject), ['Stranger one']);
  assert.ok(!M.listThreads({ folder: 'inbox' }).threads.some((t) => t.subject === 'Stranger one'));
  M.q("INSERT INTO senders VALUES ('new@stranger.example', 'block', 1)").run();
  add('Stranger two', 'New Person <new@stranger.example>');
  await until(() => msg('Stranger two')?.box === 'trash', 'the bin', 8000);
  await settled();
  assert.ok(remote('[Gmail]/Trash', 'Stranger two') && !remote('[Gmail]/All Mail', 'Stranger two'));
  assert.equal(got.length, 1);
});
test('Gmail search finds mail that is not stored here', async () => {
  M.q('DELETE FROM messages WHERE subject = ?').run('Old');
  const ids = await engine.search('subject:Old');
  assert.equal(M.listThreads({ ids }).threads[0].subject, 'Old');
});
test('sends mail with thread headers and attachments, and hides Bcc', async () => {
  const account = M.q('SELECT * FROM accounts').get();
  await M.deliver(account, {
    to: [{ address: 'asha@example.org', name: 'Asha' }], bcc: [{ address: 'secret@example.org' }], subject: 'Hi', html: '<p>Hello <b>there</b></p>',
    inReplyTo: '<a@b>', refs: '<0@b>', files: [{ name: 'n.txt', type: 'text/plain', data: Buffer.from('file!').toString('base64') }],
  }, engine);
  const { data, to } = g.sent.at(-1);
  assert.deepEqual(to, ['asha@example.org', 'secret@example.org']);
  assert.match(data, /In-Reply-To: <a@b>/); assert.match(data, /References: <0@b> <a@b>/); assert.match(data, /filename=n.txt/);
  assert.ok(!data.includes('secret@example.org'));
});
test('a wrong password asks for a new sign-in instead of retrying', async () => {
  await assert.rejects(M.testLogin({ user: 'me@gmail.com', pass: 'nope' }), (e) => /did not accept/.test(M.explain(e)));
});
