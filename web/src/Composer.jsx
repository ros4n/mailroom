import { useEffect, useRef, useState } from 'react';
import { Bold, ChevronDown, Clock, Italic, Link, List, Paperclip, Trash2, X } from 'lucide-react';
import { bytes, del, escapeHtml, fullDate, get, post, who } from './api.js';
import { cleanHtml, textToHtml } from './Mail.jsx';
import { IconButton, LaterMenu, Popover, Mark, Person } from './ui.jsx';

const LIMIT = 18e6; // Gmail allows 25 MB after encoding, which adds about a third
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** A short, polite nudge about a mail nobody answered. It is only a start; nothing is sent by itself. */
function reminder(m, account) {
  const name = m.to.length === 1 ? m.to[0].name.trim() : '', office = /\b(?:hr|team|careers?|jobs?|department|office|info|support|recruit\w*|hiring|admin\w*|desk|college|campus|company|ltd|inc)\b|[@.,\d]/i.test(name);
  const day = new Date(m.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }), about = m.subject.replace(/^(?:re|fwd?):\s*/i, '').trim();
  return [`Hello${name && !office ? ` ${name.split(/\s+/)[0]}` : ''},`, `I am writing to follow up on my mail of ${day}${about ? ` about “${about}”` : ''}. Have you had a chance to look at it?`, `Thank you${account.signature || !account.name ? '' : `,\n${account.name}`}`]
    .map((l) => `<p>${escapeHtml(l).replace(/\n/g, '<br>')}</p>`).join('');
}

/** Builds what the composer opens with for a new mail, a reply or a forward. */
export function startMail(kind, m, account) {
  if (!m) return { account: account.id, to: [], cc: [], bcc: [], subject: '', body: '', quote: '', files: [] };
  const inner = m.html ? cleanHtml(m.html) : textToHtml(m.text);
  const re = (p) => (new RegExp(`^${p}:`, 'i').test(m.subject) ? m.subject : `${p}: ${m.subject}`);
  if (kind === 'forward') {
    const head = [['From', `${m.from.name} <${m.from.address}>`], ['Date', fullDate(m.date)], ['Subject', m.subject], ['To', m.to.map((p) => `${p.name} <${p.address}>`).join(', ')]];
    return {
      account: m.account, to: [], cc: [], bcc: [], subject: /^fwd?:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`, body: '', files: [],
      quote: `<div class="gmail_quote">---------- Forwarded message ----------<br>${head.map(([k, v]) => `${k}: ${escapeHtml(v)}`).join('<br>')}<br><br>${inner}</div>`,
      forwardOf: m.attachments.length ? m.id : undefined, forwarded: m.attachments, dropForwarded: [],
    };
  }
  const followUp = kind === 'followup';
  const direct = m.sent ? m.to : m.replyTo.length ? m.replyTo : [m.from];
  const seen = new Set([account.email.toLowerCase(), ...direct.map((p) => p.address.toLowerCase())]);
  const rest = kind === 'all' ? [...m.to, ...m.cc].filter((p) => !seen.has(p.address.toLowerCase()) && seen.add(p.address.toLowerCase())) : [];
  return {
    account: m.account, to: direct, cc: rest, bcc: [], subject: re('Re'), body: followUp ? reminder(m, account) : '', files: [], inReplyTo: m.messageId, refs: m.refs, thread: m.thread,
    quote: `<div class="gmail_quote"><div>On ${escapeHtml(fullDate(m.date))}, ${escapeHtml(who(m.from))} wrote:</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${inner}</blockquote></div>`,
  };
}

function People({ label, value, onChange, autoFocus, known, children }) {
  const [text, setText] = useState(''), [hits, setHits] = useState([]), [at, setAt] = useState(0);
  const input = useRef(null);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, []);
  useEffect(() => {
    if (!text.trim()) return setHits([]);
    let on = true;
    get(`/contacts?q=${encodeURIComponent(text.trim())}`).then((r) => { if (on) { setHits(r.filter((h) => !value.some((v) => same(v.address, h.address)))); setAt(0); } }).catch(() => {});
    return () => { on = false; };
  }, [text]);
  const add = (list) => { onChange([...value, ...list.filter((p) => !value.some((v) => same(v.address, p.address)))]); setText(''); setHits([]); };
  const commit = () => {
    const list = text.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean).map((s) => { const m = s.match(/^(.*?)\s*<([^>]+)>$/); return m ? { name: m[1].replace(/^"|"$/g, ''), address: m[2].trim() } : { name: '', address: s }; });
    if (list.length) add(list);
  };
  const id = `people-${label}`;
  return (
    <div className="field people">
      <label htmlFor={id}>{label}</label>
      <div className="chips" onClick={() => input.current.focus()}>
        {value.map((p) => <span key={p.address} className={`chip ${EMAIL.test(p.address) ? '' : 'bad'}`} title={p.address}><Person person={p} known={known} size={24} /><span className="name">{who(p)}</span><button type="button" aria-label={`Remove ${who(p)}`} onClick={() => onChange(value.filter((x) => x !== p))}><X size={13} /></button></span>)}
        <input id={id} ref={input} value={text} autoComplete="off" role="combobox" aria-expanded={hits.length > 0} aria-controls={`${id}-list`}
          onChange={(e) => setText(e.target.value)} onBlur={() => setTimeout(() => { commit(); }, 150)}
          onKeyDown={(e) => {
            if (hits.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length); }
            else if (['Enter', 'Tab', ',', ';'].includes(e.key) && text.trim()) { if (e.key !== 'Tab' || hits.length) e.preventDefault(); hits.length && e.key !== ',' && !EMAIL.test(text.trim()) ? add([hits[at]]) : commit(); }
            else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
          }} />
        {hits.length > 0 && <ul className="hits" id={`${id}-list`} role="listbox">{hits.map((h, i) => <li key={h.address} role="option" aria-selected={i === at} onPointerDown={(e) => { e.preventDefault(); add([h]); }}><Person person={h} known={known} size={34} /><span className="hit"><b>{h.name || h.address}</b>{h.name && <span className="dim">{h.address}</span>}</span></li>)}</ul>}
      </div>
      {children}
    </div>
  );
}

export function Composer({ start, accounts, marks, say, onClose, onSent }) {
  const [mail, setMail] = useState(start), [showCc, setShowCc] = useState(start.cc.length + start.bcc.length > 0);
  const [error, setError] = useState(''), [saved, setSaved] = useState(false), [quote, setQuote] = useState(false), [sending, setSending] = useState(false);
  const editor = useRef(null), pick = useRef(null), draft = useRef(start.draft || null), timer = useRef(), changed = useRef(false), closed = useRef(false), saving = useRef(Promise.resolve());
  const account = accounts.find((a) => a.id === mail.account) || accounts[0];
  const [known, setKnown] = useState(new Set()); // addresses with a photo
  useEffect(() => { get('/people').then((l) => setKnown(new Set(l))).catch(() => {}); }, []);
  const latest = useRef(mail);
  latest.current = mail;

  useEffect(() => { editor.current.innerHTML = cleanHtml(start.body || ''); if (start.to.length) editor.current.focus(); }, []);
  const payload = () => {
    const { account: _, draft: __, ...m } = latest.current, body = cleanHtml(editor.current?.innerHTML ?? m.body);
    const sig = accounts.find((a) => a.id === latest.current.account)?.signature;
    return { ...m, body, html: `<div>${body}</div>${sig ? `<br><div>-- <br>${textToHtml(sig)}</div>` : ''}${m.quote ? `<br>${m.quote}` : ''}` };
  };
  const save = () => {
    clearTimeout(timer.current);
    const p = payload(), a = latest.current.account;
    return (saving.current = saving.current.then(async () => {
      if (closed.current) return;
      const r = await post('/drafts', { id: draft.current, account: a, payload: p });
      draft.current = r.id; setSaved(true);
    }).catch((e) => setError(e.message)));
  };
  const touch = () => { changed.current = true; setSaved(false); clearTimeout(timer.current); timer.current = setTimeout(save, 1200); };
  const set = (part) => { setMail((m) => ({ ...m, ...part })); touch(); };
  useEffect(() => () => clearTimeout(timer.current), []);

  const close = async () => { if (changed.current) { await save(); say('Saved in Drafts'); } closed.current = true; onClose(); };
  const discard = async () => { closed.current = true; clearTimeout(timer.current); await saving.current; if (draft.current) await del(`/drafts/${draft.current}`).catch(() => {}); onClose(); say('Draft discarded'); };
  const send = async (at) => {
    // Lets a half-typed address in To become a chip first.
    document.activeElement?.blur?.();
    await new Promise((r) => setTimeout(r, 180));
    const m = latest.current, all = [...m.to, ...m.cc, ...m.bcc], bad = all.find((p) => !EMAIL.test(p.address));
    if (!all.length) return setError('Add at least one person to send to.');
    if (bad) return setError(`“${bad.address}” is not a complete email address.`);
    if (!m.subject.trim() && !confirm('Send without a subject?')) return;
    if (/\battach(ed|ment)?\b/i.test(editor.current.innerText) && !m.files.length && !m.forwardOf && !confirm('You wrote about an attachment, but nothing is attached. Send anyway?')) return;
    setSending(true); clearTimeout(timer.current);
    await saving.current;
    try {
      const r = await post('/send', { account: m.account, draft: draft.current, payload: payload(), at });
      closed.current = true; onClose(); onSent(r, at);
    } catch (e) { setError(e.message); setSending(false); }
  };
  const addFiles = async (list) => {
    const files = [...list];
    if (files.reduce((n, f) => n + f.size, latest.current.files.reduce((n, f) => n + f.size, 0)) > LIMIT) return setError('Attachments can be 18 MB in total. For bigger files, share a Drive link.');
    const read = await Promise.all(files.map((f) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok({ name: f.name, type: f.type, size: f.size, data: r.result.split(',')[1] || '' }); r.onerror = no; r.readAsDataURL(f); })));
    set({ files: [...latest.current.files, ...read] }); setError('');
  };
  const format = (cmd, v) => { editor.current.focus(); document.execCommand(cmd, false, v); touch(); };
  const link = () => { const u = prompt('Link address'); if (u) format('createLink', /^(https?:|mailto:)/i.test(u) ? u : `https://${u}`); };

  return (
    <form className="composer tone" style={{ '--accent': account.color }} aria-label="Write mail" onSubmit={(e) => { e.preventDefault(); send(); }}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } else if (e.key === 'Escape') { e.stopPropagation(); close(); } }}
      onDragOver={(e) => e.preventDefault()} onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } }}>
      <header>
        <Popover label="Send from" button={(p) => <button type="button" className="from" {...p}><Mark photo={account.photo} color={account.color} mark={marks[account.id]} size={26} /><span>From <b>{account.email}</b></span>{accounts.length > 1 && <ChevronDown size={16} />}</button>}>
          {(shut) => <div className="menu">{accounts.map((a) => <button key={a.id} type="button" className="menu-row" onClick={() => { shut(); set({ account: a.id }); }}><Mark photo={a.photo} color={a.color} mark={marks[a.id]} size={22} /><span>{a.email}</span></button>)}</div>}
        </Popover>
        <span className="dim saved" aria-live="polite">{saved ? 'Saved' : ''}</span>
        <IconButton icon={X} label="Save and close" onClick={close} />
      </header>
      <People known={known} label="To" value={mail.to} onChange={(to) => set({ to })} autoFocus={!start.to.length}>{!showCc && <button type="button" className="btn quiet small" onClick={() => setShowCc(true)}>Cc, Bcc</button>}</People>
      {showCc && <><People known={known} label="Cc" value={mail.cc} onChange={(cc) => set({ cc })} /><People known={known} label="Bcc" value={mail.bcc} onChange={(bcc) => set({ bcc })} /></>}
      <div className="field"><label htmlFor="subject">Subject</label><input id="subject" value={mail.subject} onChange={(e) => set({ subject: e.target.value })} /></div>
      <div className="write">
        <div ref={editor} className="editor" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label="Message" data-hint="Write your message" onInput={touch}
          onPaste={(e) => {
            if (e.clipboardData.files.length) { e.preventDefault(); return addFiles(e.clipboardData.files); }
            const h = e.clipboardData.getData('text/html');
            if (h) { e.preventDefault(); document.execCommand('insertHTML', false, cleanHtml(h)); }
          }} />
        {account.signature && <p className="signature">{account.signature}</p>}
        {mail.quote && <div className="quote-box"><button type="button" className="btn quiet small" aria-expanded={quote} onClick={() => setQuote(!quote)}>{quote ? 'Hide' : 'Show'} earlier message</button>
          <button type="button" className="btn quiet small" onClick={() => set({ quote: '' })}>Leave it out</button>
          {quote && <iframe title="Earlier message" sandbox="" srcDoc={`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"><body style="font:15px/1.5 sans-serif;color:#16233b">${mail.quote}`} />}</div>}
      </div>
      {(mail.files.length > 0 || mail.forwarded?.length > 0) && <ul className="files">
        {mail.forwarded?.filter((f) => !mail.dropForwarded.includes(f.i)).map((f) => <li key={`f${f.i}`}><span className="file"><Paperclip size={15} /><span>{f.name}</span><small>{bytes(f.size)}</small><button type="button" aria-label={`Remove ${f.name}`} onClick={() => set({ dropForwarded: [...mail.dropForwarded, f.i] })}><X size={14} /></button></span></li>)}
        {mail.files.map((f, i) => <li key={i}><span className="file"><Paperclip size={15} /><span>{f.name}</span><small>{bytes(f.size)}</small><button type="button" aria-label={`Remove ${f.name}`} onClick={() => set({ files: mail.files.filter((x) => x !== f) })}><X size={14} /></button></span></li>)}
      </ul>}
      {error && <p className="notice bad" role="alert">{error}</p>}
      <footer>
        <div className="split"><button type="submit" className="btn primary" disabled={sending}>{sending ? 'Sending…' : 'Send'}</button>
          <Popover up label="Send later" button={(p) => <button type="button" className="btn primary split-more" aria-label="Send later" title="Send later" disabled={sending} {...p}><Clock size={17} /></button>}>
            {(shut) => <><LaterMenu verb="Schedule" onPick={(t) => { shut(); send(t); }} /><p className="menu-note">Mailroom has to be running at that time.</p></>}
          </Popover></div>
        <IconButton icon={Bold} label="Bold" onMouseDown={(e) => e.preventDefault()} onClick={() => format('bold')} />
        <IconButton icon={Italic} label="Italic" onMouseDown={(e) => e.preventDefault()} onClick={() => format('italic')} />
        <IconButton icon={List} label="List" onMouseDown={(e) => e.preventDefault()} onClick={() => format('insertUnorderedList')} />
        <IconButton icon={Link} label="Link" onMouseDown={(e) => e.preventDefault()} onClick={link} />
        <IconButton icon={Paperclip} label="Attach files" onClick={() => pick.current.click()} />
        <input ref={pick} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
        <span className="grow" /><IconButton icon={Trash2} label="Discard draft" onClick={discard} />
      </footer>
    </form>
  );
}
