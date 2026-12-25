// Drives the built page in a real browser against the fake Gmail server.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { chromium } from 'playwright';
import { fakeGmail, raw, tempData, until } from './helpers.js';

const PORT = 5000 + (process.pid % 90), url = `http://localhost:${PORT}`;
let g, proc, browser, page, log = '';
// A real tracker: what counts is whether a request ever reaches it.
const hits = [];
const tracker = http.createServer((q, r) => { hits.push(q.url); r.writeHead(200, { 'content-type': 'image/gif' }).end(Buffer.from('R0lGODlhAQABAAAAACw=', 'base64')); });
await new Promise((r) => tracker.listen(0, '127.0.0.1', r));
const T = `http://127.0.0.1:${tracker.address().port}`;
const evil = `<html><head><style>@import url(${T}/s.css);body{color:red;background:url(${T}/css.gif)}</style><meta http-equiv="refresh" content="0;url=${T}/refresh"></head><body onload="parent.pwned=1">
<p id="t">Dear customer</p><script>parent.pwned=2</script><img src=x onerror="parent.pwned=3"><img src="${T}/p.gif"><img src="${T}/pixel.gif" width="1" height="1"><img src="${T}/hidden.gif" style="display:none"><img src="${T}/tiny.gif" style="width:1px;height:1px"><div style="background:url(${T}/bg.gif)">x</div><svg onload="parent.pwned=4"></svg>
<a id="a" href="javascript:parent.pwned=5">click</a><form action="https://evil.example"><input name=password></form><iframe src="${T}/frame"></iframe><a id="b" href="https://ok.example">fine</a></body></html>`;
const errors = [];
before(async () => {
  const mail = (subject, extra = {}, more = {}) => ({ raw: raw({ subject, ...extra }), 'X-GM-LABELS': ['\\Inbox'], ...more });
  g = await fakeGmail({ labels: ['Bills'], all: [mail('First'), mail('Second', { body: 'A note about mangoes', from: 'Ravi KC <ravi@example.org>' }), mail('Third'), mail('Evil', { type: 'text/html', body: evil }), mail('<img src=x onerror=window.pwned=9>')] });
  proc = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT, MAILROOM_DATA: tempData(), MAILROOM_IMAP_HOST: '127.0.0.1', MAILROOM_IMAP_PORT: g.imapPort, MAILROOM_IMAP_SECURE: '0', MAILROOM_SMTP_HOST: '127.0.0.1', MAILROOM_SMTP_PORT: g.smtpPort, MAILROOM_SMTP_SECURE: '0' } });
  for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => (log += d));
  await until(() => log.includes('running'), 'server');
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1400, height: 880 } });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept());
});
after(async () => { tracker.close(); await browser?.close(); proc.kill(); g.close(); setTimeout(() => process.exit(), 200); });
const row = (t) => page.locator('.row', { hasText: t });
const mark = (n, on = true) => until(() => { const m = g.box('[Gmail]/All Mail').messages.find((x) => String(x.raw).includes(`Subject: ${n}\r\n`)); return m && m['X-GM-LABELS'].includes('\\Inbox') === on; }, `${n} in Gmail`);

test('add an account: a wrong password explains itself, the right one fills the inbox', async () => {
  await page.goto(url);
  // Trying the sample mail must never hide the way to log in.
  await page.getByRole('button', { name: 'Try it with sample mail' }).click();
  await page.getByText('This is sample mail.').waitFor();
  await page.getByRole('button', { name: 'Remove sample mail' }).click();
  await page.getByRole('button', { name: 'Try it with sample mail' }).click();
  await page.getByRole('button', { name: 'Add your Gmail' }).click();
  await page.getByLabel('Gmail address').fill('me@gmail.com');
  await page.getByLabel('App password').fill('wrong');
  await page.locator('dialog').getByRole('button', { name: 'Add account' }).click();
  await page.getByText('Google did not accept this sign-in').waitFor();
  await page.getByLabel('App password').fill('abcd abcd abcd abcd');
  await page.locator('dialog').getByRole('button', { name: 'Add account' }).click();
  await until(async () => (await page.locator('.row').count()) === 5, 'five mails');
  assert.equal(await page.locator('dialog').count(), 0);
  assert.equal(await page.getByText('This is sample mail.').count(), 0);
  await page.getByRole('button', { name: 'Add account' }).waitFor();
});
test('a hostile mail cannot run code, load trackers or show forms', async () => {
  await row('Evil').locator('.row-main').click();
  const f = page.frameLocator('.mail-body iframe');
  await f.locator('#t').waitFor();
  assert.equal(await f.locator('script, form, input, iframe, meta[http-equiv=refresh]').count(), 0);
  assert.equal(await f.locator('#a').getAttribute('href'), null);
  assert.equal(await f.locator('#b').getAttribute('rel'), 'noopener noreferrer');
  await f.locator('#a').click();
  await page.getByText('Pictures are hidden').waitFor();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  assert.deepEqual(hits, [], 'nothing reaches the sender');
  await page.getByRole('button', { name: 'Show pictures' }).click();
  await until(() => hits.includes('/p.gif'), 'the picture, once allowed');
  assert.ok(!hits.some((h) => /s\.css|refresh|frame/.test(h)), 'only pictures are ever loaded');
  assert.ok(!hits.some((h) => /pixel|hidden|tiny/.test(h)), 'invisible pictures never load');
});
test('keyboard: open, archive, undo', async () => {
  await row('Third').locator('.row-main').click();
  await page.keyboard.press('e');
  await page.getByText('Archived').waitFor();
  await until(async () => (await row('Third').count()) === 0, 'the row to go');
  await mark('Third', false);
  await page.keyboard.press('z');
  await row('Third').waitFor();
  await mark('Third', true);
});
test('select two and move them to the bin, then undo', async () => {
  for (const t of ['First', 'Third']) { await row(t).hover(); await row(t).locator('input').check(); }
  await page.getByText('2 selected').waitFor();
  await page.getByRole('button', { name: 'Move to bin' }).first().click();
  await until(async () => (await page.locator('.row').count()) === 3, 'two fewer');
  await page.getByRole('button', { name: 'Undo' }).click();
  await until(async () => (await page.locator('.row').count()) === 5, 'both back');
});
test('search finds words inside a mail', async () => {
  await page.keyboard.press('Escape');
  await page.getByLabel('Search mail').fill('mango');
  await page.keyboard.press('Enter');
  await until(async () => (await page.locator('.row').count()) === 1, 'one result');
  await page.getByRole('button', { name: 'Search older mail in Gmail' }).waitFor();
  await page.getByLabel('Search mail').press('Escape');
  await until(async () => (await page.locator('.row').count()) === 5, 'the inbox again');
});
test('snooze from the reader', async () => {
  await row('First').locator('.row-main').click();
  await page.keyboard.press('b');
  await page.getByRole('button', { name: /Tomorrow morning/ }).click();
  await until(async () => (await row('First').count()) === 0, 'it to leave');
  await page.getByRole('button', { name: /^Snoozed/ }).click();
  await row('First').waitFor();
  await page.locator('.folders').getByRole('button', { name: /^Inbox/ }).click();
});
test('reply: undo returns the text, sending keeps the thread', async () => {
  await row('Second').locator('.row-main').click();
  await page.locator('.answer').getByRole('button', { name: 'Reply', exact: true }).click();
  await page.locator('.editor').pressSequentially('Yes to mangoes');
  await page.keyboard.press('Control+Enter');
  await page.getByText('Sending…').last().waitFor();
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await page.locator('.editor', { hasText: 'Yes to mangoes' }).waitFor();
  assert.equal(g.sent.length, 0);
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'x-mailroom': '1', 'content-type': 'application/json' }, body: '{"undoSeconds":0}' });
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await until(() => g.sent.length === 1, 'the mail');
  assert.deepEqual(g.sent[0].to, ['ravi@example.org']);
  assert.match(g.sent[0].data, /Subject: Re: Second/); assert.match(g.sent[0].data, /In-Reply-To: </); assert.match(g.sent[0].data, /Yes to mangoes/);
  await until(async () => (await page.locator('.composer').count()) === 0, 'the composer to close');
});
test('a draft is kept when the composer closes', async () => {
  await page.keyboard.press('c');
  await page.getByLabel('Subject').fill('Half an idea');
  await page.getByRole('button', { name: 'Save and close' }).click();
  await page.getByRole('button', { name: /^Drafts/ }).click();
  await row('Half an idea').locator('.row-main').click();
  await until(async () => (await page.getByLabel('Subject').inputValue()) === 'Half an idea', 'the draft');
  await page.getByRole('button', { name: 'Discard draft' }).click();
  await until(async () => (await page.locator('.row').count()) === 0, 'no drafts');
});
test('panels can be dragged, stay that way, and reset', async () => {
  const width = async (sel) => Math.round((await page.locator(sel).boundingBox()).width);
  const drag = async (name, by) => { const b = await page.getByRole('separator', { name }).boundingBox(), x = b.x + b.width / 2; await page.mouse.move(x, 400); await page.mouse.down(); await page.mouse.move(x + by / 2, 420); await page.mouse.move(x + by, 420); await page.mouse.up(); };
  await page.locator('.folders').getByRole('button', { name: /^Inbox/ }).click();
  const side = await width('.side'), list = await width('.list');
  await drag('Folder panel width', 100);
  assert.equal(await width('.side'), side + 100);
  await drag('Mail list width', 90);
  assert.equal(await width('.list'), list + 90);
  await page.reload();
  await row('Second').waitFor();
  assert.deepEqual([await width('.side'), await width('.list')], [side + 100, list + 90], 'remembered');
  await drag('Mail list width', 900);
  assert.ok((await width('.reader')) >= 380, 'the mail itself always keeps its room');
  await drag('Folder panel width', -400);
  assert.equal(await width('.side'), 68, 'icons only');
  await page.locator('.folders').getByRole('button', { name: /^Sent/ }).click();
  await page.getByRole('heading', { name: 'Sent' }).waitFor();
  await page.getByRole('separator', { name: 'Folder panel width' }).focus();
  await page.keyboard.press('ArrowRight');
  assert.ok((await width('.side')) >= 148, 'the arrow keys open it again');
  for (const [n, sel, w] of [['Folder panel width', '.side', side], ['Mail list width', '.list', list]]) { await page.getByRole('separator', { name: n }).dblclick(); assert.equal(await width(sel), w); }
});
test('spam and unread sit behind More', async () => {
  await page.locator('.folders').getByRole('button', { name: /^Inbox/ }).click();
  await row('Third').locator('.row-main').click();
  await page.locator('.bar').getByRole('button', { name: 'More' }).click();
  await page.getByRole('button', { name: /Mark as unread/ }).click();
  await page.locator('.row.unread', { hasText: 'Third' }).waitFor();
});
test('turning pictures on in Settings shows them in the mail that is open', async () => {
  await row('Second').locator('.row-main').click();
  await row('Evil').locator('.row-main').click();
  await page.getByText('Pictures are hidden').waitFor();
  hits.length = 0;
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel(/Hide pictures until I ask/).click();
  await page.getByRole('button', { name: 'Close' }).click();
  await until(() => hits.includes('/p.gif'), 'the picture');
  assert.equal(await page.getByText('Pictures are hidden').count(), 0);
  assert.ok(!hits.some((h) => /pixel|hidden|tiny/.test(h)));
});
test('an account can have its own picture, and lose it again', async () => {
  const png = Buffer.from(await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 400; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#0a0'; g.fillRect(0, 0, 400, 200); return c.toDataURL('image/png').split(',')[1]; }), 'base64');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('.account-card summary').first().click();
  await page.locator('.photo-row input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await page.getByText('not a picture Mailroom can use').waitFor();
  await page.locator('.photo-row input[type=file]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: png });
  await page.locator('.tab img.photo').waitFor();
  assert.deepEqual(await page.locator('.tab img.photo').evaluate((i) => [i.naturalWidth, i.naturalHeight]), [192, 192]);
  // An animation that starts as a plain green field: the later frame, half black, is the one to keep.
  const before = await page.locator('.tab img.photo').getAttribute('src');
  await page.locator('.photo-row input[type=file]').setInputFiles({ name: 'moving.gif', mimeType: 'image/gif', buffer: Buffer.from('R0lGODlhCAAIAJEAAADIAAAAAP///wAAACH5BAQKAAAALAAAAAAIAAgAAAIxBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEEQBEEQBQAh+QQECgAAACwAAAAACAAIAAACMQzDMARBEAzDMARBEAzDMARBEAzDMARBEAzDMARBEAzDMARBEAzDMARBEAzDMARBEAUAOw==', 'base64') });
  await until(async () => (await page.locator('.tab img.photo').getAttribute('src')) !== before, 'the new picture');
  const [left, right] = await page.locator('.tab img.photo').evaluate(async (i) => { await i.decode(); const g = document.createElement('canvas').getContext('2d'); g.drawImage(i, 0, 0); return [g.getImageData(30, 96, 1, 1).data[1], g.getImageData(160, 96, 1, 1).data[1]]; });
  assert.ok(left < 40 && right > 160, `picked the frame with something in it (${left}, ${right})`);
  await page.reload();
  await page.locator('.tab img.photo').waitFor();
  // Writing: a photo for someone who has one, a letter for everyone else.
  await page.keyboard.press('c');
  await page.getByRole('combobox', { name: 'To' }).pressSequentially('me@gmail.com,');
  await page.locator('.chip img.person').waitFor();
  await until(() => page.locator('.chip img.person').evaluate((i) => i.naturalWidth === 192), 'the photo to load');
  await page.getByRole('combobox', { name: 'To' }).pressSequentially('ravi');
  await page.locator('.hits li', { hasText: 'Ravi KC' }).locator('i.person', { hasText: 'R' }).waitFor();
  await page.keyboard.press('Enter');
  await page.locator('.chip', { hasText: 'Ravi KC' }).locator('i.person').waitFor();
  await page.getByRole('button', { name: 'Discard draft' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('.account-card summary').first().click();
  await page.getByRole('button', { name: 'Remove picture' }).click();
  await until(async () => (await page.locator('img.photo').count()) === 0, 'the letters again');
  await page.getByRole('button', { name: 'Close' }).click();
  const id = (await (await fetch(`${url}/api/state`)).json()).accounts[0].id;
  const bad = await fetch(`${url}/api/accounts/${id}/photo`, { method: 'PUT', headers: { 'x-mailroom': '1', 'content-type': 'application/json' }, body: '{"data":"data:image/svg+xml;base64,PHN2Zz4="}' });
  assert.equal(bad.ok, false);
});
test('nothing broke in the page along the way', () => { assert.deepEqual(errors, []); });
