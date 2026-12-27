// Sample mail for trying the app without connecting an account. Every person,
// company and address here is made up; nothing is sent or fetched.
import { q, tx, upsertMessage, saveBody } from './db.js';
import { bus, applyLocal } from './engine.js';
import { htmlToText, makeSnippet, findCode } from './parse.js';
import { listThreads } from './views.js';

export class DemoEngine {
  constructor(id) { this.id = id; this.state = 'ready'; this.error = null; }
  start() {} stop() {} async sync() {}
  change(kind, value, ids) { tx(() => applyLocal(kind, value, ids)); }
  async body() {}
  async createLabel(name) {
    const l = new Set([...JSON.parse(q('SELECT labels FROM accounts WHERE id = ?').get(this.id).labels), name]);
    q('UPDATE accounts SET labels = ? WHERE id = ?').run(JSON.stringify([...l].sort()), this.id);
  }
  async source() { throw new Error('Sample mail has no real attachments.'); }
  async attachment() { throw new Error('Sample mail has no real attachments.'); }
  async search(query) { return listThreads({ account: this.id, query, limit: 100 }).threads.map((t) => t.id); }
  async older() { return { added: 0, more: false }; }
}

const ACCOUNTS = [
  ['maya.gurung@example.com', 'Maya Gurung', '#1F5FBF', ['Travel', 'Bills'], 'Maya'],
  ['maya@studiolekh.example', 'Maya Gurung', '#C2183C', ['Clients', 'Invoices'], 'Maya Gurung\nStudio Lekh, Patan'],
  ['maya@tolegarden.example', 'Maya Gurung', '#0E7C66', ['Planting'], 'Maya\nTole Garden volunteers'],
];
const newsletter = (title, items) => `<table width="100%" cellpadding="0" cellspacing="0" style="background:#eef3ee"><tr><td align="center" style="padding:28px 12px">
<table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#fff;font-family:Georgia,serif;color:#23312a"><tr><td style="padding:32px 36px 8px"><img src="https://pixel.trailnotes.example/open.gif" width="1" height="1" alt="">
<div style="font-size:14px;color:#4d6b5a">Trail Notes, issue 48</div><h1 style="font-size:28px;line-height:1.2;margin:10px 0 18px">${title}</h1></td></tr>
${items.map(([h, t]) => `<tr><td style="padding:0 36px 20px"><h2 style="font-size:18px;margin:0 0 6px">${h}</h2><p style="font-size:16px;line-height:1.6;margin:0">${t}</p></td></tr>`).join('')}
<tr><td style="padding:16px 36px 32px;border-top:1px solid #dde6df;font-size:13px;color:#4d6b5a">You get this because you signed up at a trailhead. We write once a month.</td></tr></table></td></tr></table>`;
const p = (...lines) => lines.map((l) => `<p>${l}</p>`).join('');
const min = 60e3, hr = 60 * min, day = 24 * hr;
const on = (days) => new Date(Date.now() + days * day).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }); // keeps the sample dates ahead of today

// [account, minutes ago, from name, from address, subject, html, options]
const MAIL = [
  [0, 4 * min, 'Pasal Pay', 'no-reply@pasalpay.example', 'Your sign-in code', p('Your verification code is <b>482 913</b>.', 'It works for 10 minutes. If you did not try to sign in, you can ignore this email.')],
  [1, 22 * min, 'Anil Shakya', 'anil@timrabistro.example', 'Re: Menu redesign, second round', p('Hi Maya,', 'The second version is lovely. The momo page finally looks like something people will order from.', 'Two small things: could the prices line up on the right, and can we get the Newari section on its own page? We go to print on Friday.', 'Anil'), { th: 'menu', labels: ['Clients'], files: [['menu-notes.pdf', 'application/pdf', 284000]] }],
  [2, 51 * min, 'Tole Garden', 'hello@tolegarden.example', 'Planting day moved to Sunday', p('Hello everyone,', 'Rain is forecast for Friday, so planting day has moved to <b>Sunday, 10:15 am, at the east gate</b>. Teams stay the same.', 'Bring gloves and one small pot each.'), { star: 1, labels: ['Planting'] }],
  [0, 2 * hr, 'Didi', 'sarita.gurung@example.org', 'Bus tickets for Pokhara', p('Got four seats on the 7 am bus, front rows so Aama does not feel sick this time.', 'You owe me 1,200. Or bring the good tea.'), { labels: ['Travel'], files: [['tickets.jpg', 'image/jpeg', 640000]] }],
  [1, 3 * hr, 'Rukmini Books', 'accounts@rukminibooks.example', 'Payment sent for invoice 0117', p('Hello Maya,', 'We have paid invoice 0117 (NPR 38,500) to your bank account today. It should arrive tomorrow.', 'Thank you for the cover, it looks great on the shelf.'), { labels: ['Invoices', 'Clients'] }],
  [0, 5 * hr, 'Trail Notes', 'hello@trailnotes.example', 'Five short walks for a clear winter morning', newsletter('Five short walks for a clear winter morning', [['Champadevi before breakfast', 'Start from Pharping at six and you will have the ridge to yourself. The last kilometre is steep, and worth it when the Langtang range turns pink.'], ['The old trade path to Namobuddha', 'A gentle day through terraces and pine. Take the bus to Dhulikhel and walk south.'], ['What to carry in December', 'A windproof layer, more water than you think, and something sweet for the top.']]), { unsub: 1, read: 1 }],
  [2, 7 * hr, 'Kiran Lama', 'kiran.lama@tolegarden.example', 'The tomato seedlings look pale again', p('The ones by the wall are yellow at the edges. I think they get too much water there.', 'Can we look at them together tomorrow at 1? I will bring compost.'), { th: 'seedlings' }],
  [1, 26 * hr, 'Nisha Rai', 'nisha@himalwool.example', 'Label design for the new shawls', p('Hi! We are a small weaving group in Solukhumbu and we saw your work on the tea boxes.', 'We need a woven label and a hang tag for about 400 shawls. Do you have time in January, and what would it cost?', 'Warmly,<br>Nisha'), { first: 1 }],
  [0, 6.5 * hr, 'Himal Gear Club', 'join@himalgear.example', 'Members get early access this winter', p('Hello! You do not know us yet, but we think you will like our new jackets.'), { first: 1 }],
  [0, 28 * hr, 'City Library', 'desk@citylibrary.example', 'Two books are due on Tuesday', p('“The Snow Leopard” and “Palpasa Café” are due back on Tuesday. You can renew each of them once.'), { read: 1 }],
  [0, 30 * hr, 'Ujyalo Electricity', 'billing@ujyalo.example', 'Your bill for Mangsir: NPR 1,846', p('Your bill for Mangsir is ready.', `Amount: <b>NPR 1,846</b><br>Pay before: ${on(9)}`), { labels: ['Bills'], read: 1, files: [['bill-mangsir.pdf', 'application/pdf', 91000]] }],
  [2, 2 * day, 'Seed Library', 'seeds@tolegarden.example', `Seed requests close on ${on(5)}`, p(`You can ask for spring seeds until <b>${on(5)}, 4 pm</b>. After that we share out what is left.`), { labels: ['Planting'], read: 1 }],
  [1, 2.2 * day, 'Type Weekly', 'letters@typeweekly.example', 'Setting Devanagari next to Latin without shouting', newsletter('Setting Devanagari next to Latin', [['Match the body, not the height', 'The headline of Devanagari sits where Latin capitals end. Align those two and the line stops wobbling.'], ['Give it air', 'Vowel signs above and below need more line spacing than most Latin text gets.']]), { unsub: 1 }],
  [0, 3 * day, 'Suresh Mama', 'suresh.gurung@example.org', 'Photos from the wedding', p('Finally sorted them. The one with Hajurbuwa dancing is number 43, print that one.'), { read: 1, star: 1, files: [['wedding-1.zip', 'application/zip', 18400000]] }],
  [2, 3.1 * day, 'Compost Crew', 'compost@tolegarden.example', 'Volunteers for the winter workshop', p('We need eight people to help neighbours build their first compost bin on 11 and 12 January. Lunch is on us.', 'Reply with the day you prefer.'), { read: 1 }],
  [1, 4 * day, 'Pressroom Kathmandu', 'jobs@pressroom.example', 'Proof ready for collection', p('The A2 proof is ready. We are open until 6 pm, closed on Saturday.'), { read: 1, labels: ['Clients'] }],
  [0, 5 * day, 'Momo Mondays', 'crew@momomondays.example', 'Next one is at Asha’s place', p('Bring a filling nobody has tried before. Last month’s pumpkin was a surprise hit.'), { read: 1 }],
  [0, 6 * day, 'Shopping Sansar', 'deals@shoppingsansar.example', 'Winter jackets, up to 40% off', p('Warm jackets for the whole family. Offer ends Sunday.'), { unsub: 1, read: 1 }],
  [2, 8 * day, 'Sunita Maharjan', 'sunita@tolegarden.example', 'Notes on your garden plan', p('A lovely plan. The herb bed needs more sun than that corner gets, so try the south side.', 'Send me the new drawing by the end of the month.'), { read: 1, star: 1 }],
  [0, 1 * day, 'Lucky Prize Desk', 'winner@prize-desk.example', 'You have won a phone', p('Send your bank details to claim it today.'), { box: 'spam' }],
];
const DESK = 'no-reply@classroom.google.com', CLASS = 'Evening Class: Type and Print';
/** Laid out like Classroom's own mail, with made-up links. */
const notice = (kind, title, type, id, ...rest) => `${CLASS} <https://classroom.google.com/c/sample>\n${kind}\n\n${title}\n${rest.join('\n')}\nSee details <https://classroom.google.com/c/sample/${type}/${id}/details>`;
MAIL.push(
  [0, 1.2 * day, 'Prabin Joshi (Classroom)', DESK, 'New assignment: "Poster in two colours"', '', { read: 1, text: notice('New assignment', 'Poster in two colours', 'a', 'poster', `Due ${on(3)}`, 'A2, print ready, with bleed.') }],
  [0, 4 * day, 'Prabin Joshi (Classroom)', DESK, 'New assignment: "Collect ten shop signs"', '', { read: 1, text: notice('New assignment', 'Collect ten shop signs', 'a', 'signs', 'Photos are fine.') }],
  [0, 4.5 * day, 'Prabin Joshi (Classroom)', DESK, 'Marked: "Business card"', '', { read: 1, text: notice('', 'Business card', 'a', 'card', 'Marked', 'Mark: 9/10') }],
  [0, 5.5 * day, 'Prabin Joshi (Classroom)', DESK, 'New announcement: "The print shop is closed next week"', '', { read: 1, text: notice('New announcement', 'The print shop is closed next week', 'p', 'shop') }],
);
const THREADS = [
  [1, 26 * hr, 'me', '', 'Re: Menu redesign, second round', p('Hi Anil,', 'Here is the second round. I made the photos bigger and dropped the second typeface.', 'Maya'), { th: 'menu', sent: 1, to: ['Anil Shakya', 'anil@timrabistro.example'], files: [['menu-v2.pdf', 'application/pdf', 2400000]] }],
  [1, 50 * hr, 'Anil Shakya', 'anil@timrabistro.example', 'Menu redesign, second round', p('Hi Maya, any news on the second round? The kitchen keeps asking.'), { th: 'menu', read: 1, labels: ['Clients'] }],
  [2, 9 * hr, 'me', '', 'The tomato seedlings look pale again', p('I moved half of them away from the wall. Let us see how they look in a week.'), { th: 'seedlings', sent: 1, to: ['Kiran Lama', 'kiran.lama@tolegarden.example'] }],
  [1, 6 * day, 'me', '', 'Cover sketches for the poetry series', p('Hello Dipa,', 'Here are three sketches for the first cover. Which direction feels right to you?', 'Maya'), { sent: 1, to: ['Dipa Karki', 'dipa@junkiri.example'] }],
  [0, 2.5 * day, 'me', '', 'Trek in March?', p('Is anyone free in the second week of March? Thinking Mardi Himal, five days.'), { sent: 1, to: ['Binod Thapa', 'binod.thapa@example.org'] }],
];

export function addDemo() {
  tx(() => {
    // Everyone here is an old acquaintance, apart from the two who write for the first time.
    for (const m of MAIL) if (!m[6]?.first && m[3]) q("INSERT OR IGNORE INTO senders VALUES (?, 'allow', ?)").run(m[3], Date.now());
    const ids = ACCOUNTS.map(([email, name, color, labels, sig]) => Number(q(
      "INSERT INTO accounts (email, name, color, auth, labels, signature, synced_at, created_at) VALUES (?, ?, ?, 'demo', ?, ?, ?, ?)")
      .run(email, name, color, JSON.stringify(labels), sig, Date.now(), Date.now() - 30 * hr).lastInsertRowid));
    [...MAIL, ...THREADS].forEach(([a, ago, name, from, subject, html, o = {}], n) => {
      const [email, me] = ACCOUNTS[a], gmid = `demo-${n}`, text = o.text || htmlToText(html);
      const { id } = upsertMessage({
        account_id: ids[a], gmid, thrid: o.th ? `demo-${o.th}` : gmid, box: o.box || 'all', remote_box: o.box || 'all', uid: null, date: Math.round(Date.now() - ago),
        from_name: o.sent ? me : name, from_addr: o.sent ? email : from, reply_to: '[]',
        to_json: JSON.stringify([o.to ? { name: o.to[0], address: o.to[1] } : { name: me, address: email }]), cc_json: '[]',
        subject, message_id: `<${gmid}@mailroom.example>`, refs: '', seen: o.read || o.sent ? 1 : 0, starred: o.star || 0, inbox: o.sent || o.box ? 0 : 1, sent: o.sent || 0,
        draft: 0, important: 0, labels: JSON.stringify(o.labels || []), size: html.length,
        unsub: o.unsub ? JSON.stringify({ http: 'https://unsubscribe.example/', oneClick: true }) : null, attachments: '[]',
      });
      saveBody(id, { html, text, snippet: makeSnippet(text), otp: findCode(subject, text), attachments: (o.files || []).map(([f, type, size], i) => ({ i, name: f, type, size })) });
    });
  });
}
export function removeDemo() {
  if (!q("DELETE FROM accounts WHERE auth = 'demo'").run().changes) return;
  for (const m of MAIL) q('DELETE FROM senders WHERE addr = ?').run(m[3]);
}
