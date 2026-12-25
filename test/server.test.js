import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { fakeGmail, raw, tempData, until } from './helpers.js';

const PORT = 4900 + (process.pid % 90), base = `http://localhost:${PORT}`;
let g, proc, log = '';
const api = async (method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, headers: { 'x-mailroom': '1', 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const state = async () => (await api('GET', '/api/state')).json;
before(async () => {
  g = await fakeGmail({ all: [{ raw: raw({ subject: 'Hello me' }), 'X-GM-LABELS': ['\\Inbox'] }] });
  proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT, MAILROOM_DATA: tempData(), MAILROOM_IMAP_HOST: '127.0.0.1', MAILROOM_IMAP_PORT: g.imapPort, MAILROOM_IMAP_SECURE: '0', MAILROOM_SMTP_HOST: '127.0.0.1', MAILROOM_SMTP_PORT: g.smtpPort, MAILROOM_SMTP_SECURE: '0' } });
  for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => (log += d));
  await until(() => log.includes('running') || proc.exitCode !== null, 'server');
  assert.equal(proc.exitCode, null, log);
});
after(() => { proc.kill(); g.close(); setTimeout(() => process.exit(), 200); });

test('other websites cannot use it', async () => {
  assert.equal((await api('POST', '/api/refresh', {}, { 'x-mailroom': '' })).status, 403);
  assert.equal((await api('GET', '/api/state', undefined, { 'sec-fetch-site': 'cross-site' })).status, 403);
  const status = await new Promise((r) => http.get({ port: PORT, host: '127.0.0.1', path: '/api/state', headers: { host: 'evil.example' } }, (x) => { x.resume(); r(x.statusCode); }));
  assert.equal(status, 403);
});
test('sample mail, then real accounts replace it', async () => {
  assert.equal((await api('POST', '/api/demo', {})).status, 200);
  assert.equal((await state()).accounts.length, 3);
  const demo = (await api('GET', '/api/threads?folder=inbox')).json.threads;
  assert.ok(demo.length > 10 && demo[0].otp === '482913');
  const bad = await api('POST', '/api/accounts', { email: 'me@gmail.com', password: 'wrong' });
  assert.equal(bad.status, 400); assert.match(bad.json.error, /did not accept/);
  for (const email of ['me@gmail.com', 'two@gmail.com']) assert.equal((await api('POST', '/api/accounts', { email, password: 'abcd abcd abcd abcd' })).status, 200);
  const s = await until(async () => { const x = await state(); return x.accounts.length === 2 && x.accounts.every((a) => a.state === 'ready') && x; }, 'both accounts');
  assert.ok(!JSON.stringify(s).includes('secret'));
  assert.notEqual(s.accounts[0].color, s.accounts[1].color);
  assert.equal((await api('GET', '/api/threads?folder=inbox')).json.threads.length, 2, 'both inboxes in one list');
  assert.equal((await api('GET', `/api/threads?folder=inbox&account=${s.accounts[0].id}`)).json.threads.length, 1);
});
test('trash and undo through the API', async () => {
  const [t] = (await api('GET', '/api/threads?folder=inbox')).json.threads;
  const { json } = await api('POST', '/api/actions', { action: 'trash', threads: [t] });
  assert.equal((await api('GET', '/api/threads?folder=trash')).json.threads.length, 1);
  await api('POST', '/api/undo', json);
  assert.equal((await api('GET', '/api/threads?folder=inbox')).json.threads.length, 2);
  assert.equal((await api('GET', '/api/threads?folder=trash')).json.threads.length, 0);
});
test('snooze hides and undo shows', async () => {
  const [t] = (await api('GET', '/api/threads?folder=inbox')).json.threads;
  const { json } = await api('POST', '/api/actions', { action: 'snooze', value: Date.now() + 1e7, threads: [t] });
  assert.equal((await api('GET', '/api/threads?folder=inbox')).json.threads.length, 1);
  assert.equal((await api('GET', '/api/threads?folder=snoozed')).json.threads.length, 1);
  await api('POST', '/api/undo', json);
  assert.equal((await api('GET', '/api/threads?folder=inbox')).json.threads.length, 2);
});
test('undo send stops the mail, otherwise it goes out once', async () => {
  const account = (await state()).accounts[0].id, payload = { to: [{ address: 'a@example.org' }], subject: 'One', html: '<p>x</p>' };
  assert.equal((await api('POST', '/api/send', { account, payload: { ...payload, to: [{ address: 'nope' }] } })).status, 400);
  const a = (await api('POST', '/api/send', { account, payload })).json;
  const back = (await api('POST', `/api/outbox/${a.id}/cancel`, {})).json;
  assert.equal(back.payload.subject, 'One');
  await api('PATCH', '/api/settings', { undoSeconds: 0 });
  await api('POST', '/api/send', { account, payload: { ...payload, subject: 'Two' } });
  await until(() => g.sent.length, 'the mail to leave');
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal(g.sent.length, 1); assert.match(g.sent[0].data, /Subject: Two/);
});
test('a mail Gmail refuses is kept, with the reason', async () => {
  const account = (await state()).accounts[0].id;
  g.close(); // no connection any more
  await new Promise((r) => setTimeout(r, 300));
  await api('POST', '/api/send', { account, payload: { to: [{ address: 'a@example.org' }], subject: 'Three', html: 'x' } });
  const [row] = await until(async () => { const { json } = await api('GET', '/api/outbox'); return json.length && json; }, 'the failed mail');
  assert.equal(row.state, 'failed'); assert.match(row.error, /Can’t reach Gmail/);
});
