// New mail has to show up at once, also during a sync and after the computer slept.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { fakeGmail, raw, tempData, until } from './helpers.js';

const L = { 'X-GM-LABELS': ['\\Inbox'] }, rest = (ms) => new Promise((r) => setTimeout(r, ms));
let g, D, E, engine, proxy, wires = [];
before(async () => {
  g = await fakeGmail({ all: [{ raw: raw({ subject: 'Old' }), ...L }], spam: [{ raw: raw({ subject: 'Prize' }) }], trash: [{ raw: raw({ subject: 'Bin' }) }] });
  // Everything goes through here, so a connection can go silent without closing.
  proxy = net.createServer((a) => {
    const w = { a, b: net.connect(g.imapPort, '127.0.0.1'), dead: false };
    a.on('data', (d) => w.dead || w.b.write(d)); w.b.on('data', (d) => w.dead || a.write(d));
    for (const s of [a, w.b]) { s.on('error', () => {}); s.on('close', () => { a.destroy(); w.b.destroy(); }); }
    wires.push(w);
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { MAILROOM_DATA: tempData(), MAILROOM_IMAP_HOST: '127.0.0.1', MAILROOM_IMAP_PORT: proxy.address().port, MAILROOM_IMAP_SECURE: '0' });
  D = await import('../server/db.js'); E = await import('../server/engine.js');
  const id = Number(D.q('INSERT INTO accounts (email, color, auth, secret) VALUES (?, ?, ?, ?)').run('me@gmail.com', '#112233', 'password', D.seal({ password: 'abcdabcdabcdabcd' })).lastInsertRowid);
  engine = new E.GmailEngine(id);
  engine.start();
  await quiet();
});
after(() => { engine.stop(); proxy.close(); g.close(); setTimeout(() => process.exit(), 200); });
const quiet = async () => { await until(() => engine.state === 'ready' && !engine.syncing, 'a finished sync'); await rest(1000); await until(() => !engine.syncing, 'quiet'); };
const arrive = (subject) => g.server.appendMessage(g.box('[Gmail]/All Mail'), [], new Date(), raw({ subject }), false, L);
const here = (subject) => until(() => D.q('SELECT 1 FROM messages WHERE subject = ?').get(subject), subject, 6000);

test('mail that arrives in the middle of a sync is not left for the next one', async () => {
  const c = engine.syncClient, lock = c.getMailboxLock.bind(c);
  let sent = false;
  c.getMailboxLock = async (p, ...a) => { if (/Spam/.test(p) && !sent) { sent = true; arrive('During'); } return lock(p, ...a); };
  engine.sync(true);
  await here('During');
  assert.ok(sent);
  await quiet();
  let extra = 0;
  const sync = engine.sync.bind(engine);
  engine.sync = (...a) => { extra++; return sync(...a); };
  await rest(2500);
  engine.sync = sync;
  assert.equal(extra, 0, 'it does not keep syncing for nothing');
});
test('after sleep, silent connections are replaced and the mail comes in', async () => {
  await quiet();
  for (const w of wires) w.dead = true;
  arrive('While asleep');
  await rest(2500);
  assert.ok(!D.q("SELECT 1 FROM messages WHERE subject = 'While asleep'").get(), 'the silent connection really is silent');
  engine.wake();
  await here('While asleep');
  await quiet();
  arrive('Awake again');
  await here('Awake again');
});
test('waking up during a sync that hangs works too', async () => {
  await quiet();
  for (const w of wires) w.dead = true;
  engine.sync(true);
  arrive('Hung');
  await rest(300);
  engine.wake();
  await here('Hung');
});
test('sleep is noticed by the jump of the clock', async () => {
  const real = Date.now;
  let skip = 0, woke = 0;
  Date.now = () => real() + skip;
  const t = E.onWake(() => woke++, 20, 30_000);
  try { await rest(100); assert.equal(woke, 0); skip = 60_000; await rest(100); assert.equal(woke, 1); } finally { clearInterval(t); Date.now = real; }
});
