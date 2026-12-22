// Link: the Chrome extension, Morrow for Windows and Morrow for iPhone keep one record of what you
// did, so nothing has to be done twice. Morrow for Windows holds the record. The Chrome extension
// reaches it on this computer only (127.0.0.1, LINK_PORT), with the key from the link code; the
// iPhone reaches it through Phone link. Each of them pulls what changed, merges it with its own
// copy and sends back what Windows hasn't got.
//
// What is shared: Morrow's sorted list (status, done, archived, snoozed, drafts, summaries), Waiting,
// the Screener's choices, what Morrow learned from your fixes, promises, which mail is already
// sorted, which you opened, and the settings you make by hand (rules, people, labels, voice and so
// on). What isn't: each app's AI and keys, its Google sign-in, Pause and its schedule.
// Nothing here sends, deletes or forwards mail: it only moves Morrow's own notes between its apps.
import { withDefaults } from './settings.js';
import { trimMap } from './run.js';
import { KEEP_STATUS_FIXES, KEEP_DRAFT_FIXES } from './smart.js';

export const LINK_PORT = 47825;
export const LINK_PREFIX = 'morrow-link:';
const KEY = /^[0-9a-f]{64}$/;

// The settings you make by hand. Each app's AI, keys, account and schedule stay its own.
export const SHARED_SETTINGS = [
  'instructions', 'rules', 'people', 'standing', 'voice', 'statusLabels', 'smartLabels',
  'autoArchive', 'screener', 'newsletters', 'draftLanguage', 'myLanguage', 'followUps', 'followUpDays', 'undoSeconds',
  'digestTime', 'briefAI', 'readAttachments', 'promises', 'meetingBriefs', 'imageSenders', 'loadImages',
  'showLogos', 'learnFromFixes', 'importDays', 'tourDone', 'styleSkipped',
];

// Fields of a list item that only mean something in the app that set them.
const LOCAL_ITEM = ['fromPc', 'seen', 'unsorted'];
const MAX_CHANGES = 3000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

// ---------- The link code ----------

export const linkCode = (key) => (KEY.test(key || '') ? `${LINK_PREFIX}${key}` : '');
export function parseLinkCode(text = '') {
  const t = String(text).trim().replace(/^["']|["']$/g, '');
  const key = t.startsWith(LINK_PREFIX) ? t.slice(LINK_PREFIX.length) : t;
  return KEY.test(key) ? key : '';
}

// Constant-time compare, so the key can't be guessed a letter at a time.
function same(a = '', b = '') {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// The Chrome extension's requests: from this computer, with the key, and from Chrome's extension
// pages only. A web page always sends its own Origin, so no website can get in.
export function linkAllowed({ remote, origin, auth } = {}, key = '') {
  if (!KEY.test(key)) return false;
  let r = String(remote || '').toLowerCase();
  if (r.startsWith('::ffff:')) r = r.slice(7);
  if (r !== '127.0.0.1' && r !== '::1') return false;
  if (origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(String(origin))) return false;
  const m = String(auth || '').match(/^Bearer ([0-9a-f]{64})$/);
  return !!m && same(m[1], key);
}

// ---------- Linking by itself ----------
// Morrow's own Chrome extension: the copy from the Chrome Web Store, and the zip loaded unpacked
// (its ID is fixed by the key in manifest.json). Chrome sets the Origin of an extension's requests
// itself, so no web page and no other extension can claim to be one of these.
export const MORROW_EXTENSION_IDS = ['emidhhjdgginefeklmlklcpamdihkaio', 'fnjgbdkicgcibojcohcoolcnlgjmfkmb'];

// Asking for the key with no key: only Morrow's own extension, on this computer. A program on this
// computer could pretend, but such a program can already read Morrow's files.
export function pairAllowed({ remote, origin } = {}) {
  let r = String(remote || '').toLowerCase();
  if (r.startsWith('::ffff:')) r = r.slice(7);
  if (r !== '127.0.0.1' && r !== '::1') return false;
  const m = String(origin || '').match(/^chrome-extension:\/\/([a-p]{32})$/);
  return !!m && MORROW_EXTENSION_IDS.includes(m[1]);
}

// Windows hands the key over when the extension has a Gmail account open that this app has too.
export function pairFor(settings = {}, account = '') {
  const acct = String(account || '').toLowerCase().trim();
  const key = settings.chromeLink?.key || '';
  if (!settings.chromeLink?.on || !KEY.test(key)) return { ok: false, code: 'off', error: 'The link is off in Morrow for Windows' };
  const mine = [settings.account, ...(settings.accounts || []).map((a) => a?.email)].filter(Boolean).map((e) => String(e).toLowerCase());
  if (!acct || !mine.includes(acct)) return { ok: false, code: 'account', error: 'Morrow for Windows has another Gmail account open' };
  return { ok: true, key };
}

// ---------- Entries: everything shared, one key each ----------

// The same value always gives the same text, whatever order its keys were written in.
export function stable(v) {
  if (v === undefined) return '';
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : stable(x))).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
}

// A short fingerprint of a value (cyrb53). '' means there is none.
export function hashOf(v) {
  if (v === undefined) return '';
  const s = stable(v);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export const hashesOf = (entries = {}) => Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, hashOf(v)]));

const shareItem = (i) => {
  const o = { ...i };
  for (const k of LOCAL_ITEM) delete o[k];
  return o;
};
const fixKey = (f) => `${String(f.fromEmail || '').toLowerCase()}|${String(f.subject || '')}`;

export function stateEntries(state = {}) {
  const out = {};
  for (const i of state.items || []) if (i?.id && !i.unsorted) out[`i:${i.id}`] = shareItem(i);
  for (const [k, v] of Object.entries(state.waiting || {})) out[`w:${k}`] = v;
  for (const [k, v] of Object.entries(state.senders || {})) out[`s:${k}`] = v;
  for (const f of state.learned?.status || []) if (f) out[`ls:${fixKey(f)}`] = f;
  for (const f of state.learned?.drafts || []) if (f) out[`ld:${fixKey(f)}`] = f;
  for (const p of state.promises || []) if (p?.id) out[`pr:${p.id}`] = p;
  return out;
}

export function settingsEntries(settings = {}, skip = []) {
  const out = {};
  for (const k of SHARED_SETTINGS) if (!skip.includes(k) && settings[k] !== undefined) out[k] = settings[k];
  return out;
}

// ---------- Merging ----------

const SENDER_RANK = { blocked: 2, allowed: 2, known: 1 };
const whenOf = (v) => {
  if (typeof v === 'number') return v;
  if (!v || typeof v !== 'object') return 0;
  return Number(v.touched || v.doneAt || v.savedAt || v.at || v.since || v.date || 0) || 0;
};

// Both sides changed the same thing since they last agreed. A choice beats no choice, the newer
// change wins, and when nothing tells them apart both sides make the same pick.
function winner(k, o, ho, t, ht) {
  if (o === undefined) return 'theirs';
  if (t === undefined) return 'ours';
  if (k.startsWith('s:')) {
    const d = (SENDER_RANK[o] || 0) - (SENDER_RANK[t] || 0);
    if (d) return d > 0 ? 'ours' : 'theirs';
  }
  if (k.startsWith('i:') && !!o.skipped !== !!t.skipped) return o.skipped ? 'theirs' : 'ours';
  const d = whenOf(o) - whenOf(t);
  if (d) return d > 0 ? 'ours' : 'theirs';
  return ho > ht ? 'ours' : 'theirs';
}

// Three-way merge: ours, theirs and what both had the last time they agreed (base, fingerprints only).
// Theirs comes as fingerprints for every key and values for the keys that changed since base.
// fresh(k, ours, theirs) may settle a key that both have but never agreed on (the first link).
// Returns what changes here (toUs), what to send (toThem, with the fingerprints we saw there,
// so the other side can tell whether it changed meanwhile) and the new base.
export function mergeEntries(ours = {}, theirHashes = {}, theirs = {}, base = {}, { fresh } = {}) {
  const toUs = { set: {}, del: [] };
  const toThem = { set: {}, del: [], seen: {} };
  const next = {};
  const keys = new Set([...Object.keys(ours), ...Object.keys(theirHashes), ...Object.keys(base)]);
  for (const k of keys) {
    const o = ours[k];
    const ho = hashOf(o);
    const ht = theirHashes[k] || '';
    const hb = base[k] || '';
    const t = theirs[k];
    if (ho === ht) {
      if (ho) next[k] = ho;
      continue;
    }
    let pick;
    if (ho === hb) pick = 'theirs';
    else if (ht === hb) pick = 'ours';
    else if (!hb && fresh && o !== undefined && t !== undefined) {
      const v = fresh(k, o, t);
      const hv = hashOf(v);
      next[k] = hv;
      if (hv !== ho) toUs.set[k] = v;
      if (hv !== ht) { toThem.set[k] = v; toThem.seen[k] = ht; }
      continue;
    } else pick = winner(k, o, ho, t, ht);
    // A value we were not sent can't be taken; keep ours and let the next pass settle it.
    if (pick === 'theirs' && ht && t === undefined) pick = 'ours';
    if (pick === 'theirs') {
      if (ht) { toUs.set[k] = t; next[k] = ht; } else toUs.del.push(k);
    } else {
      if (ho) { toThem.set[k] = o; next[k] = ho; } else toThem.del.push(k);
      toThem.seen[k] = ht;
    }
  }
  return { toUs, toThem, base: next };
}

// The first link: lists are put together, a setting left as it came wins nothing, and otherwise
// Morrow for Windows (theirs, for the app that asks) keeps its own.
const DEFAULTS = withDefaults({});
export function firstLink(k, o, t) {
  const def = hashOf(DEFAULTS[k]);
  if (hashOf(o) === def) return t;
  if (hashOf(t) === def) return o;
  if (Array.isArray(o) && Array.isArray(t)) {
    const seen = new Set();
    const keyOf = (x) => (k === 'people' ? String(x?.match || '').toLowerCase() : k === 'smartLabels' ? String(x?.name || '') : k === 'standing' ? String(x?.when || '').trim() : hashOf(x));
    return [...t, ...o].filter((x) => { const id = keyOf(x); if (seen.has(id)) return false; seen.add(id); return true; });
  }
  if (k === 'voice' && o && t && typeof o === 'object' && typeof t === 'object') {
    const out = { ...o };
    for (const [f, v] of Object.entries(t)) if (v) out[f] = v;
    return out;
  }
  return t;
}

// The other app only gets to apply a change where its own copy is still what we saw: something
// it changed a moment ago is never overwritten, and the next pass settles it.
export function guard(current = {}, changes = {}) {
  const ok = { set: {}, del: [] };
  const skipped = [];
  const seen = changes.seen || {};
  for (const [k, v] of Object.entries(changes.set || {})) {
    if (hashOf(current[k]) === (seen[k] || '')) ok.set[k] = v;
    else skipped.push(k);
  }
  for (const k of changes.del || []) {
    if (hashOf(current[k]) === (seen[k] || '')) ok.del.push(k);
    else skipped.push(k);
  }
  return { ok, skipped };
}

export const changed = (c) => !!c && (Object.keys(c.set || {}).length > 0 || (c.del || []).length > 0);

// ---------- Checking what arrives ----------

const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
const goodStateValue = (k, v) => {
  const i = k.indexOf(':');
  const p = k.slice(0, i);
  const id = k.slice(i + 1);
  if (!id || id.length > 400) return false;
  if (p === 'i') return ID.test(id) && plain(v) && v.id === id && typeof v.threadId === 'string';
  if (p === 'w') return ID.test(id) && plain(v);
  if (p === 's') return id.includes('@') && ['known', 'allowed', 'blocked'].includes(v);
  if (p === 'ls' || p === 'ld') return plain(v);
  if (p === 'pr') return plain(v) && String(v.id) === id;
  return false;
};

// Only keys and values Morrow itself makes, and not too many of them.
export function cleanChanges(c, kind = 'state', skip = []) {
  const out = { set: {}, del: [], seen: {} };
  if (!plain(c)) return out;
  const good = kind === 'cfg' ? (k) => SHARED_SETTINGS.includes(k) && !skip.includes(k) : (k, v) => goodStateValue(k, v);
  let n = 0;
  for (const [k, v] of Object.entries(plain(c.set) ? c.set : {})) {
    if (n++ >= MAX_CHANGES) break;
    if (v !== undefined && good(k, v)) out.set[k] = v;
  }
  for (const k of Array.isArray(c.del) ? c.del.slice(0, MAX_CHANGES) : []) {
    if (typeof k === 'string' && k.length < 420 && (kind === 'cfg' ? good(k) : /^(i|w|s|ls|ld|pr):./.test(k))) out.del.push(k);
  }
  for (const [k, h] of Object.entries(plain(c.seen) ? c.seen : {})) if (typeof h === 'string' && h.length < 20) out.seen[k] = h;
  return out;
}

// ---------- Applying changes ----------

const split = (k) => [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];

export function applySettings(settings, { set = {}, del = [] } = {}) {
  const out = { ...settings };
  for (const k of del) delete out[k];
  Object.assign(out, set);
  return withDefaults(out);
}

// Changes the state in place. Returns true when anything changed.
export function applyState(state, { set = {}, del = [] } = {}) {
  const dels = new Set(del);
  const sets = Object.entries(set);
  if (!dels.size && !sets.length) return false;
  state.waiting = { ...(state.waiting || {}) };
  state.senders = { ...(state.senders || {}) };
  const items = state.items || [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const fresh = [];
  const learned = { status: [...(state.learned?.status || [])], drafts: [...(state.learned?.drafts || [])] };
  let learnedChanged = false;
  let promises = [...(state.promises || [])];
  for (const k of dels) {
    const [p, id] = split(k);
    if (p === 'i') byId.delete(id);
    else if (p === 'w') delete state.waiting[id];
    else if (p === 's') delete state.senders[id];
    else if (p === 'ls' || p === 'ld') {
      const list = p === 'ls' ? 'status' : 'drafts';
      learned[list] = learned[list].filter((f) => fixKey(f) !== id);
      learnedChanged = true;
    } else if (p === 'pr') promises = promises.filter((x) => String(x.id) !== id);
  }
  for (const [k, v] of sets) {
    const [p, id] = split(k);
    if (p === 'i') {
      const mine = byId.get(id);
      const local = {};
      for (const f of LOCAL_ITEM) if (mine && mine[f] !== undefined && f !== 'unsorted') local[f] = mine[f];
      const item = { ...v, ...local };
      if (mine) byId.set(id, item);
      else { byId.set(id, item); fresh.push(item); }
    } else if (p === 'w') state.waiting[id] = v;
    else if (p === 's') state.senders[id] = v;
    else if (p === 'ls' || p === 'ld') {
      const list = p === 'ls' ? 'status' : 'drafts';
      learned[list] = [v, ...learned[list].filter((f) => fixKey(f) !== id)];
      learnedChanged = true;
    } else if (p === 'pr') {
      const at = promises.findIndex((x) => String(x.id) === id);
      if (at >= 0) promises[at] = v; else promises.push(v);
    }
  }
  // The list keeps its order; new emails go in by date.
  const freshIds = new Set(fresh.map((i) => i.id));
  const kept = items.filter((i) => byId.has(i.id) && !freshIds.has(i.id)).map((i) => byId.get(i.id));
  const when = (i) => i.date || i.at || 0;
  for (const f of fresh.sort((a, b) => when(b) - when(a))) {
    const at = kept.findIndex((i) => when(i) < when(f));
    if (at < 0) kept.push(f); else kept.splice(at, 0, f);
  }
  state.items = kept;
  if (learnedChanged) {
    const newest = (a, b) => (b.at || 0) - (a.at || 0);
    state.learned = { ...(state.learned || {}), status: learned.status.sort(newest).slice(0, KEEP_STATUS_FIXES), drafts: learned.drafts.sort(newest).slice(0, KEEP_DRAFT_FIXES) };
  }
  state.promises = promises;
  return true;
}

// ---------- Lists that only grow: sorted mail, opened mail, drafts made ----------
// These never need to come back off, so each side only adds what it hasn't got.

const SET_LIMITS = { processed: 1000, replyHandled: 1000, opened: 300 };

export function shareLists(state = {}) {
  const threads = new Set((state.items || []).map((i) => i.threadId));
  const inList = (m) => Object.fromEntries(Object.entries(m || {}).filter(([t]) => threads.has(t)));
  return {
    processed: (state.processed || []).slice(-SET_LIMITS.processed),
    replyHandled: (state.replyHandled || []).slice(-SET_LIMITS.replyHandled),
    opened: (state.opened || []).slice(0, SET_LIMITS.opened),
    drafted: inList(state.drafted),
    followedUp: inList(state.followedUp),
    sentChecked: trimMap({ ...(state.sentChecked || {}) }, 300),
    promiseChecked: trimMap({ ...(state.promiseChecked || {}) }, 300),
  };
}

// Adds what the other side has and this one doesn't. Returns true when anything was added.
export function addLists(state, lists) {
  if (!plain(lists)) return false;
  let added = false;
  const ids = (v, n) => (Array.isArray(v) ? v.slice(0, n).filter((x) => typeof x === 'string' && ID.test(x)) : []);
  for (const k of ['processed', 'replyHandled']) {
    const have = new Set(state[k] || []);
    const more = ids(lists[k], SET_LIMITS[k]).filter((x) => !have.has(x));
    if (more.length) { state[k] = [...(state[k] || []), ...more]; added = true; }
  }
  {
    const have = new Set(state.opened || []);
    const more = ids(lists.opened, SET_LIMITS.opened).filter((x) => !have.has(x));
    if (more.length) { state.opened = [...(state.opened || []), ...more].slice(0, 500); added = true; }
  }
  for (const k of ['drafted', 'followedUp', 'sentChecked', 'promiseChecked']) {
    const m = plain(lists[k]) ? lists[k] : {};
    let n = 0;
    for (const [id, v] of Object.entries(m)) {
      if (n++ > 2000) break;
      if (!ID.test(id) || !['string', 'number'].includes(typeof v) || (state[k] || {})[id] !== undefined) continue;
      state[k] = { ...(state[k] || {}), [id]: v };
      added = true;
    }
  }
  return added;
}

// ---------- Morrow for Windows' side ----------

// What Windows sends: fingerprints of everything, and the values of whatever changed since base.
export function snapshot(entries, base = {}) {
  const hashes = hashesOf(entries);
  const values = {};
  for (const [k, h] of Object.entries(hashes)) if ((base?.[k] || '') !== h) values[k] = entries[k];
  return { hashes, entries: values };
}

// ---------- The side that asks (Chrome extension, iPhone) ----------

// One pass: pull from Windows, merge, send back what it hasn't got. hub: { pull(body), push(body) }.
// Returns what to change here and the new base. When sending fails, the old base is kept, so
// nothing done here is lost: the next pass sends it again.
export async function syncWithHub(hub, { account = '', settings = {}, state = null, base = {}, skip = [] } = {}) {
  const acct = String(account || '').toLowerCase();
  const cfgBase = base.cfg || {};
  const stateBase = (base.state || {})[acct] || {};
  const pulled = await hub.pull({ account: acct, base: { cfg: cfgBase, state: state ? stateBase : {} }, skip });
  if (!pulled || !plain(pulled.cfg)) throw new Error('Morrow for Windows sent nothing back');
  const omit = (m) => Object.fromEntries(Object.entries(m || {}).filter(([k]) => SHARED_SETTINGS.includes(k) && !skip.includes(k)));
  const cfg = mergeEntries(settingsEntries(settings, skip), omit(pulled.cfg.hashes), omit(pulled.cfg.entries), cfgBase, { fresh: firstLink });
  const st = state && pulled.state ? mergeEntries(stateEntries(state), pulled.state.hashes || {}, pulled.state.entries || {}, stateBase) : null;
  const out = {
    cfg: cfg.toUs,
    state: st ? st.toUs : null,
    lists: state && pulled.state ? pulled.lists || null : null,
    info: pulled.info || {},
    sent: { cfg: Object.keys(cfg.toThem.set).length + cfg.toThem.del.length, state: st ? Object.keys(st.toThem.set).length + st.toThem.del.length : 0 },
    base,
    pushed: false,
  };
  try {
    const res = await hub.push({ account: acct, cfg: cfg.toThem, state: st ? st.toThem : null, lists: st ? shareLists(state) : null, skip });
    out.pushed = !!res?.ok;
  } catch (e) {
    out.pushError = String(e?.message || e);
  }
  if (out.pushed) out.base = { cfg: cfg.base, state: { ...(base.state || {}), ...(st ? { [acct]: st.base } : {}) } };
  return out;
}

// ---------- Morrow for Windows answering the Chrome extension ----------

export const MAX_LINK_BODY = 4 * 1024 * 1024;

// kit: { hello(), pull(body, who), push(body, who), sort() }, each async. Returns { status, body }.
export function makeLinkRoutes(kit) {
  return async function handle(method, path, body) {
    try {
      if (path === '/link/hello' && method === 'GET') return { status: 200, body: await kit.hello() };
      if (path === '/link/pull' && method === 'POST') return { status: 200, body: await kit.pull(body || {}, 'Chrome') };
      if (path === '/link/push' && method === 'POST') return { status: 200, body: await kit.push(body || {}, 'Chrome') };
      if (path === '/link/sort' && method === 'POST') return { status: 200, body: await kit.sort() };
      if (path === '/link/pair' && method === 'POST' && kit.pair) return { status: 200, body: await kit.pair(body || {}) };
      return { status: 404, body: { error: 'Not found' } };
    } catch (e) {
      return { status: 500, body: { error: String(e?.message || e).slice(0, 300) } };
    }
  };
}

// ---------- Morrow for Windows holding the record ----------
// store: { settings(), saveSettings(s), where(account) -> null | { read(), write(state) } }, each async.

const skipList = (skip) => (Array.isArray(skip) ? skip.filter((k) => SHARED_SETTINGS.includes(k)) : []);

export async function hubPull(store, { account, base, skip } = {}) {
  const cfg = snapshot(settingsEntries(await store.settings(), skipList(skip)), base?.cfg);
  const where = await store.where(account);
  if (!where) return { cfg, state: null, lists: null };
  const st = await where.read();
  return { cfg, state: snapshot(stateEntries(st), base?.state), lists: shareLists(st) };
}

// Applies what the other app sent, only where this copy is still what it saw. Call it where nothing
// else writes the state meanwhile (Morrow's queue).
export async function hubPush(store, { account, cfg, state, lists, skip } = {}) {
  const sk = skipList(skip);
  const skipped = [];
  let took = 0;
  const cfgIn = cleanChanges(cfg, 'cfg', sk);
  if (changed(cfgIn)) {
    const g = guard(settingsEntries(await store.settings(), sk), cfgIn);
    skipped.push(...g.skipped);
    if (changed(g.ok)) {
      await store.saveSettings(applySettings(await store.settings(), g.ok));
      took += Object.keys(g.ok.set).length + g.ok.del.length;
    }
  }
  const where = await store.where(account);
  if (where && (state || lists)) {
    const st = await where.read();
    const g = guard(stateEntries(st), cleanChanges(state, 'state'));
    skipped.push(...g.skipped);
    const a = applyState(st, g.ok);
    const b = addLists(st, lists);
    if (a || b) await where.write(st);
    took += Object.keys(g.ok.set).length + g.ok.del.length;
  }
  return { ok: true, took, skipped: skipped.length };
}
