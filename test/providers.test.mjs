import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyOllama, buildOllamaRequest, listOllamaModels, isMetaModel, pickModel } from '../src/lib/providers/ollama.js';
import { classifyChromeAI, chromeAIStatus, CHROME_MAX_BODY } from '../src/lib/providers/chromeai.js';
import { withDefaults, aiReady } from '../src/lib/settings.js';

const email = { from: 'Ada <ada@x.com>', to: 'me', date: 'd', subject: 'Meet?', body: 'x'.repeat(5000) };
const answer = { label: 'Important', needs_reply: true, priority: 'normal', summary: 'Ada asks to meet.', draft: 'Hi Ada, yes.' };

test('Ollama is the free default and needs no key', () => {
  const s = withDefaults({});
  assert.equal(s.provider, 'ollama');
  assert.equal(aiReady(s), true);
  assert.equal(aiReady({ ...s, provider: 'chrome' }), true);
  assert.equal(aiReady({ ...s, provider: 'claude' }), false);
});

test('picks Qwen, then Gemma, never Meta', () => {
  assert.equal(pickModel(['llama3:8b', 'gemma3:4b', 'qwen3:4b']), 'qwen3:4b');
  assert.equal(pickModel(['llama3:8b', 'gemma3:4b']), 'gemma3:4b');
  assert.equal(pickModel(['llama3:8b']), '');
});

test('with no model chosen, Ollama uses an installed one', async () => {
  const calls = [];
  const fake = async (u, init) => {
    calls.push(u);
    if (u.endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'llama3:8b' }, { name: 'qwen3:4b' }] }));
    assert.equal(JSON.parse(init.body).model, 'qwen3:4b');
    return new Response(JSON.stringify({ message: { content: JSON.stringify(answer) } }));
  };
  const d = await classifyOllama(email, withDefaults({}), fake);
  assert.equal(d.label, 'Important');
  assert.equal(calls.length, 2);
  await assert.rejects(classifyOllama(email, withDefaults({}), async () => new Response(JSON.stringify({ models: [] }))), /ollama pull/);
});

test('Ollama request uses the JSON schema and no streaming', async () => {
  const s = withDefaults({ provider: 'ollama', ollamaModel: 'gemma3:4b' });
  const req = buildOllamaRequest(email, s);
  assert.equal(req.stream, false);
  assert.deepEqual(req.format.properties.label.enum, s.labels.map((l) => l.name));
  let url;
  const fake = async (u, init) => {
    url = u;
    assert.equal(JSON.parse(init.body).model, 'gemma3:4b');
    return new Response(JSON.stringify({ message: { content: JSON.stringify(answer) } }));
  };
  const d = await classifyOllama(email, s, fake);
  assert.equal(url, 'http://localhost:11434/api/chat');
  assert.equal(d.needsReply, true);
  assert.equal(d.draft, 'Hi Ada, yes.');
});

test('Ollama not running stops the pass with a clear message', async () => {
  const s = withDefaults({ provider: 'ollama', ollamaModel: 'm' });
  await assert.rejects(classifyOllama(email, s, async () => { throw new TypeError('fetch failed'); }), (e) => e.status === 503 && /not running/.test(e.message));
  await assert.rejects(listOllamaModels(undefined, async () => new Response('', { status: 403 })), /OLLAMA_ORIGINS/);
});

function fakeLM(status, reply) {
  const seen = {};
  return {
    seen,
    availability: async () => status,
    create: async (opts) => {
      seen.system = opts.initialPrompts[0].content;
      return { prompt: async (text, o) => { seen.text = text; seen.schema = o.responseConstraint; return reply; }, destroy() { seen.destroyed = true; } };
    },
  };
}

test("Chrome's built-in AI gets a short email and a schema", async () => {
  const LM = fakeLM('available', JSON.stringify(answer));
  const d = await classifyChromeAI(email, withDefaults({}), LM);
  assert.equal(d.label, 'Important');
  assert.ok(LM.seen.text.length < CHROME_MAX_BODY + 300);
  assert.equal(LM.seen.schema.type, 'object');
  assert.ok(LM.seen.destroyed);
});

test("Chrome's built-in AI reports when it can't run", async () => {
  assert.equal(await chromeAIStatus(undefined), 'unsupported');
  await assert.rejects(classifyChromeAI(email, withDefaults({}), fakeLM('unavailable')), (e) => e.status === 503);
  await assert.rejects(classifyChromeAI(email, withDefaults({}), fakeLM('downloading')), /still downloading/);
  const bad = await classifyChromeAI(email, withDefaults({}), fakeLM('available', 'not json'));
  assert.equal(bad.skipped, 'unreadable');
});

test('Meta models are never offered or used', async () => {
  const tags = async () => new Response(JSON.stringify({ models: [{ name: 'llama3.2:3b' }, { name: 'gemma3:4b' }, { name: 'library/llava:7b' }, { name: 'qwen3:4b' }] }));
  assert.deepEqual(await listOllamaModels(undefined, tags), ['gemma3:4b', 'qwen3:4b']);
  assert.ok(isMetaModel('codellama:7b'));
  await assert.rejects(classifyOllama(email, withDefaults({ provider: 'ollama', ollamaModel: 'llama3.1:8b' }), tags), /Meta/);
});
