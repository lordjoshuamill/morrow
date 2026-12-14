// Morrow is one app: the full view is a single tab that Settings and the welcome open inside.

export const FULL_PATH = 'panel.html?view=full';

// Bring the full view forward (or open it) on the given #place. When replaceTabId is given and no
// full view is open yet, that tab becomes the full view instead of opening another one.
export async function openApp(hash = '', { replaceTabId = null } = {}) {
  const base = chrome.runtime.getURL(FULL_PATH);
  const url = base + hash;
  try {
    const open = (await chrome.runtime.getContexts({ contextTypes: ['TAB'] }))
      .filter((c) => c.documentUrl?.startsWith(base) && c.tabId !== -1 && c.tabId !== replaceTabId);
    if (open.length) {
      await chrome.tabs.update(open[0].tabId, { active: true, url });
      await chrome.windows.update(open[0].windowId, { focused: true });
      if (replaceTabId != null) await chrome.tabs.remove(replaceTabId).catch(() => {});
      return;
    }
  } catch { /* Fall through to a tab of our own. */ }
  if (replaceTabId != null) await chrome.tabs.update(replaceTabId, { url });
  else await chrome.tabs.create({ url });
}

// Settings and the welcome, opened on their own (from chrome://extensions, an old bookmark or the
// toolbar menu), move into the app. ?standalone=1 keeps a page on its own, for tests.
export async function moveIntoApp(hash) {
  const q = new URLSearchParams(location.search);
  if (q.get('embed') || q.get('standalone') || window.top !== window) return false;
  const tab = await chrome.tabs.getCurrent().catch(() => null);
  await openApp(hash, { replaceTabId: tab?.id ?? null });
  return true;
}
