// Updates for Morrow for Windows. The installer's updater looks at this public repo's releases.
// Morrow finds an update by itself every few hours and on Check for Updates, tells you, and
// downloads it when you press Download. Restart to Update installs it; quitting installs it too.

export const RELEASES_URL = 'https://github.com/lordjoshuamill/morrow/releases/latest';

const cleanNotes = (n) => (typeof n === 'string' ? n.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600) : '');

export function makeUpdates({ updater, packaged = true, current = '0.0.0', notify = () => {}, broadcast = () => {}, now = () => Date.now() }) {
  let state = { status: packaged ? 'idle' : 'dev', current, version: '', notes: '', percent: 0, checkedAt: 0, error: '' };
  let checking = null;
  const told = new Set();
  const set = (patch) => { state = { ...state, ...patch }; broadcast(state); return state; };

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => set({ status: 'checking', error: '' }));
  updater.on('update-not-available', () => set({ status: 'latest', version: '', checkedAt: now() }));
  updater.on('update-available', (info = {}) => {
    set({ status: 'available', version: info.version || '', notes: cleanNotes(info.releaseNotes), checkedAt: now() });
    if (info.version && !told.has(info.version)) {
      told.add(info.version);
      notify({ title: `Morrow ${info.version} is available`, message: 'Open Morrow to download it.' });
    }
  });
  updater.on('download-progress', (p = {}) => set({ status: 'downloading', percent: Math.max(0, Math.min(100, Math.round(p.percent || 0))) }));
  updater.on('update-downloaded', (info = {}) => {
    set({ status: 'ready', version: info.version || state.version, notes: cleanNotes(info.releaseNotes) || state.notes, percent: 100 });
    notify({ title: `Morrow ${state.version} is ready`, message: 'Restart Morrow to finish updating.' });
  });
  updater.on('error', () => set({ status: 'error', error: state.status === 'downloading' ? 'download' : 'check', checkedAt: now() }));

  const busy = () => ['checking', 'downloading', 'ready'].includes(state.status) || (state.status === 'available');

  async function check() {
    if (state.status === 'dev') return state;
    if (busy() && state.status !== 'checking') return state;
    if (checking) return checking;
    set({ status: 'checking', error: '' });
    checking = Promise.resolve()
      .then(() => updater.checkForUpdates())
      .catch(() => { if (state.status === 'checking') set({ status: 'error', error: 'check', checkedAt: now() }); })
      .then(() => {
        // An updater that finds nothing and says nothing still counts as up to date.
        if (state.status === 'checking') set({ status: 'latest', checkedAt: now() });
        return state;
      })
      .finally(() => { checking = null; });
    return checking;
  }

  async function download() {
    if (state.status === 'error' && state.error === 'download' && state.version) set({ status: 'available', error: '' });
    if (state.status !== 'available') return state;
    set({ status: 'downloading', percent: 0 });
    try { await updater.downloadUpdate(); } catch {
      if (state.status === 'downloading') set({ status: 'error', error: 'download' });
    }
    return state;
  }

  function install() {
    if (state.status !== 'ready') return false;
    updater.quitAndInstall(true, true);
    return true;
  }

  return { get: () => state, check, download, install };
}

// The words the tray menu shows for each state.
export function trayItems(s) {
  if (s.status === 'available') return [{ label: `Download Morrow ${s.version}`, op: 'download' }];
  if (s.status === 'downloading') return [{ label: `Downloading Morrow ${s.version} (${s.percent}%)`, enabled: false }];
  if (s.status === 'ready') return [{ label: `Restart to Update to ${s.version}`, op: 'install' }];
  if (s.status === 'checking') return [{ label: 'Checking for Updates…', enabled: false }];
  return [{ label: 'Check for Updates…', op: 'check' }];
}

// For tests of an uninstalled build only: pretends a newer version is out, and downloads nothing.
export async function fakeUpdater(version) {
  const { EventEmitter } = await import('node:events');
  const u = new EventEmitter();
  u.checkForUpdates = async () => { u.emit('checking-for-update'); u.emit('update-available', { version }); };
  u.downloadUpdate = async () => {
    for (const percent of [25, 60, 100]) { await new Promise((r) => setTimeout(r, 120)); u.emit('download-progress', { percent }); }
    u.emit('update-downloaded', { version });
  };
  u.quitAndInstall = () => {};
  return u;
}
