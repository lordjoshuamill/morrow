// Apple Mail style categories at the top of the inbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryOf, inCategory, CATEGORIES } from '../src/lib/view.js';

test('each email falls in one category', () => {
  assert.equal(categoryOf({ status: 'needs_reply', org: true }), 'primary');
  assert.equal(categoryOf({ status: 'todo', org: true, smartLabel: '💰 Finance & Invoices' }), 'primary', 'what needs you stays in Primary');
  assert.equal(categoryOf({ status: 'fyi', from: 'Ana' }), 'primary');
  assert.equal(categoryOf({ status: 'fyi', smartLabel: '💰 Finance & Invoices' }), 'transactions');
  assert.equal(categoryOf({ status: 'fyi', org: true, subject: 'Your order has shipped' }), 'transactions');
  assert.equal(categoryOf({ status: 'fyi', org: true, subject: 'New sign-in to your account' }), 'updates');
  assert.equal(categoryOf({ status: 'promotion', org: true, subject: 'Your receipt' }), 'promotions');
  assert.deepEqual(CATEGORIES.map(([k]) => k), ['primary', 'transactions', 'updates', 'promotions', 'everything']);
});

test('a category keeps its own emails, and Primary keeps Waiting', () => {
  const groups = { needs_reply: [{ id: 1, status: 'needs_reply' }], todo: [], waiting: [{ threadId: 'w' }], fyi: [{ id: 2, status: 'fyi', org: true }, { id: 3, status: 'fyi' }], promotion: [{ id: 4, status: 'promotion' }] };
  const primary = inCategory(groups, 'primary');
  assert.deepEqual([primary.needs_reply, primary.waiting, primary.fyi, primary.promotion].map((l) => l.length), [1, 1, 1, 0]);
  const updates = inCategory(groups, 'updates');
  assert.deepEqual([updates.needs_reply, updates.waiting, updates.fyi, updates.promotion].map((l) => l.length), [0, 0, 1, 0]);
  assert.equal(inCategory(groups, 'everything'), groups);
});
