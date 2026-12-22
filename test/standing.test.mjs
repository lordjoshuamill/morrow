import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCycle, freshState } from '../src/lib/run.js';
import { withDefaults } from '../src/lib/settings.js';
import { applyRules } from '../src/lib/standing.js';
import { buildSystemPrompt, schemaFor, normalizeFor, parseDecision, dueDate } from '../src/lib/prompt.js';
import { notePromises } from '../src/lib/threads.js';
import { openPromises, duePromises, markPromise, dueWords } from '../src/lib/promises.js';
import { fakeGmail, mail, NOW } from './fake-gmail.mjs';

const plain = { status: 'fyi', smartLabel: '', needsReply: false, priority: 'normal', summary: '', draft: '' };
const rules = [
  { id: 'r1', when: 'an invoice from a client', then: 'todo' },
  { id: 'r2', when: 'a sales pitch', then: 'archive' },
  { id: 'r3', when: 'anything from my accountant', then: 'notify' },
  { id: 'r4', when: 'paused rule', then: 'urgent', on: false },
];

test('standing rules: cleaned in settings, numbered in the prompt and the schema', () => {
  const s = withDefaults({ standing: [{ id: 'r1', when: 'x', then: 'todo' }, { id: 'r1', when: 'y' }, 'junk', { when: 'z', then: 'archive', on: false }] });
  assert.deepEqual(s.standing.map((r) => [r.id, r.then, r.on]), [['r1', 'todo', true], ['r2', 'todo', true], ['r3', 'archive', false]]);
  const set = withDefaults({ standing: rules });
  const p = buildSystemPrompt(set, 'sort');
  assert.match(p, /- r1: an invoice from a client/);
  assert.doesNotMatch(p, /paused rule/);
  assert.deepEqual(schemaFor(set, 'sort').properties.rules.items.enum, ['r1', 'r2', 'r3']);
  assert.equal(schemaFor(set, 'draft').properties.rules, undefined, 'only sorting checks rules');
  assert.equal(schemaFor(withDefaults(), 'sort').properties.rules, undefined);
  const d = parseDecision(JSON.stringify({ status: 'fyi', from_person: true, smart_label: 'none', priority: 'normal', summary: '', due: '2026-12-18', draft: '', rules: ['r1', 'r9', 'x'] }), set);
  assert.deepEqual(d.ruleIds, ['r1', 'r9']);
  assert.equal(d.due, '2026-12-18');
  assert.deepEqual(normalizeFor({ rules: ['r2', 'r4', 'r7'] }, set, 'rules'), { ruleIds: ['r2'] });
  assert.equal(dueDate('Friday'), '');
});

test('standing rules: actions change the decision and nothing sends', () => {
  const set = withDefaults({ standing: [...rules, { id: 'r5', when: 'travel', then: 'label:📅 Calendar' }, { id: 'r6', when: 'my landlord', then: 'no_draft' }] });
  const d = { ...plain, status: 'needs_reply', needsReply: true, draft: 'Hi' };
  assert.equal(applyRules(d, ['r1'], set).d.status, 'todo');
  assert.equal(applyRules(d, ['r1'], set).d.draft, '');
  assert.equal(applyRules(d, ['r2'], set).archive, true);
  assert.deepEqual(applyRules(d, ['r3'], set).notify, ['anything from my accountant']);
  assert.equal(applyRules(d, ['r4'], set).d.priority, 'normal', 'a paused rule does nothing');
  assert.equal(applyRules(d, ['r5'], set).d.smartLabel, '📅 Calendar');
  assert.equal(applyRules(d, ['r6'], set).d.needsReply, false);
});

test('standing rules: applied while sorting, with a short check for mail sorted without the AI', async () => {
  const news = mail('2', { from: 'Shop <news@shop.com>', subject: 'Big sale' });
  const gmail = fakeGmail([mail('1', { from: 'Ada <ada@client.com>', subject: 'Invoice 12' }), news]);
  const modes = [];
  const decide = async (e, opts = {}) => {
    modes.push(opts.mode || 'sort');
    if (opts.mode === 'rules') return { ruleIds: ['r2'] };
    return { ...plain, status: 'needs_reply', needsReply: true, draft: 'Thanks Ada', ruleIds: ['r1', 'r3'] };
  };
  const { state, results } = await runCycle({ gmail, decide, settings: withDefaults({ standing: rules }), state: freshState(), now: NOW, myEmail: 'me@x.com' });
  const one = state.items.find((i) => i.id === '1');
  const two = state.items.find((i) => i.id === '2');
  assert.equal(one.status, 'todo');
  assert.ok(!one.draftId);
  assert.deepEqual(one.rules, ['r1', 'r3']);
  assert.equal(one.ruleNotify, 'anything from my accountant');
  assert.ok(two.archived && two.autoArchived, 'archived by a rule shows in Archived for you');
  assert.deepEqual(modes, ['sort', 'rules']);
  assert.equal(results.length, 2);
  // No rules: no extra AI call for machine mail.
  modes.length = 0;
  await runCycle({ gmail: fakeGmail([structuredClone(news)]), decide, settings: withDefaults(), state: freshState(), now: NOW, myEmail: 'me@x.com' });
  assert.deepEqual(modes, []);
});

test('promises: read once from sent mail, listed with asks by date, ticked off', async () => {
  const sent = mail('s1', { from: 'Me <me@x.com>', to: 'Ada <ada@x.com>', subject: 'Deck', labels: ['SENT'] });
  const gmail = fakeGmail([sent]);
  let calls = 0;
  const decide = async (_e, opts) => (calls++, assert.equal(opts.mode, 'promises'), { promises: [{ what: 'Send the deck', due: '2026-12-14' }, { what: 'Call Bo', due: '' }] });
  const state = freshState();
  const found = await notePromises({ gmail, decide, settings: withDefaults(), state, now: NOW }, { id: 's1', threadId: 't-s1', to: 'Ada <ada@x.com>', subject: 'Deck' });
  assert.equal(found.length, 2);
  assert.equal(state.promiseChecked.s1, NOW);
  state.items = [{ id: 'i1', threadId: 't9', from: 'Bo', subject: 'Form', summary: 'Sign the form', status: 'todo', due: '2026-12-16' }];
  const open = openPromises(state, NOW);
  assert.deepEqual(open.map((p) => [p.kind, p.what]), [['mine', 'Send the deck'], ['asked', 'Sign the form'], ['mine', 'Call Bo']]);
  assert.deepEqual(duePromises(state, NOW).map((p) => p.what), ['Send the deck']);
  markPromise(state, found[0].id);
  assert.deepEqual(openPromises(state, NOW).map((p) => p.what), ['Sign the form', 'Call Bo']);
  assert.equal(dueWords('2026-12-14', NOW), 'Due today');
  assert.equal(dueWords('2026-12-15', NOW), 'Due tomorrow');
  assert.match(dueWords('2026-12-12', NOW), /^Overdue since/);
  assert.equal(normalizeFor({ promises: [{ what: 'ok', due: 'x' }, { what: 'Send the contract', due: '2026-12-20' }] }, withDefaults(), 'promises').promises.length, 1);
});
