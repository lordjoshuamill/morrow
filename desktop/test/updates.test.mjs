import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { makeUpdates, autoCheck, trayItems } from '../src/updates.js';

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

test('a look in the background is quiet, finds an update and tells you once', async () => {
  const seen = [];
  const notes = [];
  const u = fakeUpdater({ found: '0.28.0' });
  const up = makeUpdates({ updater: u, current: '0.27.0', broadcast: (s) => seen.push(s.status), notify: (n) => notes.push(n.title) });
  let s = await up.poke(0);
  assert.equal(s.status, 'available');
  assert.ok(!seen.includes('checking'));
  assert.deepEqual(notes, ['Morrow 0.28.0 is available']);
  // It keeps looking while the update waits for Download, but says nothing new for the same one.
  await up.poke(0);
  assert.equal(notes.length, 1);
});

test('a newer release than the one waiting replaces it', async () => {
  const notes = [];
  const u = fakeUpdater({ found: '0.28.0' });
  const up = makeUpdates({ updater: u, notify: (n) => notes.push(n.title) });
  await up.poke(0);
  u.checkForUpdates = async () => { u.emit('checking-for-update'); u.emit('update-available', { version: '0.29.0' }); };
  const s = await up.poke(0);
  assert.equal(s.version, '0.29.0');
  assert.deepEqual(notes, ['Morrow 0.28.0 is available', 'Morrow 0.29.0 is available']);
});

test('offline in the background shows no error, and a pressed check still does', async () => {
  const seen = [];
  const up = makeUpdates({ updater: fakeUpdater({ fail: true }), broadcast: (s) => seen.push(s.status) });
  const s = await up.poke(0);
  assert.equal(s.status, 'idle');
  assert.deepEqual(seen, []);
  assert.equal(up.lookFailed(), true);
  const m = await up.check();
  assert.equal(m.status, 'error');
});

test('poke skips a look made a moment ago, and nothing looks while it downloads', async () => {
  let t = 1000;
  let looks = 0;
  const u = fakeUpdater();
  const orig = u.checkForUpdates;
  u.checkForUpdates = async () => { looks += 1; return orig(); };
  const up = makeUpdates({ updater: u, now: () => t });
  await up.poke();
  await up.poke();
  assert.equal(looks, 1);
  t += 11 * 60 * 1000;
  await up.poke();
  assert.equal(looks, 2);
});

test('the schedule looks soon after opening, every 30 minutes, and sooner after a failed look', async () => {
  let t = 0;
  let first;
  let tick;
  const pokes = [];
  let failed = false;
  let last = 0;
  const up = { poke: (gap) => { pokes.push(gap); last = t; return Promise.resolve(); }, lastLook: () => last, lookFailed: () => failed };
  autoCheck(up, { now: () => t, setTimeout: (f) => { first = f; }, setInterval: (f) => { tick = f; } });
  t = 15 * 1000; first();
  assert.equal(pokes.length, 1);
  t += 10 * 60 * 1000; tick();
  assert.equal(pokes.length, 1);
  t += 21 * 60 * 1000; tick();
  assert.equal(pokes.length, 2);
  failed = true;
  t += 6 * 60 * 1000; tick();
  assert.equal(pokes.length, 3);
  // A PC that slept for hours looks on the first tick after it wakes.
  failed = false;
  t += 5 * 3600 * 1000; tick();
  assert.equal(pokes.length, 4);
});

test('pressing Check during a quiet look shows a check of its own', async () => {
  const seen = [];
  const up = makeUpdates({ updater: fakeUpdater(), broadcast: (s) => seen.push(s.status) });
  const bg = up.poke(0);
  const s = await up.check();
  await bg;
  assert.equal(s.status, 'latest');
  assert.ok(seen.includes('checking'));
});
