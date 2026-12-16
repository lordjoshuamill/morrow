import test from 'node:test';
import assert from 'node:assert/strict';
import { remember, open, forget, nextAccount, findAccount, stateKey } from '../src/lib/accounts.js';

const base = { account: 'me@x.com', profile: { name: 'Me', photo: '' }, aliases: ['me@x.com'], googleScopes: ['g'], googleApps: { calendar: true, contacts: false, drive: false }, accounts: [] };

test('the open account is written into the list once, with its own Google apps', () => {
  const s = remember(remember(base, 1), 2);
  assert.equal(s.accounts.length, 1);
  assert.deepEqual(s.accounts[0], { email: 'me@x.com', profile: { name: 'Me', photo: '' }, aliases: ['me@x.com'], googleScopes: ['g'], googleApps: { calendar: true, contacts: false, drive: false }, at: 2 });
});

test('opening another account brings back its details and leaves the list alone', () => {
  const s = remember({ ...remember(base, 1), account: 'work@y.com', profile: { name: 'Work', photo: '' }, googleApps: { calendar: false, contacts: true, drive: false } }, 2);
  const back = open(s, findAccount(s, 'ME@x.com'));
  assert.equal(back.account, 'me@x.com');
  assert.equal(back.googleApps.calendar, true);
  assert.equal(back.accounts.length, 2);
});

test('signing out opens the account used most recently', () => {
  const s = { accounts: [{ email: 'a@x.com', at: 1 }, { email: 'b@x.com', at: 5 }, { email: 'c@x.com', at: 3 }] };
  assert.equal(nextAccount(s, 'b@x.com').email, 'c@x.com');
  assert.equal(nextAccount({ accounts: [{ email: 'a@x.com' }] }, 'a@x.com'), null);
  assert.deepEqual(forget(s, 'B@x.com').accounts.map((a) => a.email), ['a@x.com', 'c@x.com']);
  assert.equal(stateKey('Me@X.com'), 'state:me@x.com');
});
