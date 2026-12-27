// When the connection to Gmail breaks, Mailroom has to get back to it by itself.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { fakeGmail, raw, tempData, until } from './helpers.js';

const L = { 'X-GM-LABELS': ['\\Inbox'] };
let g, D, E, engine, proxy, online = true, tries = 0;
const wires = new Set();
before(async () => {
  g = await fakeGmail({ all: [{ raw: raw({ subject: 'Old', body: 'Old text' }), ...L }] });
  // Everything goes through here, so the connection can be cut or go silent.
  proxy = net.createServer((a) => {
    tries++;
    if (!online) return a.destroy();
    const w = { a, b: net.connect(g.imapPort, '127.0.0.1'), dead: false };
    a.on('data', (d) => w.dead || w.b.write(d)); w.b.on('data', (d) => w.dead || a.write(d));
    for (const s of [a, w.b]) { s.on('error', () => {}); s.on('close', () => { a.destroy(); w.b.destroy(); wires.delete(w); }); }
    wires.add(w);
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { MAILROOM_DATA: tempData(), MAILROOM_IMAP_HOST: '127.0.0.1', MAILROOM_IMAP_PORT: proxy.address().port, MAILROOM_IMAP_SECURE: '0', MAILROOM_IMAP_TIMEOUT: '1500' });
  D = await import('../server/db.js'); E = await import('../server/engine.js');
  const id = Number(D.q('INSERT INTO accounts (email, color, auth, secret) VALUES (?, ?, ?, ?)').run('me@gmail.com', '#112233', 'password', D.seal({ password: 'abcdabcdabcdabcd' })).lastInsertRowid);
  engine = new E.GmailEngine(id);
  engine.start();
  await calm();
});
after(() => { engine.stop(); proxy.close(); g.close(); setTimeout(() => process.exit(), 200); });
const calm = () => until(() => engine.state === 'ready' && !engine.syncing && !engine.working && !engine.prefetching, 'a quiet, connected engine');
const cut = () => { online = false; for (const w of wires) w.a.destroy(); };
const arrive = (subject) => g.server.appendMessage(g.box('[Gmail]/All Mail'), [], new Date(), raw({ subject }), false, L);
const here = (subject, ms) => until(() => D.q('SELECT 1 FROM messages WHERE subject = ?').get(subject), subject, ms);

test('a cut connection is tried again by itself, and the mail comes in', async () => {
  cut();
  await until(() => engine.state === 'offline' && engine.retryAt, 'the plan for the next try');
  assert.match(engine.error, /Can’t reach Gmail/);
  const wait = engine.retryAt - Date.now();
  assert.ok(wait > 3000 && wait <= 5000, `tries again soon (${wait} ms)`);
  arrive('While cut');
  online = true;
  await here('While cut', 8000);
  await calm();
  assert.equal(engine.retryAt, null);
  assert.equal(engine.error, null);
});
test('waits longer each time, and "Try now" does not wait', async () => {
  cut();
  await until(() => engine.state === 'offline' && engine.retryAt, 'the first plan');
  await engine.sync(true);
  const wait = engine.retryAt - Date.now();
  assert.ok(wait > 8000 && wait <= 10_000, `waits longer (${wait} ms)`);
  arrive('Tried now');
  online = true;
  await engine.retryNow();
  assert.equal(engine.state, 'ready');
  await here('Tried now', 1000);
});
test('a connection that goes silent is noticed without waking up or polling', async () => {
  await calm();
  for (const w of wires) w.dead = true;
  arrive('Silent');
  await here('Silent', 12_000);
  await calm();
});
test('a quiet but healthy connection is kept', async () => {
  await calm();
  const before = tries;
  await new Promise((r) => setTimeout(r, 4000));
  assert.equal(tries, before);
  arrive('Still listening');
  await here('Still listening', 5000);
});
test('reading a mail gets a second try, other failures do not', async () => {
  await calm();
  const id = D.q("SELECT id FROM messages WHERE subject = 'Old'").get().id;
  await engine.source(id);
  const c = engine.workClient;
  let asked = 0;
  c.fetchOne = async () => { asked++; c.close(); throw Object.assign(new Error('Connection not available'), { code: 'NoConnection' }); };
  assert.match(String(await engine.source(id)), /Old text/);
  assert.equal(asked, 1);
  assert.notEqual(engine.workClient, c);
  await assert.rejects(engine.source(999_999), /still moving/);
});
test('being offline during a Google sign-in counts as offline', () => {
  assert.match(E.explain(new TypeError('fetch failed')), /Can’t reach Gmail/);
});
