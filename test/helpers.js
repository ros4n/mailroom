import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SMTPServer } from 'smtp-server';
const require = createRequire(import.meta.url);

export const raw = (o) => [
  `From: ${o.from || 'Asha Rai <asha@example.org>'}`, `To: ${o.to || 'me@gmail.com'}`, `Subject: ${o.subject || 'Hello'}`,
  `Message-ID: <${o.id || Math.random().toString(36).slice(2)}@example.org>`, `Date: ${new Date(o.date || Date.now()).toUTCString()}`,
  'MIME-Version: 1.0', ...(o.headers || []), `Content-Type: ${o.type || 'text/plain; charset=utf-8'}`, '', o.body || 'Hi there', ''].join('\r\n');

/** A local server that speaks Gmail's IMAP dialect, plus an SMTP server that records mail. */
export async function fakeGmail({ all = [], spam = [], trash = [], labels = [], password = 'abcdabcdabcdabcd' } = {}) {
  const hoodiecrow = require('hoodiecrow-imap');
  const server = hoodiecrow({
    plugins: ['ID', 'IDLE', 'SPECIAL-USE', 'X-GM-EXT-1', 'MOVE', 'UIDPLUS', 'ENABLE', 'CONDSTORE', 'UNSELECT', 'SASL-IR', 'AUTH-PLAIN', 'XOAUTH2'],
    users: { 'me@gmail.com': { password, xoauth2: { accessToken: 'good-token' } }, 'two@gmail.com': { password } },
    storage: {
      INBOX: { messages: [] },
      '': {
        separator: '/', folders: {
          '[Gmail]': { flags: ['\\Noselect'], folders: {
            'All Mail': { 'special-use': '\\All', messages: all }, Spam: { 'special-use': '\\Junk', messages: spam }, Trash: { 'special-use': '\\Trash', messages: trash },
          } },
          ...Object.fromEntries(labels.map((l) => [l, {}])),
        },
      },
    },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const sent = [];
  const smtp = new SMTPServer({
    authOptional: false, allowInsecureAuth: true, disabledCommands: ['STARTTLS'],
    onAuth: (a, s, cb) => (a.password === password ? cb(null, { user: a.username }) : cb(new Error('Invalid credentials'))),
    onData: (stream, s, cb) => { let d = ''; stream.on('data', (c) => (d += c)).on('end', () => { sent.push({ data: d, to: s.envelope.rcptTo.map((r) => r.address) }); cb(); }); },
  });
  await new Promise((r) => smtp.listen(0, '127.0.0.1', r));
  smtp.on('error', () => {});
  const imapPort = (server.server || server).address().port;
  return {
    server, sent, imapPort, smtpPort: smtp.server.address().port,
    box: (p) => server.getMailbox(p),
    close: () => { smtp.close(); (server.server || server).close?.(); },
  };
}
export const tempData = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mailroom-test-'));
export async function until(fn, what = 'condition', ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`); await new Promise((r) => setTimeout(r, 60)); }
}
