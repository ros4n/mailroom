import { useEffect, useState } from 'react';
import { AlarmClockCheck, AlarmClockOff, Archive, ArrowLeft, Clock, Copy, Ellipsis, Forward, Inbox, Mail, Paperclip, Reply, ReplyAll, ShieldAlert, Star, Tag, Trash2, RotateCcw } from 'lucide-react';
import { bytes, fullDate, get, initial, post, shortDate, waitLabel, who } from './api.js';
import { IconButton, LaterMenu, Mark, Popover } from './ui.jsx';
import { MailBody, hasRemoteImages } from './Mail.jsx';

function LabelMenu({ account, current, onToggle, onCreate }) {
  const [text, setText] = useState('');
  const shown = account.labels.filter((l) => l.toLowerCase().includes(text.toLowerCase()));
  return (
    <div className="menu">
      <input className="menu-search" value={text} placeholder="Find or name a new label" aria-label="Find or name a new label" onChange={(e) => setText(e.target.value)} />
      <div className="menu-scroll">
        {shown.map((l) => <label key={l} className="menu-row check"><input type="checkbox" checked={current.includes(l)} onChange={(e) => onToggle(l, e.target.checked)} /><span>{l}</span></label>)}
        {text.trim() && !account.labels.includes(text.trim()) && <button type="button" className="menu-row" onClick={() => { onCreate(text.trim()); setText(''); }}>Create “{text.trim()}”</button>}
        {!account.labels.length && !text && <p className="menu-note">No labels in this account yet.</p>}
      </div>
    </div>
  );
}

function Face({ m, account, className }) {
  if (m.sent && account.photo) return <Mark photo={account.photo} color={account.color} size={36} />;
  return <i className={className} aria-hidden="true">{initial(m.sent ? account.name || account.email : who(m.from))}</i>;
}

function Message({ m, account, open, last, onToggle, compose, say, settings, onKey, reload }) {
  const [shown, setShown] = useState(false), images = shown || m.images || !settings.blockImages;
  const [details, setDetails] = useState(false), [busy, setBusy] = useState(false);
  const others = [...m.to, ...m.cc].filter((p) => p.address.toLowerCase() !== account.email.toLowerCase());
  const me = others.length !== m.to.length + m.cc.length;
  const toLine = m.sent ? others.map(who).join(', ') || 'me' : [me && 'me', ...others.slice(0, 3).map(who)].filter(Boolean).join(', ') + (others.length > 3 ? ` and ${others.length - 3} more` : '');
  const unsubscribe = async () => {
    setBusy(true);
    try {
      const r = await post(`/messages/${m.id}/unsubscribe`);
      if (r.open) window.open(r.open, '_blank', 'noopener,noreferrer');
      else { say(`Unsubscribed from ${who(m.from)}`); reload(); }
    } catch (e) { say(e.message, { bad: true }); }
    setBusy(false);
  };
  if (!open) {
    return <button type="button" className="msg-closed" onClick={onToggle}><Face m={m} account={account} className="face read" /><b>{m.sent ? 'me' : who(m.from)}</b><span>{m.snippet}</span><time>{shortDate(m.date)}</time></button>;
  }
  return (
    <article className="msg">
      <header className="msg-head">
        <Face m={m} account={account} className="face" />
        <button type="button" className="msg-who" onClick={() => setDetails(!details)} aria-expanded={details} title="Show addresses">
          <b>{m.sent ? 'me' : who(m.from)}</b><span className="dim">to {toLine || 'undisclosed recipients'}</span>
        </button>
        <time dateTime={new Date(m.date).toISOString()} title={fullDate(m.date)}>{shortDate(m.date)}</time>
        {!last && <IconButton icon={Reply} label="Reply to this message" onClick={() => compose('reply', m)} />}
      </header>
      {details && (
        <dl className="msg-details">
          <dt>From</dt><dd>{m.from.name} &lt;{m.from.address}&gt;</dd>
          <dt>To</dt><dd>{m.to.map((p) => `${p.name} <${p.address}>`).join(', ')}</dd>
          {m.cc.length > 0 && <><dt>Cc</dt><dd>{m.cc.map((p) => `${p.name} <${p.address}>`).join(', ')}</dd></>}
          <dt>Date</dt><dd>{fullDate(m.date)}</dd>
        </dl>
      )}
      {m.otp && Date.now() - m.date < 864e5 && (
        <div className="notice"><span>Sign-in code <strong className="code">{m.otp}</strong></span>
          <button type="button" className="btn small" onClick={() => { navigator.clipboard.writeText(m.otp); say('Code copied'); }}><Copy size={15} />Copy code</button></div>
      )}
      {m.unsub && !m.sent && (
        <div className="notice"><span>{m.unsubDone ? 'You unsubscribed from this sender.' : 'This is a mailing list.'}</span>
          {!m.unsubDone && <button type="button" className="btn small" disabled={busy} onClick={unsubscribe}>{busy ? 'Unsubscribing…' : 'Unsubscribe'}</button>}</div>
      )}
      {!images && hasRemoteImages(m.html) && (
        <div className="notice"><span>Pictures are hidden so the sender can’t see that you opened this.</span>
          <button type="button" className="btn small" onClick={() => setShown(true)}>Show pictures</button>
          <button type="button" className="btn quiet small" onClick={() => { post('/images', { address: m.from.address }); setShown(true); }}>Always for this sender</button></div>
      )}
      <div className="sheet">
        {m.loaded ? <MailBody message={m} images={images} onKey={onKey} /> : <p className="dim">This message has not been downloaded.</p>}
      </div>
      {m.attachments.length > 0 && (
        <ul className="files">{m.attachments.map((f) => (
          <li key={f.i + f.name}>{account.auth === 'demo'
            ? <button type="button" onClick={() => say('Sample mail has no real files')}><Paperclip size={16} /><span>{f.name}</span><small>{bytes(f.size)}</small></button>
            : <a href={`/api/messages/${m.id}/files/${f.i}${/^image\/(png|jpe?g|gif|webp)$/.test(f.type) ? '?show=1' : ''}`} target={/^image\//.test(f.type) ? '_blank' : undefined} rel="noreferrer" download={/^image\//.test(f.type) ? undefined : f.name}><Paperclip size={16} /><span>{f.name}</span><small>{bytes(f.size)}</small></a>}</li>
        ))}</ul>
      )}
    </article>
  );
}

export function Reader({ thread, account, mark, act, judge, waitUntil, compose, say, settings, onBack, onKey, version, snoozeOpen, setSnoozeOpen }) {
  const [data, setData] = useState(null), [open, setOpen] = useState(new Set()), [tick, setTick] = useState(0);
  const key = `${thread.account}/${thread.thread}/${thread.box}`;
  useEffect(() => { setData(null); }, [key]);
  useEffect(() => {
    let on = true;
    get(`/thread/${thread.account}/${encodeURIComponent(thread.thread)}?box=${thread.box}`).then((d) => {
      if (!on) return;
      setData((old) => { if (!old && d.messages.length) setOpen(new Set([d.messages.at(-1).id, ...d.messages.filter((m) => !m.seen).map((m) => m.id)])); return d; });
    }).catch((e) => on && setData({ messages: [], problem: e.message }));
    return () => { on = false; };
  }, [key, version, tick]);
  const last = data?.messages.at(-1), away = thread.box !== 'all';
  const starred = data ? data.messages.some((m) => m.starred) : thread.starred;
  const many = last && new Set([last.from.address, ...last.to.map((p) => p.address), ...last.cc.map((p) => p.address)].map((x) => x.toLowerCase()).filter((x) => x !== account.email.toLowerCase())).size > 1;
  const wait = data?.wait, stranger = data?.held && data.messages[0]?.from, lastSent = data?.messages.findLast((m) => m.sent);
  const labels = [...new Set(data?.messages.flatMap((m) => m.labels) || thread.labels)];
  return (
    <section className="reader tone" style={{ '--accent': account.color, '--c': account.color }} aria-label="Conversation">
      <div className="bar">
        <IconButton icon={ArrowLeft} label="Back to list" className="back" onClick={onBack} />
        {away ? <>
          <button type="button" className="btn small" onClick={() => act('restore', [thread])}><RotateCcw size={16} />{thread.box === 'spam' ? 'Not spam' : 'Move to inbox'}</button>
          <button type="button" className="btn small quiet" onClick={() => act('delete', [thread])}>Delete forever</button>
        </> : <>
          {thread.inbox ? <IconButton icon={Archive} label="Archive" text="Archive" keys="E" onClick={() => act('archive', [thread])} /> : <IconButton icon={Inbox} label="Move to inbox" onClick={() => act('inbox', [thread])} />}
          <IconButton icon={Trash2} label="Move to bin" text="Bin" keys="#" onClick={() => act('trash', [thread])} />
          <Popover label="Snooze until" open={snoozeOpen} setOpen={setSnoozeOpen} button={(p) => <IconButton icon={Clock} label="Snooze" text="Snooze" keys="B" active={!!thread.snoozed} {...p} />}>
            {(close) => <>{thread.snoozed && <button type="button" className="menu-row" onClick={() => { close(); act('unsnooze', [thread]); }}>Bring back now</button>}
              <LaterMenu verb="Snooze" onPick={(t) => { close(); act('snooze', [thread], t); }} /></>}
          </Popover>
          <span className="grow" />
          <IconButton icon={Star} label={starred ? 'Remove star' : 'Star'} keys="S" active={starred} className="star" onClick={() => act(starred ? 'unstar' : 'star', [thread])} />
          <Popover label="Labels" button={(p) => <IconButton icon={Tag} label="Labels" {...p} />}>
            <LabelMenu account={account} current={labels} onToggle={(l, on) => act(on ? 'label' : 'unlabel', [thread], l)}
              onCreate={async (l) => { try { await post(`/accounts/${account.id}/labels`, { name: l }); act('label', [thread], l); } catch (e) { say(e.message, { bad: true }); } }} />
          </Popover>
          <Popover label="More actions" button={(p) => <IconButton icon={Ellipsis} label="More" {...p} />}>
            {(close) => <div className="menu">
              <button type="button" className="menu-row" onClick={() => { close(); act('unread', [thread]); }}><Mail size={17} />Mark as unread<span className="dim">U</span></button>
              <button type="button" className="menu-row" onClick={() => { close(); act('spam', [thread]); }}><ShieldAlert size={17} />Report spam<span className="dim">!</span></button>
              {lastSent && !wait && <button type="button" className="menu-row" onClick={() => { close(); act('waitmore', [thread], waitUntil()); }}><AlarmClockCheck size={17} />Remind me if nobody answers</button>}
              {wait && <button type="button" className="menu-row" onClick={() => { close(); act('stopwait', [thread]); }}><AlarmClockOff size={17} />Stop waiting for an answer</button>}</div>}
          </Popover>
        </>}
      </div>
      <div className="reader-scroll" key={key}>
        <header className="subject">
          <h1>{thread.subject || 'No subject'}</h1>
          <p><Mark photo={account.photo} color={account.color} mark={mark} size={20} /><span className="dim">{account.email}</span>{labels.map((l) => <span key={l} className="label">{l}</span>)}</p>
        </header>
        {stranger && <div className="notice"><span><b>{who(stranger)}</b> writes to you for the first time.</span>
          <button type="button" className="btn small" onClick={() => judge([stranger.address], 'allow')}>Allow</button><button type="button" className="btn small quiet" onClick={() => judge([stranger.address], 'block')}>Block</button></div>}
        {wait?.over && lastSent && <div className="notice"><span>{waitLabel(wait)}.</span>
          <button type="button" className="btn small" onClick={() => compose('followup', lastSent)}>Write a follow-up</button><button type="button" className="btn small quiet" onClick={() => act('waitmore', [thread], waitUntil())}>Wait longer</button></div>}
        {data?.problem && <p className="notice bad">{data.problem}</p>}
        {!data && <p className="dim loading">Opening…</p>}
        {data?.messages.map((m) => (
          <Message key={m.id} m={m} account={account} open={open.has(m.id)} last={m === last && !away} compose={compose} say={say} settings={settings} onKey={onKey} reload={() => setTick((t) => t + 1)}
            onToggle={() => setOpen((s) => new Set(s).add(m.id))} />
        ))}
      </div>
      {last && !away && (
        <div className="answer">
          <button type="button" className="btn primary" onClick={() => compose('reply', last)}><Reply size={17} />Reply</button>
          {many && <button type="button" className="btn" onClick={() => compose('all', last)}><ReplyAll size={17} />Reply all</button>}
          <button type="button" className="btn" onClick={() => compose('forward', last)}><Forward size={17} />Forward</button>
          <span className="dim">from {account.email}</span>
        </div>
      )}
    </section>
  );
}
