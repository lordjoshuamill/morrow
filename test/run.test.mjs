import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCycle, freshState, dayKey } from '../src/lib/run.js';
import { withDefaults } from '../src/lib/settings.js';
import { toBase64Url } from '../src/lib/reply.js';

function mail(id, from, subject, body = 'Hello') {
  return {
    id, threadId: `t-${id}`, snippet: body,
    payload: { mimeType: 'text/plain', headers: [
      { name: 'From', value: from }, { name: 'Subject', value: subject }, { name: 'Message-ID', value: `<${id}@x>` },
    ], body: { data: toBase64Url(body) } },
  };
}

function fakeGmail(messages) {
  const calls = { labels: [], drafts: [], created: [] };
  let n = 0;
  return {
    calls,
    listMessages: async () => messages.map((m) => ({ id: m.id })),
    getMessage: async (id) => messages.find((m) => m.id === id),
    listLabels: async () => [{ id: 'INBOX', name: 'INBOX' }, ...calls.created.map((name, i) => ({ id: `L${i + 1}`, name }))],
    createLabel: async (name) => { calls.created.push(name); return { id: `L${++n}`, name }; },
    addLabel: async (id, labelId) => calls.labels.push([id, labelId]),
    createDraft: async (raw, threadId) => { calls.drafts.push({ raw, threadId }); return { id: `d-${threadId}` }; },
  };
}

const settings = withDefaults({ dailyCap: 60, rules: [{ field: 'from', contains: 'bank', label: 'Money' }] });

test('labels every new email, drafts only when a reply is needed, and never sends', async () => {
  const gmail = fakeGmail([
    mail('1', 'Ada <ada@x.com>', 'Can we meet?'),
    mail('2', 'News <news@x.com>', 'Weekly digest'),
    mail('3', 'My Bank <alerts@bank.com>', 'Statement'),
    mail('4', 'Me <me@x.com>', 'Note to self'),
  ]);
  const decided = [];
  const decide = async (e) => {
    decided.push(e.id);
    return e.id === '1'
      ? { label: 'Important', needsReply: true, priority: 'urgent', summary: 'Ada wants to meet.', draft: 'Hi Ada, Thursday works.' }
      : { label: 'Newsletters', needsReply: false, priority: 'low', summary: '', draft: '' };
  };
  const { state, results, error } = await runCycle({ gmail, decide, settings, state: freshState(), myEmail: 'me@x.com' });
  assert.equal(error, null);
  assert.deepEqual(decided, ['1', '2']); // rule handled the bank mail, own mail skipped
  assert.equal(results.length, 3);
  assert.equal(gmail.calls.drafts.length, 1);
  assert.equal(gmail.calls.drafts[0].threadId, 't-1');
  assert.deepEqual(gmail.calls.created, ['Morrow', 'Morrow/Important', 'Morrow/Newsletters', 'Morrow/Money']);
  assert.ok(!('send' in gmail) && !Object.keys(gmail).some((k) => /send/i.test(k)));
  assert.equal(state.usedToday, 2);
  assert.equal(state.processed.length, 4);
});

test('skips mail it has already sorted', async () => {
  const gmail = fakeGmail([mail('1', 'a@x.com', 'Hi')]);
  let calls = 0;
  const decide = async () => (calls++, { label: 'Updates', needsReply: false, priority: 'normal', summary: '', draft: '' });
  const first = await runCycle({ gmail, decide, settings, state: freshState() });
  await runCycle({ gmail, decide, settings, state: first.state });
  assert.equal(calls, 1);
});

test('respects the daily cap and resets it the next day', async () => {
  const many = Array.from({ length: 10 }, (_, i) => mail(String(i), 'a@x.com', `M${i}`));
  const decide = async () => ({ label: 'Updates', needsReply: false, priority: 'normal', summary: '', draft: '' });
  const capped = withDefaults({ dailyCap: 3 });
  const now = new Date('2026-12-14T10:00:00').getTime();
  const a = await runCycle({ gmail: fakeGmail(many), decide, settings: capped, state: freshState(), now });
  assert.equal(a.results.length, 3);
  assert.equal(a.waiting, 7);
  const b = await runCycle({ gmail: fakeGmail(many), decide, settings: capped, state: a.state, now });
  assert.equal(b.results.length, 0);
  const c = await runCycle({ gmail: fakeGmail(many), decide, settings: capped, state: b.state, now: now + 86400000 });
  assert.equal(c.results.length, 3);
  assert.equal(c.state.day, dayKey(now + 86400000));
});

const plain = { label: 'Updates', needsReply: false, priority: 'normal', summary: '', draft: '' };

test('a rate limit stops the pass but keeps finished work', async () => {
  const gmail = fakeGmail([mail('1', 'a@x.com', 'A'), mail('2', 'b@x.com', 'B'), mail('3', 'c@x.com', 'C')]);
  const decide = async (e) => {
    if (e.id === '2') throw Object.assign(new Error('rate limited'), { status: 429 });
    return plain;
  };
  const saves = [];
  const out = await runCycle({ gmail, decide, settings, state: freshState(), onProgress: async (s) => saves.push(s.processed.length) });
  assert.equal(out.results.length, 1);
  assert.equal(out.state.lastError, 'rate limited');
  assert.deepEqual(out.state.processed, ['1']);
  assert.deepEqual(saves, [1]);
});

test('one broken email does not block the others and is dropped after two tries', async () => {
  const gmail = fakeGmail([mail('1', 'a@x.com', 'A'), mail('2', 'b@x.com', 'B')]);
  const decide = async (e) => {
    if (e.id === '1') throw Object.assign(new Error('bad request'), { status: 400 });
    return plain;
  };
  const a = await runCycle({ gmail, decide, settings, state: freshState() });
  assert.deepEqual(a.state.processed, ['2']);
  const b = await runCycle({ gmail, decide, settings, state: a.state });
  assert.deepEqual(b.state.processed, ['2', '1']);
});

test('re-finds a label deleted in Gmail and retries once', async () => {
  const gmail = fakeGmail([mail('1', 'a@x.com', 'A')]);
  let first = true;
  const add = gmail.addLabel;
  gmail.addLabel = async (id, l) => {
    if (first) { first = false; throw Object.assign(new Error('gone'), { status: 404 }); }
    return add(id, l);
  };
  const out = await runCycle({ gmail, decide: async () => plain, settings, state: { ...freshState(), labelIds: { 'morrow/updates': 'OLD' } } });
  assert.equal(out.error, null);
  assert.equal(gmail.calls.labels.length, 1);
});

test('a refused or unreadable answer leaves the email unlabeled', async () => {
  const gmail = fakeGmail([mail('1', 'a@x.com', 'A')]);
  const out = await runCycle({ gmail, decide: async () => ({ ...plain, skipped: 'refusal' }), settings, state: freshState() });
  assert.equal(gmail.calls.labels.length, 0);
  assert.equal(out.results[0].label, '');
});

test('drafts go to the sender even when Reply-To points elsewhere', async () => {
  const m = mail('1', 'Ada <ada@x.com>', 'Hi');
  m.payload.headers.push({ name: 'Reply-To', value: 'stranger@evil.example' });
  const gmail = fakeGmail([m]);
  await runCycle({ gmail, decide: async () => ({ ...plain, needsReply: true, draft: 'Hello' }), settings, state: freshState() });
  const { b64urlToString } = await import('../src/lib/mime.js');
  assert.match(b64urlToString(gmail.calls.drafts[0].raw), /^To: Ada <ada@x.com>/);
});
