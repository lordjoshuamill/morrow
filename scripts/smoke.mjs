// Loads dist/ as an unpacked extension in Chromium and checks it starts cleanly.
// Usage: CHROME=/path/to/chrome node scripts/smoke.mjs [screenshot-dir]
import { chromium } from 'playwright';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ext = resolve('dist');
const shots = process.argv[2];
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'morrow-')), {
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-sandbox'],
  viewport: { width: 1200, height: 900 },
});
const errors = [];
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const id = new URL(sw.url()).host;
console.log('extension id', id);

await new Promise((r) => setTimeout(r, 1500));
const alarms = await sw.evaluate(() => chrome.alarms.getAll().then((a) => a.map((x) => x.name).sort()));
console.log('alarms', alarms.join(','));

// Sorting with no setup should fail politely, not throw.
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(`options: ${e.message}`));
// Ollama isn't running on test machines, so its refused connection is expected.
page.on('console', (m) => m.type() === 'error' && !/ERR_CONNECTION_REFUSED/.test(m.text()) && errors.push(`options console: ${m.text()}`));
await page.goto(`chrome-extension://${id}/options.html`);
const res = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'sort' }));
console.log('sort without setup ->', JSON.stringify(res));
const redirect = await page.textContent('#redirect');
console.log('redirect', redirect);
if (shots) await page.screenshot({ path: `${shots}/options.png`, fullPage: true });

// Seed a realistic day and render the side panel.
const now = Date.now();
const h = (x) => new Date().setHours(x, 0, 0, 0);
await sw.evaluate(({ now, runs }) => chrome.storage.local.set({
  settings: { anthropicKey: 'test', googleClientId: 'test', account: 'you@example.com' },
  state: {
    lastRun: runs[runs.length - 1].at, runs,
    items: [
      { id: '1', threadId: 'a', from: 'Bamboo Studios', subject: 'Final logo files due tomorrow', label: 'Clients', priority: 'urgent', summary: 'Jokob needs the final logo files before Wednesday noon.', draftId: 'd1', at: now - 40 * 60000 },
      { id: '2', threadId: 'b', from: 'Andrew Mulenga', subject: 'Biennale venue walk-through', label: 'Important', priority: 'normal', summary: 'Asks whether Thursday at 10 suits you for the venue visit.', draftId: 'd2', at: now - 2 * 3600000 },
      { id: '3', threadId: 'c', from: 'Hostinger', subject: 'Invoice #4471 paid', label: 'Money', priority: 'low', summary: 'Receipt for the yearly hosting renewal.', draftId: '', at: now - 3 * 3600000 },
      { id: '4', threadId: 'd', from: 'Kayjo Enterprises', subject: 'Email not syncing on phone', label: 'Clients', priority: 'normal', summary: 'Mail stopped syncing on the new phone since Friday.', draftId: 'd4', at: now - 4 * 3600000 },
      { id: '5', threadId: 'e', from: 'Dense Discovery', subject: 'Issue 318', label: 'Newsletters', priority: 'low', summary: '', draftId: '', at: now - 5 * 3600000 },
    ],
  },
}), { now, runs: [{ at: h(7), sorted: 6, drafts: 2 }, { at: h(9), sorted: 3, drafts: 1 }, { at: Math.min(now - 60000, h(11)), sorted: 4, drafts: 0 }] });

for (const scheme of ['light', 'dark']) {
  const p = await ctx.newPage();
  await p.emulateMedia({ colorScheme: scheme });
  await p.setViewportSize({ width: 380, height: 820 });
  p.on('pageerror', (e) => errors.push(`panel: ${e.message}`));
  await p.goto(`chrome-extension://${id}/panel.html`);
  await p.waitForSelector('.group');
  if (shots) await p.screenshot({ path: `${shots}/panel-${scheme}.png`, fullPage: true });
  console.log(`panel ${scheme}: groups`, await p.$$eval('.group h2', (n) => n.map((x) => x.textContent).join(' | ')));
  await p.close();
}
const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
console.log('badge', JSON.stringify(badge));
console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
await ctx.close();
process.exit(errors.length ? 1 : 0);
