import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { newer, pickRelease, makeUpdater, swapScript } from '../src/update.js';

const body = (buf) => `Better onboarding.\nsha256: ${crypto.createHash('sha256').update(buf).digest('hex')}`;
const rel = (v, buf, url) => ({ tag_name: `v${v}`, body: body(buf), assets: [{ name: `app-${v}.asar`, browser_download_url: url || `https://github.com/lordjoshuamill/morrow-releases/releases/download/v${v}/app-${v}.asar` }] });

test('versions compare by number', () => {
  assert.ok(newer('0.18.0', '0.17.9'));
  assert.ok(newer('1.0.0', '0.99.99'));
  assert.ok(!newer('0.17.0', '0.17.0'));
  assert.ok(!newer('0.9.0', '0.10.0'));
});

test('a release needs its app file, a fingerprint, and an address on morrow-releases', () => {
  const buf = Buffer.from('x');
  assert.equal(pickRelease(rel('0.18.0', buf)).version, '0.18.0');
  assert.equal(pickRelease(rel('0.18.0', buf)).notes, 'Better onboarding.');
  assert.equal(pickRelease({ ...rel('0.18.0', buf), body: 'no hash' }), null);
  assert.equal(pickRelease(rel('0.18.0', buf, 'https://evil.example/app-0.18.0.asar')), null);
  assert.equal(pickRelease({ tag_name: 'latest' }), null);
});

test('downloads a newer version only when its fingerprint matches', async () => {
  const good = Buffer.from('new app');
  const saved = [];
  const fetchFor = (r, file) => async (u) => (u.includes('api.github.com') ? { ok: true, json: async () => r } : { ok: true, arrayBuffer: async () => file });
  const up = makeUpdater({ current: '0.17.0', fetchImpl: fetchFor(rel('0.18.0', good), good), save: async (v, b) => { saved.push([v, b.toString()]); return `/u/${v}`; } });
  const r = await up.check();
  assert.equal(r.version, '0.18.0');
  assert.deepEqual(saved, [['0.18.0', 'new app']]);
  const bad = makeUpdater({ current: '0.17.0', fetchImpl: fetchFor(rel('0.18.0', good), Buffer.from('tampered')), save: async () => assert.fail('saved a bad file') });
  assert.equal(await bad.check(), null);
  const same = makeUpdater({ current: '0.18.0', fetchImpl: fetchFor(rel('0.18.0', good), good), save: async () => assert.fail('saved the same version') });
  assert.equal(await same.check(), null);
});

test('the swap waits for Morrow to quit, keeps the old file, and reopens Morrow', () => {
  const s = swapScript({ pid: 42, from: "C:\\Users\\J\\up\\app-0.18.0.asar", to: "C:\\Morrow\\resources\\app.asar", exe: "C:\\Morrow\\Morrow.exe" });
  assert.match(s, /Get-Process -Id \$p/);
  assert.match(s, /app\.asar' \+ '\.old'/);
  assert.match(s, /Start-Process -FilePath 'C:\\Morrow\\Morrow\.exe'/);
});
