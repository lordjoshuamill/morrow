import test from 'node:test';
import assert from 'node:assert/strict';
import { updateText, runUpdateAction } from '../src/lib/updatetext.js';

test('each update state has plain words and the right button', () => {
  assert.equal(updateText({ status: 'idle', current: '0.21.3' }).label, 'Check for Updates');
  assert.equal(updateText({ status: 'latest', current: '0.21.3' }).title, "You're up to date");
  const a = updateText({ status: 'available', version: '0.21.4', current: '0.21.3' });
  assert.equal(a.title, 'Morrow 0.21.4 is available');
  assert.equal(a.action, 'download');
  assert.ok(a.found);
  const d = updateText({ status: 'downloading', version: '0.21.4', percent: 30 });
  assert.equal(d.progress, 30);
  assert.ok(d.busy);
  assert.equal(updateText({ status: 'ready', version: '0.21.4' }).label, 'Restart to Update');
  const e = updateText({ status: 'error', error: 'check' });
  assert.equal(e.alt, 'releases');
  assert.ok(!e.found);
  assert.equal(updateText({ status: 'error', error: 'download', version: '' }).title, "Couldn't download Morrow");
  for (const s of ['idle', 'latest', 'available', 'downloading', 'ready', 'error', 'checking', 'dev']) {
    const t = updateText({ status: s, version: '1.0.0', current: '0.9.0' });
    assert.ok(!/[—–]/.test(t.title + t.detail), `no dashes in ${s}`);
  }
});

test('buttons call the desktop bridge', async () => {
  const calls = [];
  const d = { checkUpdates: () => calls.push('check'), downloadUpdate: () => calls.push('download'), restartToUpdate: () => calls.push('install'), openReleases: () => calls.push('releases') };
  for (const a of ['check', 'download', 'install', 'releases', 'nothing']) runUpdateAction(a, d);
  assert.deepEqual(calls, ['check', 'download', 'install', 'releases']);
  assert.equal(runUpdateAction('check', null), undefined);
});
