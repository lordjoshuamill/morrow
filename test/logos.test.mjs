import test from 'node:test';
import assert from 'node:assert/strict';
import { logoCache, senderDomain } from '../src/lib/avatar.js';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), size: () => JSON.parse(m.get('morrow.logos') || '{}') }; };
const DAY = 24 * 3600 * 1000;

test('a fetched logo is kept for a month, a missing one for a week', () => {
  const store = memory();
  const c = logoCache(store);
  c.set('anthropic.com', 'data:image/png;base64,AAA', 0);
  c.set('nologo.example', '', 0);
  assert.equal(c.get('anthropic.com', 29 * DAY).data, 'data:image/png;base64,AAA');
  assert.equal(c.get('anthropic.com', 31 * DAY), null);
  assert.equal(c.get('nologo.example', 6 * DAY).data, '');
  assert.equal(c.get('nologo.example', 8 * DAY), null);
});

test('the cache stays small, dropping the oldest companies first', () => {
  const store = memory();
  const c = logoCache(store);
  for (let i = 0; i < 305; i++) c.set(`c${i}.example`, 'x', i);
  const kept = Object.keys(store.size());
  assert.equal(kept.length, 300);
  assert.ok(!kept.includes('c0.example') && kept.includes('c304.example'));
});

test('a sender on a company subdomain gets the company logo; Gmail addresses do not', () => {
  assert.equal(senderDomain('failed-payments@mail.anthropic.com'), 'anthropic.com');
  assert.equal(senderDomain('someone@gmail.com'), '');
});
