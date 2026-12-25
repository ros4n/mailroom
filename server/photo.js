// Google's account alerts carry the owner's profile picture next to their address.
// That is the only place an app password can get it from.
const SENDER = 'no-reply@accounts.google.com';

/** The picture shown right before the account's own address, or null. Alerts can also be about another account. */
export function photoLink(html, email) {
  for (const m of html.matchAll(/<img[^>]*\ssrc=["'](https:\/\/lh3\.googleusercontent\.com\/a[^"'\s]+)["'][^>]*>/gi)) {
    const next = html.slice(m.index + m[0].length, m.index + m[0].length + 900).replace(/<[^>]*>/g, ' ').trim().split(/\s+/)[0];
    if (next?.toLowerCase() === email.toLowerCase()) return m[1].replace(/=[^=/]*$/, '');
  }
  return null;
}

/** Other people's pictures: [address, link] for each one shown beside an address, as in "Asha (asha@…) shared a file". */
export function peopleIn(html) {
  const out = [];
  for (const m of html.matchAll(/<img[^>]*\ssrc=["'](https:\/\/lh3\.googleusercontent\.com\/a[^"'\s]+)["'][^>]*>/gi)) {
    const text = html.slice(m.index + m[0].length, m.index + m[0].length + 1500).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 160);
    const address = text.match(/[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+/i)?.[0].toLowerCase();
    if (address) out.push([address, m[1].replace(/=[^=/]*$/, '')]);
  }
  return out;
}

/** Address to picture link. Only Google's own mail counts, or anyone could put a face on someone else's address. */
let people = new Map(), readAt = 0;
export function peoplePhotos(q) {
  if (Date.now() - readAt < 600_000) return people;
  people = new Map(); readAt = Date.now();
  for (const m of q("SELECT html FROM messages WHERE box = 'all' AND (from_addr LIKE '%@google.com' OR from_addr LIKE '%@accounts.google.com') AND html LIKE '%lh3.googleusercontent.com/a%' ORDER BY date").all()) for (const [who, link] of peopleIn(m.html)) people.set(who, link);
  return people;
}

export async function googlePhoto(q, account) {
  const mails = q("SELECT html FROM messages WHERE account_id = ? AND from_addr = ? AND html LIKE '%lh3.googleusercontent.com/a%' ORDER BY date DESC LIMIT 60").all(account.id, SENDER);
  let link = null;
  for (const m of mails) if ((link = photoLink(m.html, account.email))) break;
  return link && download(link);
}

export async function download(link) {
  const r = await fetch(`${link}=s192-c`, { redirect: 'error', signal: AbortSignal.timeout(10_000) }), type = r.headers.get('content-type') || '';
  if (!r.ok || !/^image\/(png|jpeg|gif|webp)$/.test(type) || Number(r.headers.get('content-length')) > 4e6) return null;
  const data = Buffer.from(await r.arrayBuffer());
  return data.length > 4e6 ? null : { type, data };
}
