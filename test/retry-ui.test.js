// The page says when the next try is, and lets the user skip the wait.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { chromium } from 'playwright';
import { fakeGmail, raw, tempData, until } from './helpers.js';

const PORT = 5400 + (process.pid % 90), url = `http://localhost:${PORT}`, errors = [], wires = new Set(), L = { 'X-GM-LABELS': ['\\Inbox'] };
let g, proc, proxy, browser, page, online = true, log = '';
before(async () => {
  g = await fakeGmail({ all: [{ raw: raw({ subject: 'First' }), ...L }] });
  proxy = net.createServer((a) => {
    if (!online) return a.destroy();
    const b = net.connect(g.imapPort, '127.0.0.1');
    a.pipe(b); b.pipe(a); wires.add(a);
    for (const s of [a, b]) { s.on('error', () => {}); s.on('close', () => { a.destroy(); b.destroy(); wires.delete(a); }); }
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT, MAILROOM_DATA: tempData(), MAILROOM_IMAP_HOST: '127.0.0.1', MAILROOM_IMAP_PORT: proxy.address().port, MAILROOM_IMAP_SECURE: '0' } });
  for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => (log += d));
  await until(() => log.includes('running'), 'server');
  const r = await fetch(`${url}/api/accounts`, { method: 'POST', headers: { 'x-mailroom': '1', 'content-type': 'application/json' }, body: JSON.stringify({ email: 'me@gmail.com', password: 'abcdabcdabcdabcd' }) });
  assert.equal(r.status, 200);
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 880 } });
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(url);
  await page.locator('.row', { hasText: 'First' }).waitFor();
});
after(async () => { await browser?.close(); proc.kill(); proxy.close(); g.close(); setTimeout(() => process.exit(), 200); });
const cut = () => { online = false; for (const w of wires) w.destroy(); };
const arrive = (subject) => g.server.appendMessage(g.box('[Gmail]/All Mail'), [], new Date(), raw({ subject }), false, L);
const banner = () => page.locator('.notice.bad');

test('counts down while Gmail is away, and "Try now" brings the mail in', async () => {
  cut();
  await page.getByText(/Trying again in \d+ seconds?\./).waitFor();
  await until(async () => /in (6|7|8|9|10) seconds/.test(await banner().textContent().catch(() => '')), 'a longer wait', 15_000);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  arrive('Back again');
  online = true;
  const from = Date.now();
  await page.getByRole('button', { name: 'Try now' }).click();
  await page.locator('.row', { hasText: 'Back again' }).waitFor();
  assert.ok(Date.now() - from < 4000, 'did not wait for the countdown');
  await until(async () => (await banner().count()) === 0, 'the warning to go away');
});
test('tries at once when the browser says the internet is back', async () => {
  cut();
  await until(async () => /in (6|7|8|9|10) seconds/.test(await banner().textContent().catch(() => '')), 'a longer wait', 15_000);
  arrive('Online event');
  online = true;
  const from = Date.now();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.locator('.row', { hasText: 'Online event' }).waitFor();
  assert.ok(Date.now() - from < 4000, 'did not wait for the countdown');
  assert.deepEqual(errors, []);
});
