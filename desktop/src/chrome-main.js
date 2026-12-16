// The parts of Chrome's extension APIs that Morrow's worker uses, built for the Windows app's main
// process. The worker code runs unchanged: storage is a JSON file, alarms are timers, the toolbar
// badge is the tray badge, notifications are Windows notifications, and messages go over IPC.

export function makeEvent() {
  const fns = new Set();
  return {
    addListener: (f) => fns.add(f),
    removeListener: (f) => fns.delete(f),
    hasListener: (f) => fns.has(f),
    listeners: () => [...fns],
    dispatch: (...a) => { for (const f of [...fns]) { try { f(...a); } catch (e) { console.error(e); } } },
  };
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

// One storage area. load/save are passed in, so tests can keep it in memory.
export function makeArea(name, { load = () => ({}), save = () => {}, onChanged }) {
  let data = load() || {};
  const pick = (keys) => {
    if (keys == null) return clone(data);
    if (typeof keys === 'string') return keys in data ? { [keys]: clone(data[keys]) } : {};
    if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, clone(data[k])]));
    return Object.fromEntries(Object.entries(keys).map(([k, d]) => [k, k in data ? clone(data[k]) : d]));
  };
  const area = {
    async get(keys) { return pick(keys); },
    async set(items) {
      const changes = {};
      for (const [k, v] of Object.entries(items || {})) {
        changes[k] = { oldValue: clone(data[k]), newValue: clone(v) };
        data[k] = clone(v);
      }
      save(data);
      if (Object.keys(changes).length) onChanged(changes, name);
    },
    async remove(keys) {
      const changes = {};
      for (const k of [].concat(keys)) if (k in data) { changes[k] = { oldValue: data[k] }; delete data[k]; }
      save(data);
      if (Object.keys(changes).length) onChanged(changes, name);
    },
    async clear() { await area.remove(Object.keys(data)); },
    setAccessLevel: async () => {},
  };
  return area;
}

// Alarms as timers. A periodic alarm keeps firing until it is cleared, like Chrome's.
export function makeAlarms({ now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  const onAlarm = makeEvent();
  const all = new Map();
  const arm = (a) => {
    a.timer = setTimer(() => {
      const fired = { name: a.name, scheduledTime: a.scheduledTime, periodInMinutes: a.periodInMinutes };
      if (a.periodInMinutes) { a.scheduledTime = now() + a.periodInMinutes * 60000; arm(a); } else all.delete(a.name);
      onAlarm.dispatch(fired);
    }, Math.max(0, a.scheduledTime - now()));
  };
  const clear = (name) => { const a = all.get(name); if (!a) return false; clearTimer(a.timer); all.delete(name); return true; };
  return {
    onAlarm,
    async create(name, info = {}) {
      if (typeof name === 'object') { info = name; name = ''; }
      clear(name);
      const delay = info.when ? info.when - now() : (info.delayInMinutes ?? info.periodInMinutes ?? 0) * 60000;
      const a = { name, scheduledTime: now() + Math.max(0, delay), periodInMinutes: info.periodInMinutes };
      all.set(name, a);
      arm(a);
    },
    async get(name) { const a = all.get(name); return a ? { name: a.name, scheduledTime: a.scheduledTime, periodInMinutes: a.periodInMinutes } : undefined; },
    async getAll() { return [...all.values()].map((a) => ({ name: a.name, scheduledTime: a.scheduledTime, periodInMinutes: a.periodInMinutes })); },
    async clear(name = '') { return clear(name); },
    async clearAll() { for (const n of [...all.keys()]) clear(n); return true; },
  };
}

// Deliver one message to every listener, the way Chrome does: the first listener that answers wins,
// and a listener that returns true answers later through sendResponse.
export function deliver(event, msg, sender = {}) {
  return new Promise((resolve) => {
    let waiting = false;
    let done = false;
    const answer = (v) => { if (!done) { done = true; resolve(v); } };
    for (const f of event.listeners()) {
      let r;
      try { r = f(msg, sender, answer); } catch (e) { console.error(e); continue; }
      if (r === true) waiting = true;
      else if (r && typeof r.then === 'function') { waiting = true; r.then(answer, () => answer(undefined)); }
    }
    if (!waiting) answer(undefined);
  });
}

export function makeChrome({ version, readFile, writeFile, appUrl, desktop }) {
  const onChanged = makeEvent();
  const fire = (changes, area) => { onChanged.dispatch(changes, area); desktop.storageChanged?.(changes, area); };
  let timer = null;
  let pending = null;
  const persist = (data) => { pending = data; clearTimeout(timer); timer = setTimeout(() => { writeFile(pending); pending = null; }, 150); };
  const local = makeArea('local', { load: readFile, save: persist, onChanged: fire });
  const session = makeArea('session', { onChanged: fire });
  const onMessage = makeEvent();
  const alarms = makeAlarms();
  const notifyClicked = makeEvent();
  const chrome = {
    morrowDesktop: true,
    storage: { local, session, onChanged, flush: () => { if (pending) { writeFile(pending); pending = null; } } },
    alarms,
    runtime: {
      id: 'morrow-desktop',
      onMessage,
      onInstalled: makeEvent(),
      onStartup: makeEvent(),
      lastError: undefined,
      getManifest: () => ({ version, name: 'Morrow' }),
      getURL: (p) => appUrl(p),
      getContexts: async () => [],
      openOptionsPage: async () => desktop.openApp('#settings'),
      // The worker talks to its hidden AI page, or to every open window.
      sendMessage: async (msg) => (msg?.target === 'offscreen' ? desktop.offscreen(msg) : desktop.broadcast(msg)),
    },
    identity: {
      getRedirectURL: () => 'http://127.0.0.1/',
      launchWebAuthFlow: (opts) => desktop.launchWebAuthFlow(opts),
    },
    action: {
      setBadgeText: async ({ text }) => desktop.setBadge(text || ''),
      setBadgeBackgroundColor: async () => {},
      setTitle: async () => {},
    },
    notifications: {
      onClicked: notifyClicked,
      create: async (id, opts) => { const nid = typeof id === 'string' ? id : `n${Date.now()}`; desktop.notify(nid, typeof id === 'string' ? opts : id, () => notifyClicked.dispatch(nid)); return nid; },
      clear: async () => true,
    },
    tabs: {
      create: async ({ url }) => desktop.openUrl(url),
      update: async (_id, { url } = {}) => url && desktop.openUrl(url),
      remove: async () => {},
      getCurrent: async () => null,
    },
    windows: { update: async () => desktop.showMain() },
    sidePanel: { setPanelBehavior: async () => {}, open: async () => desktop.showMain() },
    offscreen: { hasDocument: async () => true, createDocument: async () => {} },
    declarativeNetRequest: { updateDynamicRules: async () => {} },
  };
  return chrome;
}
