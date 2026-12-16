// Starts the built Windows app (on Linux, under a virtual screen) and checks that the worker runs,
// the pages talk to it, storage reaches every window, and the tray flyout shows what needs you.
// Run: cd desktop && node build.mjs && xvfb-run -a node test/smoke.mjs [screenshot dir]
import { _electron as electron } from '../../node_modules/playwright/index.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = process.argv[2];
const home = mkdtempSync(path.join(tmpdir(), 'morrow-desktop-'));
const errors = [];
const app = await electron.launch({
  executablePath: path.join(here, '..', 'node_modules', 'electron', 'dist', 'electron'),
  args: ['--no-sandbox', path.join(here, '..', 'build')],
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), MORROW_FAKE_UPDATE: '9.9.9' },
});
app.process().stderr.on('data', (d) => { const t = String(d); if (/Error|Uncaught/.test(t) && !/dbus|GPU|gpu|libva|Fontconfig|ALSA|xdg/i.test(t)) errors.push(`main: ${t.trim()}`); });
const watch = (p) => { p.on("pageerror", (e) => errors.push(`${p.url()}: ${e.message}\n${e.stack}`)); };
app.on('window', watch);
for (const w of app.windows()) watch(w);

const ok = (name, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) errors.push(name); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const findWin = async (part, tries = 40) => {
  for (let i = 0; i < tries; i++) { const w = app.windows().find((x) => x.url().includes(part)); if (w) return w; await wait(250); }
  return null;
};

const main = await findWin('panel.html');
ok('first start opens the app window', !!main);
await main.waitForLoadState('domcontentloaded');
await wait(1500);
ok('first start shows the welcome', /#welcome|welcome/.test(main.url()) || (await main.locator('iframe').count()) > 0);
if (shots) await main.screenshot({ path: `${shots}/desktop-welcome.png` });
const status = await main.evaluate(() => chrome.runtime.sendMessage({ type: 'status' }));
ok('pages reach the worker', status?.ok === true);
ok('Chrome AI is hidden on Windows', await main.evaluate(() => !!chrome.morrowDesktop));

const tray = await findWin('tray.html');
ok('tray flyout loads', !!tray);
await tray.evaluate(() => chrome.storage.local.set({
  settings: { account: 'you@example.com', onboarded: true },
  state: { lastRun: Date.now(), items: [
    { id: 'a', threadId: 'a', from: 'Mwila Banda', fromEmail: 'mwila@example.com', subject: 'Final logo files', status: 'needs_reply', priority: 'urgent', date: 3 },
    { id: 'b', threadId: 'b', from: 'Chanda Phiri', fromEmail: 'chanda@example.com', subject: 'Venue walk-through', status: 'needs_reply', draftId: 'd1', date: 2 },
    { id: 'c', threadId: 'c', from: 'Hostline', fromEmail: 'billing@hostline.example', subject: 'Invoice 4471', status: 'todo', date: 1 },
    { id: 'd', threadId: 'd', from: 'News', subject: 'Weekly', status: 'promotion', date: 4 },
  ] },
}));
await wait(500);
const rows = await tray.locator('.row').count();
ok('flyout lists what needs you (3 of 4)', rows === 3);
ok('urgent comes first', (await tray.locator('.row').first().textContent()).includes('Mwila'));
const back = await main.evaluate(() => chrome.storage.local.get('settings'));
ok('storage reaches every window', back.settings?.account === 'you@example.com');
if (shots) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('tray.html'))?.showInactive());
  await wait(600);
  await tray.screenshot({ path: `${shots}/desktop-tray.png`, omitBackground: true, timeout: 10000 }).catch((e) => console.log('tray screenshot skipped:', e.message.split('\n')[0]));
}

ok('the icons at the top of the left column do not overlap', await main.evaluate(() => {
  const boxes = [...document.querySelectorAll('.rail .top .app-mark, .rail .top .actions > :not([hidden])')].map((e) => e.getBoundingClientRect()).filter((r) => r.width);
  return boxes.length >= 3 && boxes.every((a, i) => boxes.slice(i + 1).every((b) => a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top || b.bottom <= a.top));
}));
ok('the logo opens the Morrow menu, with Quit', await main.evaluate(async () => {
  document.querySelector('.brand').click();
  await new Promise((r) => setTimeout(r, 100));
  const m = document.querySelector('.app-menu');
  const words = m ? [...m.querySelectorAll('.pop-item')].map((b) => b.textContent) : [];
  document.querySelector('.brand').click();
  return words.some((w) => w.startsWith('Quit Morrow')) && words.some((w) => w.startsWith('Check for updates')) && words.some((w) => w.startsWith('Settings'));
}));
ok('the tray has its menu inside, with Quit and Start with Windows', await tray.evaluate(() => !!document.querySelector('.menu #loginItem') && [...document.querySelectorAll('.menu .mi')].some((b) => /Quit Morrow/.test(b.textContent))));
// Updates: Check for Updates finds the pretend 9.9.9, the app and tray say so, Download shows
// progress, then both offer Restart to Update.
const before = await main.evaluate(() => morrowDesktop.updateInfo());
ok('updates start quiet', before?.status === 'idle' && before.current);
const found = await main.evaluate(() => morrowDesktop.checkUpdates());
ok('Check for Updates finds a new version', found?.status === 'available' && found.version === '9.9.9');
await wait(300);
ok('the app shows the update above Settings', await main.evaluate(() => {
  const c = document.querySelector('#update-card');
  return !!c && !c.hidden && c.textContent.includes('Morrow 9.9.9 is available') && c.textContent.includes('Download');
}));
await tray.evaluate(() => window.dispatchEvent(new Event('focus')));
ok('the tray flyout shows it too', await tray.evaluate(() => !document.querySelector('#update').hidden && document.querySelector('#updateBtn').textContent === 'Download'));
await main.evaluate(() => [...document.querySelectorAll('#update-card button')].find((b) => b.textContent === 'Download').click());
let sawProgress = false;
for (let i = 0; i < 30; i++) {
  const t = await main.evaluate(() => document.querySelector('#update-card')?.textContent || '');
  if (/Downloading Morrow 9\.9\.9/.test(t)) sawProgress = true;
  if (t.includes('Restart to Update')) break;
  await wait(100);
}
ok('download shows its progress', sawProgress);
ok('then the app offers Restart to Update', await main.evaluate(() => document.querySelector('#update-card').textContent.includes('Morrow 9.9.9 is ready')));
ok('and so does the tray', await tray.evaluate(() => document.querySelector('#updateBtn').textContent === 'Restart to Update'));
await main.evaluate(() => { location.hash = '#settings/updates'; });
await wait(1200);
const settingsFrame = main.frames().find((f) => f.url().includes('options.html'));
ok('Settings has an Updates section', !!settingsFrame && await settingsFrame.evaluate(() => !!document.querySelector('#updates') && document.querySelector('#updTitle').textContent.includes('9.9.9')));
if (shots) await main.screenshot({ path: `${shots}/desktop-updates.png` });
ok('Settings offers the Chrome extension', await settingsFrame.evaluate(() => document.querySelector('#chrome #getExtension')?.textContent.includes('Chrome Web Store')));
await main.evaluate(() => { location.hash = '#welcome'; });
await wait(1500);
const welcomeFrame = main.frames().find((f) => f.url().includes('welcome.html'));
if (welcomeFrame) await welcomeFrame.evaluate(() => { location.hash = '#chrome'; location.reload(); });
await wait(800);
const wf = main.frames().find((f) => f.url().includes('welcome.html'));
await wait(800);
ok('the welcome has a step for the Chrome extension', !!wf && await wf.evaluate(() => document.querySelector('h1')?.textContent === 'Add Morrow to Chrome' && !!document.querySelector('#getExtension')));
if (shots && welcomeFrame) await main.screenshot({ path: `${shots}/desktop-welcome-chrome.png` });


const auth = await main.evaluate(() => chrome.runtime.sendMessage({ type: 'detect' }).catch((e) => ({ error: String(e) })));
ok('quiet sign-in without a saved Google token says not connected', auth?.connected === false || auth?.ok === false || auth?.error);

await app.close();
console.log(errors.length ? `${errors.length} problem(s):\n${errors.join('\n')}` : 'no errors');
process.exit(errors.length ? 1 : 0);
