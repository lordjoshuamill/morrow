import test from 'node:test';
import assert from 'node:assert/strict';
import { keepItems } from '../src/lib/run.js';

const day = 86400e3;
const now = Date.UTC(2026, 11, 16);
const mail = (n, extra = {}) => ({ id: `m${n}`, date: now - n * day / 24, status: 'fyi', ...extra });

test('sorting older mail never pushes the newest emails out', () => {
  // The newest 10 came first, then 20 older ones were sorted and put at the front.
  const items = [...Array.from({ length: 20 }, (_, k) => mail(100 + k)), ...Array.from({ length: 10 }, (_, k) => mail(k))];
  const kept = keepItems(items, 15);
  assert.equal(kept.length, 15);
  for (let k = 0; k < 10; k++) assert.ok(kept.some((i) => i.id === `m${k}`), `m${k} kept`);
  assert.equal(kept[0].id, 'm0', 'newest first');
});

test('mail that still needs you is kept even when it is old', () => {
  const items = [mail(500, { status: 'needs_reply' }), ...Array.from({ length: 10 }, (_, k) => mail(k))];
  const kept = keepItems(items, 5);
  assert.ok(kept.some((i) => i.id === 'm500'));
  assert.equal(kept.length, 5);
});

test('done or archived mail does not hold a place', () => {
  const items = [mail(500, { status: 'needs_reply', done: true }), ...Array.from({ length: 10 }, (_, k) => mail(k))];
  assert.ok(!keepItems(items, 5).some((i) => i.id === 'm500'));
});

test('restoring from labels brings back sorted inbox mail without the AI', async () => {
  const { restoreFromLabels } = await import('../src/lib/run.js');
  const settings = { statusLabels: { needs_reply: { name: 'Morrow/Needs Reply' }, todo: { name: 'Morrow/To Do' }, fyi: { name: 'Morrow/FYI' }, promotion: { name: 'Morrow/Promotion' } } };
  const state = { items: [mail(1)], labelIds: {} };
  const msgs = { a: ['L1', 'INBOX'], b: ['L1'], m1: ['L3', 'INBOX'] };
  const gmail = {
    listLabels: async () => [{ id: 'L1', name: 'Morrow/Needs Reply' }, { id: 'L3', name: 'Morrow/FYI' }],
    listMessageIds: async (_q, _n, { labelIds }) => Object.entries(msgs).filter(([, l]) => l.includes(labelIds[0])).map(([id]) => ({ id })),
    getMessage: async (id) => ({ id, threadId: `t${id}`, labelIds: msgs[id], internalDate: String(now), payload: { headers: [{ name: 'From', value: 'Ana <ana@x.org>' }, { name: 'Subject', value: 'Hi' }] } }),
  };
  const added = await restoreFromLabels({ gmail, settings, state, now });
  assert.equal(added, 1, 'only the inbox email that was missing');
  const back = state.items.find((i) => i.id === 'a');
  assert.equal(back.status, 'needs_reply');
  assert.equal(back.from, 'Ana');
});
