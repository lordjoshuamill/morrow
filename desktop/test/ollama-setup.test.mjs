import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signedByOllama, installedOllama, makeOllamaSetup, OLLAMA_SETUP_URL } from '../src/ollama-setup.js';

test('only a valid signature from Ollama counts', () => {
  assert.equal(signedByOllama('Valid\r\nCN=Ollama Inc., O=Ollama Inc., L=Palo Alto, S=California, C=US'), true);
  assert.equal(signedByOllama('NotSigned\n'), false);
  assert.equal(signedByOllama('HashMismatch\nCN=Ollama Inc., O=Ollama Inc.'), false);
  assert.equal(signedByOllama('Valid\nCN=Someone Else, O=Other'), false);
});

test('finds an installed Ollama in the usual place', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' };
  assert.ok(installedOllama(env, () => true).endsWith(path.join('Programs', 'Ollama', 'ollama app.exe')));
  assert.equal(installedOllama(env, () => false), '');
  assert.equal(installedOllama({}, () => true), '');
});

test('downloads only from Ollama, reports progress, and throws away an installer it cannot verify', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ollama-setup-'));
  const asked = [];
  const seen = [];
  let opened = 0;
  const bytes = new Uint8Array(1000);
  const setup = makeOllamaSetup({
    platform: 'win32', env: {}, tempDir: dir,
    fetchImpl: async (url) => { asked.push(url); return new Response(new Blob([bytes]).stream(), { headers: { 'content-length': '1000' } }); },
    openPath: async () => { opened += 1; return ''; },
    progress: (p) => seen.push(p.status),
  });
  const out = await setup.start();
  assert.deepEqual(asked, [OLLAMA_SETUP_URL]);
  assert.ok(seen.includes('downloading') && seen.includes('checking'));
  // There's no Windows here to vouch for the file, so it is deleted and never opened.
  assert.equal(out.ok, false);
  assert.match(out.error, /isn't signed by Ollama/);
  assert.equal(opened, 0);
  assert.equal(fs.existsSync(path.join(dir, 'OllamaSetup.exe')), false);
});

test('outside Windows it does nothing', async () => {
  const out = await makeOllamaSetup({ platform: 'linux', fetchImpl: () => { throw new Error('no'); }, tempDir: '/tmp', openPath: () => '' }).start();
  assert.equal(out.ok, false);
});
