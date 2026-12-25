import { useEffect, useMemo, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { escapeHtml } from './api.js';

DOMPurify.addHook('afterSanitizeAttributes', (n) => {
  if (n.tagName === 'A' || n.tagName === 'AREA') { n.setAttribute('target', '_blank'); n.setAttribute('rel', 'noopener noreferrer'); }
});
const CLEAN = { FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'base', 'link', 'meta', 'audio', 'video'], ALLOW_DATA_ATTR: false };
export const cleanHtml = (html) => DOMPurify.sanitize(html, { ...CLEAN, FORBID_TAGS: [...CLEAN.FORBID_TAGS, 'style'] });
export const textToHtml = (t) => escapeHtml(t).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => `<a href="${u}">${u}</a>`).replace(/\r?\n/g, '<br>');
export const hasRemoteImages = (html) => /<(img|td|table|body|div)[^>]+(src|background)\s*=\s*["']?\s*(https?:)?\/\//i.test(html) || /url\(\s*["']?(https?:)?\/\//i.test(html);

/** Pictures nobody can see are only there to report that the mail was opened. */
function isTracker(img) {
  const s = img.style, tiny = (attr, css) => { const v = css || img.getAttribute(attr) || ''; return /^\s*[0-2](\.\d+)?\s*(px)?\s*$/.test(v); };
  return s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0' || (tiny('width', s.width) && tiny('height', s.height));
}

function splitQuote(m) {
  if (m.html) {
    const doc = DOMPurify.sanitize(m.html, { ...CLEAN, WHOLE_DOCUMENT: true, RETURN_DOM: true });
    doc.querySelectorAll('img').forEach((i) => { if (isTracker(i)) i.remove(); });
    const quotes = doc.querySelectorAll('.gmail_quote, blockquote[type="cite"], #divRplyFwdMsg ~ *');
    const all = doc.innerHTML;
    if (!quotes.length) return { short: all, full: all };
    quotes.forEach((x) => x.remove());
    const left = doc.querySelector('body') || doc;
    return left.textContent.trim() || left.querySelector('img') ? { short: doc.innerHTML, full: all } : { short: all, full: all };
  }
  const lines = m.text.split('\n');
  let i = lines.length;
  while (i > 0 && (lines[i - 1].startsWith('>') || !lines[i - 1].trim())) i--;
  if (i < lines.length && i > 0 && /(wrote|लेख्नुभयो):\s*$/.test(lines[i - 1])) i -= lines[i - 1].trim().startsWith('On') || i < 2 ? 1 : 2;
  const wrap = (t) => `<div class="mailroom-plain">${DOMPurify.sanitize(textToHtml(t), CLEAN)}</div>`;
  const quoted = lines.slice(i).some((l) => l.startsWith('>')) && i > 0;
  return { short: wrap(quoted ? lines.slice(0, i).join('\n').trimEnd() : m.text), full: wrap(m.text) };
}

/** The mail runs in a frame with no scripts and no access to anything outside itself. */
export function MailBody({ message, images, onKey }) {
  const frame = useRef(null), [full, setFull] = useState(false), [height, setHeight] = useState(120);
  const parts = useMemo(() => splitQuote(message), [message.id, message.html, message.text]);
  const srcDoc = useMemo(() => `<!doctype html><html><head><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:${images ? ' https: http:' : ''}">
    <meta name="referrer" content="no-referrer"><style>html{overflow-y:hidden}body{margin:0;padding:2px 0 8px;font:16px/1.6 system-ui,sans-serif;color:#1b2426;overflow-wrap:anywhere}
    img{max-width:100%;height:auto}a{color:#1259a8}pre{white-space:pre-wrap}.mailroom-plain{max-width:72ch}blockquote{margin:0 0 0 4px;padding-left:12px;border-left:2px solid #cdd5d6}p{margin:0 0 .9em}</style></head><body>${full ? parts.full : parts.short}</body></html>`, [parts, full, images]);

  useEffect(() => {
    const f = frame.current;
    let ro;
    const ready = () => {
      const doc = f.contentDocument;
      if (!doc?.body) return;
      const fit = () => {
        // Mail with a fixed width is scaled down to fit narrow windows.
        doc.body.style.zoom = '';
        const need = doc.documentElement.scrollWidth, have = f.clientWidth;
        if (have && need > have + 2) doc.body.style.zoom = Math.max(0.5, have / need);
        setHeight(Math.ceil(doc.body.getBoundingClientRect().height) + 6);
      };
      fit();
      ro?.disconnect();
      let w = f.clientWidth;
      ro = new ResizeObserver(() => { if (f.clientWidth !== w) { w = f.clientWidth; fit(); } });
      ro.observe(f);
      doc.querySelectorAll('img').forEach((i) => { if (!i.complete) i.addEventListener('load', fit, { once: true }); });
      doc.addEventListener('keydown', (e) => onKey?.(e));
    };
    f.addEventListener('load', ready);
    ready();
    return () => { f.removeEventListener('load', ready); ro?.disconnect(); };
  }, [srcDoc]);

  return (
    <div className="mail-body">
      <iframe ref={frame} title={`Message: ${message.subject || 'no subject'}`} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" srcDoc={srcDoc} style={{ height }} />
      {parts.short !== parts.full && <button type="button" className="btn quiet small" onClick={() => setFull(!full)}>{full ? 'Hide earlier messages' : 'Show earlier messages'}</button>}
    </div>
  );
}
