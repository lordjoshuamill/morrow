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
await page.waitForTimeout(800);
console.log('setup card shown', await page.isVisible('#setup'));
if (shots) await page.screenshot({ path: `${shots}/options.png`, fullPage: true });

// Seed a realistic day and render the side panel.
const now = Date.now();
const h = (x) => new Date().setHours(x, 0, 0, 0);
await sw.evaluate(({ now, runs }) => chrome.storage.local.set({
  settings: { version: 4, onboarded: true, account: 'you@example.com' },
  state: {
    lastRun: runs[runs.length - 1].at, runs,
    import: { active: true, days: 30, done: 120, total: 480, pageToken: 'x', counted: [] },
    waiting: { w1: { threadId: 'w1', to: 'Ada Banda <ada@example.com>', subject: 'Proposal for the January routes', since: now - 4 * 864e5, followUpDraftId: 'f1' } },
    items: [
      { id: '1', threadId: 'a', from: 'Bamboo Studios', subject: 'Final logo files due tomorrow', status: 'needs_reply', priority: 'urgent', summary: 'Jokob needs the final logo files before Wednesday noon.', draftId: 'd1', at: now, date: now - 40 * 60000 },
      { id: '2', threadId: 'b', from: 'Andrew Mulenga', subject: 'Biennale venue walk-through', status: 'needs_reply', priority: 'normal', summary: 'Asks whether Thursday at 10 suits you for the venue visit.', draftId: 'd2', smartLabel: '📅 Calendar', at: now, date: now - 2 * 3600000 },
      { id: '3', threadId: 'c', from: 'Hostinger', subject: 'Invoice #4471 due', status: 'todo', priority: 'normal', summary: 'Pay the yearly hosting renewal by Friday.', smartLabel: '💰 Finance & Invoices', draftId: '', at: now, date: now - 3 * 3600000 },
      { id: '4', threadId: 'd', from: 'Kayjo Enterprises', subject: 'Email not syncing on phone', label: 'Clients', priority: 'normal', summary: 'Mail stopped syncing on the new phone since Friday.', draftId: 'd4', at: now, date: now - 4 * 3600000 },
      { id: '5', threadId: 'e', from: 'Dense Discovery', subject: 'Issue 318', status: 'promotion', priority: 'low', summary: '', draftId: '', at: now, date: now - 5 * 3600000 },
      { id: '6', threadId: 'f', from: 'Google', subject: 'Security alert', status: 'fyi', smartLabel: '🔔 App Notifications', priority: 'low', summary: 'A new sign-in on Windows.', draftId: '', at: now, date: now - 6 * 3600000 },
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
  console.log(`panel ${scheme}: import`, await p.textContent('.import p'));
  console.log(`panel ${scheme}: tabs`, await p.$$eval('[role=tab]', (n) => n.map((x) => x.textContent).join(' | ')));
  if (scheme === 'light') {
    // Search filters as you type, and the keyboard moves through the list.
    await p.fill('#search', 'invoice');
    const hits = await p.$$eval('#main [data-row]', (n) => n.length);
    console.log('search "invoice" rows', hits);
    if (hits !== 1) errors.push(`search should leave one row, got ${hits}`);
    await p.fill('#search', '');
    await p.keyboard.press('Escape');
    await p.keyboard.press('j');
    console.log('j focuses', await p.evaluate(() => document.activeElement?.dataset?.id));
    // Open an email: Gmail isn't reachable here, so the view shows its error, not a crash.
    await p.keyboard.press('Enter');
    await p.waitForSelector('#detail:not([hidden]) .draft');
    console.log('email view', await p.textContent('.detail-subject'), '| chips', await p.$$eval('.ask-morrow .chip', (n) => n.map((x) => x.textContent).join(', ')));
    if (shots) await p.screenshot({ path: `${shots}/panel-email.png`, fullPage: true });
    await p.keyboard.press('Escape');
    await p.waitForSelector('#overview:not([hidden])');
  }
  await p.close();
}
// Full view in its own tab: three columns, and opening an email keeps the list in view.
{
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 1400, height: 880 });
  p.on('pageerror', (e) => errors.push(`full view: ${e.message}`));
  await p.goto(`chrome-extension://${id}/panel.html?view=full`);
  await p.waitForSelector('.group');
  const cols = await p.evaluate(() => [...document.body.children].filter((n) => getComputedStyle(n).display !== 'none' && n.offsetWidth).map((n) => n.className || n.id));
  console.log('full view columns', cols.join(' | '));
  if (!(await p.isVisible('.rail #sidebar')) || !(await p.isVisible('#reader-empty'))) errors.push('full view should show the filters and an empty reader');
  await p.waitForTimeout(700);
  if (shots) await p.screenshot({ path: `${shots}/full.png` });
  console.log('full view sidebar', await p.$$eval('#sidebar .mb', (n) => n.map((b) => b.textContent).join(' | ')));
  await p.click('#sidebar [data-box="todo"]');
  const todoRows = await p.$$eval('#main [data-row]', (n) => n.length);
  console.log('full view: To do rows', todoRows, '| header', await p.textContent('#list-head h2'));
  await p.click('#sidebar [data-box="drafts"]');
  const draftRows = await p.$$eval('#main [data-row]', (n) => n.length);
  console.log('full view: Drafts ready rows', draftRows);
  if (draftRows !== 3) errors.push(`Drafts ready should list 3 emails, got ${draftRows}`);
  await p.click('#sidebar [data-box="label:💰 Finance & Invoices"]');
  const financeRows = await p.$$eval('#main [data-row]', (n) => n.length);
  if (financeRows !== 1) errors.push(`the Finance smart label should list 1 email, got ${financeRows}`);
  await p.focus('#sidebar [data-box="label:💰 Finance & Invoices"]');
  await p.keyboard.press('ArrowUp');
  console.log('full view: ArrowUp in the sidebar opens', await p.textContent('#list-head h2'));
  await p.click('#sidebar [data-box="all"]');
  await p.waitForTimeout(700);
  if (shots) await p.screenshot({ path: `${shots}/full-sidebar.png` });
  await p.click('#main [data-id="2"]');
  await p.waitForSelector('#detail:not([hidden]) .draft');
  if (!(await p.isVisible('#main [data-id="1"]'))) errors.push('the list should stay visible with an email open');
  console.log('full view: open', await p.textContent('.detail-subject'), '| selected', await p.$$eval('li.sel', (n) => n.length));
  await p.keyboard.press('j');
  await p.waitForFunction(() => document.querySelector('.detail-subject')?.textContent !== 'Biennale venue walk-through');
  console.log('full view: j opens', await p.textContent('.detail-subject'));
  await p.waitForTimeout(700);
  if (shots) await p.screenshot({ path: `${shots}/full-email.png` });
  await p.close();
}

// The side panel reaches every filter without scrolling sideways.
{
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 360, height: 700 });
  await p.goto(`chrome-extension://${id}/panel.html`);
  await p.waitForSelector('.group');
  const hidden = await p.$$eval('[role=tab]', (n) => n.filter((t) => { const r = t.getBoundingClientRect(); return r.right > innerWidth || r.left < 0; }).length);
  console.log('panel tabs out of view', hidden);
  if (hidden) errors.push(`${hidden} filters are cut off in the side panel`);
  await p.close();
}

const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
console.log('badge', JSON.stringify(badge));
console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
await ctx.close();
process.exit(errors.length ? 1 : 0);
