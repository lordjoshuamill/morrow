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
await page.goto(`chrome-extension://${id}/options.html?standalone=1`);
const res = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'sort' }));
console.log('sort without setup ->', JSON.stringify(res));
const redirect = await page.textContent('#redirect');
console.log('redirect', redirect);
await page.waitForTimeout(800);
console.log('setup card shown', await page.isVisible('#setup'));
if (shots) await page.screenshot({ path: `${shots}/options.png`, fullPage: true });

// The welcome flow: opened on install, one step at a time, and it marks setup as done at the end.
{
  const isWelcome = (p) => p.url().includes('panel.html?view=full#welcome');
  let openedOnInstall = ctx.pages().some(isWelcome);
  if (!openedOnInstall) openedOnInstall = !!(await ctx.waitForEvent('page', { predicate: isWelcome, timeout: 4000 }).catch(() => null));
  console.log('welcome opened on install', openedOnInstall);
  if (!openedOnInstall) errors.push('the welcome did not open in the app on install');
  else {
    const app = ctx.pages().find(isWelcome);
    await app.waitForSelector('#welcome-frame', { timeout: 8000 }).catch(() => {});
    const inApp = !!(await app.$('#welcome-frame'));
    console.log('welcome shown inside the full view', inApp);
    if (!inApp) errors.push('the welcome did not show inside the app');
    if (shots) { await app.waitForTimeout(1200); await app.screenshot({ path: `${shots}/app-welcome.png` }); }
    await app.close();
  }
  const w = await ctx.newPage();
  w.on('pageerror', (e) => errors.push(`welcome: ${e.message}`));
  w.on('console', (m) => m.type() === 'error' && !/ERR_CONNECTION_REFUSED/.test(m.text()) && errors.push(`welcome console: ${m.text()}`));
  await w.setViewportSize({ width: 1100, height: 860 });
  await w.goto(`chrome-extension://${id}/welcome.html?standalone=1`);
  await w.waitForSelector('.card h1');
  const titles = [];
  const shot = async (name) => { titles.push(await w.textContent('.card h1')); await w.waitForTimeout(500); if (shots) await w.screenshot({ path: `${shots}/welcome-${name}.png` }); };
  await shot('1-welcome');
  if (shots) await w.screenshot({ path: 'docs/welcome.png' });
  // Gmail is connected from the first screen; here the test connects it behind the scenes.
  await sw.evaluate(() => chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...(settings || {}), account: 'you@example.com', profile: { name: 'Alex Banda', photo: '' } } })));
  await w.waitForSelector('#account');
  await shot('2-connected');
  await w.click('#next');
  await w.waitForFunction(() => document.querySelector('#aiStatus')?.textContent && document.querySelector('#aiStatus').textContent !== 'Checking…');
  await shot('3-ai');
  await w.click('#next');
  await w.waitForSelector('#skip');
  await shot('4-voice');
  await w.click('#skip');
  await shot('5-sort');
  await w.click('#skip');
  await shot('6-apps');
  await w.click('#next');
  await w.waitForSelector('#startTour');
  await shot('7-ready');
  await w.emulateMedia({ colorScheme: 'dark' });
  await shot('8-ready-dark');
  const onboarded = await sw.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings.onboarded));
  console.log('welcome steps', titles.join(' | '), 'onboarded', onboarded);
  if (!onboarded || titles.length !== 8) errors.push('the welcome flow did not reach the end');
  await sw.evaluate(() => chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, account: '', onboarded: false, profile: { name: '', photo: '' } } })));
  await w.close();
}

// Seed a realistic day and render the side panel.
const now = Date.now();
const h = (x) => new Date().setHours(x, 0, 0, 0);
await sw.evaluate(({ now, runs }) => chrome.storage.local.set({
  settings: { version: 4, onboarded: true, account: 'you@example.com', people: [{ match: '@harbor.example', urgent: true, note: 'A client. Keep replies short and warm.' }, { match: 'billing@telco.example', status: 'todo', smartLabel: '💰 Finance & Invoices', noDraft: true }] },
  state: {
    lastRun: runs[runs.length - 1].at, runs,
    import: { active: true, days: 30, done: 120, total: 480, pageToken: 'x', counted: [] },
    waiting: { w1: { threadId: 'w1', to: 'Ada Banda <ada@example.com>', subject: 'Proposal for the January routes', since: now - 4 * 864e5, followUpDraftId: 'f1' } },
    items: [
      { id: '1', threadId: 'a', from: 'Harbor Studio', subject: 'Final logo files due tomorrow', status: 'needs_reply', priority: 'urgent', summary: 'Tomas needs the final logo files before Wednesday noon.', draftId: 'd1', at: now, date: now - 40 * 60000 },
      { id: '2', threadId: 'b', from: 'Chanda Phiri', subject: 'Gallery venue walk-through', status: 'needs_reply', priority: 'normal', summary: 'Asks whether Thursday at 10 suits you for the venue visit.', draftId: 'd2', smartLabel: '📅 Calendar', at: now, date: now - 2 * 3600000 },
      { id: '3', threadId: 'c', from: 'Hosting Co', subject: 'Invoice #4471 due', status: 'todo', priority: 'normal', summary: 'Pay the yearly hosting renewal by Friday.', smartLabel: '💰 Finance & Invoices', draftId: '', at: now, date: now - 3 * 3600000 },
      { id: '4', threadId: 'd', from: 'Lumo Traders', subject: 'Email not syncing on phone', label: 'Clients', priority: 'normal', summary: 'Mail stopped syncing on the new phone since Friday.', draftId: 'd4', at: now, date: now - 4 * 3600000 },
      { id: '5', threadId: 'e', from: 'Dense Discovery', fromEmail: 'hello@densediscovery.example', unsub: { url: 'https://densediscovery.example/unsubscribe?id=1' }, subject: 'Issue 318', status: 'promotion', priority: 'low', summary: '', draftId: '', at: now, date: now - 5 * 3600000 },
      { id: '6', threadId: 'f', from: 'Google', subject: 'Security alert', status: 'fyi', smartLabel: '🔔 App Notifications', priority: 'low', summary: 'A new sign-in on Windows.', draftId: '', at: now, date: now - 6 * 3600000 },
      { id: '7', threadId: 'g', from: 'Telco Billing', fromEmail: 'billing@telco.example', subject: 'Your statement is ready', status: 'todo', priority: 'normal', summary: 'Check the December statement.', draftId: '', at: now, date: now - 26 * 3600000, snoozedUntil: now + 20 * 3600000, snoozedAt: now - 3600000, archived: false },
      { id: '8', threadId: 'h', from: 'Dense Discovery', fromEmail: 'hello@densediscovery.example', subject: 'Issue 317', status: 'promotion', priority: 'low', summary: '', draftId: '', at: now, date: now - 8 * 864e5, unsub: { url: 'https://densediscovery.example/unsubscribe?id=1' } },
      { id: '9', threadId: 'i', from: 'Dense Discovery', fromEmail: 'hello@densediscovery.example', subject: 'Issue 316', status: 'promotion', priority: 'low', summary: '', draftId: '', at: now, date: now - 15 * 864e5, unsub: { url: 'https://densediscovery.example/unsubscribe?id=1' }, archived: true },
      { id: '10', threadId: 'j', from: 'Takealot', fromEmail: 'deals@takealot.example', subject: 'Weekend deals', status: 'promotion', priority: 'low', summary: '', draftId: '', at: now, date: now - 2 * 864e5, unsub: { mailto: 'leave@takealot.example' } },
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
  if (new Date().getHours() >= 5) {
    // The brief opens by itself once a day.
    const brief = await p.isVisible('.brief');
    if (brief && process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/brief-pop-${scheme}.png` });
    if (scheme === 'light' && !brief) errors.push('the morning brief should open the first time each day');
    if (scheme === 'dark' && brief) errors.push('the morning brief should open only once a day');
  }
  // Before 5 AM the brief isn't due yet, so open it from Today.
  if (scheme === 'dark' || new Date().getHours() < 5) await p.click('#today');
  await p.waitForSelector('.brief');
  await p.waitForTimeout(500);
  console.log(`panel ${scheme}: brief`, (await p.textContent('.brief .stats')).replace(/\s+/g, ' '));
  if (shots) await p.screenshot({ path: `${shots}/panel-${scheme}.png`, fullPage: true });
  if (await p.isVisible('.brief .close')) await p.click('.brief .close');
  else await p.click('#today');
  if (await p.isVisible('.brief')) errors.push('the brief should hide when asked');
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
  await p.click('#sidebar [data-box="snoozed"]');
  const snoozedRows = await p.$$eval('#main [data-row]', (n) => n.length);
  console.log('full view: Snoozed rows', snoozedRows, '|', await p.textContent('#main .snoozed-when'));
  if (snoozedRows !== 1) errors.push(`Snoozed should list 1 email, got ${snoozedRows}`);
  if (await p.$('#main [data-id="7"]') === null) errors.push('the snoozed email should be in Snoozed');
  await p.click('#sidebar [data-box="newsletters"]');
  const senders = await p.$$eval('.nl', (n) => n.map((x) => x.querySelector('.nl-name').textContent + ':' + x.querySelector('.muted').textContent));
  console.log('full view: Newsletters', senders.join(' | '));
  if (senders.length !== 2 || !/^Dense Discovery:3 emails/.test(senders[0])) errors.push(`Newsletters should list Dense Discovery first with 3 emails, got ${senders.join(', ')}`);
  const unsub = await p.$$eval('.nl a', (n) => n.map((a) => `${a.textContent}=${a.getAttribute('href')}|${a.target}|${a.rel}`));
  console.log('full view: unsubscribe links', unsub.join(' ; '));
  if (!unsub.some((u) => u.startsWith('Unsubscribe=https://densediscovery.example/') && u.includes('_blank|noopener'))) errors.push('the unsubscribe link should open the sender page in a new tab');
  if (!unsub.some((u) => u.includes('https://mail.google.com/mail/?view=cm&fs=1&to=leave%40takealot.example'))) errors.push('a mailto-only sender should get a Gmail compose link');
  await p.waitForTimeout(500);
  if (shots) await p.screenshot({ path: `${shots}/full-newsletters.png` });
  await p.click('#sidebar [data-box="today"]');
  await p.waitForSelector('#main .brief');
  await p.waitForTimeout(500);
  if (shots) await p.screenshot({ path: `${shots}/full-today.png` });
  await p.click('#sidebar [data-box="all"]');
  if (await p.$('#main [data-id="7"]')) errors.push('a snoozed email should not show in the inbox');
  await p.waitForTimeout(700);
  if (shots) await p.screenshot({ path: `${shots}/full-sidebar.png` });
  const head = await p.evaluate(() => { const r = document.querySelector('.rail .top').getBoundingClientRect(); const d = document.querySelector('.rail .day').getBoundingClientRect(); return { top: Math.round(r.height), day: Math.round(d.height), sort: document.querySelector('#sort').className }; });
  console.log('full view header', JSON.stringify(head));
  if (head.top > 60 || head.day > 110) errors.push(`the full view header should be compact, got ${JSON.stringify(head)}`);
  await p.click('#main [data-id="2"]');
  await p.waitForSelector('#detail:not([hidden]) .detail-subject');
  if (!(await p.isVisible('#main [data-id="1"]'))) errors.push('the list should stay visible with an email open');
  console.log('full view: open', await p.textContent('.detail-subject'), '| selected', await p.$$eval('li.sel', (n) => n.length));
  await p.keyboard.press('s');
  await p.waitForSelector('.pop .pop-item');
  await p.waitForTimeout(400);
  console.log('full view: snooze menu', await p.$$eval('.pop-item', (n) => n.map((x) => x.textContent).join(' | ')));
  if (shots) await p.screenshot({ path: `${shots}/full-snooze.png` });
  await p.keyboard.press('Escape');
  if (await p.isVisible('.pop')) errors.push('Escape should close the snooze menu');
  await p.click('#person-rule');
  await p.waitForSelector('.sheet');
  await p.waitForTimeout(400);
  if (shots) await p.screenshot({ path: `${shots}/full-rule.png` });
  await p.keyboard.press('Escape');
  if (await p.isVisible('.sheet')) errors.push('Escape should close the rule sheet');
  await p.keyboard.press('j');
  await p.waitForFunction(() => document.querySelector('.detail-subject')?.textContent !== 'Gallery venue walk-through');
  console.log('full view: j opens', await p.textContent('.detail-subject'));
  await p.waitForTimeout(700);
  if (shots) await p.screenshot({ path: `${shots}/full-email.png` });
  await p.close();
}
{
  const p = await ctx.newPage();
  await p.emulateMedia({ colorScheme: 'dark' });
  await p.setViewportSize({ width: 1400, height: 880 });
  p.on('pageerror', (e) => errors.push(`full view dark: ${e.message}`));
  await p.goto(`chrome-extension://${id}/panel.html?view=full`);
  await p.waitForSelector('.group');
  await p.waitForTimeout(700);
  if (shots) await p.screenshot({ path: `${shots}/full-dark.png` });
  await p.click('#sidebar [data-box="newsletters"]');
  await p.waitForTimeout(500);
  if (shots) await p.screenshot({ path: `${shots}/full-newsletters-dark.png` });
  await p.close();
}

// Settings opens inside the app: a screen with a back button in the side panel, and the left
// column turns into the list of settings in the full view.
{
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`settings in app: ${e.message}`));
  await p.setViewportSize({ width: 380, height: 760 });
  await p.goto(`chrome-extension://${id}/panel.html`);
  await p.waitForSelector('.group');
  await p.click('#settings');
  const frame = p.frameLocator('#settings-frame');
  await frame.locator('.home-row').first().waitFor();
  const rows = await frame.locator('.home-row').count();
  if (shots) await p.screenshot({ path: `${shots}/settings-panel-home.png` });
  await frame.locator('.home-row[href="#ai"]').click();
  await p.waitForFunction(() => document.querySelector('#settings-title')?.textContent === 'AI');
  if (shots) await p.screenshot({ path: `${shots}/settings-panel-ai.png` });
  await p.click('#settings-back');
  await p.waitForFunction(() => document.querySelector('#settings-title')?.textContent === 'Settings');
  await p.click('#settings-back');
  const closed = !(await p.$('#settings-host'));
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.goto(`chrome-extension://${id}/panel.html?view=full#settings/labels`);
  await p.waitForSelector('.set-account');
  const railOn = await p.textContent('#sidebar .mb.on');
  if (shots) { await p.waitForTimeout(800); await p.screenshot({ path: `${shots}/settings-full.png` }); }
  if (shots) {
    await p.goto(`chrome-extension://${id}/panel.html?view=full#settings/connect`);
    await p.waitForSelector('.set-account');
    await p.waitForTimeout(800);
    await p.screenshot({ path: `${shots}/settings-gmail.png` });
    await p.goto(`chrome-extension://${id}/panel.html?view=full#settings/labels`);
    await p.waitForSelector('.set-account');
  }
  await p.click('.set-back');
  const backToMail = await p.waitForSelector('#sidebar .mb[data-box]', { timeout: 4000 }).then(() => true, () => false);
  console.log('settings in app: rows', rows, 'closed', closed, 'rail', railOn?.trim(), 'back to mail', backToMail);
  if (rows < 8 || !closed || railOn?.trim() !== 'Labels' || !backToMail) errors.push('Settings did not open and close inside the app');
  await p.close();
}

// Pause and resume sorting from the panel.
{
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`pause: ${e.message}`));
  await p.setViewportSize({ width: 380, height: 760 });
  await p.goto(`chrome-extension://${id}/panel.html`);
  await p.waitForSelector('#import-pause');
  await p.click('#import-pause');
  await p.waitForSelector('#resume-sorting');
  const paused = await sw.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings.paused));
  const alarms = await sw.evaluate(() => chrome.alarms.getAll().then((a) => a.map((x) => x.name).sort().join()));
  if (shots) await p.screenshot({ path: `${shots}/paused.png` });
  await p.click('#resume-sorting');
  await p.waitForFunction(() => !document.querySelector('#resume-sorting'));
  const resumed = await sw.evaluate(() => chrome.storage.local.get('settings').then((s) => !s.settings.paused));
  console.log('pause: paused', paused, 'alarms while paused', alarms, 'resumed', resumed);
  if (!paused || alarms !== 'wake' || !resumed) errors.push('Pause and resume did not work');
  await p.close();
}

// The side panel's filters sit on one row; the arrow button brings the rest into view.
{
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 360, height: 700 });
  await p.goto(`chrome-extension://${id}/panel.html`);
  await p.waitForSelector('.group');
  const outOfView = () => p.$$eval('[role=tab]', (n) => n.filter((t) => { const r = t.getBoundingClientRect(); const box = t.parentElement.getBoundingClientRect(); return r.right > Math.min(innerWidth, box.right) + 1 || r.left < box.left - 1; }).length);
  const before = await outOfView();
  for (let i = 0; i < 6 && !(await p.$('#tabs-next[hidden]')); i++) { await p.click('#tabs-next'); await p.waitForTimeout(400); }
  const lastVisible = await p.$eval('[role=tab]:last-child', (t) => t.getBoundingClientRect().right <= t.parentElement.getBoundingClientRect().right + 1);
  console.log('panel tabs out of view at first', before, 'last reachable', lastVisible);
  if (!before || !lastVisible) errors.push('the side panel filters are not reachable with the arrow');
  await p.close();
}

// Settings: People rules under Rules.
{
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`options people: ${e.message}`));
  await p.setViewportSize({ width: 1100, height: 900 });
  await p.goto(`chrome-extension://${id}/options.html?standalone=1#rules`);
  await p.waitForSelector('.person-row');
  const people = await p.$$eval('.person-row input:not([type=checkbox])', (n) => n.map((x) => x.value));
  console.log('settings people', people.join(' | '));
  if (people.length !== 2) errors.push(`Settings should list 2 people rules, got ${people.length}`);
  await p.waitForTimeout(400);
  if (shots) await p.locator('#rules').screenshot({ path: `${shots}/options-people.png` });
  await p.close();
}

const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
console.log('badge', JSON.stringify(badge));
console.log(errors.length ? `ERRORS:\n${errors.join('\n')}` : 'no page errors');
await ctx.close();
process.exit(errors.length ? 1 : 0);
