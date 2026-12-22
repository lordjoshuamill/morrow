import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOnlineRequest, classifyOnline, stripThinking, onlineModelOf, costOfOnline, ONLINE_SERVICES, checkOnline } from '../src/lib/providers/online.js';
import { withDefaults, aiReady } from '../src/lib/settings.js';

const email = { id: 'm1', from: 'Ana <ana@example.com>', subject: 'Lunch?', body: 'Are you free Thursday?', date: Date.now() };
const base = (x = {}) => withDefaults({ provider: 'online', onlineKey: 'k', ...x });

const reply = (obj, status = 200, usage = { prompt_tokens: 1000, completion_tokens: 200 }) => ({
  ok: status < 300,
  status,
  json: async () => ({ choices: [{ message: { content: typeof obj === 'string' ? obj : JSON.stringify(obj) } }], usage }),
  text: async () => 'err',
});

test('online Qwen defaults to DeepInfra and Qwen3 32B', () => {
  const s = base();
  assert.equal(s.onlineService, 'deepinfra');
  assert.equal(onlineModelOf(s), 'Qwen/Qwen3-32B');
  assert.equal(aiReady(s), true);
  assert.equal(aiReady(base({ onlineKey: '' })), false);
});

test('the request asks for JSON and turns Qwen3 thinking off', () => {
  const req = buildOnlineRequest(email, base());
  assert.equal(req.model, 'Qwen/Qwen3-32B');
  assert.equal(req.response_format.type, 'json_schema');
  assert.match(req.messages[1].content, /\/no_think$/);
  const plain = buildOnlineRequest(email, base({ onlineModel: 'Qwen/Qwen3-235B-A22B-Instruct-2507' }), { plain: true });
  assert.equal(plain.response_format, undefined);
  assert.doesNotMatch(plain.messages[1].content, /no_think/);
});

test('thinking in tags is dropped before reading the answer', () => {
  assert.equal(stripThinking('<think>hmm</think>\n{"a":1}'), '{"a":1}');
  assert.equal(stripThinking('{"a":1}'), '{"a":1}');
});

test('a sort goes to the service with the key and counts the cost', async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, init };
    return reply({ status: 'needs_reply', summary: 'Ana asks about Thursday lunch', draft: 'Thursday works for me.', smart: [] });
  };
  const d = await classifyOnline(email, base(), fetchImpl);
  assert.equal(seen.url, ONLINE_SERVICES.deepinfra.url);
  assert.equal(seen.init.headers.Authorization, 'Bearer k');
  assert.equal(d.status, 'needs_reply');
  assert.ok(d.cost > 0 && d.cost < 0.001);
});

test('a model that refuses the strict JSON shape gets plain JSON mode', async () => {
  const formats = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    formats.push(body.response_format?.type);
    if (body.response_format?.type === 'json_schema') return reply({}, 400);
    return reply({ status: 'fyi', summary: 'x', smart: [] });
  };
  const d = await classifyOnline(email, base(), fetchImpl);
  assert.deepEqual(formats, ['json_schema', 'json_object']);
  assert.equal(d.status, 'fyi');
});

test('clear errors for a bad key, no credit and no key', async () => {
  await assert.rejects(classifyOnline(email, base(), async () => reply({}, 401)), /didn't accept the key/);
  await assert.rejects(classifyOnline(email, base(), async () => reply({}, 402)), /out of credit/);
  await assert.rejects(classifyOnline(email, base({ onlineKey: '' }), async () => reply({})), /Add your DeepInfra key/);
});

test('Meta models are refused', async () => {
  await assert.rejects(classifyOnline(email, base({ onlineModel: 'meta-llama/Llama-3.3-70B' }), async () => reply({})), /Meta models/);
});

test('OpenRouter uses its own address and free model names cost nothing', async () => {
  let url;
  const s = base({ onlineService: 'openrouter', onlineModel: 'qwen/qwen3-32b:free' });
  const d = await classifyOnline(email, s, async (u) => { url = u; return reply({ status: 'fyi', summary: 'x', smart: [] }); });
  assert.equal(url, ONLINE_SERVICES.openrouter.url);
  assert.equal(d.cost, 0);
  assert.equal(costOfOnline(s, { prompt_tokens: 1e6 }), 0);
});

test('the key check says what is wrong', async () => {
  assert.equal((await checkOnline(base(), async () => ({ ok: true, status: 200 }))).ok, true);
  assert.match((await checkOnline(base(), async () => ({ ok: false, status: 402 }))).text, /no credit/);
  assert.match((await checkOnline(base(), async () => { throw new Error('x'); })).text, /internet/);
});
