import test from 'node:test';
import assert from 'node:assert/strict';
import { peopleIn, photoLink } from '../server/photo.js';
const chip = (src, who) => `<td><img class="x" width="20" src="${src}"></td><td><a style="color:#000">${who}</a></td>`;
const P = 'https://lh3.googleusercontent.com/a/ABC-1_2';

test('takes the picture beside the account\'s own address', () => {
  assert.equal(photoLink(`<table>${chip(`${P}=s96-c`, 'Me@Gmail.com')}</table>`, 'me@gmail.com'), P);
});
test('ignores other accounts, other places and mail without one', () => {
  assert.equal(photoLink(chip(`${P}=s96-c`, 'friend@gmail.com'), 'me@gmail.com'), null);
  assert.equal(photoLink(chip('https://evil.example/a/x=s96', 'me@gmail.com'), 'me@gmail.com'), null);
  assert.equal(photoLink(chip('https://lh3.googleusercontent.com.evil.example/a/x', 'me@gmail.com'), 'me@gmail.com'), null);
  assert.equal(photoLink('<p>me@gmail.com</p>', 'me@gmail.com'), null);
  assert.equal(photoLink(chip(`${P}=s96-c`, 'friend@gmail.com') + chip(`${P}9=s96-c`, 'me@gmail.com'), 'me@gmail.com'), `${P}9`);
});
test('finds the person who shared something', () => {
  assert.deepEqual(peopleIn(`<img src="${P}=s64" width="50"><p>Asha Rai (<a href="mailto:asha@example.org">Asha@example.org</a>) has invited you</p>`), [['asha@example.org', P]]);
  assert.deepEqual(peopleIn('<img src="https://evil.example/a/x"> asha@example.org'), []);
});
