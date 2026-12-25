import test from 'node:test';
import assert from 'node:assert/strict';
import { findCode, htmlToText, makeSnippet, parseSource, readUnsubscribe } from '../server/parse.js';
import { isPrivate, oneClick } from '../server/unsubscribe.js';
import { raw } from './helpers.js';

test('finds one-time codes and ignores other numbers', () => {
  assert.equal(findCode('Your sign-in code', 'Your verification code is 482 913.'), '482913');
  assert.equal(findCode('Login', '730211 is your verification code'), '730211');
  assert.equal(findCode('Security', 'Your one-time code:\n\n  5512  \n'), '5512');
  assert.equal(findCode('Invoice 40021', 'Please pay 12000 before Friday'), null);
  assert.equal(findCode('Winter sale', 'Use promo code SAVE. Verify your size. 2026 styles'), null);
});
test('makes readable text and snippets', () => {
  assert.equal(htmlToText('<style>p{}</style><p>A &amp; B</p><p>नमस्ते&nbsp;&#8217;</p>'), 'A & B\nनमस्ते ’');
  assert.equal(makeSnippet('Hello\n> old text\nOn Mon, X wrote:\nhttps://a.example/x?y ok'), 'Hello ok');
});
test('reads inline pictures and attachments', async () => {
  const b = Buffer.from('PNG').toString('base64');
  const body = ['--x', 'Content-Type: multipart/related; boundary=y', '', '--y', 'Content-Type: text/html', '', '<p>Hi<img src="cid:pic"></p>', '--y',
    'Content-Type: image/png', 'Content-ID: <pic>', 'Content-Transfer-Encoding: base64', '', b, '--y--', '--x', 'Content-Type: application/pdf; name="a.pdf"',
    'Content-Disposition: attachment; filename="a.pdf"', 'Content-Transfer-Encoding: base64', '', b, '--x--'].join('\r\n');
  const r = await parseSource(Buffer.from(raw({ type: 'multipart/mixed; boundary=x', body })));
  assert.match(r.html, /data:image\/png/);
  assert.deepEqual(r.attachments.map((a) => a.name), ['a.pdf']);
});
test('unsubscribe only reaches public https servers', async () => {
  assert.equal(JSON.parse(readUnsubscribe({ 'list-unsubscribe': '<mailto:a@b.c>, <https://b.c/u>', 'list-unsubscribe-post': 'List-Unsubscribe=One-Click' })).oneClick, true);
  assert.equal(readUnsubscribe({ 'list-unsubscribe': '<javascript:alert(1)>' }), null);
  for (const ip of ['127.0.0.1', '192.168.1.1', '10.1.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) assert.ok(isPrivate(ip), ip);
  assert.ok(!isPrivate('142.250.1.1'));
  for (const u of ['http://example.com/', 'https://127.0.0.1/', 'https://[::1]/', 'https://localhost/']) await assert.rejects(oneClick(u));
});
