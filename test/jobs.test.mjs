// Morrow picks the model that fits each job, and Ask moves up to a stronger one when it gets stuck.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobOf, autoModelsOn, claudeModelFor, QUICK_CLAUDE } from '../src/lib/jobs.js';
import { ollamaModelFor, pickToolModel, pickStrongerModel, pickLanguageModel, classifyOllama } from '../src/lib/providers/ollama.js';
import { onlineModelFor, classifyOnline } from '../src/lib/providers/online.js';
import { jobModels, jobModelsText } from '../src/lib/jobmodels.js';
import { askAgent, makeTools } from '../src/lib/agent.js';
import { cleanOpts } from '../src/lib/phone.js';
import { freshState } from '../src/lib/run.js';
import { withDefaults } from '../src/lib/settings.js';
import { fakeGmail } from './fake-gmail.mjs';

const ollama = (extra = {}) => withDefaults({ provider: 'ollama', account: 'me@x.com', ollamaModel: 'gemma3:4b', ...extra });
const home = ['gemma3:4b', 'qwen3:4b', 'qwen3:8b', 'qwen3:14b', 'qwen2.5:7b', 'llama3.1:8b', 'qwen2.5vl:7b', 'nomic-embed-text'];

test('every mode has a job, and picking per job is on unless turned off', () => {
  assert.equal(jobOf('sort'), 'everyday');
  assert.equal(jobOf('draft'), 'everyday');
  assert.equal(jobOf('summarize'), 'quick');
  assert.equal(jobOf('promises'), 'quick');
  assert.equal(jobOf('translate'), 'language');
  assert.equal(jobOf('agent'), 'steps');
  assert.equal(jobOf(undefined), 'everyday');
  assert.equal(jobOf('something new'), 'everyday');
  assert.ok(autoModelsOn(withDefaults({})));
  assert.ok(!autoModelsOn({ autoModels: false }));
});

test('Ollama: the main model sorts and drafts, Ask gets the best tool model, translating the best language model', () => {
  const s = ollama();
  assert.equal(ollamaModelFor('sort', home, s), 'gemma3:4b');
  assert.equal(ollamaModelFor('draft', home, s), 'gemma3:4b');
  // Quick reads stay on the main model, so a home computer doesn't swap models for every email.
  assert.equal(ollamaModelFor('summarize', home, s), 'gemma3:4b');
  assert.equal(ollamaModelFor('agent', home, s), 'qwen3:8b');
  assert.equal(ollamaModelFor('translate', home, s), 'qwen3:14b');
  // Stuck: the next bigger model that is good with tools.
  assert.equal(ollamaModelFor('agent', home, s, { strong: true }), 'qwen3:14b');
});

test('Ollama: never a Meta, vision, coding or embedding model for any job', () => {
  const only = ['llama3.1:8b', 'llama3.2:3b', 'qwen2.5vl:7b', 'qwen2.5-coder:7b', 'nomic-embed-text', 'qwen2.5:3b'];
  const s = ollama({ ollamaModel: 'qwen2.5:3b' });
  for (const mode of ['sort', 'agent', 'translate', 'summarize']) {
    const m = ollamaModelFor(mode, only, s, { strong: true });
    assert.ok(!/llama|vl|coder|embed/.test(m), `${mode} picked ${m}`);
  }
  assert.equal(pickToolModel(only), 'qwen2.5:3b');
  assert.equal(pickStrongerModel(only, 'qwen2.5:3b'), '');
});

test('Ollama: without Qwen3, Ask takes Qwen2.5 over a model not trained on tools; a picked Ask model wins', () => {
  assert.equal(ollamaModelFor('agent', ['gemma3:4b', 'qwen2.5:7b'], ollama()), 'qwen2.5:7b');
  assert.equal(ollamaModelFor('agent', ['gemma3:4b'], ollama()), 'gemma3:4b');
  assert.equal(ollamaModelFor('agent', home, ollama({ ollamaAskModel: 'qwen3:4b' }), { strong: true }), 'qwen3:4b');
  assert.equal(pickStrongerModel(['qwen3:4b', 'qwen2.5:7b', 'qwen3:32b'], 'qwen3:4b'), 'qwen2.5:7b');
  assert.equal(pickStrongerModel(['qwen3:4b', 'qwen3:8b'], 'qwen3:8b'), '');
});

test('Ollama: a main model bigger than the usual limit still translates, since the user picked it', () => {
  assert.equal(pickLanguageModel(['qwen2.5:32b', 'qwen3:4b'], 'qwen2.5:32b'), 'qwen2.5:32b');
  assert.equal(pickLanguageModel(['qwen2.5:32b', 'qwen3:4b'], 'gemma3:4b'), 'qwen3:4b');
});

test('Ollama: turned off, one model does everything except a picked Ask model, as before', () => {
  const s = ollama({ autoModels: false });
  assert.equal(ollamaModelFor('translate', home, s), 'gemma3:4b');
  assert.equal(ollamaModelFor('agent', home, s), 'qwen3:8b');
  assert.equal(ollamaModelFor('agent', ['gemma3:4b', 'qwen2.5:7b'], s), 'gemma3:4b');
  assert.equal(ollamaModelFor('agent', home, s, { strong: true }), 'qwen3:8b');
});

function fakeOllama(models, reply) {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/api/tags')) return new Response(JSON.stringify({ models: models.map((name) => ({ name })) }));
    const body = JSON.parse(init.body);
    bodies.push(body);
    return new Response(JSON.stringify({ message: { content: reply(body) }, done: true }));
  };
  return { fetchImpl, bodies };
}
const stepJson = (tool, extra = {}) => JSON.stringify({ thought: '', tool, query: '', id: '', from_day: 0, days: 1, minutes: 30, instruction: '', answer: '', item_ids: [], action: 'none', action_status: '', action_ids: [], ...extra });

test('Ollama: Ask says when a stronger model is there, and uses it when asked to', async () => {
  const { fetchImpl, bodies } = fakeOllama(['gemma3:4b', 'qwen3:4b', 'qwen3:14b'], () => stepJson('answer', { answer: 'Done.' }));
  const s = ollama({ ollamaUrl: 'http://ask-up.test' });
  const opts = { mode: 'agent', items: [], question: 'q', tools: ['search_mail', 'answer'], steps: [], stepsLeft: 5 };
  const d = await classifyOllama({}, s, fetchImpl, opts);
  assert.equal(bodies[0].model, 'qwen3:4b');
  assert.equal(d.model, 'qwen3:4b');
  assert.equal(d.stronger, true);
  const up = await classifyOllama({}, s, fetchImpl, { ...opts, strong: true });
  assert.equal(bodies[1].model, 'qwen3:14b');
  assert.equal(up.stronger, undefined);
});

test('Ollama: translating goes to the language model, sorting stays on the main one', async () => {
  const { fetchImpl, bodies } = fakeOllama(['gemma3:4b', 'qwen2.5:7b'], (b) => (b.messages[0].content.includes('JSON') ? '{"summary":"s","translation":"Hola"}' : 'Hola'));
  const s = ollama({ ollamaUrl: 'http://translate.test' });
  await classifyOllama({ subject: 'Hi', body: 'Hello' }, s, fetchImpl, { mode: 'translate' }).catch(() => {});
  assert.equal(bodies[0].model, 'qwen2.5:7b');
  await classifyOllama({ subject: 'Hi', body: 'Hello' }, s, fetchImpl, { mode: 'sort' }).catch(() => {});
  assert.equal(bodies.at(-1).model, 'gemma3:4b');
});

test('Online: Ask on DeepInfra uses the big Qwen, everything else the model in Settings; a free model stays free', () => {
  const di = withDefaults({ provider: 'online', onlineService: 'deepinfra', onlineKey: 'k' });
  assert.equal(onlineModelFor('agent', di), 'Qwen/Qwen3-235B-A22B-Instruct-2507');
  assert.equal(onlineModelFor('sort', di), 'Qwen/Qwen3-32B');
  assert.equal(onlineModelFor('summarize', di), 'Qwen/Qwen3-32B');
  assert.equal(onlineModelFor('agent', { ...di, autoModels: false }), 'Qwen/Qwen3-32B');
  const free = withDefaults({ provider: 'online', onlineService: 'openrouter', onlineModel: 'qwen/qwen3-32b:free', onlineKey: 'k' });
  assert.equal(onlineModelFor('agent', free), 'qwen/qwen3-32b:free');
  const or = withDefaults({ provider: 'online', onlineService: 'openrouter', onlineKey: 'k' });
  assert.equal(onlineModelFor('agent', or), 'qwen/qwen3-32b');
});

test('Online: the request and the cost use the model for the job', async () => {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: stepJson('answer', { answer: 'Done.' }) } }], usage: { prompt_tokens: 1e6, completion_tokens: 0 } }));
  };
  const s = withDefaults({ provider: 'online', onlineService: 'deepinfra', onlineKey: 'k' });
  const d = await classifyOnline({}, s, fetchImpl, { mode: 'agent', items: [], question: 'q', tools: ['answer'], steps: [], stepsLeft: 0 });
  assert.equal(bodies[0].model, 'Qwen/Qwen3-235B-A22B-Instruct-2507');
  assert.equal(d.model, 'Qwen/Qwen3-235B-A22B-Instruct-2507');
  assert.equal(Math.round(d.cost * 100), 9);
});

test('Claude: short reads go to Haiku, everything else to the model in Settings', () => {
  const s = withDefaults({ provider: 'claude', model: 'claude-opus-5-5' });
  assert.equal(claudeModelFor('summarize', s), QUICK_CLAUDE);
  assert.equal(claudeModelFor('rules', s), QUICK_CLAUDE);
  assert.equal(claudeModelFor('sort', s), 'claude-opus-5-5');
  assert.equal(claudeModelFor('agent', s), 'claude-opus-5-5');
  assert.equal(claudeModelFor('summarize', { ...s, autoModels: false }), 'claude-opus-5-5');
});

test('Ask moves up to the stronger model when it gets stuck, and keeps it for the rest of the question', async () => {
  const kit = makeTools({ gmail: fakeGmail([]), stateItems: [] });
  const calls = [];
  const decide = async (_e, opts) => {
    calls.push(opts);
    if (!opts.strong) return { skipped: 'unreadable', model: 'qwen3:4b', stronger: true };
    return calls.length === 2
      ? { tool: 'search_mail', args: { query: 'kayjo' }, model: 'qwen3:8b' }
      : { tool: 'answer', answer: 'Nothing from Kayjo.', itemIds: [], action: null, model: 'qwen3:8b' };
  };
  const out = await askAgent({ decide, kit, state: freshState(), question: 'Did Kayjo write?' });
  assert.equal(out.answer, 'Nothing from Kayjo.');
  assert.equal(calls.length, 3);
  assert.ok(!calls[0].strong && calls[1].strong && calls[2].strong);
  assert.deepEqual(out.models, ['qwen3:4b', 'qwen3:8b']);
  assert.equal(out.steppedUp, true);
});

test('Ask moves up when it repeats a step, and not at all when there is no stronger model', async () => {
  const kit = makeTools({ gmail: fakeGmail([]), stateItems: [] });
  const calls = [];
  const decide = async (_e, opts) => {
    calls.push(opts);
    if (calls.length <= 2) return { tool: 'search_mail', args: { query: 'x' }, stronger: true };
    return { tool: 'answer', answer: 'ok', itemIds: [], action: null };
  };
  await askAgent({ decide, kit, state: freshState(), question: 'find x' });
  assert.ok(!calls[1].strong && calls[2].strong);

  const plain = [];
  const stuck = async (_e, opts) => {
    plain.push(opts);
    return plain.length === 1 ? { tool: 'search_mail', args: { query: 'x' } } : plain.length === 2 ? { skipped: 'unreadable' } : { tool: 'answer', answer: 'ok', itemIds: [], action: null };
  };
  const out = await askAgent({ decide: stuck, kit, state: freshState(), question: 'find x' });
  assert.ok(plain.every((o) => !o.strong));
  assert.equal(out.steppedUp, false);
});

test('the phone can ask the computer for the stronger model', () => {
  assert.equal(cleanOpts({ mode: 'agent', strong: true }).strong, true);
  assert.equal(cleanOpts({ mode: 'agent' }).strong, undefined);
});

test('Settings says which model does which job', () => {
  const rows = jobModels(ollama(), home);
  assert.deepEqual(rows.map((r) => r.model), ['gemma3:4b', 'qwen3:14b', 'qwen3:8b']);
  assert.equal(rows[2].stronger, 'qwen3:14b');
  assert.match(jobModelsText(ollama(), home), /Sorting and drafts, Summaries and quick checks: gemma3:4b\. Translating: qwen3:14b\. Ask, in steps: qwen3:8b, or qwen3:14b when it gets stuck\./);
  assert.equal(jobModelsText(ollama({ ollamaModel: 'qwen3:8b' }), ['qwen3:8b']), 'qwen3:8b does every job.');
  assert.match(jobModelsText(withDefaults({ provider: 'online', onlineKey: 'k' })), /Ask, in steps: Qwen3 235B/);
  assert.match(jobModelsText(withDefaults({ provider: 'claude', model: 'claude-sonnet-5-5' })), /Summaries and quick checks: Claude Haiku 5\.5/);
  assert.match(jobModelsText(withDefaults({ provider: 'chrome' })), /one model/);
});
