import { simpleParser } from 'mailparser';

const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", zwnj: '', zwj: '', shy: '' };
export function htmlToText(html) {
  return html
    .replace(/<(style|script|head|title)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => safeChar(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => safeChar(parseInt(n, 16)))
    .replace(/&(\w+);/g, (m, n) => ENTITIES[n] ?? ' ')
    .replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
const safeChar = (n) => { try { return String.fromCodePoint(n); } catch { return ''; } };

/** First lines of what the sender wrote, without quoted replies or hidden padding. */
export function makeSnippet(text) {
  return text
    .split('\n').filter((l) => !l.startsWith('>') && !/^On .+ wrote:$/.test(l.trim())).join(' ')
    .replace(/[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '')
    .replace(/\[?https?:\/\/\S+\]?/g, '').replace(/[-_=*]{4,}/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 180);
}

/** Finds a one-time sign-in code, so the list can offer it to copy. */
export function findCode(subject, text) {
  const s = `${subject}\n${text.slice(0, 3000)}`;
  if (!/\b(verification|security|sign-?in|log-?in|one[- ]time|otp|passcode|confirmation|authentication|access|2fa|verify)\b/i.test(s)
    || !/\b(code|otp|passcode|pin)\b/i.test(s)) return null;
  const near = [
    /\b(?:code|otp|passcode|pin)\b[^\d\n]{0,40}[\s:]*\b(\d{3}[- ]\d{3}|\d{4,8})\b/i,
    /\b(\d{3}[- ]\d{3}|\d{4,8})\b[^\n]{0,40}\b(?:code|otp|passcode|pin)\b/i,
    /\b(?:code|otp|passcode)\b[^\n]{0,60}\n\s*(\d{3}[- ]\d{3}|\d{4,8})\s*(?:\n|$)/i,
  ];
  for (const re of near) {
    const m = s.match(re);
    if (m) {
      const code = m[1].replace(/[- ]/g, '');
      if (code.length === 4 && /^(19|20)\d\d$/.test(code)) continue; // a year, not a code
      return code;
    }
  }
  return null;
}

export async function parseSource(source) {
  const p = await simpleParser(source, { skipTextToHtml: true });
  const html = p.html || '';
  const text = (p.text && p.text.trim()) || htmlToText(html);
  return {
    parsed: p, html, text,
    snippet: makeSnippet(text),
    otp: findCode(p.subject || '', text),
    // Pictures already placed inside the message are not listed as attachments.
    attachments: p.attachments.map((a, i) => ({
      i, name: a.filename || (a.contentType === 'message/rfc822' ? 'Forwarded message.eml' : `file-${i + 1}`),
      type: a.contentType, size: a.size, inline: !!(a.related && a.cid && html),
    })).filter((a) => !a.inline),
  };
}

/** Attachment names and sizes from BODYSTRUCTURE, before the body is downloaded. */
export function listAttachments(node, out = []) {
  if (!node) return out;
  const name = node.dispositionParameters?.filename || node.parameters?.name;
  if (node.disposition === 'attachment' || (name && !/^(text|multipart)\//.test(node.type) && node.disposition !== 'inline')) {
    out.push({ i: -1, name: name || 'file', type: node.type, size: node.size || 0 });
  }
  (node.childNodes || []).forEach((c) => listAttachments(c, out));
  return out;
}

export function readHeaders(buf) {
  const h = {};
  if (!buf) return h;
  for (const line of buf.toString('utf8').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) h[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  return h;
}

export function readUnsubscribe(h) {
  const list = h['list-unsubscribe'];
  if (!list) return null;
  const urls = [...list.matchAll(/<([^>]+)>/g)].map((m) => m[1].trim());
  const http = urls.find((u) => /^https:\/\//i.test(u));
  const mailto = urls.find((u) => /^mailto:/i.test(u));
  if (!http && !mailto) return null;
  return JSON.stringify({ http, mailto, oneClick: !!http && /one-click/i.test(h['list-unsubscribe-post'] || '') });
}
