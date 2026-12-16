import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { makeUpdates, trayItems } from '../src/updates.js';

function fakeUpdater({ found = null, fail = false, failDownload = false } = {}) {
  const u = new EventEmitter();
  u.installed = 0;
  u.checkForUpdates = async () => {
    u.emit('checking-for-update');
    if (fail) { u.emit('error', new Error('offline')); throw new Error('offline'); }
    if (found) u.emit('update-available', { version: found, releaseNotes: '<p>New <b>things</b></p>' });
    else u.emit('update-not-available', {});
    return {};
  };
  u.downloadUpdate = async () => {
    u.emit('download-progress', { percent: 41.6 });
    if (failDownload) { u.emit('error', new Error('cut off')); throw new Error('cut off'); }
    u.emit('update-downloaded', { version: found });
  };
  u.quitAndInstall = () => { u.installed += 1; };
  return u;
}

test('a check with nothing new says up to date', async () => {
  const seen = [];
  const up = makeUpdates({ updater: fakeUpdater(), current: '0.21.3', broadcast: (s) => seen.push(s.status), now: () => 5 });
  const s = await up.check();
  assert.equal(s.status, 'latest');
  assert.equal(s.checkedAt, 5);
  assert.ok(seen.includes('checking'));
  assert.deepEqual(trayItems(s), [{ label: 'Check for Updates…', op: 'check' }]);
});

test('a found update waits for Download, shows progress, then Restart installs it', async () => {
  const notes = [];
  const u = fakeUpdater({ found: '0.21.4' });
  const up = makeUpdates({ updater: u, current: '0.21.3', notify: (n) => notes.push(n.title) });
  assert.equal(u.autoDownload, false);
  let s = await up.check();
  assert.equal(s.status, 'available');
  assert.equal(s.version, '0.21.4');
  assert.equal(s.notes, 'New things');
  assert.deepEqual(notes, ['Morrow 0.21.4 is available']);
  assert.equal(trayItems(s)[0].op, 'download');
  // A second check while one is waiting changes nothing and tells you once only.
  await up.check();
  assert.equal(notes.length, 1);
  assert.equal(up.install(), false);
  s = await up.download();
  assert.equal(s.status, 'ready');
  assert.equal(trayItems(s)[0].label, 'Restart to Update to 0.21.4');
  assert.deepEqual(notes, ['Morrow 0.21.4 is available', 'Morrow 0.21.4 is ready']);
  assert.equal(up.install(), true);
  assert.equal(u.installed, 1);
});

test('progress shows while it downloads', async () => {
  const u = fakeUpdater({ found: '0.21.4' });
  const states = [];
  const up = makeUpdates({ updater: u, broadcast: (s) => states.push({ ...s }) });
  await up.check();
  await up.download();
  const mid = states.find((s) => s.status === 'downloading' && s.percent > 0);
  assert.equal(mid.percent, 42);
  assert.equal(trayItems(mid)[0].enabled, false);
});

test('a failed check or download says so and can be tried again', async () => {
  const up = makeUpdates({ updater: fakeUpdater({ fail: true }) });
  const s = await up.check();
  assert.equal(s.status, 'error');
  assert.equal(s.error, 'check');
  const up2 = makeUpdates({ updater: fakeUpdater({ found: '0.21.4', failDownload: true }) });
  await up2.check();
  const d = await up2.download();
  assert.equal(d.status, 'error');
  assert.equal(d.error, 'download');
  assert.equal(d.version, '0.21.4');
});

test('a build that is not installed never checks', async () => {
  const u = fakeUpdater({ found: '9.9.9' });
  let calls = 0;
  u.checkForUpdates = async () => { calls += 1; };
  const up = makeUpdates({ updater: u, packaged: false });
  assert.equal((await up.check()).status, 'dev');
  assert.equal(calls, 0);
});
