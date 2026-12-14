import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redraft, draftReply, learnStyle, SAMPLE_CAP } from '../src/lib/drafts.js';
import { freshState } from '../src/lib/run.js';
import { b64urlToString } from '../src/lib/mime.js';
import { fakeGmail, mail, NOW } from './fake-gmail.mjs';

const item = (extra = {}) => ({ id: 'm1', threadId: 't-m1', from: 'Ada', subject: 'Hi', status: 'needs_reply', draftId: '', draftText: '', at: NOW, ...extra });

test('redraft replaces the draft Morrow made, following the instruction', async () => {
  const gmail = fakeGmail([mail('m1')]);
  const seen = [];
  const decide = async (e, opts) => (seen.push(opts), { draft: 'Shorter reply.', status: 'needs_reply', needsReply: true });
  const state = { ...freshState(), items: [item({ draftId: 'old', draftText: 'Long reply.' })], drafted: { 't-m1': 'old' } };
  const out = await redraft({ gmail, decide, state, id: 'm1', instruction: 'Make it shorter.' });
  assert.deepEqual(seen, [{ mode: 'redraft', instruction: 'Make it shorter.', previousDraft: 'Long reply.' }]);
  assert.deepEqual(gmail.calls.deleted, ['old']);
  assert.equal(gmail.calls.drafts.length, 1);
  assert.match(b64urlToString(gmail.calls.drafts[0].raw), /^To: Ada <ada@x.com>/);
  assert.equal(out.item.draftId, gmail.calls.drafts[0].id);
  assert.equal(out.state.drafted['t-m1'], out.item.draftId);
});

test("redraft never deletes a draft Morrow didn't make", async () => {
  const gmail = fakeGmail([mail('m1')]);
  const decide = async () => ({ draft: 'New.', status: 'needs_reply', needsReply: true });
  const theirs = { ...freshState(), items: [item({ draftId: 'theirs' })], drafted: { 't-m1': 'something-else' } };
  await redraft({ gmail, decide, state: theirs, id: 'm1', instruction: 'Warmer' });
  const none = { ...freshState(), items: [item()] };
  await redraft({ gmail, decide, state: none, id: 'm1', instruction: 'Warmer' });
  assert.deepEqual(gmail.calls.deleted, []);
  assert.equal(gmail.calls.drafts.length, 2);
});

test('Draft reply on a To Do item writes a draft in the thread', async () => {
  const gmail = fakeGmail([mail('m1')]);
  const decide = async (_e, opts) => ({ draft: `mode ${opts.mode}`, status: 'needs_reply', needsReply: true });
  const out = await draftReply({ gmail, decide, state: { ...freshState(), items: [item({ status: 'todo' })] }, id: 'm1' });
  assert.equal(out.item.draftText, 'mode draft');
  assert.equal(gmail.calls.drafts[0].threadId, 't-m1');
});

test('learns three or four samples of the user’s own writing', async () => {
  const long = (n) => `Hi there,\n\n${'Thanks for this. '.repeat(n)}\n\nBest, Joshua`;
  const gmail = fakeGmail([
    mail('s1', { labels: ['SENT'], body: 'ok thanks' }),
    mail('s2', { labels: ['SENT'], body: `${long(20)}\n\nOn Mon, Dec 14, 2026 Ada wrote:\n> ${'old '.repeat(500)}`, date: NOW - 2000 }),
    mail('s3', { labels: ['SENT'], body: long(200), date: NOW - 3000 }),
    ...Array.from({ length: 5 }, (_, i) => mail(`s${i + 4}`, { labels: ['SENT'], body: long(25 + i), date: NOW - 4000 - i })),
  ]);
  const out = await learnStyle({ gmail });
  assert.ok(out.count >= 3 && out.count <= 4, String(out.count));
  assert.ok(out.sample.length <= SAMPLE_CAP);
  assert.doesNotMatch(out.sample, /ok thanks|old old|wrote:/);
  assert.match(gmail.calls.lists[0].q, /in:sent/);
});
