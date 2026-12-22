// What Morrow for Windows says about updates, in one place for the app, Settings and the tray.
// `s` is the updater's state from desktop/src/updates.js.

const at = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');

export function updateText(s = {}) {
  const cur = s.current ? `Morrow ${s.current}` : 'Morrow';
  switch (s.status) {
    case 'dev': return { title: 'Updates', detail: 'Updates work in the installed app.' };
    case 'checking': return { title: 'Checking for updates…', detail: `You have ${cur}.`, busy: true };
    case 'latest': return { title: "You're up to date", detail: `${cur} is the newest version.${s.checkedAt ? ` Checked at ${at(s.checkedAt)}.` : ''}`, action: 'check', label: 'Check for Updates' };
    case 'available': return { title: `Morrow ${s.version} is available`, detail: `You have ${cur}. It downloads in the background.`, action: 'download', label: 'Download', found: true };
    case 'downloading': return { title: `Downloading Morrow ${s.version}`, detail: `${s.percent || 0}% done.`, busy: true, progress: s.percent || 0, found: true };
    case 'ready': return { title: `Morrow ${s.version} is ready`, detail: 'Morrow closes and opens again in a few seconds.', action: 'install', label: 'Restart to Update', found: true };
    case 'error':
      return s.error === 'download'
        ? { title: `Couldn't download Morrow ${s.version}`.replace(/ $/, ''), detail: 'Check your connection and try again, or get it from GitHub.', action: 'download', label: 'Try Again', alt: 'releases', altLabel: 'Open GitHub', found: !!s.version }
        : { title: "Couldn't check for updates", detail: 'Check your connection and try again, or get the newest version from GitHub.', action: 'check', label: 'Try Again', alt: 'releases', altLabel: 'Open GitHub' };
    default: return { title: cur, detail: 'Morrow looks for updates on its own and tells you when one is out.', action: 'check', label: 'Check for Updates' };
  }
}

// Runs a button's action through the desktop bridge.
export function runUpdateAction(action, d = globalThis.morrowDesktop) {
  if (!d) return undefined;
  if (action === 'check') return d.checkUpdates();
  if (action === 'download') return d.downloadUpdate();
  if (action === 'install') return d.restartToUpdate();
  if (action === 'releases') return d.openReleases();
  return undefined;
}
