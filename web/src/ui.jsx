import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { clock, initial, laterOptions, shortDate } from './api.js';

/** The colour used when mail from every account is on screen. */
export const EVERYONE = '#17474F';

/** The account's own tile: its colour and its letters, or a picture ringed in that colour. */
export function Mark({ color, mark, size = 24, title, photo }) {
  if (photo) return <img className="mark photo" src={photo} style={{ '--c': color, '--s': `${size}px` }} alt={title || ''} title={title} />;
  return <span className="mark" style={{ '--c': color, '--s': `${size}px` }} role={title ? 'img' : undefined} aria-label={title} title={title} aria-hidden={title ? undefined : true}>{mark}</span>;
}

/** A pane edge that can be dragged, moved with the arrow keys, or double-clicked to reset. */
export function Resizer({ label, className, value, min, max, reset, onChange }) {
  const from = useRef(null);
  const end = () => { from.current = null; document.documentElement.classList.remove('resizing'); };
  useEffect(() => end, []);
  return (
    <div className={`resizer ${className}`} role="separator" aria-orientation="vertical" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={min} aria-valuemax={max} tabIndex={0} title="Drag to resize, double-click to reset"
      onPointerDown={(e) => { if (e.button) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); from.current = { x: e.clientX, value }; document.documentElement.classList.add('resizing'); }}
      onPointerMove={(e) => { if (from.current) onChange(Math.min(max, Math.max(min, from.current.value + e.clientX - from.current.x))); }}
      onPointerUp={end} onLostPointerCapture={end} onDoubleClick={() => onChange(reset)}
      onKeyDown={(e) => { const d = { ArrowLeft: -20, ArrowRight: 20 }[e.key]; if (d) { e.preventDefault(); onChange(Math.min(max, Math.max(min, value + d)), d); } else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); onChange(reset); } }} />
  );
}

/** Colours the window's own title bar like the frame around the mail. */
export function paintTitleBar() {
  const top = document.querySelector('.top'), c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!top) return;
  c.fillStyle = getComputedStyle(top).backgroundColor; c.fillRect(0, 0, 1, 1);
  document.querySelector('meta[name="theme-color"]').content = `rgb(${[...c.getImageData(0, 0, 1, 1).data].slice(0, 3).join(' ')})`;
}

const TINTS = ['#1F5FBF', '#C2183C', '#0E7C66', '#7A3FA8', '#0B7A99', '#4B5A1E', '#A3307E'];

/** Someone you write to: their photo if one is known, otherwise their first letter in a colour that stays theirs. */
export function Person({ person, known, size = 24 }) {
  const [broken, setBroken] = useState(false), address = person.address.toLowerCase();
  const color = TINTS[[...address].reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 7) % TINTS.length], style = { '--c': color, '--s': `${size}px` };
  if (known.has(address) && !broken) return <img className="person" src={`/api/people/photo?address=${encodeURIComponent(address)}`} alt="" style={style} onError={() => setBroken(true)} />;
  return <i className="person" style={style} aria-hidden="true">{initial(person.name || address)}</i>;
}

export function IconButton({ icon: Icon, label, text, keys, active, className = '', ...rest }) {
  return <button type="button" className={`icon-btn ${text ? 'with-text' : ''} ${active ? 'on' : ''} ${className}`} aria-label={label} title={keys ? `${label} (${keys})` : label} {...rest}><Icon size={18} strokeWidth={1.9} />{text && <span>{text}</span>}</button>;
}

/** Button with a small panel. `open`/`setOpen` can be controlled from outside. */
export function Popover({ button, children, align = 'left', up, open: o, setOpen: s, label }) {
  const [own, setOwn] = useState(false), open = o ?? own, setOpen = s ?? setOwn;
  const ref = useRef(null), id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const blur = () => setOpen(false); // a click inside the mail itself
    const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); ref.current?.querySelector('button')?.focus(); } };
    const node = ref.current;
    document.addEventListener('pointerdown', away); window.addEventListener('blur', blur); node.addEventListener('keydown', esc);
    ref.current.querySelector('.popover button, .popover input')?.focus();
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('blur', blur); node.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <span className="pop-wrap" ref={ref}>
      {button({ onClick: () => setOpen(!open), 'aria-expanded': open, 'aria-controls': open ? id : undefined })}
      {open && <div id={id} className={`popover ${align} ${up ? 'up' : ''}`} role="group" aria-label={label}>{typeof children === 'function' ? children(() => setOpen(false)) : children}</div>}
    </span>
  );
}

export function LaterMenu({ onPick, verb }) {
  const [custom, setCustom] = useState('');
  const t = custom ? new Date(custom).getTime() : 0;
  return (
    <div className="menu">
      {laterOptions().map(([name, at]) => <button key={name} type="button" className="menu-row" onClick={() => onPick(at)}><span>{name}</span><span className="dim">{shortDate(at)}, {clock(at)}</span></button>)}
      <div className="menu-custom">
        <input type="datetime-local" value={custom} aria-label="Pick a date and time" onChange={(e) => setCustom(e.target.value)} />
        <button type="button" className="btn small" disabled={!(t > Date.now())} onClick={() => onPick(t)}>{verb}</button>
      </div>
    </div>
  );
}

export function Dialog({ title, onClose, children, wide }) {
  const ref = useRef(null);
  useLayoutEffect(() => { const d = ref.current; d.showModal(); return () => d.close(); }, []);
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onPointerDown={(e) => { if (e.target === ref.current) onClose(); }}>
      <div className="dialog-in"><header><h2>{title}</h2><button type="button" className="btn quiet small" onClick={onClose}>Close</button></header>{children}</div>
    </dialog>
  );
}

/** Counts down to the next try. Without a time, a try is going on right now. */
export function Countdown({ at }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { setNow(Date.now()); if (!at) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [at]);
  const s = at ? Math.ceil((at - now) / 1000) : 0;
  return s > 0 ? `Trying again in ${s} ${s === 1 ? 'second' : 'seconds'}.` : 'Trying again…';
}
