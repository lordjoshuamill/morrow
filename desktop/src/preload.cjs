// Gives Morrow's pages the same small chrome.* surface they use in the extension, over IPC.
// Pages get no Node access: only these calls, and only to Morrow's own main process.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

const CHANNELS = ['morrow:message', 'morrow:storage-changed', 'morrow:badge', 'morrow:shown', 'morrow:update'];
const sync = ipcRenderer.sendSync('morrow:sync');

// The bridge passes plain data only. Listeners live in the page's own world (below), so a listener
// that returns a promise never has to cross the bridge.
contextBridge.exposeInMainWorld('morrowBridge', {
  sync,
  invoke: (channel, payload) => {
    if (!['morrow:msg', 'morrow:storage', 'morrow:desktop'].includes(channel)) throw new Error('Unknown channel');
    return ipcRenderer.invoke(channel, payload);
  },
  on: (channel, cb) => {
    if (!CHANNELS.includes(channel)) throw new Error('Unknown channel');
    ipcRenderer.on(channel, (_e, data) => { cb(data); });
  },
});

// Runs in the page's world. Chromium already has a window.chrome, so it is replaced here,
// before the page's own scripts run.
function install() {
  const b = window.morrowBridge;
  const event = () => {
    const fns = new Set();
    return { fns, addListener: (f) => fns.add(f), removeListener: (f) => fns.delete(f), hasListener: (f) => fns.has(f),
      fire: (...a) => { for (const f of fns) { try { f(...a); } catch (e) { console.error(e); } } } };
  };
  const onMessage = event();
  const onChanged = event();
  const badge = event();
  const shown = event();
  const update = event();
  b.on('morrow:update', (u) => { update.fire(u); });
  b.on('morrow:message', (msg) => { onMessage.fire(msg, {}, () => {}); });
  b.on('morrow:storage-changed', (d) => { onChanged.fire(d.changes, d.area); });
  b.on('morrow:badge', (t) => { badge.fire(t); });
  b.on('morrow:shown', () => { shown.fire(); });
  const area = (name) => ({
    get: (arg) => b.invoke('morrow:storage', { area: name, op: 'get', arg }),
    set: (arg) => b.invoke('morrow:storage', { area: name, op: 'set', arg }),
    remove: (arg) => b.invoke('morrow:storage', { area: name, op: 'remove', arg }),
  });
  const open = (hash = '') => b.invoke('morrow:desktop', { op: 'open', hash });
  const ev = (e) => ({ addListener: e.addListener, removeListener: e.removeListener, hasListener: e.hasListener });
  window.chrome = {
    morrowDesktop: true,
    runtime: {
      id: 'morrow-desktop',
      getURL: (p) => 'app://morrow/' + String(p).replace(/^\//, ''),
      getManifest: () => ({ version: b.sync.version, name: 'Morrow' }),
      sendMessage: (msg) => b.invoke('morrow:msg', msg),
      onMessage: ev(onMessage),
      openOptionsPage: () => open('#settings'),
      getContexts: async () => [],
    },
    storage: { local: area('local'), session: area('session'), onChanged: ev(onChanged) },
    identity: { getRedirectURL: () => b.sync.redirect },
    tabs: {
      create: ({ url }) => (String(url).startsWith('app://morrow/') ? open(new URL(url).hash) : b.invoke('morrow:desktop', { op: 'external', url })),
      update: async () => {}, remove: async () => {}, getCurrent: async () => null,
    },
    windows: { update: async () => {} },
    sidePanel: { open: () => open('') },
  };
  window.morrowDesktop = {
    open,
    hide: () => b.invoke('morrow:desktop', { op: 'hideFlyout' }),
    menu: () => b.invoke('morrow:desktop', { op: 'menu' }),
    sortNow: () => b.invoke('morrow:desktop', { op: 'sort' }),
    setPaused: (on) => b.invoke('morrow:desktop', { op: 'pause', url: on ? '1' : '' }),
    loginItem: () => b.invoke('morrow:desktop', { op: 'loginItem' }),
    setLoginItem: (on) => b.invoke('morrow:desktop', { op: 'setLoginItem', url: on ? '1' : '' }),
    quit: () => b.invoke('morrow:desktop', { op: 'quit' }),
    badge: () => b.sync.badge,
    onBadge: badge.addListener,
    onShown: shown.addListener,
    onUpdate: update.addListener,
    updateInfo: () => b.invoke('morrow:desktop', { op: 'updateInfo' }),
    restartToUpdate: () => b.invoke('morrow:desktop', { op: 'update' }),
    checkUpdates: () => b.invoke('morrow:desktop', { op: 'checkUpdates' }),
    downloadUpdate: () => b.invoke('morrow:desktop', { op: 'downloadUpdate' }),
    openReleases: () => b.invoke('morrow:desktop', { op: 'releases' }),
    setupOllama: () => b.invoke('morrow:desktop', { op: 'setupOllama' }),
  };
}
if (contextBridge.executeInMainWorld) contextBridge.executeInMainWorld({ func: install });
else webFrame.executeJavaScript(`(${install})()`);

// The window draws its own title bar: let the top bar drag the window, and keep room for Windows' buttons.
addEventListener('DOMContentLoaded', () => {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'app://morrow/desktop.css';
  document.head.append(link);
  document.documentElement.classList.add('desktop');
});
