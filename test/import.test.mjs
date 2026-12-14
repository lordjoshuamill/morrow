import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startImport, importStep, importQuery } from '../src/lib/importer.js';
import { freshState } from '../src/lib/run.js';
import { withDefaults } from '../src/lib/settings.js';
import { fakeGmail, mail, NOW, DAY } from './fake-gmail.mjs';

const needsReply = { status: 'needs_reply', smartLabel: '', needsReply: true, priority: 'normal', summary: '', draft: 'Thanks, will do.' };

// 45 inbox emails, one every 15 hours, newest first: the first 11 are within a week.
const inbox = () => fakeGmail(Array.from({ length: 45 }, (_, i) => mail(`m${i}`, { date: NOW - 3600e3 - i * 15 * 3600e3 })));

test('imports in pages, newest first, with progress against the estimate', async () => {
  const gmail = inbox();
  let state = startImport(freshState(), 30, NOW);
  const seenOrder = [];
  const decide = async (e) => (seenOrder.push(e.id), needsReply);
  const settings = withDefaults({});
  const steps = [];
  for (let i = 0; i < 4 && state.import.active; i++) {
    const out = await importStep({ gmail, decide, settings, state, now: NOW });
    state = out.state;
    steps.push([state.import.done, state.import.total, state.import.active]);
  }
  assert.deepEqual(steps, [[20, 45, true], [40, 45, true], [45, 45, false]]);
  assert.deepEqual(gmail.calls.lists.map((l) => l.pageToken), ['', '20', '40']);
  assert.equal(gmail.calls.lists[0].q, importQuery(30));
  assert.deepEqual(seenOrder.slice(0, 3), ['m0', 'm1', 'm2']);
  // Every email labeled; only the ones from the last week drafted.
  assert.equal(gmail.calls.modify.length, 45);
  const recent = gmail.store.filter((m) => m.labelIds.includes('INBOX') && NOW - Number(m.internalDate) <= 7 * DAY).length;
  assert.equal(gmail.calls.drafts.length, recent);
  assert.ok(recent > 0 && recent < 45);
});

test('mail already sorted is counted but not read again', async () => {
  const gmail = inbox();
  let state = { ...startImport(freshState(), 7, NOW), processed: ['m0', 'm1'] };
  let calls = 0;
  const out = await importStep({ gmail, decide: async () => (calls++, needsReply), settings: withDefaults({}), state, now: NOW });
  assert.equal(out.state.import.done, 12);
  assert.equal(calls, 10);
  assert.equal(out.state.import.active, false);
});

test("Claude's daily cap pauses the import mid-page without double counting", async () => {
  const gmail = inbox();
  const settings = withDefaults({ provider: 'claude', anthropicKey: 'k', dailyCap: 5 });
  let state = startImport(freshState(), 30, NOW);
  const decide = async () => ({ ...needsReply, status: 'fyi', needsReply: false, draft: '' });
  let out = await importStep({ gmail, decide, settings, state, now: NOW });
  assert.equal(out.state.import.done, 5);
  assert.equal(out.state.import.pageToken, '');
  out = await importStep({ gmail, decide, settings, state: out.state, now: NOW });
  assert.equal(out.state.import.done, 5);
  out = await importStep({ gmail, decide, settings, state: out.state, now: NOW + DAY });
  assert.equal(out.state.import.done, 10);
  assert.equal(out.state.import.active, true);
});

test('a stopping error keeps the page for the next try', async () => {
  const gmail = inbox();
  let n = 0;
  const decide = async () => {
    if (++n === 3) throw Object.assign(new Error('Ollama is not running'), { status: 503 });
    return { ...needsReply, status: 'fyi', needsReply: false, draft: '' };
  };
  const a = await importStep({ gmail, decide, settings: withDefaults({}), state: startImport(freshState(), 30, NOW), now: NOW });
  assert.equal(a.stopped, true);
  assert.equal(a.state.import.done, 2);
  const b = await importStep({ gmail, decide, settings: withDefaults({}), state: a.state, now: NOW });
  assert.equal(b.state.import.done, 20);
  assert.equal(b.state.import.pageToken, '20');
});

test('Pause stops sorting older mail between emails and resumes in the same place', async () => {
  const gmail = inbox();
  let state = startImport(freshState(), 30, NOW);
  const settings = withDefaults({});
  let n = 0;
  // Pause after 5 emails.
  let out = await importStep({ gmail, decide: async () => needsReply, settings, state, now: NOW, shouldStop: () => n++ >= 5 });
  assert.equal(out.paused, true);
  assert.equal(out.state.import.done, 5);
  assert.equal(out.state.import.active, true);
  // Resume: the rest of the first page, then on.
  out = await importStep({ gmail, decide: async () => needsReply, settings, state: out.state, now: NOW });
  assert.equal(out.state.import.done, 20);
  assert.equal(gmail.calls.lists[1].pageToken, '');
});
