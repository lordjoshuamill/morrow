import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCycle, freshState, dayKey, MAX_PER_RUN, processEmail, normalizeState } from '../src/lib/run.js';
import { withDefaults } from '../src/lib/settings.js';
import { b64urlToString } from '../src/lib/mime.js';
import { fakeGmail, mail, labelName, NOW, DAY } from './fake-gmail.mjs';

const settings = withDefaults({ rules: [{ field: 'from', contains: 'bank', target: 'smart:💰 Finance & Invoices' }] });
const plain = { status: 'fyi', smartLabel: '', needsReply: false, priority: 'normal', summary: '', draft: '' };
const reply = (draft = 'Hi Ada, Thursday works.') => ({ status: 'needs_reply', smartLabel: '', needsReply: true, priority: 'urgent', summary: 'Ada wants to meet.', draft });
const run = (gmail, decide, extra = {}) => runCycle({ gmail, decide, settings, state: freshState(), now: NOW, myEmail: 'me@x.com', ...extra });

test('labels every new email with one status, drafts only when a reply is needed, and never sends', async () => {
  const gmail = fakeGmail([
    mail('1', { subject: 'Can we meet?' }),
    mail('2', { from: 'Ana <ana@x.com>', subject: 'Photos from Saturday' }),
    mail('3', { from: 'My Bank <alerts@bank.com>', subject: 'Statement' }),
    mail('4', { from: 'Me <me@x.com>', subject: 'Note to self' }),
  ]);
  const decided = [];
  const decide = async (e, opts = {}) => {
    decided.push([e.id, opts.mode || 'sort']);
    return e.id === '1' ? reply() : { ...plain, status: 'promotion', smartLabel: '📅 Calendar' };
  };
  const { state, results, error, drafts } = await run(gmail, decide);
  assert.equal(error, null);
  assert.deepEqual(decided, [['1', 'sort'], ['2', 'sort']]); // the filter handled the bank mail, own mail skipped
  assert.equal(results.length, 3);
  assert.equal(drafts, 1);
  assert.equal(gmail.calls.drafts.length, 1);
  assert.equal(gmail.calls.drafts[0].threadId, 't-1');
  const names = (id) => gmail.calls.modify.find((m) => m.id === id).add.map((l) => labelName(gmail, l));
  assert.deepEqual(names('1'), ['↩️ Needs Reply']);
  assert.deepEqual(names('2'), ['🏷️ Promotion', '📅 Calendar']); // status and smart label in one call
  assert.deepEqual(names('3'), ['📌 FYI', '💰 Finance & Invoices']);
  assert.equal(gmail.calls.modify.length, 3);
  assert.ok(gmail.calls.created.every((n) => !n.includes('/')), 'labels are top-level');
  assert.ok(!Object.keys(gmail).some((k) => /send/i.test(k)));
  assert.equal(state.usedToday, 2);
  assert.equal(state.processed.length, 4);
  assert.equal(state.drafted['t-1'], gmail.calls.drafts[0].id);
  assert.equal(results[0].status, 'needs_reply');
});

test('reuses labels that already exist, matching names without case', async () => {
  const gmail = fakeGmail([mail('1'), mail('2', { subject: 'Invoice' })], {
    labels: [{ id: 'INBOX', name: 'INBOX' }, { id: 'J1', name: '↩️ needs reply' }, { id: 'J2', name: '💰 FINANCE & INVOICES' }],
  });
  const decide = async (e) => (e.id === '1' ? reply() : { ...plain, status: 'todo', smartLabel: '💰 Finance & Invoices' });
  await run(gmail, decide);
  assert.deepEqual(gmail.calls.modify.find((m) => m.id === '1').add, ['J1']);
  assert.equal(gmail.calls.modify.find((m) => m.id === '2').add[1], 'J2');
  assert.ok(!gmail.calls.created.some((n) => /needs reply|finance/i.test(n)));
});

test('skips mail it has already sorted', async () => {
  const gmail = fakeGmail([mail('1')]);
  let calls = 0;
  const decide = async () => (calls++, plain);
  const first = await run(gmail, decide);
  await run(gmail, decide, { state: first.state });
  assert.equal(calls, 1);
});

test('the daily cap applies only to Claude, and resets the next day', async () => {
  const many = Array.from({ length: 20 }, (_, i) => mail(String(i), { date: NOW - i * 60000 }));
  const decide = async () => plain;
  const free = await runCycle({ gmail: fakeGmail(many), decide, settings: withDefaults({ dailyCap: 3 }), state: freshState(), now: NOW });
  assert.equal(free.results.length, MAX_PER_RUN);
  const capped = withDefaults({ dailyCap: 3, provider: 'claude', anthropicKey: 'k' });
  const a = await runCycle({ gmail: fakeGmail(many), decide, settings: capped, state: freshState(), now: NOW });
  assert.equal(a.results.length, 3);
  assert.equal(a.waiting, 17);
  const b = await runCycle({ gmail: fakeGmail(many), decide, settings: capped, state: a.state, now: NOW });
  assert.equal(b.results.length, 0);
  const c = await runCycle({ gmail: fakeGmail(many), decide, settings: capped, state: b.state, now: NOW + DAY });
  assert.equal(c.results.length, 3);
  assert.equal(c.state.day, dayKey(NOW + DAY));
});

test('a rate limit stops the pass but keeps finished work', async () => {
  const gmail = fakeGmail([mail('1', { date: NOW - 1000 }), mail('2', { date: NOW - 2000 }), mail('3', { date: NOW - 3000 })]);
  const decide = async (e) => {
    if (e.id === '2') throw Object.assign(new Error('rate limited'), { status: 429 });
    return plain;
  };
  const saves = [];
  const out = await run(gmail, decide, { onProgress: async (s) => saves.push(s.processed.length) });
  assert.equal(out.results.length, 1);
  assert.equal(out.state.lastError, 'rate limited');
  assert.deepEqual(out.state.processed, ['1']);
  assert.deepEqual(saves, [1]);
});

test('one broken email does not block the others and is dropped after two tries', async () => {
  const gmail = fakeGmail([mail('1', { date: NOW - 1000 }), mail('2', { date: NOW - 2000 })]);
  const decide = async (e) => {
    if (e.id === '1') throw Object.assign(new Error('bad request'), { status: 400 });
    return plain;
  };
  const a = await run(gmail, decide);
  assert.deepEqual(a.state.processed, ['2']);
  const b = await run(gmail, decide, { state: a.state });
  assert.deepEqual(b.state.processed, ['2', '1']);
});

test('re-finds a label deleted in Gmail and retries once', async () => {
  const gmail = fakeGmail([mail('1')]);
  let first = true;
  const modify = gmail.modifyMessage;
  gmail.modifyMessage = async (...args) => {
    if (first) { first = false; throw Object.assign(new Error('gone'), { status: 404 }); }
    return modify(...args);
  };
  const out = await run(gmail, async () => plain, { state: { ...freshState(), labelIds: { '📌 fyi': 'OLD' } } });
  assert.equal(out.error, null);
  assert.equal(gmail.calls.modify.length, 1);
  assert.notEqual(gmail.calls.modify[0].add[0], 'OLD');
});

test('a refused or unreadable answer leaves the email unlabeled', async () => {
  const gmail = fakeGmail([mail('1')]);
  const out = await run(gmail, async () => ({ ...plain, skipped: 'refusal' }));
  assert.equal(gmail.calls.modify.length, 0);
  assert.equal(out.results[0].status, '');
});

test('drafts go to the sender even when Reply-To points elsewhere', async () => {
  const gmail = fakeGmail([mail('1', { replyTo: 'stranger@evil.example' })]);
  await run(gmail, async () => reply('Hello'));
  assert.match(b64urlToString(gmail.calls.drafts[0].raw), /^To: Ada <ada@x.com>/);
});

test('mail older than seven days is labeled but not drafted', async () => {
  const gmail = fakeGmail([mail('old', { date: NOW - 9 * DAY }), mail('new', { date: NOW - 6 * DAY })]);
  const state = normalizeState(freshState());
  const ctx = { gmail, decide: async () => reply(), settings, state, now: NOW };
  const { parseMessage } = await import('../src/lib/mime.js');
  const old = await processEmail(ctx, parseMessage(gmail.store[0]));
  const fresh = await processEmail(ctx, parseMessage(gmail.store[1]));
  assert.equal(old.status, 'needs_reply');
  assert.equal(old.draftId, '');
  assert.ok(fresh.draftId);
  assert.equal(gmail.calls.drafts.length, 1);
  assert.equal(gmail.calls.modify.length, 2);
});

test('no second draft in a thread Morrow already drafted for the same or a newer email', async () => {
  const gmail = fakeGmail([mail('1', { date: NOW - 2 * DAY, threadId: 'tt' })]);
  const state = { ...freshState(), drafted: { tt: 'd0' }, items: [{ id: 'x', threadId: 'tt', draftId: 'd0', date: NOW - DAY, at: NOW }] };
  await run(gmail, async () => reply(), { state });
  assert.equal(gmail.calls.drafts.length, 0);
  // A newer email in the same thread does get a draft.
  gmail.store.push(mail('2', { date: NOW - 1000, threadId: 'tt' }));
  const again = await run(gmail, async () => reply(), { state });
  assert.equal(again.results.find((r) => r.id === '2').draftId !== '', true);
});

test('Pause stops a check between emails and skips the drafting extras', async () => {
  const { runCycle, freshState } = await import('../src/lib/run.js');
  const { withDefaults } = await import('../src/lib/settings.js');
  const { fakeGmail, mail, NOW } = await import('./fake-gmail.mjs');
  const gmail = fakeGmail(Array.from({ length: 6 }, (_, i) => mail(`p${i}`, { date: NOW - 3600e3 - i * 60e3 })));
  let n = 0;
  const decide = async () => ({ status: 'fyi', smartLabel: '', needsReply: false, priority: 'normal', summary: '' });
  const out = await runCycle({ gmail, decide, settings: withDefaults({}), state: freshState(), now: NOW, shouldStop: () => n++ >= 2 });
  assert.equal(out.paused, true);
  assert.equal(out.results.length, 2);
});

test('one draft per thread: a second copy of Morrow, a newer email and a hand-written draft add no more', async () => {
  // Two copies of Morrow on the same Gmail (the extension and the Windows app) sort the same email.
  const gmail = fakeGmail([mail('1', { subject: 'Can we meet?', threadId: 'T' })]);
  const a = await run(gmail, async () => reply('Hi Ada, Thursday works.'));
  const b = await run(gmail, async () => reply('Hi Ada, how about Thursday?'));
  assert.equal(gmail.calls.drafts.length, 1, 'the second copy found the first draft');
  const first = { ...a.state.items[0] };
  const second = b.state.items[0];
  assert.equal(second.draftId, first.draftId, 'it shows the draft that is already there');
  assert.equal(second.draftText, 'Hi Ada, Thursday works.');
  assert.equal(b.state.drafted.T, first.draftId);

  // A newer email in the thread: Morrow rewrites its own draft in place rather than adding one.
  gmail.store.push(mail('2', { subject: 'Re: Can we meet?', threadId: 'T', date: NOW - 60e3, body: 'Or Friday?' }));
  const c = await run(gmail, async () => reply('Friday is fine too.'), { state: a.state });
  assert.equal(gmail.calls.drafts.length, 1);
  assert.equal(gmail.calls.updated.at(-1).id, first.draftId);
  assert.match(b64urlToString(gmail.calls.updated.at(-1).raw), /In-Reply-To: <2@x>/);
  const newer = c.state.items.find((i) => i.id === '2');
  const older = c.state.items.find((i) => i.id === '1');
  assert.equal(newer.draftId, first.draftId);
  assert.equal(older.draftId, '', 'the older email lets go of the draft');
  assert.equal(gmail.draftText[first.draftId], 'Friday is fine too.');

  // The user edited that draft: a newer email leaves their words alone and writes no second draft.
  newer.userEdited = true;
  gmail.store.push(mail('3', { subject: 'Re: Can we meet?', threadId: 'T', date: NOW - 30e3, body: 'Or Monday?' }));
  const updates = gmail.calls.updated.length;
  const d = await run(gmail, async () => reply('Monday works.'), { state: c.state });
  assert.equal(gmail.calls.drafts.length, 1);
  assert.equal(gmail.calls.updated.length, updates);
  assert.equal(d.state.items.find((i) => i.id === '3').draftId, first.draftId);
  assert.equal(gmail.draftText[first.draftId], 'Friday is fine too.');
});

test('a thread with a draft Morrow cannot find writes no second one', async () => {
  const gmail = fakeGmail([mail('1', { subject: 'Hi', threadId: 'T' }), { ...mail('hand', { threadId: 'T' }), labelIds: ['DRAFT'] }]);
  gmail.listDrafts = async () => [];
  const { state } = await run(gmail, async () => reply());
  assert.equal(gmail.calls.drafts.length, 0);
  assert.equal(state.items.find((i) => i.id === '1').draftId, '');
});

test('no draft for an email the user already answered, even when sorted again from scratch', async () => {
  const gmail = fakeGmail([
    mail('1', { subject: 'Can you see the drive?', threadId: 'T', date: NOW - 7200e3 }),
    mail('2', { from: 'Me <me@x.com>', subject: 'Re: Can you see the drive?', threadId: 'T', labels: ['SENT'], date: NOW - 3600e3 }),
  ]);
  // Each fresh install sorts the inbox again with empty state; none of them drafts.
  for (let i = 0; i < 3; i++) {
    const { state } = await run(gmail, async () => reply('Yes, I can see it.'));
    assert.equal(state.items.find((x) => x.id === '1')?.draftId || '', '');
  }
  assert.equal(gmail.calls.drafts.length, 0);
});
