// Review: the one-by-one walk through what needs you.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewQueue, reviewPosition, nextIndex, stillOpen, REVIEW_KEYS } from '../src/lib/review.js';

const NOW = Date.UTC(2026, 11, 16, 8);
const it = (id, extra = {}) => ({ id, threadId: `t-${id}`, at: NOW - 1000, date: NOW - 1000, status: 'needs_reply', ...extra });

test('review goes through replies first, urgent on top, then to-dos', () => {
  const state = { items: [
    it('todo1', { status: 'todo', date: NOW - 10 }),
    it('reply1', { date: NOW - 50 }),
    it('urgent', { priority: 'urgent', date: NOW - 500 }),
    it('fyi', { status: 'fyi' }),
    it('gone', { archived: true }),
    it('snoozed', { snoozedUntil: NOW + 1000 }),
    it('todoUrgent', { status: 'todo', priority: 'urgent', date: NOW - 900 }),
  ] };
  assert.deepEqual(reviewQueue(state, { now: NOW }), ['urgent', 'reply1', 'todoUrgent', 'todo1']);
});

test('review skips mail you handled elsewhere but keeps what you handled here', () => {
  const items = { a: it('a'), b: it('b', { archived: true }), c: it('c', { done: true }), d: it('d') };
  const find = (id) => items[id];
  const q = ['a', 'b', 'c', 'd'];
  assert.equal(nextIndex(q, 1, 1, find), 3);
  assert.equal(nextIndex(q, 1, 1, find, new Set(['b'])), 1);
  assert.equal(nextIndex(q, 2, -1, find), 0);
  assert.equal(nextIndex(['b'], 0, 1, find), 1, 'past the end means finished');
  assert.equal(nextIndex(['b'], 0, -1, find), -1);
});

test('review counts what is left from where you are', () => {
  const items = { a: it('a'), b: it('b'), c: it('c', { status: 'fyi' }), d: it('d') };
  const find = (id) => items[id];
  assert.deepEqual(reviewPosition(['a', 'b', 'c', 'd'], 1, find, new Set(['d'])), { at: 2, of: 4, left: 1 });
  assert.deepEqual(reviewPosition(['a'], 1, find), { at: 1, of: 1, left: 0 });
  assert.equal(stillOpen(it('x', { status: 'todo' })), true);
  assert.equal(stillOpen(undefined), false);
});

test('every review key has a few words to say what it does', () => {
  const keys = REVIEW_KEYS.map(([k]) => k);
  assert.equal(new Set(keys).size, keys.length);
  for (const k of ['D', 'E', 'S', 'M', 'J', 'K', 'O', 'R', 'Z', '?', 'Esc']) assert.ok(keys.includes(k), k);
  assert.ok(REVIEW_KEYS.every(([, words]) => words && !/—/.test(words)));
});
