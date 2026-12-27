import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlarmClock, Archive, CalendarClock, ChevronDown, Copy, FileText, Hourglass, Inbox, ListTodo, Menu, MailOpen, Paperclip, PenLine, Plus, RefreshCw, Search, Send, Settings as Gear, ShieldAlert, Star, Trash2, UserPlus, X, Files, GraduationCap } from 'lucide-react';
import { clock, dayGroup, del, dueLabel, get, initial, marksFor, post, shortDate, waitLabel, useGooglePhoto as fetchGooglePhoto, who, workLabel } from './api.js';
import { Countdown, Dialog, EVERYONE, IconButton, LaterMenu, Mark, paintTitleBar, Popover, Resizer } from './ui.jsx';
import { Reader } from './Reader.jsx';
import { Composer, startMail } from './Composer.jsx';
import { AddAccount, Settings, Welcome } from './Accounts.jsx';

const FOLDERS = [
  ['today', 'Today', ListTodo], ['inbox', 'Inbox', Inbox], ['classroom', 'Classroom', GraduationCap], ['screen', 'New senders', UserPlus], ['waiting', 'Waiting', Hourglass], ['starred', 'Starred', Star], ['snoozed', 'Snoozed', AlarmClock], ['sent', 'Sent', Send], ['drafts', 'Drafts', FileText],
  ['outbox', 'Scheduled', CalendarClock], ['all', 'All mail', Files], ['spam', 'Spam', ShieldAlert], ['trash', 'Bin', Trash2],
];
const EXTRA = new Set(['screen', 'outbox', 'all', 'spam', 'trash']); // folders kept behind More
const POPS_UP = new Set(['screen', 'outbox']); // unless there is something in them
const SIDE = { min: 148, slim: 68, max: 380, reset: 212 }, LIST = { min: 290, max: 760, reset: 400 }, READER = 380;
const remembered = (() => { try { return JSON.parse(localStorage.getItem('layout')) || {}; } catch { return {}; } })();
const FILTERS = [['', 'All'], ['unread', 'Unread'], ['people', 'People'], ['newsletters', 'Newsletters'], ['files', 'Files']];
const CLASS_FILTERS = [['', 'To do'], ['posts', 'Posts'], ['work', 'All work']];
const EMPTY = {
  today: 'Nothing needs you today.', screen: 'Nobody new has written.', waiting: 'Everyone has answered. Mail you send shows up here until someone replies.',
  inbox: 'Nothing left in the inbox.', starred: 'Star a mail to keep it at hand here.', snoozed: 'Snoozed mail waits here until its time comes.', sent: 'Nothing sent yet.',
  classroom: 'Nothing to hand in.', drafts: 'No drafts.', outbox: 'Nothing scheduled. To send a mail later, use the clock at the bottom of the mail you write.', all: 'No mail yet.', spam: 'No spam.', trash: 'The bin is empty.',
};
const DONE = {
  archive: 'Archived', trash: 'Moved to bin', spam: 'Reported as spam', snooze: 'Snoozed', unsnooze: 'Back in the inbox', restore: 'Moved to inbox', inbox: 'Moved to inbox',
  done: 'Done', stopwait: 'No longer waiting for an answer', waitmore: 'Reminder set',
  delete: 'Deleted forever', unread: 'Marked as unread', read: 'Marked as read',
};
const LEAVES = new Set(['archive', 'trash', 'spam', 'snooze', 'restore', 'delete', 'done']);
const SHORTCUTS = [['J / K', 'Next / previous mail'], ['Enter', 'Open'], ['E', 'Archive'], ['#', 'Move to bin'], ['!', 'Report spam'], ['S', 'Star'], ['U', 'Mark as unread'], ['B', 'Snooze'], ['R / A / F', 'Reply / reply all / forward'],
  ['C', 'Write'], ['T / I', 'Today / inbox'], ['X', 'Select'], ['Z', 'Undo'], ['/', 'Search'], ['0', 'All accounts'], ['1 to 9', 'One account'], ['Ctrl Enter', 'Send'], ['Esc', 'Close or go back']];
const keyOf = (t) => `${t.account}/${t.thread}`;

/** What can be done about a mail right from Today, Waiting or New senders. */
function Todo({ t, act, judge, answer, waitUntil, handIn }) {
  const b = (label, run, quiet) => <button key={label} type="button" className={`btn small ${quiet ? 'quiet' : ''}`} onClick={run}>{label}</button>;
  if (t.work) return (
    <span className="todo">{t.work.link && <a className="btn small" href={t.work.link} target="_blank" rel="noopener noreferrer">Open in Classroom</a>}
      {!['post', 'marked'].includes(t.work.state) && b(t.work.state === 'handed' ? 'Not handed in yet' : 'Mark as handed in', () => handIn(t), true)}</span>
  );
  const done = b('Done', () => act('done', [t]), true);
  const list = t.todo === 'new' ? [b('Allow', () => judge([t.sender], 'allow')), b('Block', () => judge([t.sender], 'block'), true)]
    : t.todo === 'wait' ? [t.wait.over && b('Follow up', () => answer('followup', t)), t.wait.over && b('Wait longer', () => act('waitmore', [t], waitUntil()), true), b('Stop waiting', () => act('stopwait', [t]), true)]
      : t.todo && t.todo !== 'code' ? [(t.todo === 'reply' || t.owed) && b('Reply', () => answer('reply', t)), done] : [];
  return list.length > 0 && <span className="todo">{list}</span>;
}

function Row({ t, account, current, selected, selecting, showAccount, folder, compact, open, toggle, act, say, ...todo }) {
  const byClass = t.work && t.group === t.work.course; // the class is in the heading already
  const why = t.work ? workLabel(t) : t.due ? dueLabel(t.due) : t.wait && waitLabel(t.wait);
  const out = folder === 'sent' || t.onlySent, names = t.work ? (byClass ? t.work.teacher : t.work.course || t.work.teacher) : out ? `To ${t.to.join(', ')}` : t.names.join(', ');
  const face = initial(out ? t.to[0] : t.names.find((n) => n !== 'me') || t.names[0]);
  return (
    <li className={`row ${t.unread ? 'unread' : ''} ${current ? 'current' : ''} ${selected ? 'selected' : ''} ${compact ? 'compact' : ''}`} data-key={keyOf(t)} style={{ '--c': account.color }}>
      <label className={`pick ${selecting ? 'show' : ''}`}><input type="checkbox" checked={selected} onChange={(e) => toggle(t, e.nativeEvent.shiftKey)} aria-label={`Select ${t.subject}`} />
        <i className={`face ${t.unread ? '' : 'read'}`} title={account.email} aria-hidden="true">{face}</i></label>
      <button type="button" className="row-main" onClick={() => open(t)} aria-current={current || undefined}>
        <span className="row-top"><span className="names">{names}</span>{t.count > 1 && <span className="count">{t.count}</span>}{t.files && <Paperclip size={14} aria-label="Has files" />}<time>{t.snoozed && folder === 'snoozed' ? `${shortDate(t.snoozed)}, ${clock(t.snoozed)}` : shortDate(t.last)}</time></span>
        <span className="subj">{(t.unread || showAccount) && <span className="sr">{t.unread && 'Unread. '}{showAccount && `In ${account.email}. `}</span>}{t.work?.title || t.subject || 'No subject'}</span>
        {(!compact || why) && <span className="snip">{why ? <span className="label why">{why}</span> : t.labels.map((l) => <span key={l} className="label">{l}</span>)}{t.work ? [!byClass && t.work.teacher, t.work.words].filter(Boolean).join(': ') : t.due && t.due.text !== t.subject ? t.due.text : t.snippet}</span>}
      </button>
      <span className="row-side">
        <button type="button" className={`star-btn ${t.starred ? 'on' : ''}`} aria-label={t.starred ? 'Remove star' : 'Star'} aria-pressed={t.starred} onClick={() => act(t.starred ? 'unstar' : 'star', [t])}><Star size={17} /></button>
      </span>
      {t.otp && <button type="button" className="btn small otp" onClick={() => { navigator.clipboard.writeText(t.otp); say('Code copied'); }}><Copy size={14} />Copy code <b className="code">{t.otp}</b></button>}
      <Todo t={t} act={act} {...todo} />
    </li>
  );
}

function DraftRows({ list, accounts, marks, onOpen, outbox, onCancel, onRetry, onDelete }) {
  return list.map((d) => {
    const a = accounts.find((x) => x.id === d.account);
    if (!a) return null;
    const p = d.payload;
    return (
      <li key={`${d.gmail ? 'g' : ''}${d.id ?? d.gmail}`} className="row">
        <span className="pick"><Mark photo={a.photo} color={a.color} mark={marks[a.id]} size={32} title={a.email} /></span>
        <button type="button" className="row-main" onClick={() => (outbox ? onCancel(d) : onOpen(d))}>
          <span className="row-top"><span className="names">{(p.to || []).length ? `To ${p.to.map(who).join(', ')}` : 'No recipient yet'}</span><time>{outbox ? `${shortDate(d.sendAt)}, ${clock(d.sendAt)}` : shortDate(d.date)}</time></span>
          <span className="subj">{p.subject || 'No subject'}</span>
          {d.error && <span className="snip bad-text">{d.error}</span>}
        </button>
        <span className="row-side">{outbox ? <>{d.state === 'failed' && <button type="button" className="btn small" onClick={() => onRetry(d)}>Try again</button>}<button type="button" className="btn small quiet" onClick={() => onCancel(d)}>Edit</button></>
          : <IconButton icon={Trash2} label="Delete draft" onClick={() => onDelete(d)} />}</span>
      </li>
    );
  });
}

export default function App() {
  const [state, setState] = useState(null), [down, setDown] = useState('');
  const [view, setView] = useState({ folder: 'inbox', account: null, label: null, filter: '' });
  const [list, setList] = useState({ threads: [], more: false }), [limit, setLimit] = useState(60), [extra, setExtra] = useState([]);
  const [current, setCurrent] = useState(null), [picked, setPicked] = useState(new Map()), [version, setVersion] = useState(0);
  const [text, setText] = useState(''), [query, setQuery] = useState(''), [remote, setRemote] = useState(null), [searching, setSearching] = useState(false);
  const [composer, setComposer] = useState(null), [dialog, setDialog] = useState(null), [addFor, setAddFor] = useState(''), [nav, setNav] = useState(false), [toast, setToast] = useState(null);
  const [snoozeOpen, setSnoozeOpen] = useState(false), [loadingOlder, setLoadingOlder] = useState(false), [loaded, setLoaded] = useState(false);
  const [side, setSide] = useState(remembered.side || SIDE.reset), [listWidth, setListWidth] = useState(remembered.list || LIST.reset), [more, setMore] = useState(!!remembered.more);
  useEffect(() => { localStorage.setItem('layout', JSON.stringify({ side, list: listWidth, more })); }, [side, listWidth, more]);
  const searchBox = useRef(null), listBox = useRef(null), undo = useRef(null), toastTimer = useRef(), anchor = useRef(null), seq = useRef(0);

  const say = useCallback((msg, opt = {}) => { clearTimeout(toastTimer.current); setToast({ msg, ...opt }); toastTimer.current = setTimeout(() => setToast(null), opt.ms || (opt.bad ? 8000 : 5000)); }, []);
  const accounts = state?.accounts || [], marks = useMemo(() => marksFor(accounts), [accounts.map((a) => a.email).join()]);
  const byId = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);
  const waitUntil = () => Date.now() + state.settings.followDays * 864e5;
  const special = view.folder === 'drafts' || view.folder === 'outbox', isList = !special || !!query;

  const refresh = useCallback(async () => {
    const n = ++seq.current;
    try {
      const p = new URLSearchParams({ limit });
      if (view.account) p.set('account', view.account);
      if (query) p.set('q', query); else if (view.label) p.set('label', view.label); else p.set('folder', view.folder);
      if (view.filter && !query) p.set('filter', view.filter);
      const [s, l] = await Promise.all([get('/state'), !query && (view.folder === 'drafts' || view.folder === 'outbox') ? get(`/${view.folder}`) : get(`/threads?${p}`)]);
      if (n !== seq.current) return;
      setState(s); setDown(''); setLoaded(true);
      if (Array.isArray(l)) setExtra(view.account ? l.filter((d) => d.account === view.account) : l); else setList(l);
      setVersion((v) => v + 1);
    } catch (e) { if (n === seq.current) setDown(e.message); }
  }, [view, query, limit]);
  useEffect(() => { refresh(); }, [refresh]);

  const live = useRef({});
  live.current = { refresh, say, state };
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.addEventListener('changed', () => live.current.refresh());
    es.addEventListener('hello', () => live.current.refresh());
    es.addEventListener('sent', () => { live.current.say('Sent'); live.current.refresh(); });
    es.addEventListener('problem', (e) => live.current.say(JSON.parse(e.data).text, { bad: true }));
    es.addEventListener('mail', (e) => {
      const m = JSON.parse(e.data);
      if (live.current.state?.settings.notifications && m.notify && window.Notification?.permission === 'granted') {
        const n = new Notification(m.from, { body: `${m.subject || 'No subject'}${m.otp ? `\nCode: ${m.otp}` : ''}\n${m.to}`, tag: `${m.account}/${m.thread}`, icon: '/icon.svg' });
        n.onclick = () => { window.focus(); n.close(); setQuery(''); setText(''); setView({ folder: 'inbox', account: null, label: null, filter: '' }); setCurrent(`${m.account}/${m.thread}`); };
      }
      live.current.refresh();
    });
    const online = () => post('/online').catch(() => {});
    window.addEventListener('online', online);
    const u = new URLSearchParams(location.search);
    if (u.get('added')) say(`${u.get('added')} added. Bringing in your mail…`);
    if (u.get('problem')) say(u.get('problem'), { bad: true, ms: 15000 });
    if (location.search) history.replaceState(null, '', '/');
    return () => { es.close(); window.removeEventListener('online', online); };
  }, []);

  // An account without a picture gets its Google photo by itself, once its mail is here.
  const asked = useRef(new Set());
  useEffect(() => { for (const a of accounts) if (a.photo === null && a.state === 'ready' && a.auth !== 'demo' && !asked.current.has(a.id)) { asked.current.add(a.id); fetchGooglePhoto(a.id).catch(() => {}); } }, [accounts]);

  const total = accounts.reduce((n, a) => n + (a.counts.inbox || 0), 0);
  useEffect(() => { document.title = total ? `(${total}) Mailroom` : 'Mailroom'; }, [total]);
  useEffect(() => {
    if (!state) return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => { document.documentElement.dataset.theme = state.settings.theme === 'auto' ? (mq.matches ? 'dark' : 'light') : state.settings.theme; paintTitleBar(); };
    apply(); mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [state?.settings.theme]);

  // The window's own title bar takes the colour of the account on screen.
  const tone = byId.get(view.account)?.color || EVERYONE;
  useEffect(paintTitleBar, [tone, !state]);

  // The open mail stays on screen even after it has left the list.
  const threads = remote?.threads || list.threads;
  const [kept, setKept] = useState(null);
  const found = threads.find((t) => keyOf(t) === current);
  useEffect(() => { if (found) setKept(found); }, [found]);
  const thread = current ? found || (kept && keyOf(kept) === current ? kept : null) : null;

  const go = (part) => { setView((v) => ({ ...v, filter: '', label: null, ...part })); setQuery(''); setText(''); setRemote(null); setCurrent(null); setPicked(new Map()); setLimit(60); setNav(false); listBox.current?.scrollTo(0, 0); };
  const act = useCallback(async (action, items, value) => {
    if (!items.length) return;
    if (action === 'delete' && !confirm(items.length === 1 ? 'Delete this conversation forever? This can’t be undone.' : `Delete ${items.length} conversations forever? This can’t be undone.`)) return;
    const keys = new Set(items.map(keyOf));
    if ((LEAVES.has(action) || action === 'unread') && keys.has(current)) {
      const i = threads.findIndex((t) => keyOf(t) === current), wide = matchMedia('(min-width: 1000px)').matches;
      const next = action === 'unread' || !wide ? null : threads.slice(i + 1).find((t) => !keys.has(keyOf(t))) || threads.slice(0, i).findLast((t) => !keys.has(keyOf(t)));
      setCurrent(next ? keyOf(next) : null);
    }
    if (LEAVES.has(action)) setPicked(new Map());
    setRemote((r) => (r && LEAVES.has(action) ? { ...r, threads: r.threads.filter((t) => !keys.has(keyOf(t))) } : r));
    try {
      const r = await post('/actions', { action, value, threads: items.map(({ account, thread: id, box }) => ({ account, thread: id, box })) });
      if (DONE[action] && !(action === 'read' && items.length === 1)) {
        undo.current = r.undo.length ? r.undo : null;
        const what = action === 'snooze' ? `Snoozed until ${shortDate(value)}, ${clock(value)}` : action === 'waitmore' ? `Reminder on ${shortDate(value)} if nobody answers` : DONE[action];
        say(items.length > 1 ? `${what} (${items.length})` : what, { undo: r.undo.length ? r.undo : null });
      }
      refresh();
    } catch (e) { say(e.message, { bad: true }); }
  }, [current, threads, refresh]);
  /** Lets new senders in or turns them away. */
  const judge = async (addresses, verdict) => {
    try {
      const r = await post('/senders', { addresses, state: verdict }), one = addresses.length === 1 ? addresses[0] : `${addresses.length} senders`;
      undo.current = r.undo;
      if (view.folder === 'screen' || verdict === 'block') setCurrent(null);
      say(verdict === 'allow' ? `${one} allowed. Their mail is in the inbox.` : `${one} blocked. Their mail goes to the bin.`, { undo: r.undo });
      refresh();
    } catch (e) { say(e.message, { bad: true }); }
  };
  /** Ticks Classroom work as handed in, or takes the tick away. */
  const handIn = async (t) => {
    const on = t.work.state !== 'handed';
    try { const r = await post('/classroom/handed', { account: t.account, item: t.work.id, on }); undo.current = r.undo; say(on ? 'Ticked as handed in' : 'Back on the to-do list', { undo: r.undo }); refresh(); }
    catch (e) { say(e.message, { bad: true }); }
  };
  const runUndo = async (u) => {
    if (!u) return;
    undo.current = null; setToast(null);
    if (typeof u === 'function') return u();
    try { await post('/undo', { undo: u }); say('Undone'); refresh(); } catch (e) { say(e.message, { bad: true }); }
  };
  const open = useCallback((t) => { setCurrent(keyOf(t)); setSnoozeOpen(false); if (t.unread) act('read', [t]); }, [act]);
  const toggle = (t, range) => setPicked((p) => {
    const n = new Map(p), k = keyOf(t);
    if (range && anchor.current) {
      const a = threads.findIndex((x) => keyOf(x) === anchor.current), b = threads.findIndex((x) => keyOf(x) === k);
      if (a >= 0) for (const x of threads.slice(Math.min(a, b), Math.max(a, b) + 1)) n.set(keyOf(x), x);
    } else n.has(k) ? n.delete(k) : n.set(k, t);
    anchor.current = k;
    return n;
  });

  const write = (kind, m) => {
    const a = byId.get(m?.account ?? view.account) || accounts[0];
    setComposer({ key: Date.now(), start: startMail(kind, m, a) });
  };
  const reopen = ({ payload, account, draft }) => setComposer({ key: Date.now(), start: { cc: [], bcc: [], to: [], files: [], body: '', quote: '', ...payload, account, draft } });
  const openDraft = async (d) => {
    if (!d.gmail) return reopen({ payload: d.payload, account: d.account, draft: d.id });
    try { const m = await get(`/drafts/gmail/${d.gmail}`); reopen({ account: d.account, payload: { to: m.to, cc: m.cc, subject: m.subject, body: m.html || m.text.replace(/\n/g, '<br>'), inReplyTo: undefined, gmailDraft: m.id } }); }
    catch (e) { say(e.message, { bad: true }); }
  };
  const takeBack = async (id) => { try { reopen(await post(`/outbox/${id}/cancel`)); refresh(); } catch (e) { say(e.message, { bad: true }); } };
  const onSent = ({ id, sendAt }, at) => {
    refresh();
    if (at) return say(`Scheduled for ${shortDate(at)}, ${clock(at)}`, { undo: () => takeBack(id) });
    if (sendAt - Date.now() > 500) { undo.current = () => takeBack(id); say('Sending…', { undo: () => takeBack(id), ms: sendAt - Date.now() }); }
  };
  const answer = async (kind, t = thread) => { if (!t) return; try { const d = await get(`/thread/${t.account}/${encodeURIComponent(t.thread)}?box=${t.box}`); write(kind, (kind === 'followup' && d.messages.findLast((m) => m.sent)) || d.messages.at(-1)); } catch (e) { say(e.message, { bad: true }); } };
  const searchGmail = async () => {
    setSearching(true);
    try { const r = await post('/search', { q: query, account: view.account }); setRemote(r); if (r.failed.length) say(`Couldn’t search ${r.failed.join(', ')}`, { bad: true }); }
    catch (e) { say(e.message, { bad: true }); }
    setSearching(false);
  };
  const older = async () => {
    setLoadingOlder(true);
    const r = await Promise.allSettled(accounts.filter((a) => !view.account || a.id === view.account).map((a) => post(`/accounts/${a.id}/older`)));
    const bad = r.find((x) => x.status === 'rejected'), n = r.reduce((s, x) => s + (x.value?.added || 0), 0);
    say(bad ? bad.reason.message : n ? `${n} older mails added` : 'That’s everything', { bad: !!bad });
    if (n) setLimit((l) => l + 100);
    setLoadingOlder(false);
  };

  // --- Keyboard
  const keys = (e) => {
    const el = e.target;
    if (e.ctrlKey || e.metaKey || e.altKey || dialog || el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName) || (el.tagName === 'INPUT' && el.type !== 'checkbox') || el.closest?.('.composer, .popover')) return;
    const chosen = picked.size ? [...picked.values()] : thread ? [thread] : [];
    const move = (d) => { const i = threads.findIndex((t) => keyOf(t) === current), t = threads[i < 0 ? 0 : i + d]; if (t) { open(t); document.querySelector(`[data-key="${CSS.escape(keyOf(t))}"]`)?.scrollIntoView({ block: 'nearest' }); } };
    const away = thread && thread.box !== 'all';
    const map = {
      j: () => move(1), k: () => move(-1), e: () => !away && act('archive', chosen), '#': () => act(away ? 'delete' : 'trash', chosen), '!': () => !away && act('spam', chosen),
      s: () => chosen.length && act(chosen.every((t) => t.starred) ? 'unstar' : 'star', chosen), u: () => act('unread', chosen), b: () => thread && setSnoozeOpen(true),
      r: () => answer('reply'), a: () => answer('all'), f: () => answer('forward'), c: () => write('new'), t: () => go({ folder: 'today' }), i: () => go({ folder: 'inbox' }), x: () => thread && toggle(thread), z: () => runUndo(undo.current),
      '/': () => { searchBox.current.focus(); searchBox.current.select(); }, '?': () => setDialog('keys'), 0: () => go({ account: null }),
      Escape: () => (picked.size ? setPicked(new Map()) : current ? setCurrent(null) : query && go({})),
    };
    const fn = map[e.key] || (/^[1-9]$/.test(e.key) && accounts[e.key - 1] && (() => go({ account: accounts[e.key - 1].id })));
    if (fn && !(e.repeat && !['j', 'k'].includes(e.key))) { e.preventDefault(); fn(); }
  };
  const keyRef = useRef(keys);
  keyRef.current = keys;
  const onKey = useCallback((e) => keyRef.current(e), []);
  useEffect(() => { window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey); }, []);

  if (!state) return <main className="welcome"><p className="lead" role="status">{down || 'Opening Mailroom…'}</p></main>;
  const toasts = toast && <div className={`toast ${toast.bad ? 'bad' : ''}`} role={toast.bad ? 'alert' : 'status'}><span>{toast.msg}</span>{toast.undo && <button type="button" onClick={() => runUndo(toast.undo)}>Undo</button>}<button type="button" aria-label="Dismiss" onClick={() => setToast(null)}><X size={16} /></button></div>;
  if (!accounts.length) return <><Welcome state={state} say={say} refresh={refresh} />{toasts}</>;

  const scope = view.account ? byId.get(view.account) : null;
  const count = (k) => (scope ? scope.counts[k] || 0 : accounts.reduce((n, a) => n + (a.counts[k] || 0), 0));
  const title = query ? `Results for “${query}”` : view.label || FOLDERS.find((f) => f[0] === view.folder)[1];
  const troubled = accounts.filter((a) => a.state === 'login' || a.state === 'offline'), syncing = accounts.filter((a) => a.state === 'syncing' || a.state === 'connecting');
  const demo = accounts.some((a) => a.auth === 'demo'), addAccount = (email = '') => { setNav(false); setAddFor(email); setDialog('add'); };
  const chosen = [...picked.values()], inBin = ['spam', 'trash'].includes(view.folder) && !query && !view.label;
  const byDay = query || view.label || view.folder !== 'snoozed'; // snoozed mail is in order of when it comes back
  const labels = scope ? scope.labels : [...new Set(accounts.flatMap((a) => a.labels))].sort();

  return (
    <div className={`app tone ${thread ? 'reading' : ''} ${nav ? 'nav-open' : ''} ${side < SIDE.min ? 'slim' : ''}`} style={{ '--accent': tone, '--side': `${side}px`, '--list': `${listWidth}px`, '--reader': `${READER}px` }}>
      <header className="top">
        <div className="brand"><IconButton icon={Menu} label="Menu" className="nav-btn" onClick={() => setNav(true)} /><img src="/icon.svg?v=2" alt="" width="28" height="28" /><b className="wordmark">Mailroom</b>
          <IconButton icon={RefreshCw} label="Check for new mail" className={`refresh ${syncing.length ? 'spin' : ''}`} onClick={() => post('/refresh').then(() => say('Checking for new mail')).catch((e) => say(e.message, { bad: true }))} /></div>
        <nav className="tabs" aria-label="Accounts">
          <button type="button" className={`tab ${!scope ? 'on' : ''}`} aria-current={!scope || undefined} title="All accounts (0)" onClick={() => go({ account: null })}><span className="name">All accounts</span>{total > 0 && <span className="n">{total}</span>}</button>
          {accounts.map((a, i) => <button key={a.id} type="button" className={`tab ${scope?.id === a.id ? 'on' : ''}`} aria-current={scope?.id === a.id || undefined} title={a.error || (i < 9 ? `${a.email} (${i + 1})` : a.email)} onClick={() => go({ account: a.id })}>
            <Mark photo={a.photo} color={a.color} mark={marks[a.id]} size={22} /><span className="name">{a.email}</span>{a.error ? <span className="n alert" role="img" aria-label="Needs attention">!</span> : a.counts.inbox > 0 && <span className="n">{a.counts.inbox}</span>}</button>)}
          <IconButton icon={Plus} label="Add account" className="add-tab" onClick={() => addAccount()} />
        </nav>
        <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); setRemote(null); setCurrent(null); setPicked(new Map()); setQuery(text.trim()); }}>
          <Search size={17} aria-hidden="true" />
          <input ref={searchBox} type="search" value={text} placeholder={scope ? 'Search this account' : 'Search mail'} aria-label="Search mail" title="Try from:asha, is:unread, has:attachment, after:2026-12-01"
            onChange={(e) => { setText(e.target.value); if (!e.target.value) { setQuery(''); setRemote(null); } }} onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setText(''); setQuery(''); setRemote(null); e.target.blur(); } }} />
        </form>
      </header>

      <nav className="side" aria-label="Folders">
        <IconButton icon={X} label="Close menu" className="nav-close" onClick={() => setNav(false)} />
        <button type="button" className="btn primary write-btn" onClick={() => { setNav(false); write('new'); }} title="Write (C)"><PenLine size={17} /><span className="name">Write</span></button>
        <ul className="folders">
          {FOLDERS.filter(([id]) => more || !EXTRA.has(id) || (view.folder === id && !view.label && !query) || (POPS_UP.has(id) && count(id) > 0)).filter(([id]) => id !== 'classroom' || view.folder === id || count('classes') > 0).map(([id, name, Icon]) => { const n = { today: count('today'), screen: count('screen'), waiting: count('waiting'), inbox: count('inbox'), classroom: count('classroom'), drafts: count('drafts'), outbox: count('outbox'), snoozed: count('snoozed'), spam: count('spam') }[id], on = view.folder === id && !view.label && !query;
            return <li key={id}><button type="button" className={on ? 'on' : ''} aria-current={on ? 'page' : undefined} title={name} onClick={() => go({ folder: id })}><Icon size={18} strokeWidth={1.9} /><span className="name">{name}</span>{n > 0 && <span className="n">{n}</span>}</button></li>; })}
          <li><button type="button" className={`more ${more ? 'open' : ''}`} aria-expanded={more} title={more ? 'Fewer folders' : 'More folders'} onClick={() => setMore(!more)}><ChevronDown size={18} strokeWidth={1.9} /><span className="name">{more ? 'Less' : 'More'}</span></button></li>
        </ul>
        {labels.length > 0 && <><h2 className="labels-head">Labels</h2><ul className="folders labels">{labels.map((l) => <li key={l}><button type="button" className={view.label === l && !query ? 'on' : ''} onClick={() => go({ label: l })}><span className="name">{l}</span></button></li>)}</ul></>}
        <div className="side-foot"><button type="button" className="btn quiet" onClick={() => { setNav(false); setDialog('settings'); }} title="Settings"><Gear size={18} /><span className="name">Settings</span></button></div>
      </nav>
      {nav && <div className="shade" onClick={() => setNav(false)} />}

      <main className="list">
        {chosen.length ? (
          <div className="bulk"><b>{chosen.length} selected</b>
            {inBin ? <><button type="button" className="btn small" onClick={() => act('restore', chosen)}>Move to inbox</button><button type="button" className="btn small quiet" onClick={() => act('delete', chosen)}>Delete forever</button></> : <>
              <IconButton icon={Archive} label="Archive" onClick={() => act('archive', chosen)} /><IconButton icon={Trash2} label="Move to bin" onClick={() => act('trash', chosen)} /><IconButton icon={ShieldAlert} label="Report spam" onClick={() => act('spam', chosen)} />
              <IconButton icon={MailOpen} label="Mark as read" onClick={() => { act('read', chosen); setPicked(new Map()); }} />
              <Popover align="right" label="Snooze until" button={(p) => <IconButton icon={AlarmClock} label="Snooze" {...p} />}>{(shut) => <LaterMenu verb="Snooze" onPick={(t) => { shut(); act('snooze', chosen, t); }} />}</Popover></>}
            <button type="button" className="btn small quiet" onClick={() => setPicked(new Map(threads.map((t) => [keyOf(t), t])))}>All</button><IconButton icon={X} label="Clear selection" onClick={() => setPicked(new Map())} /></div>
        ) : (
          <div className="list-head"><h1>{title}</h1>
            {inBin && threads.length > 0 && <button type="button" className="btn small quiet" onClick={() => act('delete', threads)}>Delete all shown</button>}
            {view.folder === 'screen' && !query && !view.label && threads.length > 1 && <button type="button" className="btn small quiet" onClick={() => judge([...new Set(threads.map((t) => t.sender))], 'allow')}>Allow all</button>}</div>
        )}
        {['inbox', 'all', 'classroom'].includes(view.folder) && !view.label && !query && !chosen.length && <div className="filters" role="group" aria-label="Show">{(view.folder === 'classroom' ? CLASS_FILTERS : FILTERS).map(([v, n]) => <button key={v} type="button" className={view.filter === v ? 'on' : ''} aria-pressed={view.filter === v} onClick={() => { setView((x) => ({ ...x, filter: v })); setLimit(60); }}>{n}</button>)}</div>}
        {view.folder === 'inbox' && !view.label && !query && count('screen') > 0 && <div className="notice"><span>{count('screen') === 1 ? 'Someone new has written to you.' : `${count('screen')} mails from people who never wrote before.`}</span>
          <button type="button" className="btn small" onClick={() => go({ folder: 'screen' })}>Take a look</button></div>}
        {demo && <div className="notice"><span><b>This is sample mail.</b> Add your Gmail to see your own.</span>
          <button type="button" className="btn primary small" onClick={() => addAccount()}>Add your Gmail</button>
          <button type="button" className="btn quiet small" onClick={() => { setCurrent(null); del('/demo').then(refresh).catch((e) => say(e.message, { bad: true })); }}>Remove sample mail</button></div>}
        {down && <p className="notice bad" role="alert">{down}</p>}
        {troubled.map((a) => <div key={a.id} className="notice bad"><span><b>{a.email}</b> {a.error}{a.state === 'offline' && <> <Countdown at={a.retryAt} /></>}</span>{a.state === 'offline' && a.retryAt && <button type="button" className="btn small" onClick={() => post(`/accounts/${a.id}/retry`).catch((e) => say(e.message, { bad: true }))}>Try now</button>}{a.state === 'login' && <button type="button" className="btn small" onClick={() => addAccount(a.email)}>Sign in again</button>}</div>)}
        {syncing.length > 0 && <p className="notice" role="status">Bringing in mail from {syncing.map((a) => a.email).join(', ')}…</p>}
        <div className="list-scroll" ref={listBox}>
          <ul className="rows">
            {isList ? threads.map((t, i) => {
              const heading = (x) => x.group || (byDay && dayGroup(x.last)), a = byId.get(t.account), day = heading(t);
              return a && <Fragment key={keyOf(t) + (t.work?.id || '')}>{day && (!i || day !== heading(threads[i - 1])) && <li className="day"><h2>{day}</h2></li>}
                <Row t={t} account={a} current={keyOf(t) === current} selected={picked.has(keyOf(t))} selecting={picked.size > 0} showAccount={!scope && accounts.length > 1} folder={view.folder} compact={state.settings.density === 'compact'} open={open} toggle={toggle} act={act} say={say} judge={judge} answer={answer} waitUntil={waitUntil} handIn={handIn} /></Fragment>; })
              : <DraftRows list={extra} accounts={accounts} marks={marks} outbox={view.folder === 'outbox'} onOpen={openDraft} onCancel={(d) => takeBack(d.id)} onRetry={(d) => post(`/outbox/${d.id}/retry`).then(refresh)} onDelete={(d) => del(d.gmail ? `/drafts/gmail/${d.gmail}` : `/drafts/${d.id}`).then(refresh)} />}
          </ul>
          {loaded && (isList ? !threads.length : !extra.length) && !syncing.length && <p className="empty">{query ? 'No matches in the mail stored here.' : view.filter ? (view.folder === 'classroom' ? 'Nothing from Classroom here yet.' : 'Nothing matches this filter.') : view.label ? 'No mail with this label.' : EMPTY[view.folder]}</p>}
          <div className="list-end">
            {query && !remote && <button type="button" className="btn" disabled={searching} onClick={searchGmail}>{searching ? 'Searching Gmail…' : 'Search older mail in Gmail'}</button>}
            {remote && <p className="dim">These results came from Gmail.</p>}
            {isList && !query && list.more && <button type="button" className="btn" onClick={() => setLimit((l) => l + 100)}>Show more</button>}
            {isList && !query && !list.more && threads.length > 0 && !inBin && !['today', 'waiting', 'screen', 'classroom'].includes(view.folder) && accounts.some((a) => a.auth !== 'demo') && <button type="button" className="btn quiet" disabled={loadingOlder} onClick={older}>{loadingOlder ? 'Getting older mail…' : 'Get older mail from Gmail'}</button>}
          </div>
        </div>
      </main>

      {thread && byId.get(thread.account) ? <Reader thread={thread} account={byId.get(thread.account)} mark={marks[thread.account]} act={act} judge={judge} waitUntil={waitUntil} compose={write} say={say} settings={state.settings} version={version} onKey={onKey} onBack={() => setCurrent(null)} snoozeOpen={snoozeOpen} setSnoozeOpen={setSnoozeOpen} />
        : <section className="reader none" aria-label="Conversation"><div><p>{total ? 'Unread, by account' : 'You’re all caught up'}</p>
          <ul>{accounts.map((a) => <li key={a.id}><button type="button" className="tone" style={{ '--accent': a.color }} onClick={() => go({ folder: 'inbox', account: a.id })}><b>{a.counts.inbox || 0}</b><span className="sr"> unread in </span><span className="name">{a.email}</span></button></li>)}</ul></div></section>}

      <Resizer className="for-side" label="Folder panel width" value={side} min={SIDE.slim} max={SIDE.max} reset={SIDE.reset}
        onChange={(w, step) => setSide(w >= SIDE.min ? w : step > 0 ? SIDE.min : step < 0 || w < (SIDE.min + SIDE.slim) / 2 ? SIDE.slim : SIDE.min)} />
      <Resizer className="for-list" label="Mail list width" value={listWidth} min={LIST.min} max={Math.max(LIST.min, Math.min(LIST.max, window.innerWidth - side - READER))} reset={LIST.reset} onChange={setListWidth} />

      {composer && <Composer key={composer.key} start={composer.start} accounts={accounts} marks={marks} say={say} onClose={() => { setComposer(null); refresh(); }} onSent={onSent} />}
      {dialog === 'settings' && <Dialog title="Settings" wide onClose={() => setDialog(null)}><Settings state={state} marks={marks} say={say} refresh={refresh} onKeys={() => setDialog('keys')} /></Dialog>}
      {dialog === 'add' && <Dialog title={addFor ? 'Sign in again' : 'Add a Gmail account'} onClose={() => setDialog(null)}><AddAccount state={state} say={say} email={addFor} onDone={() => { setDialog(null); go({ account: null, folder: 'inbox' }); refresh(); }} /></Dialog>}
      {dialog === 'keys' && <Dialog title="Keyboard shortcuts" onClose={() => setDialog(null)}><dl className="keys">{SHORTCUTS.map(([k, d]) => <div key={k}><dt>{k}</dt><dd>{d}</dd></div>)}</dl></Dialog>}
      {toasts}
    </div>
  );
}
