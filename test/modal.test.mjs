// Modal: a model of your own on a GPU there, and Modal's shared models. A stand-in answers as Modal does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOnline, checkOnline, onlineName, onlinePrice, onlineModelFor } from '../src/lib/providers/online.js';
import { modalKey, modalAddress, modalProblem, addGpuTime, gpuMinutes, knownModel, paysByGpu, SLEEPS_AFTER, MODAL_GATEWAY } from '../src/lib/providers/modal.js';
import { withDefaults, aiReady, checkMinutes, ownGpu, CHECK_OPTIONS } from '../src/lib/settings.js';
import { jobModelsText } from '../src/lib/jobmodels.js';
import { runCycle, freshState } from '../src/lib/run.js';
import { importStep, startImport } from '../src/lib/importer.js';
import { fakeGmail, mail, labelName, NOW } from './fake-gmail.mjs';

const KEY = 'wk-abc.ws-def';
const HOME = 'https://me--morrow-model.eu-west.modal.direct';
const QWEN = 'Qwen/Qwen3.6-35B-A3B-FP8';
const email = { id: 'm1', from: 'Ana <ana@example.com>', subject: 'Lunch?', body: 'Are you free Thursday?', date: Date.now() };
const own = (x = {}) => withDefaults({ provider: 'online', onlineService: 'modal', onlineKey: KEY, onlineAddress: HOME, onlineServed: [{ id: QWEN, model: '', name: 'Qwen3.6-35B-A3B-FP8' }], ...x });

// A Modal server that sleeps for the first `asleep` calls, like one with no container running.
function modal({ asleep = 0, models = [{ id: QWEN, root: QWEN }], answer = { status: 'fyi', summary: 'x', smart: [] }, key = KEY } = {}) {
  const calls = [];
  const send = (status, body, headers = {}) => ({ ok: status < 300, status, headers: { get: (h) => headers[h] ?? null }, json: async () => body, text: async () => JSON.stringify(body) });
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body, headers: init.headers });
    if (init.headers?.Authorization !== `Bearer ${key}`) return send(401, { error: 'unauthorized' });
    if (asleep > 0) { asleep -= 1; return send(503, { error: 'no upstreams available' }); }
    if (url.endsWith('/v1/models')) return send(200, { data: models });
    const out = typeof answer === 'function' ? answer(body) : answer;
    return send(200, { choices: [{ message: { content: typeof out === 'string' ? out : JSON.stringify(out) } }], usage: { prompt_tokens: 900, completion_tokens: 100 } });
  };
  return { fetchImpl, calls };
}

test('the key is taken in two parts or as one, and the address only when it is Modal’s', () => {
  assert.equal(modalKey('wk-abc ws-def'), KEY);
  assert.equal(modalKey('Modal-Key: wk-abc\nModal-Secret: ws-def'), KEY);
  assert.equal(modalKey(KEY), KEY);
  assert.equal(modalKey('wk-abc'), '');
  assert.equal(modalAddress(`${HOME}/v1`), HOME);
  assert.equal(modalAddress('me--morrow-model.eu-west.modal.direct'), HOME);
  assert.equal(modalAddress(''), '');
  for (const bad of ['http://a.eu-west.modal.direct', 'https://evil.com/x.eu-west.modal.direct', 'https://a.eu-west.modal.direct.evil.com', 'https://a@evil.com', 'http://localhost:8000']) assert.equal(modalAddress(bad), null, bad);
  // A saved address that isn't Modal's is dropped, so the key can't go there.
  assert.equal(own({ onlineAddress: 'https://evil.com' }).onlineAddress, '');
});

test('your own model does every job, costs nothing per email, and gets four batches a day', () => {
  const s = own();
  assert.equal(aiReady(s), true);
  assert.equal(aiReady(own({ onlineServed: [] })), false);
  assert.equal(ownGpu(s), true);
  assert.equal(checkMinutes(s), 360);
  assert.ok(CHECK_OPTIONS.includes(360));
  assert.equal(checkMinutes({ ...s, everyMinutes: 120 }), 120);
  assert.equal(onlineName(s), 'Qwen3.6 35B on Modal');
  assert.equal(onlinePrice(s), 'Paid by GPU time');
  for (const mode of ['sort', 'draft', 'agent', 'translate', 'summarize']) assert.equal(onlineModelFor(mode, s), QWEN);
  assert.equal(jobModelsText(s), 'Qwen3.6 35B does every job.');
  // Another provider is never treated as a rented GPU.
  assert.equal(ownGpu({ ...s, provider: 'ollama' }), false);
  assert.equal(checkMinutes({ ...s, provider: 'ollama' }), 5);
  assert.equal(paysByGpu(own({ onlineAddress: MODAL_GATEWAY })), false);
});

test('an email goes to your own address with the key, without thinking out loud', async () => {
  const m = modal();
  const d = await classifyOnline(email, own(), m.fetchImpl);
  assert.equal(d.status, 'fyi');
  assert.equal(d.cost, 0);
  assert.equal(m.calls.length, 1);
  assert.equal(m.calls[0].url, `${HOME}/v1/chat/completions`);
  assert.equal(m.calls[0].body.model, QWEN);
  assert.equal(m.calls[0].body.reasoning_effort, 'none');
  assert.ok(!/no_think/.test(m.calls[0].body.messages[1].content));
});

test('a sleeping model is waited for, and only by someone who listens', async () => {
  const m = modal({ asleep: 3 });
  const heard = [];
  const d = await classifyOnline(email, own(), m.fetchImpl, { onWake: (ms) => { heard.push(ms); }, wakeEvery: 1 });
  assert.equal(d.status, 'fyi');
  assert.equal(heard.length, 3);
  await assert.rejects(classifyOnline(email, own(), modal({ asleep: 1 }).fetchImpl), (e) => e.code === 'starting' && e.status === 503);
  // It gives up in the end, and stops at once when told to.
  await assert.rejects(classifyOnline(email, own(), modal({ asleep: 1e6 }).fetchImpl, { onWake: () => {}, wakeEvery: 5, wakeLimit: 30 }), { code: 'starting' });
  const stop = modal({ asleep: 9 });
  await assert.rejects(classifyOnline(email, own(), stop.fetchImpl, { onWake: () => false, wakeEvery: 1 }), { code: 'starting' });
  assert.equal(stop.calls.length, 1);
});

test('Connect finds the model, says when it sleeps, and explains a wrong key', async () => {
  const blank = own({ onlineServed: [] });
  assert.equal((await checkOnline(blank, modal({ asleep: 1 }).fetchImpl, { test: true })).code, 'starting');
  const ok = await checkOnline(blank, modal({ answer: 'OK' }).fetchImpl, { test: true });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.served.map((x) => x.id), [QWEN]);
  assert.match(ok.text, /Qwen3\.6 35B/);
  assert.match((await checkOnline(blank, modal({ key: 'other' }).fetchImpl, { test: true })).text, /didn't accept the key/);
  assert.match((await checkOnline(own({ onlineKey: 'wk-abc' }), modal().fetchImpl)).text, /both parts/);
  // Opening Settings never wakes it.
  const quiet = modal();
  assert.equal((await checkOnline(own(), quiet.fetchImpl)).ok, true);
  assert.equal(quiet.calls.length, 0);
});

test('Meta’s models on Modal are left out', async () => {
  const m = modal({ models: [{ id: 'muse-spark.us-west.modal.direct', root: 'meta/muse-spark' }, { id: 'meta-llama/Llama-3.3-70B' }], answer: 'OK' });
  assert.equal((await checkOnline(own({ onlineServed: [] }), m.fetchImpl, { test: true })).code, 'no_models');
});

test('problems at Modal read as plain words', () => {
  const s = own();
  assert.equal(modalProblem(503, '', s).code, 'starting');
  assert.equal(modalProblem(503, '', own({ onlineAddress: '' })).code, 'busy');
  assert.equal(modalProblem(402, '', s).status, 402);
  assert.equal(modalProblem(403, 'workspace budget reached', s).code, 'no_credit');
  assert.equal(modalProblem(429, '{"error":"uncached_input_token_limit"}', s).code, 'rate');
  assert.equal(modalProblem(400, 'reasoning_effort', s), null);
});

test('Modal’s shared models still work: the cheap one sorts and the stronger one writes', async () => {
  const served = [{ id: 'a-qwen4-35b-a3b.us-west.modal.direct', model: 'qwen4-35b-a3b', name: '' }, { id: 'a-deepseek-v4-1-flash-1214.us-west.modal.direct', model: 'deepseek-v4-1-flash-1214', name: '' }];
  const s = own({ onlineAddress: '', onlineServed: served });
  assert.equal(checkMinutes(s), 5);
  const m = modal({ answer: (b) => ({ status: 'needs_reply', needs_reply: true, summary: 'Lunch', draft: b.model.includes('deepseek') ? 'Thursday suits me.' : 'ok' }) });
  const d = await classifyOnline(email, s, m.fetchImpl);
  assert.deepEqual(m.calls.map((c) => c.body.model), served.map((x) => x.id));
  assert.ok(m.calls.every((c) => c.url === `${MODAL_GATEWAY}/v1/chat/completions`));
  assert.equal(d.draft, 'Thursday suits me.');
  assert.ok(d.cost > 0);
  assert.equal(knownModel('Qwen/Qwen4-35B-A3B'), 'qwen4-35b-a3b');
});

test('the GPU time counts each stretch once, by month', () => {
  const at = Date.UTC(2026, 11, 26, 8);
  let g = addGpuTime(null, at, at + 60e3);
  assert.equal(g.ms, 60e3 + SLEEPS_AFTER);
  // A second call before it falls asleep only adds the extra time.
  g = addGpuTime(g, at + 90e3, at + 120e3);
  assert.equal(g.ms, 120e3 + SLEEPS_AFTER);
  g = addGpuTime(g, at + 60 * 60e3, at + 61 * 60e3);
  assert.equal(gpuMinutes(g, at), 5);
  assert.equal(gpuMinutes(g, Date.UTC(2027, 0, 1)), 0);
  assert.equal(addGpuTime(g, Date.UTC(2027, 0, 2), Date.UTC(2027, 0, 2) + 60e3).ms, 60e3 + SLEEPS_AFTER);
});

// ---------- Several emails at once ----------

const plain = { status: 'fyi', smartLabel: '', needsReply: false, priority: 'normal', summary: '', draft: '' };
const reply = { ...plain, status: 'needs_reply', needsReply: true, draft: 'Hi, Thursday works.' };
const later = (v) => new Promise((r) => setTimeout(() => r(v), 5));

test('a batch reads several emails at once and changes Gmail one email at a time', async () => {
  const gmail = fakeGmail(Array.from({ length: 10 }, (_, i) => mail(String(i), { from: `P${i} <p${i}@x.com>`, date: NOW - i * 1000 })));
  let changing = 0;
  const modify = gmail.modifyMessage;
  if (modify) gmail.modifyMessage = async (...a) => { changing += 1; assert.equal(changing, 1); await later(); const out = await modify.apply(gmail, a); changing -= 1; return out; };
  let now = 0;
  let most = 0;
  const decide = async (e) => { now += 1; most = Math.max(most, now); await later(); now -= 1; return e.id === '3' ? reply : plain; };
  const out = await runCycle({ gmail, decide, settings: withDefaults({}), state: freshState(), now: NOW, myEmail: 'me@x.com', parallel: 4 });
  assert.equal(out.error, null);
  assert.ok(most > 1 && most <= 4, `${most} at once`);
  assert.equal(out.results.length, 10);
  assert.equal(new Set(out.state.processed).size, 10);
  assert.equal(gmail.calls.drafts.length, 1);
  assert.equal(gmail.calls.modify.length, 10);
  assert.equal(new Set(gmail.calls.created).size, gmail.calls.created.length, 'each label is made once');
  assert.deepEqual(gmail.calls.modify.find((m) => m.id === '3').add.map((l) => labelName(gmail, l)), ['↩️ Needs Reply']);
});

test('two emails in one conversation still get one draft', async () => {
  const gmail = fakeGmail([mail('new', { threadId: 't', date: NOW - 1000 }), mail('old', { threadId: 't', date: NOW - 9000 })]);
  const out = await runCycle({ gmail, decide: async () => later(reply), settings: withDefaults({}), state: freshState(), now: NOW, myEmail: 'me@x.com', parallel: 6 });
  assert.equal(out.error, null);
  assert.equal(gmail.calls.drafts.length, 1);
});

test('a problem that stops the batch leaves the unread emails for the next one', async () => {
  const gmail = fakeGmail(Array.from({ length: 9 }, (_, i) => mail(String(i), { date: NOW - i * 1000 })));
  let n = 0;
  const decide = async () => { n += 1; if (n > 2) throw Object.assign(new Error('Modal stopped'), { status: 402, code: 'no_credit' }); return later(plain); };
  const out = await runCycle({ gmail, decide, settings: withDefaults({}), state: freshState(), now: NOW, myEmail: 'me@x.com', parallel: 3 });
  assert.equal(out.error.status, 402);
  assert.equal(out.state.processed.length, 2);
  assert.equal(out.results.length, 2);
  assert.ok(n <= 6, `${n} calls`);
});

test('older mail is sorted several at once too, and every email counts once', async () => {
  const gmail = fakeGmail(Array.from({ length: 30 }, (_, i) => mail(String(i), { date: NOW - i * 1000 })));
  const settings = withDefaults({});
  let state = startImport(freshState(), 7, NOW);
  for (let i = 0; i < 4 && state.import.active; i++) state = (await importStep({ gmail, decide: async () => later(plain), settings, state, now: NOW, myEmail: 'me@x.com', parallel: 5 })).state;
  assert.equal(state.import.active, false);
  assert.equal(state.import.done, 30);
  assert.equal(new Set(state.processed).size, 30);
  assert.equal(gmail.calls.modify.length, 30);
});
