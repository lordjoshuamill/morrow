// Morrow for Windows: the extension's worker and pages in a desktop app that lives in the tray,
// so Morrow keeps sorting with Chrome closed. Closing the window hides it; Quit is in the tray menu.
import { app, BrowserWindow, Tray, Menu, ipcMain, protocol, net, shell, Notification, safeStorage, screen, dialog, nativeTheme, powerMonitor } from 'electron';
import { makeMcpServer, writeBridge } from './mcp-server.js';
import { makePhoneServer, localAddresses } from './phone-server.js';
import { makeLinkServer } from './link-server.js';
import { linkCode } from '../../src/lib/link.js';
import QRCode from 'qrcode';
import os from 'node:os';
import { pairingText, PHONE_PORT } from '../../src/lib/phone.js';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { makeChrome, deliver } from './chrome-main.js';
import { makeAuth, readClientFile } from './oauth.js';
import { offscreen } from './offscreen.js';
import electronUpdater from 'electron-updater';
import { makeUpdates, autoCheck, trayItems, RELEASES_URL, fakeUpdater } from './updates.js';
import { makeOllamaSetup } from './ollama-setup.js';
const { autoUpdater } = electronUpdater;

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, 'app');
const ICONS = path.join(here, 'icons');
const HOST = 'app://morrow/';
const appUrl = (p = '') => HOST + String(p).replace(/^\//, '');
const hidden = process.argv.includes('--hidden');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId('com.morrow.desktop');

let main = null;
let flyout = null;
let tray = null;
let quitting = false;
let badge = '';

const userFile = (name) => path.join(app.getPath('userData'), name);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(v)); fs.renameSync(f + '.tmp', f); };

// Google's refresh token, encrypted with Windows' own protection for this user.
const tokenStore = {
  async get() {
    try {
      const buf = fs.readFileSync(userFile('google.bin'));
      return JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(buf) : buf.toString('utf8'));
    } catch { return null; }
  },
  async set(v) {
    const f = userFile('google.bin');
    if (!v) { fs.rmSync(f, { force: true }); return; }
    const text = JSON.stringify(v);
    fs.writeFileSync(f, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text));
  },
};
// Morrow's Google sign-in for Windows. A build can carry it; otherwise Morrow asks once for the
// file Google Cloud gives for the Desktop app client, and keeps it encrypted for this user only.
const sealed = (name) => ({
  get() { try { const b = fs.readFileSync(userFile(name)); return JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString('utf8')); } catch { return null; } },
  set(v) { const t = JSON.stringify(v); fs.writeFileSync(userFile(name), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(t) : Buffer.from(t)); },
});
const clientFile = sealed('google-client.bin');
async function getClient(interactive) {
  const built = readJson(path.join(here, 'google-client.json'), null);
  if (built?.clientId) return built;
  const saved = clientFile.get();
  if (saved?.clientId || !interactive) return saved;
  // Builds from GitHub carry the sign-in, so this only shows in a copy built without it.
  const win = main && !main.isDestroyed() ? main : undefined;
  const ask = await dialog.showMessageBox(win, {
    type: 'info', title: 'Connect Gmail', buttons: ['Choose File…', 'Cancel'], defaultId: 0, cancelId: 1,
    message: 'This copy of Morrow needs its Google sign-in file',
    detail: 'Copies of Morrow from GitHub sign in on their own. This one was built without that, so choose the JSON file from the Morrow for Windows client in Google Cloud, under APIs & Services, Credentials. You only do this once.',
  });
  if (ask.response !== 0) return null;
  const pick = await dialog.showOpenDialog(win, {
    title: 'Choose Morrow’s Google sign-in file',
    message: 'Pick the file you downloaded from Google Cloud for Morrow for Windows. Its name starts with client_secret.',
    buttonLabel: 'Use This File',
    properties: ['openFile'],
    filters: [{ name: 'Google sign-in file', extensions: ['json'] }],
  });
  if (pick.canceled || !pick.filePaths[0]) return null;
  const c = readClientFile(fs.readFileSync(pick.filePaths[0], 'utf8'));
  clientFile.set(c);
  return c;
}
const auth = makeAuth({ client: getClient, store: tokenStore, openExternal: (u) => shell.openExternal(u) });

// Updates: see updates.js. The tray, the tray flyout and the app all show the same state.
const FAKE_UPDATE = !app.isPackaged && process.env.MORROW_FAKE_UPDATE;
const updates = makeUpdates({
  updater: FAKE_UPDATE ? await fakeUpdater(FAKE_UPDATE) : autoUpdater,
  packaged: app.isPackaged || !!FAKE_UPDATE,
  current: app.getVersion(),
  notify: (n) => desktop.notify('morrow-update', n, () => openApp('#settings/updates')),
  broadcast: (s) => { toFrames('morrow:update', s); refreshTray(); },
});
autoUpdater.logger = { info: () => {}, warn: (m) => console.warn(String(m)), error: (m) => console.warn(String(m)), debug: () => {} };

// Free AI for people without it: start Ollama, or download and open its installer.
const ollamaSetup = makeOllamaSetup({
  fetchImpl: (url) => net.fetch(url),
  tempDir: app.getPath('temp'),
  openPath: (f) => shell.openPath(f),
  progress: (p) => toFrames('morrow:message', { type: 'ollamaSetup', ...p }),
});

function restartToUpdate() {
  if (updates.get().status !== 'ready') return;
  quitting = true;
  updates.install();
}

// Send to every page and every frame in it, so Settings in its frame hears storage changes too.
function toFrames(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    try { for (const f of w.webContents.mainFrame.framesInSubtree) f.send(channel, payload); } catch { /* Window closing. */ }
  }
}

const shown = new Set();
const desktop = {
  storageChanged: (changes, area) => toFrames('morrow:storage-changed', { changes, area }),
  broadcast: async (msg) => { toFrames('morrow:message', msg); return undefined; },
  offscreen,
  launchWebAuthFlow: (opts) => auth.launchWebAuthFlow(opts),
  setBadge: (text) => { badge = text; refreshTray(); toFrames('morrow:badge', text); },
  notify: (id, opts, onClick) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title: opts?.title || 'Morrow', body: opts?.message || '', icon: path.join(ICONS, 'icon128.png'), silent: false });
    // Hold on to it until it's gone, or Windows can lose the click.
    shown.add(n);
    const done = () => shown.delete(n);
    n.on('click', () => { done(); onClick(); showMain(); });
    n.on('close', done);
    n.on('failed', done);
    n.show();
  },
  openUrl: (url) => {
    if (String(url).startsWith(HOST)) return openApp(new URL(url).hash, url);
    if (/^https:\/\//.test(url)) return shell.openExternal(url);
  },
  openApp: (hash) => openApp(hash),
  showMain: () => showMain(),
};

globalThis.self ||= globalThis;
globalThis.addEventListener ||= () => {};
const chrome = makeChrome({
  version: app.getVersion(),
  readFile: () => readJson(userFile('storage.json'), {}),
  writeFile: (data) => writeJson(userFile('storage.json'), data),
  appUrl,
  desktop,
});
globalThis.chrome = chrome;

// Windows' own minimize, maximize and close buttons follow light and dark mode, so they stay visible.
const overlay = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#ededf0' : '#1d1d1f', height: 44 });
nativeTheme.on('updated', () => {
  if (main && !main.isDestroyed()) {
    main.setTitleBarOverlay?.(overlay());
    main.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0b0b0d' : '#f5f5f7');
  }
});

function createMain() {
  main = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600, show: false,
    title: 'Morrow', icon: path.join(ICONS, 'icon256.png'), backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0b0d' : '#f5f5f7',
    titleBarStyle: 'hidden', titleBarOverlay: overlay(),
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegrationInSubFrames: true, spellcheck: true },
  });
  main.on('close', (e) => { if (!quitting) { e.preventDefault(); main.hide(); } });
  main.webContents.setWindowOpenHandler(({ url }) => { desktop.openUrl(url); return { action: 'deny' }; });
  main.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(HOST)) { e.preventDefault(); desktop.openUrl(url); } });
  main.loadURL(appUrl('panel.html?view=full'));
}

function showMain() {
  if (!main || main.isDestroyed()) createMain();
  const go = () => { if (main.isMinimized()) main.restore(); main.show(); main.focus(); };
  if (main.webContents.isLoading()) main.once('ready-to-show', go); else go();
  // Opening Morrow looks for an update too, if it hasn't looked in the last 10 minutes.
  if (app.isPackaged) updates.poke();
}

function openApp(hash = '', url) {
  if (!main || main.isDestroyed()) createMain();
  const target = url || appUrl(`panel.html?view=full${hash || ''}`);
  const now = main.webContents.getURL();
  if (now.startsWith(appUrl('panel.html')) && hash) main.webContents.executeJavaScript(`location.hash = ${JSON.stringify(hash)}`).catch(() => {});
  else if (!now.startsWith(target)) main.loadURL(target);
  showMain();
}

// The tray: click for the Up next flyout, right-click for the menu with Quit.
function createFlyout() {
  flyout = new BrowserWindow({
    width: 360, height: 640, show: false, frame: false, resizable: false, movable: false, skipTaskbar: true,
    alwaysOnTop: true, transparent: true, backgroundColor: '#00000000', hasShadow: false, focusable: true,
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  flyout.on('blur', () => flyout.hide());
  flyout.loadURL(appUrl('tray.html'));
}

function toggleFlyout() {
  if (!flyout || flyout.isDestroyed()) createFlyout();
  if (flyout.isVisible()) return flyout.hide();
  const b = tray.getBounds();
  const area = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
  const { width, height } = flyout.getBounds();
  const x = Math.min(Math.max(area.x + 8, Math.round(b.x + b.width / 2 - width / 2)), area.x + area.width - width - 8);
  const y = b.y > area.y + area.height / 2 ? area.y + area.height - height - 8 : area.y + 8;
  flyout.setPosition(x, y, false);
  flyout.webContents.send('morrow:shown');
  flyout.show();
  flyout.focus();
}

async function settingsNow() { return (await chrome.storage.local.get('settings')).settings || {}; }

async function trayMenu() {
  const s = await settingsNow();
  const state = (await chrome.storage.local.get('state')).state || {};
  const need = (state.items || []).filter((i) => !i.archived && !i.done && ['needs_reply', 'todo'].includes(i.status)).length;
  const status = !s.account ? 'Not connected to Gmail' : s.paused ? 'Sorting is paused' : `Morrow is sorting · ${need} need you`;
  const doUpdate = { check: () => { openApp('#settings/updates'); updates.check(); }, download: () => updates.download(), install: restartToUpdate };
  const upItems = trayItems(updates.get()).map(({ label, op, enabled }) => ({ label, enabled: enabled !== false, click: op ? doUpdate[op] : undefined }));
  // A found update sits at the top; otherwise Check for Updates sits by Settings.
  const found = ['available', 'downloading', 'ready'].includes(updates.get().status);
  return Menu.buildFromTemplate([
    { label: status, enabled: false },
    ...(found ? upItems : []),
    { type: 'separator' },
    { label: 'Start Review', click: () => openApp('#review') },
    { label: 'Open Morrow', click: () => showMain() },
    { label: 'Sort New Mail Now', enabled: !!s.account && !s.paused, click: () => deliver(chrome.runtime.onMessage, { type: 'sort' }) },
    { type: 'separator' },
    { label: 'Pause Sorting', type: 'checkbox', checked: !!s.paused, click: (i) => deliver(chrome.runtime.onMessage, { type: 'pause', paused: i.checked }) },
    { label: 'Start with Windows', type: 'checkbox', checked: app.getLoginItemSettings().openAtLogin, click: (i) => app.setLoginItemSettings({ openAtLogin: i.checked, args: ['--hidden'] }) },
    { type: 'separator' },
    { label: 'Settings…', click: () => openApp('#settings') },
    ...(found ? [] : upItems),
    { label: 'Quit Morrow', click: () => { quitting = true; app.quit(); } },
  ]);
}

function refreshTray() {
  if (!tray) return;
  // A found update puts the dot on the tray icon too, and says so when you point at it.
  const u = updates.get();
  const upd = u.status === 'ready' ? `Morrow ${u.version} is ready to install` : ['available', 'downloading'].includes(u.status) ? `Morrow ${u.version} is available` : '';
  tray.setToolTip([badge ? `Morrow · ${badge} new` : 'Morrow', upd].filter(Boolean).join('\n'));
  tray.setImage(path.join(ICONS, badge || upd ? 'tray-dot.png' : 'tray.png'));
}

function ipc() {
  ipcMain.handle('morrow:msg', async (e, msg) => {
    if (msg?.type === 'disconnect') await auth.signOut();
    if (msg?.type === 'signOut') await auth.signOut((await settingsNow()).account);
    return deliver(chrome.runtime.onMessage, msg, { url: e.senderFrame?.url || '' });
  });
  ipcMain.handle('morrow:storage', (_e, { area, op, arg }) => {
    const a = chrome.storage[area === 'session' ? 'session' : 'local'];
    if (!['get', 'set', 'remove', 'clear'].includes(op)) throw new Error('Unknown storage call');
    return a[op](arg);
  });
  ipcMain.on('morrow:sync', (e) => { e.returnValue = { version: app.getVersion(), redirect: chrome.identity.getRedirectURL(), badge }; });
  ipcMain.handle('morrow:desktop', async (_e, { op, hash, url }) => {
    if (op === 'open') { flyout?.hide(); openApp(hash || ''); }
    else if (op === 'hideFlyout') flyout?.hide();
    else if (op === 'update') restartToUpdate();
    else if (op === 'updateInfo') return updates.get();
    else if (op === 'checkUpdates') return updates.check();
    else if (op === 'downloadUpdate') return updates.download();
    else if (op === 'releases') shell.openExternal(RELEASES_URL);
    else if (op === 'setupOllama') return ollamaSetup.start();
    else if (op === 'menu') tray.popUpContextMenu(await trayMenu());
    else if (op === 'loginItem') return app.getLoginItemSettings().openAtLogin;
    else if (op === 'setLoginItem') { app.setLoginItemSettings({ openAtLogin: !!url, args: ['--hidden'] }); return app.getLoginItemSettings().openAtLogin; }
    else if (op === 'sort') { flyout?.hide(); return deliver(chrome.runtime.onMessage, { type: 'sort' }); }
    else if (op === 'pause') return deliver(chrome.runtime.onMessage, { type: 'pause', paused: !!url });
    else if (op === 'quit') { quitting = true; app.quit(); }
    else if (op === 'external' && /^https:\/\//.test(String(url || ''))) shell.openExternal(url);
  });
}

// Other AI apps (MCP): served on 127.0.0.1 while AI apps are on in Settings.
const mcpServer = makeMcpServer({ log: (t) => console.warn(t) });
async function syncMcp() {
  const { settings } = await chrome.storage.local.get('settings');
  return mcpServer.sync(settings?.mcp || {});
}
function startMcp() {
  globalThis.morrowMcpInfo = () => {
    let bridge = '';
    try { bridge = writeBridge(app.getPath('userData')); } catch { /* Settings shows the HTTP way only. */ }
    return { available: true, running: mcpServer.running(), bridge, exe: process.execPath };
  };
  syncMcp().catch(() => {});
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && c.settings && JSON.stringify(c.settings.oldValue?.mcp) !== JSON.stringify(c.settings.newValue?.mcp)) syncMcp().catch(() => {});
  });
}

// Phone link: Morrow for iPhone reaches this computer over Tailscale or Wi-Fi, when on in Settings.
const phoneServer = makePhoneServer({ log: (t) => console.warn(t) });
async function syncPhone() {
  const { settings } = await chrome.storage.local.get('settings');
  return phoneServer.sync(settings?.phone || {});
}
function startPhone() {
  globalThis.morrowPhoneInfo = async () => {
    const { settings } = await chrome.storage.local.get('settings');
    const key = settings?.phone?.key || '';
    const hosts = localAddresses();
    const text = key && hosts.length ? pairingText({ hosts, port: PHONE_PORT, key, name: os.hostname() }) : '';
    const qr = text ? await QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1d1d1fff', light: '#ffffffff' } }) : '';
    return { available: true, running: phoneServer.running(), hosts, tailscale: hosts.some((h) => h.startsWith('100.')), text, qr };
  };
  syncPhone().catch(() => {});
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && c.settings && JSON.stringify(c.settings.oldValue?.phone) !== JSON.stringify(c.settings.newValue?.phone)) syncPhone().catch(() => {});
  });
}

// Link: the Chrome extension on this computer shares what you did with this app, when on in Settings.
const linkServer = makeLinkServer({ log: (t) => console.warn(t) });
async function syncLink() {
  const { settings } = await chrome.storage.local.get('settings');
  return linkServer.sync(settings?.chromeLink || {});
}
function startLink() {
  globalThis.morrowLinkInfo = async () => {
    const { settings } = await chrome.storage.local.get('settings');
    return { available: true, running: linkServer.running(), code: linkCode(settings?.chromeLink?.key || '') };
  };
  syncLink().catch(() => {});
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && c.settings && JSON.stringify(c.settings.oldValue?.chromeLink) !== JSON.stringify(c.settings.newValue?.chromeLink)) syncLink().catch(() => {});
  });
}

app.on('second-instance', () => showMain());
app.on('before-quit', () => { quitting = true; chrome.storage.flush(); });
app.on('window-all-closed', () => { /* Stay in the tray. */ });

app.whenReady().then(async () => {
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const file = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname)));
    if (!file.startsWith(ROOT + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  ipc();
  const first = !fs.existsSync(userFile('storage.json'));
  if (first) app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
  await import('./worker.js');
  startMcp();
  startPhone();
  startLink();
  tray = new Tray(path.join(ICONS, 'tray.png'));
  refreshTray();
  tray.on('click', toggleFlyout);
  // One menu for both clicks: everything lives in the flyout, so there's never a second pop-up.
  tray.on('right-click', toggleFlyout);
  createFlyout();
  if (first) chrome.runtime.onInstalled.dispatch({ reason: 'install' });
  else chrome.runtime.onStartup.dispatch();
  if (!hidden && !first) showMain();
  if (app.isPackaged) {
    // Morrow looks for updates on its own, so a new release shows up without Check for Updates.
    autoCheck(updates);
    // After sleep or a locked screen, give the network a moment, then look if it's been a while.
    const later = () => setTimeout(() => updates.poke(), 20 * 1000);
    powerMonitor.on('resume', later);
    powerMonitor.on('unlock-screen', later);
  }
});
