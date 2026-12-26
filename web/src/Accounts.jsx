import { useEffect, useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { del, get, patch, post, put, squarePhoto, useGooglePhoto as fetchGooglePhoto } from './api.js';
import { Mark } from './ui.jsx';

export const COLORS = ['#1F5FBF', '#C2183C', '#0E7C66', '#7A3FA8', '#A85A00', '#0B7A99', '#4B5A1E', '#A3307E'];

const Out = ({ to, children }) => <a href={`https://console.cloud.google.com/${to}`} target="_blank" rel="noreferrer">{children}</a>;

export function AddAccount({ state, say, onDone, email: first = '' }) {
  const [email, setEmail] = useState(first), [password, setPassword] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [google, setGoogle] = useState(state.googleReady), [id, setId] = useState(''), [secret, setSecret] = useState('');
  const run = async (fn) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError(e.message); } setBusy(false); };
  const add = (e) => { e.preventDefault(); run(async () => { await post('/accounts', { email, password }); say(`${email.trim()} added. Bringing in your mail…`); setEmail(''); setPassword(''); onDone?.(); }); };
  const signIn = () => run(async () => { location.href = (await post('/oauth/start', { email })).url; });
  return (
    <div className="add">
      {!google ? <form onSubmit={add}>
        <label>Gmail address<input type="email" autoComplete="off" required value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label>App password<input type="password" autoComplete="off" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="16 letters" /></label>
        <p className="help">Not your normal password. Google makes a separate one for apps:{' '}
          <a href={`https://myaccount.google.com/apppasswords${email ? `?authuser=${encodeURIComponent(email)}` : ''}`} target="_blank" rel="noreferrer">create an app password<ExternalLink size={13} /></a>, name it Mailroom, and paste it here.
          The page only opens when <a href="https://myaccount.google.com/signinoptions/twosv" target="_blank" rel="noreferrer">2-Step Verification</a> is on.</p>
        {error && <p className="notice bad" role="alert">{error}</p>}
        <div className="row"><button className="btn primary" disabled={busy}>{busy ? 'Checking with Google…' : 'Add account'}</button>
          <button type="button" className="btn quiet" onClick={() => { setGoogle(true); setError(''); }}>Use Google sign-in instead</button></div>
      </form> : <div>
        {state.googleReady ? <p className="help">You’ll choose the account on Google’s page. Because this is your own private app, Google shows a warning first: choose Advanced, then continue.</p> : <>
          <p className="help">Google only lets registered apps sign people in, so this needs a one-time setup. After that it’s one click per account.</p>
          <ol className="steps">
            <li><Out to="projectcreate">Create a project</Out>. Any name works.</li>
            <li><Out to="auth/overview">Set up sign-in</Out>: app name Mailroom, your email, audience “External”.</li>
            <li><Out to="auth/scopes">Add the scope</Out> <code>https://mail.google.com/</code> and save.</li>
            <li><Out to="auth/audience">Publish the app</Out>, or Google signs you out every 7 days.</li>
            <li><Out to="auth/clients/create">Create a client</Out> of type “Desktop app”, then paste its two values here.</li>
          </ol>
          <label>Client ID<input value={id} onChange={(e) => setId(e.target.value)} autoComplete="off" /></label>
          <label>Client secret<input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" /></label></>}
        {error && <p className="notice bad" role="alert">{error}</p>}
        <div className="row"><button type="button" className="btn primary" disabled={busy} onClick={state.googleReady ? signIn : () => run(async () => { await post('/oauth', { id, secret }); await signIn(); })}>Sign in with Google</button>
          <button type="button" className="btn quiet" onClick={() => { setGoogle(false); setError(''); }}>Use an app password</button></div>
      </div>}
    </div>
  );
}

export function Welcome({ state, say, refresh }) {
  return (
    <main className="welcome">
      <img src="/icon.svg?v=2" alt="" width="72" height="72" />
      <p className="wordmark">Mailroom</p>
      <h1>All your Gmail accounts, one inbox</h1>
      <p className="lead">Add your first account to begin. Mailroom runs on this computer, and your mail and passwords stay on it.</p>
      <div className="envelope"><AddAccount state={state} say={say} onDone={refresh} /></div>
      <p className="try">Just looking? <button type="button" className="link" onClick={async () => { await post('/demo'); refresh(); }}>Try it with sample mail</button></p>
    </main>
  );
}

function AccountCard({ a, mark, say }) {
  const [name, setName] = useState(a.name), [signature, setSignature] = useState(a.signature), file = useRef(null);
  const choose = async (f) => { if (!f) return; try { await put(`/accounts/${a.id}/photo`, { data: await squarePhoto(f) }); say('Picture saved'); } catch (e) { say(e.message, { bad: true }); } };
  const save = (part) => patch(`/accounts/${a.id}`, part).catch((e) => say(e.message, { bad: true }));
  const remove = async () => {
    if (!confirm(`Remove ${a.email} from Mailroom?\n\nIts mail stays in Gmail. Drafts and scheduled mail saved here for this account are deleted.`)) return;
    try { await del(`/accounts/${a.id}`); say(`${a.email} removed`); } catch (e) { say(e.message, { bad: true }); }
  };
  return (
    <details className="account-card">
      <summary><Mark photo={a.photo} color={a.color} mark={mark} size={32} /><span><b>{a.email}</b>{a.error && <small className="bad-text">{a.error}</small>}</span></summary>
      <div className="add">
        <div className="photo-row"><Mark photo={a.photo} color={a.color} mark={mark} size={64} />
          <button type="button" className="btn small" onClick={() => file.current.click()}>{a.photo ? 'Change picture' : 'Add a picture'}</button>
          {a.auth !== 'demo' && <button type="button" className="btn small" onClick={() => fetchGooglePhoto(a.id).then(() => say('Google photo saved')).catch((e) => say(e.message, { bad: true }))}>Use my Google photo</button>}
          {a.photo && <button type="button" className="btn small quiet" onClick={() => del(`/accounts/${a.id}/photo`).then(() => say('Picture removed')).catch((e) => say(e.message, { bad: true }))}>Remove picture</button>}
          <input ref={file} type="file" accept="image/*" hidden aria-label={`Picture for ${a.email}`} onChange={(e) => { choose(e.target.files[0]); e.target.value = ''; }} /></div>
        <label>Your name on sent mail<input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name !== a.name && save({ name })} /></label>
        <label>Signature<textarea rows="3" value={signature} onChange={(e) => setSignature(e.target.value)} onBlur={() => signature !== a.signature && save({ signature })} /></label>
        <fieldset><legend>Account colour</legend><div className="swatches">{COLORS.map((c, i) => <label key={c} title={`Colour ${i + 1}`}><input type="radio" name={`c${a.id}`} aria-label={`Colour ${i + 1}`} checked={a.color.toUpperCase() === c} onChange={() => save({ color: c })} /><Mark color={c} mark={mark} size={34} /></label>)}</div></fieldset>
        <label className="check"><input type="checkbox" checked={a.notify} onChange={(e) => save({ notify: e.target.checked })} />Notify me about new mail here</label>
        <button type="button" className="btn danger" onClick={remove}>Remove account</button>
      </div>
    </details>
  );
}

/** People who were turned away, with a way back. */
function Blocked({ say }) {
  const [list, setList] = useState([]);
  const load = () => get('/senders').then((r) => setList(r.blocked)).catch(() => {});
  useEffect(() => { load(); }, []);
  if (!list.length) return null;
  return <details className="blocked"><summary>Blocked senders ({list.length})</summary>
    <ul>{list.map((a) => <li key={a}><span className="name">{a}</span><button type="button" className="btn small" aria-label={`Unblock ${a}`} onClick={() => post('/senders', { addresses: [a], state: 'allow' }).then(() => { say(`${a} can write to you again`); load(); }).catch((e) => say(e.message, { bad: true }))}>Unblock</button></li>)}</ul></details>;
}

export function Settings({ state, marks, say, refresh, onKeys }) {
  const s = state.settings, set = (p) => patch('/settings', p).then(refresh).catch((e) => say(e.message, { bad: true }));
  const demo = state.accounts.some((a) => a.auth === 'demo');
  const notifications = async (on) => {
    if (on && (await Notification.requestPermission()) !== 'granted') return say('The browser is blocking notifications for this page. Allow them in the site settings.', { bad: true });
    set({ notifications: on });
  };
  return (
    <div className="settings">
      <section><h3>Accounts</h3>{state.accounts.map((a) => <AccountCard key={a.id} a={a} mark={marks[a.id]} say={say} />)}
        {demo && <p className="help">You’re looking at sample mail. Adding a real account removes it. <button type="button" className="link" onClick={async () => { await del('/demo'); refresh(); }}>Remove it now</button></p>}</section>
      <section><h3>Add an account</h3><AddAccount state={state} say={say} onDone={refresh} /></section>
      <section className="prefs"><h3>Preferences</h3>
        <label>Appearance<select value={s.theme} onChange={(e) => set({ theme: e.target.value })}><option value="auto">Same as system</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
        <label>List<select value={s.density} onChange={(e) => set({ density: e.target.value })}><option value="comfortable">With preview text</option><option value="compact">Compact</option></select></label>
        <label>Time to undo a sent mail<select value={s.undoSeconds} onChange={(e) => set({ undoSeconds: Number(e.target.value) })}>{[0, 5, 10, 20, 30, 60].map((n) => <option key={n} value={n}>{n ? `${n} seconds` : 'Off'}</option>)}</select></label>
        <label>Remind me when nobody has answered<select value={s.followDays} onChange={(e) => set({ followDays: Number(e.target.value) })}>{[...new Set([1, 2, 3, 4, 5, 7, 10, 14, s.followDays])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>after {n === 1 ? '1 day' : `${n} days`}</option>)}</select></label>
        <label className="check"><input type="checkbox" checked={s.screen} onChange={(e) => set({ screen: e.target.checked })} />Keep people who write for the first time out of the inbox until I allow them</label>
        <label className="check"><input type="checkbox" checked={s.blockImages} onChange={(e) => set({ blockImages: e.target.checked })} />Hide pictures until I ask, so senders can’t see when I open a mail</label>
        <label className="check"><input type="checkbox" checked={s.notifications} onChange={(e) => notifications(e.target.checked)} />Desktop notifications while Mailroom is open</label>
        <button type="button" className="btn small" onClick={onKeys}>See keyboard shortcuts</button>
        <Blocked say={say} />
      </section>
    </div>
  );
}
