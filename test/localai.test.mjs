import test from 'node:test';
import assert from 'node:assert/strict';
import { starterModel, waitForOllama, getOllama, OLLAMA_DOWNLOAD_PAGE } from '../src/lib/localai.js';

test('the starter model fits the computer and is never a Meta model', () => {
  assert.equal(starterModel(4).name, 'qwen2.5:3b');
  assert.equal(starterModel(8).name, 'gemma3:4b');
  assert.equal(starterModel(undefined).name, 'gemma3:4b');
  for (const m of [starterModel(2), starterModel(8)]) assert.ok(!/llama/i.test(m.name) && m.size);
});

test('waiting for Ollama keeps checking until it answers, and stops when told', async () => {
  let n = 0;
  const notYet = Object.assign(new Error('no'), { code: 'not_running' });
  const list = async () => { n += 1; if (n < 3) throw notYet; return [{ name: 'gemma3:4b' }]; };
  assert.deepEqual(await waitForOllama('x', { list, sleep: async () => {} }), [{ name: 'gemma3:4b' }]);
  assert.equal(n, 3);
  const ctl = new AbortController();
  ctl.abort();
  assert.equal(await waitForOllama('x', { list, signal: ctl.signal, sleep: async () => {} }), null);
  await assert.rejects(waitForOllama('x', { list: async () => { throw Object.assign(new Error('blocked'), { code: 'blocked' }); }, sleep: async () => {} }), /blocked/);
});

test('getting Ollama: the Windows app installs it, the extension opens Ollama’s own page', async () => {
  assert.deepEqual(await getOllama({ setupOllama: async () => ({ ok: true, installing: true }) }), { ok: true, installing: true });
  const opened = [];
  assert.deepEqual(await getOllama(null, (u) => opened.push(u)), { ok: true, opened: true });
  assert.deepEqual(opened, [OLLAMA_DOWNLOAD_PAGE]);
  assert.ok(OLLAMA_DOWNLOAD_PAGE.startsWith('https://ollama.com/'));
});
