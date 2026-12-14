import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withDefaults, clientIdOf, checkMinutes, usesCap, DEFAULT_SMART_LABELS, VERSION } from '../src/lib/settings.js';
import { BUILT_IN_CLIENT_ID } from '../src/config.js';

test('fresh settings use the Jace-style status labels and default smart labels', () => {
  const s = withDefaults({});
  assert.equal(s.version, VERSION);
  assert.deepEqual(Object.values(s.statusLabels).map((l) => l.name), ['↩️ Needs Reply', '📋 To Do', '📌 FYI', '🏷️ Promotion', '⏳ Waiting']);
  assert.deepEqual(s.smartLabels.map((l) => l.name), ['💰 Finance & Invoices', '📅 Calendar', '🔔 App Notifications']);
  assert.equal(s.followUps, true);
  assert.equal(s.followUpDays, 3);
  assert.equal(s.importDays, 30);
  assert.equal(s.onboarded, false);
  assert.deepEqual(s.instructions, []);
});

test('0.3 settings migrate: custom labels become smart labels, old defaults are dropped', () => {
  const old = {
    account: 'me@x.com', everyMinutes: 120,
    labels: [
      { name: 'Important', color: '#C2410C', description: 'x' },
      { name: 'Money', color: '#4D7C0F', description: 'x' },
      { name: 'Biennale', color: '#7C3AED', description: 'Lusaka Biennale work' },
    ],
    rules: [{ field: 'from', contains: 'zanaco', label: 'Money' }, { field: 'subject', contains: 'biennale', label: 'Biennale' }],
    voice: { name: 'Joshua', notes: 'Warm, direct and brief. Plain words. No filler.' },
  };
  const s = withDefaults(old);
  assert.deepEqual(s.smartLabels, [{ name: 'Biennale', color: '#7C3AED', description: 'Lusaka Biennale work' }]);
  assert.deepEqual(s.rules.map((r) => r.target), [`smart:${DEFAULT_SMART_LABELS[0].name}`, 'smart:Biennale']);
  assert.equal(s.labels, undefined);
  assert.equal(s.everyMinutes, 0);
  assert.equal(s.onboarded, true);
  assert.equal(s.voice.name, 'Joshua');
  assert.equal(s.voice.notes, '');
  assert.deepEqual(withDefaults(s), s, 'migrating twice changes nothing');
});

test('0.3 settings with only the old default labels get the new smart labels', () => {
  const s = withDefaults({ labels: [{ name: 'Updates', color: '#0F766E', description: '' }], account: '' });
  assert.deepEqual(s.smartLabels.map((l) => l.name), DEFAULT_SMART_LABELS.map((l) => l.name));
  assert.equal(s.onboarded, false);
});

test('edited status labels keep the defaults they leave out', () => {
  const s = withDefaults({ version: VERSION, statusLabels: { todo: { name: 'Do it' } } });
  assert.equal(s.statusLabels.todo.name, 'Do it');
  assert.ok(s.statusLabels.todo.description);
  assert.equal(s.statusLabels.waiting.name, '⏳ Waiting');
});

test('one-click sign-in uses the built-in client unless one is set', () => {
  assert.equal(clientIdOf(withDefaults({})), BUILT_IN_CLIENT_ID);
  assert.equal(clientIdOf(withDefaults({ googleClientId: 'mine.apps.googleusercontent.com' })), 'mine.apps.googleusercontent.com');
});

test('checks every 5 minutes for free AI, 15 for Claude, and only Claude has a cap', () => {
  assert.equal(checkMinutes(withDefaults({})), 5);
  assert.equal(checkMinutes(withDefaults({ provider: 'chrome' })), 5);
  assert.equal(checkMinutes(withDefaults({ provider: 'claude' })), 15);
  assert.equal(checkMinutes(withDefaults({ version: VERSION, everyMinutes: 60 })), 60);
  assert.equal(usesCap(withDefaults({})), false);
  assert.equal(usesCap(withDefaults({ provider: 'claude' })), true);
});
