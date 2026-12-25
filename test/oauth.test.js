// The whole Google sign-in, with stand-ins for Google's token server and Gmail.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { fakeGmail, raw, tempData, until } from './helpers.js';

const PORT = 5100 + (process.pid % 90), base = `http://localhost:${PORT}`, asked = [];
let g, proc, tokens, log = '';
const api = async (method, path, body) => { const r = await fetch(base + path, { method, headers: { 'x-mailroom': '1', 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, json: await r.json() }; };
const callback = async (q) => decodeURIComponent((await fetch(`${base}/oauth/callback?${new URLSearchParams(q)}`, { redirect: 'manual' })).headers.get('location'));
before(async () => {
  g = await fakeGmail({ all: [{ raw: raw({ subject: 'Hello' }), 'X-GM-LABELS': ['\\Inbox'] }] });
  const idToken = `x.${Buffer.from(JSON.stringify({ email: 'me@gmail.com' })).toString('base64url')}.x`;
  tokens = http.createServer(async (q, r) => {
    let b = ''; for await (const c of q) b += c;
    asked.push(Object.fromEntries(new URLSearchParams(b)));
    r.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'good-token', expires_in: 3600, refresh_token: 'lasting', id_token: idToken, scope: 'openid https://mail.google.com/' }));
  });
  await new Promise((r) => tokens.listen(0, '127.0.0.1', r));
  proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT, MAILROOM_DATA: tempData(), MAILROOM_TOKEN_URL: `http://127.0.0.1:${tokens.address().port}`, MAILROOM_IMAP_HOST: '127.0.0.1', MAILROOM_IMAP_PORT: g.imapPort, MAILROOM_IMAP_SECURE: '0' } });
  for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => (log += d));
  await until(() => log.includes('running'), 'server');
});
after(() => { proc.kill(); g.close(); tokens.close(); setTimeout(() => process.exit(), 200); });

test('Google sign-in adds the account and brings in its mail', async () => {
  assert.equal((await api('POST', '/api/oauth', { id: 'nonsense', secret: 's' })).status, 400);
  assert.equal((await api('POST', '/api/oauth', { id: 'abc.apps.googleusercontent.com', secret: 'shh' })).status, 200);
  const u = new URL((await api('POST', '/api/oauth/start', {})).json.url), p = u.searchParams;
  assert.equal(u.origin, 'https://accounts.google.com');
  assert.equal(p.get('redirect_uri'), `${base}/oauth/callback`);
  assert.equal(p.get('access_type'), 'offline');
  assert.match(await callback({ state: 'made-up', code: 'c' }), /no longer valid/);
  assert.equal(asked.length, 0, 'a forged link never reaches Google');
  assert.equal(await callback({ state: p.get('state'), code: 'c' }), '/?added=me@gmail.com');
  assert.equal(createHash('sha256').update(asked[0].code_verifier).digest('base64url'), p.get('code_challenge'));
  await until(async () => (await api('GET', '/api/state')).json.accounts[0]?.state === 'ready', 'the first sync');
  assert.equal(asked.at(-1).refresh_token, 'lasting');
  assert.equal((await api('GET', '/api/threads')).json.threads[0].subject, 'Hello');
  assert.match(await callback({ state: p.get('state'), code: 'c' }), /no longer valid/, 'a link works once');
});
test('cancelling on the Google page is explained', async () => { assert.match(await callback({ error: 'access_denied' }), /cancelled/); });
