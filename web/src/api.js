export async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, { method, headers: { 'x-mailroom': '1', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  } catch { throw new Error('Mailroom isn’t running. Start it again with “npm start”.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong');
  return j;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const del = (p) => api('DELETE', p);
export const put = (p, b) => api('PUT', p, b);

/** An animated picture often starts empty, so this takes the frame with the most to see. */
async function liveliestFrame(file) {
  if (file.type !== 'image/gif' || !window.ImageDecoder) return createImageBitmap(file);
  const d = new ImageDecoder({ data: await file.arrayBuffer(), type: file.type });
  await d.tracks.ready;
  await d.completed;
  const n = d.tracks.selectedTrack.frameCount, g = Object.assign(document.createElement('canvas'), { width: 32, height: 32 }).getContext('2d', { willReadFrequently: true });
  let best = null, most = -1;
  for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 24))) {
    const pic = await createImageBitmap((await d.decode({ frameIndex: i })).image);
    g.drawImage(pic, 0, 0, 32, 32);
    const px = g.getImageData(0, 0, 32, 32).data;
    let sum = 0, sq = 0;
    for (let k = 0; k < px.length; k += 4) { const v = px[k] + px[k + 1] + px[k + 2]; sum += v; sq += v * v; }
    const spread = sq / 1024 - (sum / 1024) ** 2;
    if (spread > most) { most = spread; best = pic; }
  }
  d.close();
  return best;
}

/** Crops a picture to its middle square and shrinks it, all in the browser. */
export async function squarePhoto(file, size = 192) {
  const pic = await liveliestFrame(file).catch(() => { throw new Error('That file is not a picture Mailroom can use.'); });
  const side = Math.min(pic.width, pic.height), c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high'; g.fillStyle = '#fff'; g.fillRect(0, 0, size, size);
  g.drawImage(pic, (pic.width - side) / 2, (pic.height - side) / 2, side, side, 0, 0, size, size);
  return c.toDataURL('image/webp', 0.88);
}

const LOCALE = 'en-GB';
export const clock = (d) => new Date(d).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
export function shortDate(d) {
  const t = new Date(d), n = new Date();
  if (t.toDateString() === n.toDateString()) return clock(d);
  return t.toLocaleDateString(LOCALE, t.getFullYear() === n.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}
export const fullDate = (d) => new Date(d).toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const bytes = (n) => (n < 1e3 ? `${n} B` : n < 1e6 ? `${Math.round(n / 1e3)} KB` : `${(n / 1e6).toFixed(1)} MB`);
export const who = (p) => p.name || p.address;
export const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** One or two letters per account, different for each one. */
export function marksFor(accounts) {
  const out = {}, used = new Set();
  for (const a of accounts) {
    const [local, domain = ''] = a.email.toLowerCase().split('@');
    const l = local.replace(/[^a-z0-9]/g, '') || 'x';
    const options = [l[0], l[0] + domain[0], ...l.slice(1).split('').map((c) => l[0] + c), ...'123456789'.split('').map((c) => l[0] + c)];
    const m = options.find((o) => !used.has(o)) || l[0];
    used.add(m);
    out[a.id] = m.toUpperCase();
  }
  return out;
}

/** Sensible times to come back to something. */
export function laterOptions() {
  const at = (days, h) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d.getTime(); };
  const h = new Date().getHours(), dow = new Date().getDay();
  return [
    ...(h < 17 ? [['This evening', at(0, 18)]] : []), ['Tomorrow morning', at(1, 8)],
    ...(dow !== 6 && dow !== 5 ? [['Saturday', at(6 - dow, 9)]] : []), ['Next week', at(((8 - dow) % 7) || 7, 8)],
  ];
}

/** "Today, 16:00", "Tomorrow", "Sunday" or "Fri 8 Jan" */
export function dueLabel({ at, timed }) {
  const t = new Date(at), days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  const day = days <= 0 ? 'Today' : days === 1 ? 'Tomorrow' : days < 7 ? t.toLocaleDateString(LOCALE, { weekday: 'long' }) : t.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
  return timed ? `${day}, ${clock(at)}` : day;
}
/** Where a piece of Classroom work stands. */
export function workLabel({ work, due }) {
  if (work.state === 'marked') return work.mark ? `Mark ${work.mark}` : 'Returned';
  if (work.state === 'handed') return 'Handed in';
  if (work.state === 'late') return `Was due ${shortDate(due.at)}`;
  return due ? `Due ${dueLabel(due).replace(/^To/, 'to')}` : work.state === 'post' ? '' : 'No due date';
}
export const waitLabel = (w) => (w.over ? `No answer for ${w.days === 1 ? '1 day' : `${w.days} days`}` : `Reminder ${shortDate(w.due)}`);

/** The heading a mail is listed under: Today, Yesterday, Last 7 days, then the month. */
export function dayGroup(d) {
  const t = new Date(d), n = new Date(), start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(n) - start(t)) / 864e5);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'Last 7 days';
  return t.toLocaleDateString(LOCALE, t.getFullYear() === n.getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' });
}
/** First letter of a name, skipping quotes and other signs. */
export const initial = (name) => [...(name || '').replace(/^[^\p{L}\p{N}]+/u, '')][0]?.toUpperCase() || '?';

/** Finds the account's own Google photo in its mail and keeps a small copy. */
export async function useGooglePhoto(id) {
  const r = await fetch(`/api/accounts/${id}/google-photo`);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'No photo found.');
  await put(`/accounts/${id}/photo`, { data: await squarePhoto(await r.blob()) });
}
