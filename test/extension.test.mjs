// Static checks on the built extension in dist/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';

const dist = new URL('../dist/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', dist)));

test('manifest is MV3 and every referenced file exists', () => {
  assert.equal(manifest.manifest_version, 3);
  const files = ['offscreen.html', 'offscreen.js', manifest.background.service_worker, manifest.side_panel.default_path, manifest.options_page, ...Object.values(manifest.icons)];
  for (const f of files) assert.ok(existsSync(new URL(f, dist)), f);
});

test('permissions stay narrow', () => {
  assert.deepEqual(manifest.host_permissions.sort(), ['http://127.0.0.1:11434/*', 'http://localhost:11434/*', 'https://api.anthropic.com/*', 'https://gmail.googleapis.com/*']);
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

test('no secrets are committed in source or build', () => {
  for (const dir of ['../src/', '../static/']) {
    for (const f of readdirSync(new URL(dir, import.meta.url), { recursive: true })) {
      if (!/\.(js|json|html|css)$/.test(String(f))) continue;
      assert.doesNotMatch(readFileSync(new URL(dir + f, import.meta.url), 'utf8'), /sk-ant-[a-z0-9_-]{20,}|\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com/i, f);
    }
  }
});
