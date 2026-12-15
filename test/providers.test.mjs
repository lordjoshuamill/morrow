import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyOllama, buildOllamaRequest, listOllamaModels, listOllamaModelInfo, isMetaModel, pickModel, paramsB, isSmallModel } from '../src/lib/providers/ollama.js';
import { classifyChromeAI, chromeAIStatus, CHROME_MAX_BODY } from '../src/lib/providers/chromeai.js';
import { withDefaults, aiReady } from '../src/lib/settings.js';

const email = { from: 'Ada <ada@x.com>', to: 'me', date: 'd', subject: 'Meet?', body: 'x'.repeat(5000) };
const answer = { status: 'needs_reply', smart_label: '📅 Calendar', priority: 'normal', summary: 'Ada asks to meet.', draft: 'Hi Ada, yes.' };

test('Ollama is the free default and needs no key', () => {
  const s = withDefaults({});
  assert.equal(s.provider, 'ollama');
  assert.equal(aiReady(s), true);
  assert.equal(aiReady({ ...s, provider: 'chrome' }), true);
  assert.equal(aiReady({ ...s, provider: 'claude' }), false);
});

test('picks the largest suitable model, Qwen then Gemma on ties, never Meta or embedding models', () => {
  assert.equal(pickModel(['llama3:8b', 'gemma3:4b', 'qwen3:4b']), 'qwen3:4b');
  assert.equal(pickModel(['llama3:8b', 'gemma3:4b']), 'gemma3:4b');
  assert.equal(pickModel(['llama3:8b']), '');
  assert.equal(pickModel(['qwen2.5:0.5b', 'gemma3:4b']), 'gemma3:4b');
  assert.equal(pickModel(['nomic-embed-text:latest', 'qwen3-embedding:8b', 'qwen2.5:1.5b']), 'qwen2.5:1.5b');
  const tags = [
    { name: 'qwen2.5:latest', details: { parameter_size: '0.5B' } },
    { name: 'gemma3:latest', details: { parameter_size: '4.3B' } },
    { name: 'mistral:latest', size: 4.1e9 },
    { name: 'llama3.1:70b', details: { parameter_size: '70.6B' } },
  ];
  assert.equal(pickModel(tags), 'mistral:latest');
  assert.equal(pickModel(tags.slice(0, 2)), 'gemma3:latest');
  // Past the size that runs comfortably in the background, prefer one that fits.
  assert.equal(pickModel([{ name: 'qwen3:32b' }, { name: 'qwen3:8b' }]), 'qwen3:8b');
  assert.equal(pickModel([{ name: 'qwen3:32b' }, { name: 'gemma3:27b' }]), 'gemma3:27b');
});

test('reads model sizes and flags very small models', () => {
  assert.equal(paramsB({ name: 'x', details: { parameter_size: '500M' } }), 0.5);
  assert.equal(paramsB('qwen3:4b'), 4);
  assert.ok(isSmallModel('qwen2.5:0.5b'));
  assert.ok(!isSmallModel('qwen3:4b'));
  assert.ok(!isSmallModel('mystery:latest'));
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
  assert.equal(d.status, 'needs_reply');
  assert.equal(d.smartLabel, '📅 Calendar');
  assert.equal(calls.length, 2);
  await assert.rejects(classifyOllama(email, withDefaults({}), async () => new Response(JSON.stringify({ models: [] }))), /ollama pull/);
});

test('Ollama request uses the JSON schema and streams', async () => {
  const s = withDefaults({ provider: 'ollama', ollamaModel: 'gemma3:4b' });
  const req = buildOllamaRequest(email, s);
  assert.equal(req.stream, true);
  assert.deepEqual(req.format.properties.smart_label.enum, [...s.smartLabels.map((l) => l.name), 'none']);
  assert.deepEqual(buildOllamaRequest(email, s, { mode: 'followup' }).format.required, ['summary', 'draft']);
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
  await assert.rejects(listOllamaModels(undefined, async () => new Response('', { status: 403 })), (e) => e.code === 'blocked' && /OLLAMA_ORIGINS/.test(e.message));
  await assert.rejects(listOllamaModels(undefined, async () => { throw new TypeError('x'); }), (e) => e.code === 'not_running');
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
  assert.equal(d.status, 'needs_reply');
  assert.ok(LM.seen.text.length < CHROME_MAX_BODY + 300);
  assert.equal(LM.seen.schema.type, 'object');
  assert.ok(LM.seen.destroyed);
  const LM2 = fakeLM('available', JSON.stringify({ summary: 's', draft: 'Shorter.' }));
  const r = await classifyChromeAI(email, withDefaults({}), LM2, { mode: 'redraft', instruction: 'Shorter please', previousDraft: 'Long' });
  assert.equal(r.draft, 'Shorter.');
  assert.match(LM2.seen.system, /Shorter please/);
  assert.deepEqual(LM2.seen.schema.required, ['summary', 'draft']);
});

test("Chrome's built-in AI reports when it can't run", async () => {
  assert.equal(await chromeAIStatus(undefined), 'unsupported');
  await assert.rejects(classifyChromeAI(email, withDefaults({}), fakeLM('unavailable')), (e) => e.status === 503);
  await assert.rejects(classifyChromeAI(email, withDefaults({}), fakeLM('downloading')), /still downloading/);
  const bad = await classifyChromeAI(email, withDefaults({}), fakeLM('available', 'not json'));
  assert.equal(bad.skipped, 'unreadable');
});

test('Meta models are never offered or used', async () => {
  const tags = async () => new Response(JSON.stringify({ models: [{ name: 'llama3.2:3b' }, { name: 'gemma3:4b' }, { name: 'library/llava:7b' }, { name: 'qwen3:4b' }, { name: 'nomic-embed-text:latest' }] }));
  assert.deepEqual(await listOllamaModels(undefined, tags), ['gemma3:4b', 'qwen3:4b']);
  assert.deepEqual((await listOllamaModelInfo(undefined, tags)).map((m) => m.params), [4, 4]);
  assert.ok(isMetaModel('codellama:7b'));
  await assert.rejects(classifyOllama(email, withDefaults({ provider: 'ollama', ollamaModel: 'llama3.1:8b' }), tags), /Meta/);
});

test('Ollama streamed reply is joined from its lines', async () => {
  const { readOllamaText } = await import('../src/lib/providers/ollama.js');
  const body = ['{"message":{"content":"{\\"sta"}}', '{"message":{"content":"tus\\":1}"}}', '{"done":true}', ''].join('\n');
  assert.equal(await readOllamaText(new Response(body)), '{"status":1}');
  assert.equal(await readOllamaText(new Response(JSON.stringify({ message: { content: 'x' } }))), 'x');
  await assert.rejects(readOllamaText(new Response('{"error":"model not found"}\n')), /model not found/);
});

test('a model download streams progress and needs Ollama to say success', async () => {
  const { pullOllamaModel, SUGGESTED_MODELS } = await import('../src/lib/providers/ollama.js');
  assert.ok(SUGGESTED_MODELS.every((m) => !isMetaModel(m.name)));
  let sent;
  const lines = ['{"status":"pulling manifest"}', '{"status":"pulling abc","total":200,"completed":50}', '{"status":"pulling abc","total":200,"completed":200}', '{"status":"success"}', ''].join('\n');
  const seen = [];
  const name = await pullOllamaModel('http://localhost:11434', 'gemma3:4b', (p) => seen.push(p.percent), async (u, init) => { sent = { u, body: JSON.parse(init.body) }; return new Response(lines); });
  assert.equal(name, 'gemma3:4b');
  assert.deepEqual(sent, { u: 'http://localhost:11434/api/pull', body: { model: 'gemma3:4b', stream: true } });
  assert.deepEqual(seen, [null, 25, 100, null]);
  await assert.rejects(pullOllamaModel(undefined, 'gemma3:4b', () => {}, async () => new Response('{"status":"pulling"}\n')), /stopped before it finished/);
  await assert.rejects(pullOllamaModel(undefined, 'nope:1b', () => {}, async () => new Response('{"error":"pull model manifest: file does not exist"}\n')), /does not exist/);
  await assert.rejects(pullOllamaModel(undefined, 'llama3.1:8b', () => {}, async () => assert.fail('no request for Meta models')), /Meta/);
  await assert.rejects(pullOllamaModel(undefined, 'bad name; rm -rf', () => {}, async () => assert.fail('no request for bad names')), /doesn’t look right/);
});

test('a question to Ollama keeps a half-written answer, and retries in plain text when there is none', async () => {
  const s = withDefaults({ provider: 'ollama', ollamaModel: 'gemma3:4b' });
  const items = [{ id: 'm1', from: 'Ada', subject: 'Invoice', summary: 'Pay by Friday', status: 'todo', date: Date.now() }];
  const opts = { mode: 'ask', items, question: "today's summary" };
  const req = buildOllamaRequest({}, s, opts);
  assert.equal(req.options.repeat_penalty, undefined);
  assert.ok(req.options.num_predict >= 900);
  // Cut off half way through the JSON: the answer so far is kept.
  let d = await classifyOllama({}, s, async () => new Response(JSON.stringify({ message: { content: '{"answer": "One invoice from Ada is due Friday.", "item_ids": ["m1", "m' } })), opts);
  assert.equal(d.answer, 'One invoice from Ada is due Friday.');
  // Nothing usable in JSON mode: Morrow asks again without the JSON format and takes the plain answer.
  const bodies = [];
  d = await classifyOllama({}, s, async (u, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    return new Response(JSON.stringify({ message: { content: body.format ? '{"answer": "", "item_ids": []}' : 'Ada wants the invoice paid by Friday.' } }));
  }, opts);
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0].format && !bodies[1].format);
  assert.equal(d.answer, 'Ada wants the invoice paid by Friday.');
});

test('a model download can be paused, and says so', async () => {
  const { pullOllamaModel } = await import('../src/lib/providers/ollama.js');
  const ctl = new AbortController();
  const seen = [];
  // A stream that sends one progress line, then waits until the download is paused.
  const fetchImpl = async (_u, init) => new Response(new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('{"status":"pulling","completed":40,"total":100}\n'));
      init.signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
    },
  }));
  const run = pullOllamaModel('http://localhost:11434', 'gemma3:4b', (p) => { seen.push(p.percent); ctl.abort(); }, fetchImpl, ctl.signal);
  await assert.rejects(run, (e) => e.code === 'paused' && /paused/i.test(e.message));
  assert.deepEqual(seen, [40]);
  // Paused before it even started.
  const early = new AbortController();
  early.abort();
  await assert.rejects(pullOllamaModel(undefined, 'gemma3:4b', () => {}, async (_u, init) => { if (init.signal.aborted) throw new DOMException('aborted', 'AbortError'); }, early.signal), (e) => e.code === 'paused');
});

test('a sort answer wrapped in a code block or after some thinking is still read, and an unreadable one is tried once more', async () => {
  const { parseDecision, extractJson, salvageAnswer } = await import('../src/lib/prompt.js');
  const s = withDefaults({ provider: 'ollama', ollamaModel: 'gemma4:e2b' });
  const good = '{"status": "todo", "summary": "Pay the invoice by Friday"}';
  for (const text of [`\`\`\`json\n${good}\n\`\`\``, `<think>It is a bill.</think>\n${good}`, `Here is the result:\n${good}\nHope that helps.`]) {
    const d = parseDecision(text, s, 'sort');
    assert.equal(d.skipped, undefined, text);
    assert.equal(d.status, 'todo');
  }
  assert.deepEqual(extractJson('noise {"a": "x } y", "b": {"c": 1}} more'), { a: 'x } y', b: { c: 1 } });
  assert.equal(salvageAnswer('{"response": "Ada wants the invoice paid."}'), 'Ada wants the invoice paid.');

  const bodies = [];
  const d = await classifyOllama({ from: 'a@b.c', subject: 'Invoice', body: 'Pay by Friday' }, s, async (u, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    return new Response(JSON.stringify({ message: { content: bodies.length === 1 ? 'I think this' : good } }));
  });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].options.temperature, 0);
  assert.equal(bodies[1].options.repeat_penalty, undefined);
  assert.equal(d.status, 'todo');
  assert.equal(d.skipped, undefined);
});
