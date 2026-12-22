// Updates for Morrow for Windows. The installer's updater looks at this public repo's releases.
// Morrow looks for an update by itself (soon after it opens, every 30 minutes, and when the PC
// wakes or the window opens) and on Check for Updates. It tells you once per version, and
// downloads it when you press Download. Restart to Update installs it; quitting installs it too.
// A look in the background is quiet: it shows no "Checking…" and no error if you're offline.

export const RELEASES_URL = 'https://github.com/lordjoshuamill/morrow/releases/latest';

const cleanNotes = (n) => (typeof n === 'string' ? n.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600) : '');

export function makeUpdates({ updater, packaged = true, current = '0.0.0', notify = () => {}, broadcast = () => {}, now = () => Date.now() }) {
  let state = { status: packaged ? 'idle' : 'dev', current, version: '', notes: '', percent: 0, checkedAt: 0, error: '' };
  let checking = null;
  let quiet = false;
  let lastLook = 0;
  let lookFailed = false;
  const told = new Set();
  const set = (patch) => { state = { ...state, ...patch }; broadcast(state); return state; };

  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = true;
  updater.on('checking-for-update', () => { if (!quiet) set({ status: 'checking', error: '' }); });
  updater.on('update-not-available', () => set({ status: 'latest', version: '', checkedAt: now() }));
  updater.on('update-available', (info = {}) => {
    set({ status: 'available', version: info.version || '', notes: cleanNotes(info.releaseNotes), checkedAt: now() });
    if (info.version && !told.has(info.version)) {
      told.add(info.version);
      notify({ title: `Morrow ${info.version} is available`, message: 'Click to open Morrow and download it.' });
    }
  });
  updater.on('download-progress', (p = {}) => set({ status: 'downloading', percent: Math.max(0, Math.min(100, Math.round(p.percent || 0))) }));
  updater.on('update-downloaded', (info = {}) => {
    set({ status: 'ready', version: info.version || state.version, notes: cleanNotes(info.releaseNotes) || state.notes, percent: 100 });
    notify({ title: `Morrow ${state.version} is ready`, message: 'Restart Morrow to finish updating.' });
  });
  updater.on('error', () => {
    if (quiet && state.status !== 'downloading') { lookFailed = true; return; }
    set({ status: 'error', error: state.status === 'downloading' ? 'download' : 'check', checkedAt: now() });
  });

  // While it downloads or waits to restart, there's nothing more to look for.
  const busy = () => ['downloading', 'ready'].includes(state.status);

  // { background: true } is the quiet look Morrow takes on its own. It still looks while an update
  // waits for Download, so a newer release than the one it found replaces it.
  async function check({ background = false } = {}) {
    if (state.status === 'dev' || busy()) return state;
    // You pressed Check during a quiet look: let it finish, then look where you can see it.
    if (checking) return !background && quiet ? checking.then(() => check()) : checking;
    if (!background && state.status === 'available') return state;
    quiet = background;
    lookFailed = false;
    if (!background) set({ status: 'checking', error: '' });
    checking = Promise.resolve()
      .then(() => updater.checkForUpdates())
      .catch(() => {
        lookFailed = true;
        // Offline in the background: it keeps what it showed before, and tries again soon.
        if (!background && state.status === 'checking') set({ status: 'error', error: 'check', checkedAt: now() });
      })
      .then(() => {
        // An updater that finds nothing and says nothing still counts as up to date.
        if (state.status === 'checking') set({ status: 'latest', checkedAt: now() });
        return state;
      })
      .finally(() => { checking = null; quiet = false; lastLook = now(); });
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

  // Looks in the background unless it looked in the last `gap` ms (on wake, unlock, window open).
  function poke(gap = 10 * 60 * 1000) {
    if (lastLook && now() - lastLook < gap) return Promise.resolve(state);
    return check({ background: true });
  }

  return { get: () => state, check, download, install, poke, lastLook: () => lastLook, lookFailed: () => lookFailed };
}

// Morrow's own schedule: a first look soon after it opens, then every `every` ms, or `retry` ms
// after a look that failed. The timer ticks each minute and compares clock times, so a PC that
// slept looks as soon as it wakes.
export function autoCheck(up, { first = 15 * 1000, every = 30 * 60 * 1000, retry = 5 * 60 * 1000, tick = 60 * 1000, now = () => Date.now(), setTimeout: st = setTimeout, setInterval: si = setInterval } = {}) {
  const due = () => !up.lastLook() || now() - up.lastLook() >= (up.lookFailed() ? retry : every);
  st(() => up.poke(0), first);
  si(() => { if (due()) up.poke(0); }, tick);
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
