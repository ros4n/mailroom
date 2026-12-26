import test from 'node:test';
import assert from 'node:assert/strict';
import { asks, findDates, isMailing, isParcel, isRobot, ownWords } from '../server/insight.js';

const SENT = new Date(2026, 11, 24, 9, 30).getTime(); // a Thursday morning
const when = (text, strict) => findDates(text, SENT, strict).map((d) => { const t = new Date(d.at), p = (n) => String(n).padStart(2, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}${d.timed ? ` ${p(t.getHours())}:${p(t.getMinutes())}` : ''}`; });

test('dates that matter are found, with their time', () => {
  for (const [text, ...want] of [
    ['Please submit the report by Friday.', '2026-12-25'],
    ['Please submit it by 5 p.m. on Monday.', '2026-12-28 17:00'],
    ['Pay before: 8 January', '2027-01-08'],
    ['The deadline is January 3rd, 2027.', '2027-01-03'],
    ['Deadline: 2027-01-05', '2027-01-05'],
    ['Fees are due 30/12/2026.', '2026-12-30'],
    ['Your interview is on Tuesday, 29 December at 2:15 pm.', '2026-12-29 14:15'],
    ['Can we meet tomorrow at 1?', '2026-12-25 13:00'],
    ['Rain is forecast for Friday, so planting day has moved to Sunday, 10:15 am, at the east gate.', '2026-12-27 10:15'],
    ['Friday is the last day to apply.', '2026-12-25'],
    ['Send it by the end of the month.', '2026-12-31'],
    ['applications close on\nmonday', '2026-12-28'],
    ['Submit it by Dec-31, 2026', '2026-12-31'],
    ['Deadline: 31-Dec-2026', '2026-12-31'],
    ['   - *Due Date: **2083-09-13 [Dec-28, 2026] Monday*\n   - *Due Time: 04:00 PM*', '2026-12-28 16:00', '2026-12-28 16:00'],
  ]) assert.deepEqual(when(text), want, text);
});
test('other dates are left alone', () => {
  for (const text of ['We met on Monday and it was lovely.', 'Open until 6 pm, closed on Saturday.', 'Thank you for your payment on 20 December.', 'It is due 3/4/2027.', 'The deadline was 1 December.', 'Due 2083/09/10', 'You may 5 times', 'The report is due 31 February.'])
    assert.deepEqual(when(text), [], text);
});
test('mailing lists have to be clear about it', () => {
  assert.deepEqual(when('Offer ends Sunday.', true), []);
  assert.deepEqual(when('Last day of the sale: 40% off, ends Sunday', true), []);
  assert.deepEqual(when('Tomorrow is the last day to save 50% on a year of Pro.', true), []);
  assert.deepEqual(when('Concert starts Sunday at 5 pm', true), []);
  assert.deepEqual(when('Assignment 3 is due on Sunday.', true), ['2026-12-27']);
});
test('only the new words of a reply count', () => {
  assert.equal(ownWords('Sounds good\n\nOn Thu, 24 Dec 2026 at 09:30, Ravi KC\n<ravi@example.org> wrote:\n> Can you come?\n'), 'Sounds good');
  assert.equal(ownWords('On Thu, Ravi KC wrote:\n> Can you come?\n\nYes, gladly'), 'Yes, gladly');
  assert.equal(ownWords('Fine by me\nOn Thu, 24 Dec 2026, Ravi wrote:\nCan you come?'), 'Fine by me');
  assert.equal(ownWords('On Friday we print.\n-- \nAsha\nAny questions?'), 'On Friday we print.');
});
test('questions, robots and parcels', () => {
  assert.ok(asks('Do you have time in January?') && asks('Please confirm.') && asks('Kindly send us your CV.') && !asks('Thanks, all good.') && !asks('See https://x.example/?a=1&b'));
  assert.ok(isRobot('no-reply@x.example') && isRobot('notifications@x.example') && isRobot('jobs-noreply@x.example') && !isRobot('asha@x.example') && !isRobot('newsha@x.example'));
  assert.ok(isParcel('Your order has shipped', '') && !isParcel('Free delivery on everything', ''));
});
test('designed company mail is told apart from a person', () => {
  assert.ok(isMailing('Did you know?\n' + '[https://click.x.example/abc]\n'.repeat(8)));
  assert.ok(isMailing('Enjoying it?\nThis email was sent from an unmonitored inbox.') && isMailing('Any questions?\nUnsubscribe'));
  assert.ok(!isMailing('Can you come on Friday?\nAsha\n[https://asha.example] [https://linkedin.example/asha]'));
});
