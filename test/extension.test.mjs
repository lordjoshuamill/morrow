// Static checks on the built extension in dist/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { BUILT_IN_CLIENT_ID } from '../src/config.js';

const dist = new URL('../dist/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', dist)));

test('manifest is MV3 and every referenced file exists', () => {
  assert.equal(manifest.manifest_version, 3);
  const files = ['offscreen.html', 'offscreen.js', manifest.background.service_worker, manifest.side_panel.default_path, manifest.options_page, ...Object.values(manifest.icons)];
  for (const f of files) assert.ok(existsSync(new URL(f, dist)), f);
});

test('permissions stay narrow', () => {
  // 127.0.0.1:47825 is Morrow for Windows' link on this computer (see src/lib/link.js), nothing else.
  assert.deepEqual(manifest.host_permissions.sort(), ['http://127.0.0.1:11434/*', 'http://127.0.0.1:47825/*', 'http://localhost:11434/*', 'https://api.anthropic.com/*', 'https://gmail.googleapis.com/*', 'https://people.googleapis.com/*', 'https://www.googleapis.com/*']);
  assert.ok(!manifest.permissions.includes('tabs'));
  assert.ok(!manifest.content_scripts);
});

test('no code path sends mail', () => {
  for (const f of readdirSync(new URL('../src/', import.meta.url), { recursive: true })) {
    if (!String(f).endsWith('.js')) continue;
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /messages\/send|drafts\/send|\/send['"`]/, f);
  }
});

test('the Gmail client has no way to send', async () => {
  const { makeGmail } = await import('../src/lib/gmail.js');
  const g = makeGmail(async () => 't');
  assert.ok(!Object.keys(g).some((k) => /send/i.test(k)));
  assert.equal(BUILT_IN_CLIENT_ID.endsWith('.apps.googleusercontent.com'), true);
});

test('no secrets are committed in source or build', () => {
  for (const dir of ['../src/', '../static/']) {
    for (const f of readdirSync(new URL(dir, import.meta.url), { recursive: true })) {
      if (!/\.(js|json|html|css)$/.test(String(f))) continue;
      // Morrow's own OAuth client ID is public by design; any other client ID or key is not.
      const text = readFileSync(new URL(dir + f, import.meta.url), 'utf8').replaceAll(BUILT_IN_CLIENT_ID, '');
      assert.doesNotMatch(text, /sk-ant-[a-z0-9_-]{20,}|\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com|client_secret|GOCSPX-/i, f);
    }
  }
});
