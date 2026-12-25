import nodemailer from 'nodemailer';
import { q } from './db.js';
import { bus, credentials, explain } from './engine.js';
import { htmlToText, makeSnippet, parseSource } from './parse.js';
import { upsertMessage, saveBody } from './db.js';

const SMTP = {
  host: process.env.MAILROOM_SMTP_HOST || 'smtp.gmail.com',
  port: Number(process.env.MAILROOM_SMTP_PORT || 465),
  secure: process.env.MAILROOM_SMTP_SECURE !== '0',
};

export const list = (l) => (l || []).map((p) => (typeof p === 'string' ? { address: p, name: '' } : { address: String(p.address || ''), name: String(p.name || '') }));
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

export function checkPayload(p) {
  const all = [...list(p.to), ...list(p.cc), ...list(p.bcc)];
  if (!all.length) throw new Error('Add at least one person to send to.');
  const bad = all.find((a) => !EMAIL.test(a.address));
  if (bad) throw new Error(`“${bad.address}” is not a complete email address.`);
}

async function build(account, p, engine) {
  const attachments = (p.files || []).map((f) => ({ filename: f.name, contentType: f.type || undefined, content: Buffer.from(f.data, 'base64') }));
  if (p.forwardOf) {
    // Attachments of the original message travel along with a forward.
    const { parsed } = await parseSource(await engine.source(p.forwardOf));
    const drop = new Set(p.dropForwarded || []);
    parsed.attachments.forEach((a, i) => {
      if (!(a.related && a.cid) && !drop.has(i)) attachments.push({ filename: a.filename || 'file', contentType: a.contentType, content: a.content });
    });
  }
  return {
    from: { name: account.name || '', address: account.email },
    to: list(p.to), cc: list(p.cc), bcc: list(p.bcc), subject: p.subject || '',
    html: p.html || '', text: htmlToText(p.html || ''), attachments, attachDataUrls: true,
    ...(p.inReplyTo ? { inReplyTo: p.inReplyTo, references: `${p.refs || ''} ${p.inReplyTo}`.trim() } : {}),
    // Mail content must never be able to pull in local files or web addresses.
    disableFileAccess: true, disableUrlAccess: true,
  };
}

export async function deliver(account, payload, engine) {
  const mail = await build(account, payload, engine);
  if (account.auth === 'demo') return storeDemoSent(account, payload, mail);
  const auth = await credentials(account);
  const t = nodemailer.createTransport({
    ...SMTP, ignoreTLS: !SMTP.secure, connectionTimeout: 20_000,
    auth: auth.accessToken ? { type: 'OAuth2', user: auth.user, accessToken: auth.accessToken } : { user: auth.user, pass: auth.pass },
  });
  try { await t.sendMail(mail); } finally { t.close(); }
}
function storeDemoSent(account, p, mail) {
  const gmid = `demo-sent-${Date.now()}`;
  const { id } = upsertMessage({
    account_id: account.id, gmid, thrid: p.thread || gmid, box: 'all', remote_box: 'all', uid: null, date: Date.now(),
    from_name: account.name, from_addr: account.email, reply_to: '[]', to_json: JSON.stringify(mail.to), cc_json: JSON.stringify(mail.cc),
    subject: mail.subject, message_id: `<${gmid}@mailroom>`, refs: '', seen: 1, starred: 0, inbox: 0, sent: 1, draft: 0, important: 0, labels: '[]',
    size: 1, unsub: null, attachments: '[]',
  });
  saveBody(id, { html: mail.html, text: mail.text, snippet: makeSnippet(mail.text), attachments: mail.attachments.map((a, i) => ({ i, name: a.filename, type: a.contentType, size: a.content.length })) });
}

/** Sends whatever is due. Undo works because nothing leaves before send_at. */
export function startOutbox(engines) {
  q("UPDATE outbox SET state = 'failed', error = 'Mailroom closed while this was being sent. Check Sent before you try again.' WHERE state = 'sending'").run();
  let busy = false;
  return setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      for (const row of q("SELECT * FROM outbox WHERE state = 'waiting' AND send_at <= ? ORDER BY send_at LIMIT 5").all(Date.now())) {
        const account = q('SELECT * FROM accounts WHERE id = ?').get(row.account_id), engine = engines.get(row.account_id);
        q("UPDATE outbox SET state = 'sending' WHERE id = ?").run(row.id);
        const p = JSON.parse(row.payload);
        try {
          await deliver(account, p, engine);
          q('DELETE FROM outbox WHERE id = ?').run(row.id);
          if (p.gmailDraft && q('SELECT 1 FROM messages WHERE id = ? AND account_id = ? AND draft = 1').get(p.gmailDraft, account.id)) engine.change('move', 'trash', [p.gmailDraft]);
          bus.emit('sent', { id: row.id, account: row.account_id, subject: p.subject || '' });
          setTimeout(() => engine.sync(false), 1500);
        } catch (err) {
          q("UPDATE outbox SET state = 'failed', error = ? WHERE id = ?").run(explain(err), row.id);
          bus.emit('problem', { account: row.account_id, outbox: row.id, text: `Not sent: “${p.subject || 'No subject'}”. ${explain(err)}` });
        }
        bus.emit('changed');
      }
    } finally { busy = false; }
  }, 500);
}
