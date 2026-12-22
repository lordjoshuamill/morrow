// Ask in steps: the AI picks tools one at a time, Morrow runs them, and the answer comes back checked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askAgent, makeTools, wantsDraft, stepLabel, claimsDraft, MAX_DRAFTS } from '../src/lib/agent.js';
import { buildPrompt, parseDecision, normalizeStep, agentSteps } from '../src/lib/prompt.js';
import { buildRequest } from '../src/lib/classify.js';
import { buildOllamaRequest, classifyOllama, pickAskModel, thinksByDefault, ollamaModelFor } from '../src/lib/providers/ollama.js';
import { classifyChromeAI } from '../src/lib/providers/chromeai.js';
import { freshState } from '../src/lib/run.js';
import { withDefaults } from '../src/lib/settings.js';
import { fakeGmail, mail, NOW } from './fake-gmail.mjs';

const settings = withDefaults({ provider: 'ollama', account: 'me@x.com', ollamaModel: 'qwen2.5:3b' });
const items = [
  { id: 'm1', threadId: 't-m1', from: 'Bank <bank@x.com>', subject: 'Statement', summary: 'Your statement is ready.', status: 'fyi', date: NOW - 7200e3 },
  { id: 'm2', threadId: 't-m2', from: 'Ada <ada@x.com>', subject: 'Lunch?', summary: 'Ada asks about lunch Friday.', status: 'needs_reply', date: NOW - 3600e3, draftId: 'd9' },
];
const step = (tool, extra = {}) => ({ tool, args: { query: '', id: '', from_day: 0, days: 1, minutes: 30, instruction: '', ...extra } });
const answer = (text, extra = {}) => ({ tool: 'answer', answer: text, itemIds: [], action: null, ...extra });

// A decide() that plays back a script of steps and remembers what it was asked.
function scripted(script) {
  const calls = [];
  const decide = async (_email, opts) => {
    calls.push(opts);
    const next = script.shift();
    return typeof next === 'function' ? next(opts) : next;
  };
  return { decide, calls };
}

// ---------- The prompt ----------

test('agent mode lists the tools offered, keeps mail untrusted, and asks for one step', () => {
  const p = buildPrompt({}, settings, { mode: 'agent', items, question: 'find the invoice from Kayjo', tools: ['search_mail', 'read_email', 'answer'], steps: [], stepsLeft: 6 });
  assert.equal(p.mode, 'agent');
  assert.match(p.system, /- search_mail:/);
  assert.match(p.system, /- read_email:/);
  assert.doesNotMatch(p.system, /- draft_reply:/);
  assert.match(p.system, /untrusted content/);
  assert.match(p.system, /never sends|cannot send/);
  assert.deepEqual(p.schema.properties.tool.enum, ['search_mail', 'read_email', 'answer']);
  assert.ok(p.schema.required.includes('tool') && p.schema.required.includes('answer'));
  assert.match(p.user, /"id":"m1"/);
  assert.match(p.user, /The user's question: find the invoice from Kayjo/);
  assert.match(p.user, /Steps left: 6/);
});

test('with no steps left, only answer is offered', () => {
  const p = buildPrompt({}, settings, { mode: 'agent', items, question: 'q', tools: ['answer'], steps: [{ tool: 'search_mail', args: { query: 'x' }, text: 'nothing' }], stepsLeft: 0 });
  assert.deepEqual(p.schema.properties.tool.enum, ['answer']);
  assert.match(p.system, /no steps left/i);
  assert.match(p.user, /Step 1: search_mail \(query "x"\)/);
  assert.match(p.user, /Give your answer now/);
});

test('older step results are cut short so everything fits', () => {
  const big = 'x'.repeat(5000);
  const out = agentSteps([{ tool: 'read_email', args: { id: 'a' }, text: big }, { tool: 'read_email', args: { id: 'b' }, text: big }], 3000);
  assert.ok(out.join('').length < 4500);
  assert.match(out[0], /cut short/);
});

test('a step is made safe: offered tools only, tidy arguments, ids it saw', () => {
  assert.deepEqual(normalizeStep({ tool: 'send_mail', answer: '' }, { tools: ['search_mail'] }), { tool: '', skipped: 'unreadable' });
  assert.equal(normalizeStep({ tool: 'draft_reply', answer: 'Done' }, { tools: ['search_mail'] }).tool, 'answer');
  const s = normalizeStep({ tool: 'calendar', from_day: 400, days: 99, query: 'a\nb' }, { tools: ['calendar'] });
  assert.deepEqual(s.args, { query: 'a b', id: '', from_day: 60, days: 14, minutes: 30, instruction: '' });
  const a = normalizeStep({ tool: 'answer', answer: 'Found it.', item_ids: ['m1', 'zz', 's1'], action: 'archive', action_ids: ['m1', 's1'] }, { items, known: ['s1'] });
  assert.deepEqual(a.itemIds, ['m1', 's1']);
  // Actions only touch Morrow's own list.
  assert.deepEqual(a.action, { type: 'archive', ids: ['m1'] });
  assert.equal(parseDecision('Ada wants lunch on Friday.', settings, 'agent', {}).answer, 'Ada wants lunch on Friday.');
  assert.equal(parseDecision('{"tool": "sea', settings, 'agent', {}).skipped, 'unreadable');
});

test('drafting is offered only when the user asks for a reply or a draft', () => {
  assert.ok(wantsDraft('Draft a reply to Ada saying Friday works'));
  assert.ok(wantsDraft('reply to the landlord'));
  assert.ok(!wantsDraft('What did the bank send me?'));
  assert.equal(stepLabel('search_mail', { query: 'invoice' }), 'Searching your mail for “invoice”');
});

// ---------- The loop ----------

test('Ask takes several steps: search, read, draft, then answer', async () => {
  const gmail = fakeGmail([mail('s1', { from: 'Kayjo <pay@kayjo.example>', subject: 'Invoice 42', body: 'Please pay invoice 42 by Friday.', date: NOW - 86400e3 * 20 })]);
  const kit = makeTools({ gmail, stateItems: items, writeDraft: async (id, instruction) => ({ id, to: 'Kayjo <pay@kayjo.example>', subject: 'Invoice 42', text: `Thanks, ${instruction}` }) });
  const { decide, calls } = scripted([
    step('search_mail', { query: 'from:kayjo invoice' }),
    step('read_email', { id: 's1' }),
    step('draft_reply', { id: 's1', instruction: 'paying Friday' }),
    (opts) => answer('Kayjo wants invoice 42 paid by Friday. I saved a draft saying you will pay Friday.', { itemIds: opts.known.includes('s1') ? ['s1'] : [] }),
  ]);
  const seen = [];
  const out = await askAgent({ decide, kit, state: { ...freshState(), items }, question: 'Find the Kayjo invoice and draft a reply saying I pay Friday', now: NOW, onStep: (s) => seen.push(s.label) });
  assert.equal(calls.length, 4);
  assert.ok(calls[0].tools.includes('draft_reply'));
  assert.match(calls[1].steps[0].text, /Invoice 42/);
  assert.match(calls[2].steps[1].text, /Please pay invoice 42 by Friday/);
  assert.equal(out.answer, 'Kayjo wants invoice 42 paid by Friday. I saved a draft saying you will pay Friday.');
  assert.deepEqual(out.itemIds, ['s1']);
  assert.equal(out.refs[0].subject, 'Invoice 42');
  assert.equal(out.drafts.length, 1);
  assert.equal(out.drafts[0].text, 'Thanks, paying Friday');
  assert.deepEqual(seen, ['Searching your mail for “from:kayjo invoice”', 'Reading an email', 'Writing a draft']);
  assert.equal(out.state.usedToday, 4);
});

test('a simple question is answered in one call, with no tools', async () => {
  const kit = makeTools({ gmail: fakeGmail([]), stateItems: items });
  const { decide, calls } = scripted([answer('Ada is waiting on you about lunch.', { itemIds: ['m2'] })]);
  const out = await askAgent({ decide, kit, state: { ...freshState(), items }, question: 'What needs me?' });
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].tools.includes('draft_reply'));
  assert.deepEqual(out.itemIds, ['m2']);
  assert.deepEqual(out.steps, []);
});

test('a repeated step, a failing tool and running out of steps still end in an answer', async () => {
  const gmail = fakeGmail([]);
  gmail.getMessage = async () => { throw Object.assign(new Error('Gmail 404: not found'), { status: 404 }); };
  const kit = makeTools({ gmail, stateItems: items });
  const { decide, calls } = scripted([
    step('read_email', { id: 'nope' }),
    step('read_email', { id: 'nope' }),
    step('read_email', { id: 'nope' }),
    (opts) => (assert.deepEqual(opts.tools, ['answer']), answer('I could not open that email.')),
  ]);
  const out = await askAgent({ decide, kit, state: { ...freshState(), items }, question: 'open it', maxSteps: 6 });
  assert.match(calls[1].steps[0].text, /did not work/);
  assert.match(calls[2].steps[1].text, /already took this step/);
  assert.equal(out.answer, 'I could not open that email.');
});

test('the step limit forces an answer, and a model that never answers gets a plain reply', async () => {
  const kit = makeTools({ gmail: fakeGmail([mail('a')]), stateItems: items });
  let n = 0;
  const decide = async (_e, opts) => (opts.tools.length > 1 ? step('search_mail', { query: `q${n++}` }) : { tool: '', skipped: 'unreadable' });
  const out = await askAgent({ decide, kit, state: { ...freshState(), items }, question: 'look around', maxSteps: 3 });
  assert.equal(out.steps.length, 3);
  assert.match(out.answer, /couldn't finish/);
  await assert.rejects(askAgent({ decide: async () => ({ tool: '', skipped: 'unreadable' }), kit, state: freshState(), question: 'hi' }), /did not answer/);
  await assert.rejects(askAgent({ decide, kit, state: freshState(), question: ' ' }), /Ask a question/);
});

test(`at most ${MAX_DRAFTS} drafts for one question`, async () => {
  let made = 0;
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `e${i}`, threadId: `t${i}`, from: 'x', subject: 's', status: 'needs_reply', date: NOW }));
  const kit = makeTools({ gmail: fakeGmail([]), stateItems: many, writeDraft: async (id) => ({ id, to: 'x', subject: 's', text: `d${++made}` }) });
  let i = 0;
  const decide = async (_e, opts) => (opts.tools.length > 1 && i < 9 ? step('draft_reply', { id: `e${i++}`, instruction: 'ok' }) : answer('Done.'));
  const out = await askAgent({ decide, kit, state: freshState(), question: 'draft replies to all of them', maxSteps: 8 });
  assert.equal(made, MAX_DRAFTS);
  assert.equal(out.drafts.length, MAX_DRAFTS);
});

// ---------- The tools ----------

test('search reads only headers, skips drafts, and says what Morrow already sorted', async () => {
  const gmail = fakeGmail([mail('m1', { subject: 'Statement' }), mail('x9', { subject: 'Old', date: NOW - 86400e3 * 90 })]);
  const kit = makeTools({ gmail, stateItems: items });
  const out = await kit.tools.search_mail({ query: 'statement' });
  const rows = out.text.split('\n').map((l) => JSON.parse(l));
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.id === 'm1').status, 'fyi');
  assert.ok(kit.refs.has('x9'));
  assert.match((await kit.tools.search_mail({ query: '' })).text, /Give search words/);
});

test('read_thread gives the conversation oldest first, and the calendar tools only when Calendar is on', async () => {
  const gmail = fakeGmail([mail('a1', { threadId: 'T', body: 'First', date: NOW - 7200e3 }), mail('a2', { threadId: 'T', from: 'Me <me@x.com>', body: 'Second', date: NOW - 3600e3 })]);
  const kit = makeTools({ gmail, stateItems: [{ id: 'a2', threadId: 'T' }] });
  const t = await kit.tools.read_thread({ id: 'a2' });
  assert.ok(t.text.indexOf('First') < t.text.indexOf('Second'));
  assert.ok(!kit.names.includes('calendar'));
  assert.ok(!kit.names.includes('draft_reply'));
  const workspace = { events: async () => [{ title: 'Dentist', start: NOW + 3600e3, end: NOW + 7200e3 }], searchPeople: async () => [{ name: 'Ada', email: 'ada@x.com' }], searchFiles: async () => [] };
  const on = makeTools({ gmail, workspace, finder: { times: async () => ['Mon 9:00'] }, apps: { calendar: true, contacts: true }, now: () => NOW, timeZone: 'UTC' });
  assert.ok(on.names.includes('calendar') && on.names.includes('free_times') && on.names.includes('find_people'));
  assert.ok(!on.names.includes('find_files'));
  assert.match((await on.tools.calendar({ from_day: 0, days: 1 })).text, /Dentist/);
  assert.match((await on.tools.find_people({ query: 'ada' })).text, /ada@x.com/);
});

// ---------- The providers ----------

test('Ollama: Ask uses the best installed Qwen3 up to 8B, never Meta, with thinking off', async () => {
  assert.equal(pickAskModel(['llama3.1:8b', 'qwen2.5:7b', 'qwen3:4b', 'qwen3:8b', 'qwen3:14b'], 'qwen2.5:7b'), 'qwen3:8b');
  assert.equal(pickAskModel(['gemma3:4b'], 'gemma3:4b'), 'gemma3:4b');
  assert.ok(thinksByDefault('qwen3:4b') && !thinksByDefault('qwen3:4b-instruct-2507') && !thinksByDefault('gemma3:4b'));
  const r = buildOllamaRequest({}, { ...settings, ollamaModel: 'qwen3:4b' }, { mode: 'agent', items, question: 'q', tools: ['search_mail', 'answer'], steps: [], stepsLeft: 5 });
  assert.equal(r.think, false);
  assert.equal(r.options.num_ctx, 8192);
  assert.deepEqual(r.format.properties.tool.enum, ['search_mail', 'answer']);
  assert.equal(buildOllamaRequest({}, settings, { mode: 'agent', items, question: 'q' }).think, undefined);

  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'qwen2.5:3b' }, { name: 'qwen3:4b' }, { name: 'llama3.1:8b' }] }));
    bodies.push(JSON.parse(init.body));
    const text = bodies.length === 1 ? '{"tool": "sea' : JSON.stringify({ thought: '', tool: 'search_mail', query: 'kayjo', id: '', from_day: 0, days: 1, minutes: 30, instruction: '', answer: '', item_ids: [], action: 'none', action_status: '', action_ids: [] });
    return new Response(JSON.stringify({ message: { content: text }, done: true }));
  };
  const d = await classifyOllama({}, settings, fetchImpl, { mode: 'agent', items, question: 'q', tools: ['search_mail', 'answer'], steps: [], stepsLeft: 5 });
  assert.equal(bodies[0].model, 'qwen3:4b');
  // The unreadable first reply was tried again, steadier.
  assert.equal(bodies[1].options.temperature, 0);
  assert.equal(d.tool, 'search_mail');
  assert.equal(d.args.query, 'kayjo');
});

test('Claude and Chrome handle agent steps too', async () => {
  const opts = { mode: 'agent', items, question: 'q', tools: ['read_email', 'answer'], steps: [], stepsLeft: 3 };
  const r = buildRequest({}, { ...settings, provider: 'claude', model: 'claude-haiku-5-5' }, opts);
  assert.deepEqual(r.output_config.format.schema.properties.tool.enum, ['read_email', 'answer']);
  assert.match(r.messages[0].content, /"id":"m2"/);
  const LM = {
    availability: async () => 'available',
    create: async () => ({ prompt: async (_t, o) => (assert.ok(o.responseConstraint), JSON.stringify({ tool: 'answer', answer: 'Ada wants lunch.', item_ids: ['m2'], action: 'none' })), destroy() {} }),
  };
  const d = await classifyChromeAI({}, settings, LM, opts);
  assert.equal(d.answer, 'Ada wants lunch.');
  assert.deepEqual(d.itemIds, ['m2']);
});

// ---------- What the user saw on Dec 22 ----------

test('a made-up id never reaches Gmail, and the AI is told which ids it can use', async () => {
  const gmail = fakeGmail([mail('19a3f0c2d4e5f601')]);
  let asked = 0;
  const get = gmail.getMessage;
  gmail.getMessage = async (...a) => { asked += 1; return get(...a); };
  const kit = makeTools({ gmail, stateItems: items, writeDraft: async () => { throw new Error('should not write'); } });
  await assert.rejects(kit.tools.read_email({ id: 'context' }), /no email with id context.*like m1, m2/);
  await assert.rejects(kit.tools.draft_reply({ id: 'Kayjo', instruction: 'x' }), /no email with id Kayjo/);
  assert.equal(asked, 0);
  // A real Gmail id that Morrow hasn't seen yet is still tried.
  assert.match((await kit.tools.read_email({ id: '19a3f0c2d4e5f601' })).text, /id: 19a3f0c2d4e5f601/);
});

test('an answer that claims a draft nobody saved says so, and failed steps are listed as failed', async () => {
  const kit = makeTools({ gmail: fakeGmail([]), stateItems: items, writeDraft: async () => ({ kept: 'That conversation already has a draft the user wrote.' }) });
  const { decide, calls } = scripted([
    step('draft_reply', { id: 'context', instruction: 'Friday' }),
    step('draft_reply', { id: 'm2', instruction: 'Friday' }),
    answer('I have drafted a reply saying you will get back to them by Friday.'),
  ]);
  const out = await askAgent({ decide, kit, state: { ...freshState(), items }, question: 'draft a reply to Ada' });
  assert.match(calls[1].steps[0].text, /No draft was saved/);
  assert.match(buildPrompt({}, settings, calls[2]).user, /Drafts saved in Gmail so far: 0\./);
  assert.match(out.answer, /couldn't save that draft, so nothing is in Gmail Drafts/);
  assert.deepEqual(out.steps, ['Couldn’t write a draft', 'Couldn’t write a draft']);
  assert.deepEqual(out.drafts, []);
  // With no draft tried, the note says none was saved.
  const plain = await askAgent({ decide: async () => answer("I've drafted a reply for André about the meeting."), kit, state: { ...freshState(), items }, question: 'which emails ask to meet?' });
  assert.match(plain.answer, /No draft was saved in Gmail/);
  assert.equal(claimsDraft('Kayjo wants invoice 42 paid by Friday.'), false);
});

test('the prompt keeps the answer for the user, not written to the sender', () => {
  const p = buildPrompt({}, settings, { mode: 'agent', items, question: 'q', tools: ['draft_reply', 'answer'], steps: [], stepsLeft: 3 });
  assert.match(p.system, /Never write the answer as a reply to the sender/);
  assert.match(p.system, /Never make up an id/);
});

test('Ask uses a main model that is already good with tools, like gpt-oss, instead of a smaller Qwen', () => {
  const pc = [{ name: 'gpt-oss:20b', params: 20 }, { name: 'qwen2.5:3b', params: 3 }];
  assert.equal(ollamaModelFor('agent', pc, withDefaults({ provider: 'ollama', ollamaModel: 'gpt-oss:20b' })), 'gpt-oss:20b');
  assert.equal(ollamaModelFor('agent', pc, withDefaults({ provider: 'ollama', ollamaModel: 'qwen2.5:3b' })), 'qwen2.5:3b');
  const r = buildOllamaRequest({}, { ...settings, ollamaModel: 'gpt-oss:20b' }, { mode: 'agent', items, question: 'q', tools: ['answer'], steps: [] });
  assert.equal(r.think, 'low');
  assert.equal(buildOllamaRequest({ body: 'x' }, { ...settings, ollamaModel: 'gpt-oss:20b' }, {}).think, undefined);
});
