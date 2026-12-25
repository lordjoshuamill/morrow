import { withDraftCheck } from './lib/draftcheck.js';
import { openApp } from './lib/app.js';
import { withDefaults, MODELS, aiReady, clientIdOf, checkMinutes, ownGpu, STATUSES, undoMs } from './lib/settings.js';
import { runCycle, freshState, restoreFromLabels, upsertItem, makeItem, placeReply, isMine, normalizeState } from './lib/run.js';
import { askAgent, makeTools } from './lib/agent.js';
import { parseMessage } from './lib/mime.js';
import { relabel, statusLabelName } from './lib/labels.js';
import { startImport, importStep } from './lib/importer.js';
import { redraft, draftReply, saveDraft, learnStyle } from './lib/drafts.js';
import { readyReply, readyMail, sendReady, noteKept, noteSent, sendFailed } from './lib/send.js';
import { readEmail, markOpened, setStatus, archive, unarchive, markDone, summarize, translate, removeDraft } from './lib/inbox.js';
import { markPromise, openPromises } from './lib/promises.js';
import { makeMcp, newMcpKey } from './lib/mcp.js';
import { makePhone } from './lib/phone.js';
import { LINK_PORT, pairFor, settingsEntries, addLists, guard, changed, applySettings, applyState, hashOf, hashesOf, syncWithHub, makeLinkRoutes, hubPull, hubPush } from './lib/link.js';
import { makeGranola, keyLooksRight } from './lib/granola.js';
import { meetingBriefs, dueToNotify } from './lib/meetings.js';
import { listAttachments, attachmentTexts } from './lib/attachments.js';
import { learnedFor, learningOn, screenSender, seedSenders, setSender, autoArchivedSince } from './lib/smart.js';
import { removeDrafts, clearLabels, findStaleDrafts, deleteStaleDrafts } from './lib/cleanup.js';
import { stateKey, remember, open as openAccount, forget, nextAccount, findAccount } from './lib/accounts.js';
import { snooze, unsnooze, wakeDue } from './lib/snooze.js';
import { normalizePerson } from './lib/people.js';
import { makeGmail as baseGmail, GmailAuthError } from './lib/gmail.js';
import { buildAuthUrl, parseRedirect, scopesFor, silentScopes, appsGranted, appOn, APP_KEYS, GOOGLE_APPS, SCOPE, PROFILE_SCOPE, hasProfile } from './lib/auth.js';
import { makeWorkspace } from './lib/workspace.js';
import { makeTimeFinder, withTimes, asksCalendar, eventLine, userZone } from './lib/calendar.js';
import { sanitizeTags } from './lib/tags.js';
import { makeClient, classify } from './lib/classify.js';
import { claudeModelFor } from './lib/jobs.js';
import { classifyChromeAI } from './lib/providers/chromeai.js';
import { classifyOnline, checkOnline, onlineName } from './lib/providers/online.js';
import { addGpuTime } from './lib/providers/modal.js';
import { makeLogger, catchUncaught, formatLogs, LOG_KEY } from './lib/log.js';

const log = makeLogger('worker');
catchUncaught(self, log);

// Ollama refuses requests that carry a browser extension's Origin unless OLLAMA_ORIGINS is set.
// Morrow drops that header from its own calls to Ollama on this computer, so no setup is needed.
// The rule matches only requests Morrow itself makes, so websites stay blocked by Ollama as before.
const OLLAMA_RULE_ID = 1;
async function allowOllama() {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [OLLAMA_RULE_ID],
    addRules: [
      {
        id: OLLAMA_RULE_ID,
        priority: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
        condition: {
          regexFilter: '^http://(localhost|127\\.0\\.0\\.1):11434/',
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: ['xmlhttprequest', 'other'],
        },
      },
    ],
  });
}
allowOllama().catch(() => {});

// The account and its send-as aliases, so mail the user sent from another address isn't sorted.
const myEmailOf = (s) => [s.account, ...(s.aliases || [])].filter(Boolean).join(',');

let offscreenReady = null;
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument?.()) return;
  offscreenReady ||= chrome.offscreen
    .createDocument({
      url: 'offscreen.html',
      reasons: ['DOM_PARSER'],
      justification: 'Run the AI that sorts email without the service worker timing out',
    })
    .catch((e) => {
      if (!/single offscreen/i.test(String(e?.message))) throw e;
    })
    .finally(() => (offscreenReady = null));
  await offscreenReady;
}

// Run an AI call in the hidden page, where a slow model can't get the worker stopped.
async function viaOffscreen(type, email, settings, opts, what) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', type, email, settings, opts });
  if (!res?.ok) throw Object.assign(new Error(res?.error || `${what} didn't answer`), { status: res?.status, code: res?.code });
  return res.d;
}

// Chrome's model may not be exposed to service workers, so fall back to a hidden page.
async function chromeAIDecide(email, settings, opts) {
  if ('LanguageModel' in self) return classifyChromeAI(email, settings, self.LanguageModel, opts);
  return viaOffscreen('chromeai-classify', email, settings, opts, "Chrome's built-in AI");
}

// decide(email, { mode, instruction, previousDraft, days }) for whichever AI the user picked.
// With the saved state, each call also carries what Morrow learned from the user's own changes.
function makeDecider(settings, state = null, onWake = null) {
  const base = logged(settings, baseDecider(settings, onWake));
  const taught = state && learningOn(settings)
    ? (email, opts = {}) => base(email, opts.learned || ['ask', 'agent', 'summarize', 'translate', 'rules', 'promises'].includes(opts.mode) ? opts : { ...opts, learned: learnedFor(state, email) })
    : base;
  const checked = withDraftCheck(taught, {
    userName: () => settings.voice?.name || settings.profile?.name || '',
    onWrongSide: (mode) => log.warn(`AI wrote a draft from the sender's side, so Morrow dropped it (${mode})`, { ai: aiName(settings) }),
  });
  return withTimes(checked, {
    enabled: () => appOn(settings, 'calendar'),
    finder: timeFinder(),
    onError: (e) => log.warn(`Free times skipped: ${e.message}`, { app: 'calendar', status: e.status }),
  });
}

// A rented GPU of your own sleeps when it is idle, so the first request waits for it.
// Every app window hears about it (aiWaking), and the call every few seconds keeps this worker up.
let waking = 0;
async function onOwnGpu(run, onWake) {
  const started = Date.now();
  let mine = false;
  const hear = async (waited) => {
    if (!mine) { mine = true; waking += 1; log.info('Waking up the model on Modal'); }
    await local.set({ aiWaking: { since: started, at: Date.now() } });
    onWake?.(waited);
  };
  let used = true;
  try {
    return await run(hear);
  } catch (e) {
    used = mine || e.code === 'http';
    throw e;
  } finally {
    if (mine) {
      waking -= 1;
      if (!waking) await local.remove('aiWaking').catch(() => {});
    }
    if (used) await countGpu(started, Date.now()).catch(() => {});
  }
}
// About how long your GPU ran this month because of this app. Several calls can end at once, so one at a time.
let gpuQueue = Promise.resolve();
function countGpu(from, to) {
  gpuQueue = gpuQueue.catch(() => {}).then(async () => local.set({ gpuTime: addGpuTime((await local.get('gpuTime')).gpuTime, from, to) }));
  return gpuQueue;
}

function baseDecider(settings, onWake) {
  if (settings.provider === 'ollama') return (email, opts = {}) => viaOffscreen('ollama-classify', email, settings, opts, 'Ollama');
  if (settings.provider === 'chrome') return (email, opts = {}) => chromeAIDecide(email, settings, opts);
  if (ownGpu(settings)) return (email, opts = {}) => onOwnGpu((hear) => classifyOnline(email, settings, fetch, { ...opts, onWake: hear }), onWake);
  if (settings.provider === 'online') return (email, opts = {}) => classifyOnline(email, settings, fetch, opts);
  const client = makeClient(settings.anthropicKey);
  return async (email, opts = {}) => {
    const s = { ...settings, model: claudeModelFor(opts.mode, settings) };
    const d = await classify(client, email, s, opts);
    return { ...d, cost: costOf(s.model, d.usage) };
  };
}

const aiName = (s) => (s.provider === 'ollama' ? `Ollama ${s.ollamaModel || '(auto)'}` : s.provider === 'chrome' ? "Chrome's built-in AI" : s.provider === 'online' ? onlineName(s) : `Claude ${s.model}`);

// Every AI call that fails, or answers with nothing usable, goes in the log with how long it took.
function logged(settings, decide) {
  return async (email, opts = {}) => {
    const started = Date.now();
    const mode = opts.mode || 'sort';
    try {
      const d = await decide(email, opts);
      if (d?.skipped) log.warn(`AI gave no usable answer (${mode})`, { ai: aiName(settings), why: d.skipped, ms: Date.now() - started });
      return d;
    } catch (e) {
      log.error(`AI call failed (${mode})`, { ai: aiName(settings), error: e.message, code: e.code, status: e.status, ms: Date.now() - started });
      throw e;
    }
  };
}

const local = chrome.storage.local;
const session = chrome.storage.session;

const getSettings = async () => withDefaults((await local.get('settings')).settings);
const getState = async () => ({ ...freshState(), ...((await local.get('state')).state || {}) });
const setState = (state) => local.set({ state });

// Interactive sign-in asks for Gmail plus every Google app the user turned on. The quiet refresh
// asks for exactly what Google granted last time, so background sorting never needs a click.
async function authFlow(interactive, scopes, { loginHint } = {}) {
  const s = await getSettings();
  const want = scopes || (interactive ? scopesFor(s.googleApps) : silentScopes(s));
  const once = async (list) => {
    const url = buildAuthUrl({ clientId: clientIdOf(s), redirectUri: chrome.identity.getRedirectURL(), interactive, loginHint: loginHint ?? s.account, scopes: list });
    const redirect = await chrome.identity.launchWebAuthFlow({
      url,
      interactive,
      // Let Google's silent prompt=none redirect finish before giving up.
      ...(interactive ? {} : { abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 10000 }),
    });
    return parseRedirect(redirect, Date.now(), list);
  };
  let auth;
  try {
    auth = await once(want);
  } catch (e) {
    // The user took an app's access away in their Google account: keep Gmail working on its own.
    if (interactive || want.length <= 1) throw e;
    log.warn('Quiet sign-in with Google apps failed, trying Gmail alone');
    auth = await once([SCOPE]);
  }
  await session.set({ auth });
  if (hasProfile(auth.scopes) && (interactive || !s.profile?.name)) await saveProfile(auth.token);
  const fresh = await getSettings();
  if ((fresh.googleScopes || []).slice().sort().join() !== auth.scopes.slice().sort().join()) {
    await local.set({ settings: { ...fresh, googleScopes: auth.scopes } });
  }
  return auth.token;
}

const appsOn = (scopes = []) => Object.fromEntries(APP_KEYS.map((k) => [k, !!appsGranted(scopes)[k]]));

// Opens another saved account: the open one is put away with its mail, the other's comes back,
// and Morrow signs in to it quietly. If Google wants a click, the app asks to reconnect.
async function useAccount(email) {
  const s = await getSettings();
  const entry = findAccount(s, email);
  if (!entry) return { ok: false, error: 'Morrow doesn’t have that account. Add it first.' };
  if (s.account && s.account.toLowerCase() === email.toLowerCase()) return { ok: true, account: s.account };
  if (s.account) await local.set({ [stateKey(s.account)]: await getState(), settings: remember(s) });
  const parked = (await local.get(stateKey(email)))[stateKey(email)];
  await local.set({ settings: remember(openAccount(remember(await getSettings()), entry)), state: parked || {} });
  await local.remove([stateKey(email), 'photos']);
  await session.remove('auth');
  let needsAuth = false;
  try { await authFlow(false); } catch { needsAuth = true; }
  if (needsAuth) await setState({ ...(await getState()), needsAuth: true });
  await schedule();
  log.info(`Switched to another Gmail account${needsAuth ? '; it needs a sign-in' : ''}`);
  return { ok: true, account: entry.email, needsAuth };
}

// What this Google account already allowed Morrow, found without a click: after a reinstall or on
// a second computer, Gmail, the photo and the Google apps come back without connecting again.
// Google answers quietly only for access the user granted before; anything new still asks.
async function detectConnection() {
  const s = await getSettings();
  // After Sign out, Morrow waits for a click on Connect instead of signing back in by itself.
  if (s.signedOut && !s.account) return { ok: true, connected: false };
  let token = '';
  for (const list of [[SCOPE, PROFILE_SCOPE], [SCOPE]]) {
    try {
      token = await authFlow(false, list);
      break;
    } catch { /* Not granted before, or no Google session in this browser. */ }
  }
  if (!token) return { ok: true, connected: false };
  const fresh = await getSettings();
  const granted = appsGranted(fresh.googleScopes || []);
  const patch = {};
  if (!fresh.account) {
    const p = await makeGmail().profile();
    patch.account = p.emailAddress;
    patch.aliases = await makeGmail().listOwnAddresses().catch(() => []);
    // A fresh install: switch back on every Google app this account already allowed.
    patch.googleApps = Object.fromEntries(APP_KEYS.map((k) => [k, !!granted[k]]));
    log.info(`Found an earlier Gmail connection for ${p.emailAddress}`);
  }
  if (Object.keys(patch).length) await local.set({ settings: { ...(await getSettings()), ...patch } });
  const state = await getState();
  if (state.needsAuth) await setState({ ...state, needsAuth: false, lastError: '' });
  const now = await getSettings();
  return { ok: true, connected: true, account: now.account, apps: now.googleApps, photo: !!now.profile?.photo, wasConnected: !!s.account };
}

// Your Google name and photo for the avatar. Only the photo's address is kept, never the image.
async function saveProfile(token) {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return log.warn(`Google profile answered ${res.status}`);
    const u = await res.json();
    const photo = /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//.test(u.picture || '') ? u.picture : '';
    const s = await getSettings();
    await local.set({ settings: { ...s, profile: { name: String(u.name || '').slice(0, 80), photo } } });
    log.info(photo ? 'Google profile photo saved' : 'Google profile has no photo');
  } catch (e) {
    log.warn(`Google profile could not load: ${e.message}`);
  }
}

async function getToken() {
  const { auth } = await session.get('auth');
  if (auth && auth.expiresAt > Date.now()) return auth.token;
  try {
    return await authFlow(false);
  } catch {
    throw new GmailAuthError('Reconnect Gmail in Settings');
  }
}

const makeGmail = (opts = {}) => baseGmail(getToken, fetch, () => session.remove('auth'), {
  ...opts,
  onCall: (c) => c.status >= 400 && log.warn(`Gmail ${c.method} ${c.path} answered ${c.status}`, { ms: c.ms }),
});

// Calendar, Contacts and Drive, read only. One client for the worker's life, so People's warmup runs once.
let workspace = null;
const makeWorkspaceClient = () => (workspace ||= makeWorkspace(getToken, fetch, () => session.remove('auth'), {
  onCall: (c) => c.status >= 400 && log.warn(`${GOOGLE_APPS[c.app]?.name || 'Google'} ${c.method} ${c.path} answered ${c.status}`, { ms: c.ms }),
}));
let finder = null;
const timeFinder = () => (finder ||= makeTimeFinder({ freeBusy: (a, b, tz) => makeWorkspaceClient().freeBusy(a, b, tz), timeZone: userZone() }));

// A Workspace problem in plain words, with the Google Cloud link when an API is switched off.
function workspaceFailure(e) {
  if (e?.app) log.warn(`${GOOGLE_APPS[e.app]?.name || 'Google'}: ${e.message}`, { code: e.code, status: e.status });
  // Don't keep offering times from before Calendar stopped answering.
  if (e?.app === 'calendar') finder = null;
  return { ok: false, error: String(e?.message || e), code: e?.code || '', link: e?.link || '', app: e?.app || '' };
}

async function needApp(key) {
  const s = await getSettings();
  if (!appOn(s, key)) return { ok: false, error: `Turn on ${GOOGLE_APPS[key].name} in Settings first`, code: 'off', app: key };
  return null;
}

// Settings turned Google apps on or off. Turning one on asks Google once for its access.
async function setGoogleApps(raw) {
  const s = await getSettings();
  const apps = Object.fromEntries(APP_KEYS.map((k) => [k, !!raw?.[k]]));
  const granted = appsGranted(s.googleScopes || []);
  const missing = APP_KEYS.filter((k) => apps[k] && !granted[k]);
  if (missing.length) {
    try {
      await authFlow(true, scopesFor(apps));
    } catch (e) {
      log.warn(`Google sign-in for ${missing.join(', ')} did not finish: ${e.message}`);
      const keep = { ...apps };
      for (const k of missing) keep[k] = false;
      await local.set({ settings: { ...(await getSettings()), googleApps: keep } });
      return { ok: false, error: 'Google sign-in was closed, so nothing changed.', apps: keep, granted };
    }
  }
  const now = await getSettings();
  const ok = appsGranted(now.googleScopes || []);
  // An app whose box the user left unticked on Google's screen stays off.
  const saved = Object.fromEntries(APP_KEYS.map((k) => [k, apps[k] && ok[k]]));
  await local.set({ settings: { ...now, googleApps: saved } });
  finder = null;
  const changed = APP_KEYS.filter((k) => !!s.googleApps?.[k] !== saved[k]);
  if (changed.length) log.info(`Google apps: ${APP_KEYS.filter((k) => saved[k]).join(', ') || 'none'} on`);
  const refused = APP_KEYS.filter((k) => apps[k] && !ok[k]);
  return { ok: true, apps: saved, granted: ok, ...(refused.length ? { warning: `Google did not give access to ${refused.map((k) => GOOGLE_APPS[k].name).join(' and ')}. Tick its box on Google's screen to turn it on.` } : {}) };
}

// One small read per app, so Settings can say whether it works.
async function checkGoogleApp(key) {
  const w = makeWorkspaceClient();
  try {
    if (key === 'calendar') await w.freeBusy(Date.now(), Date.now() + 864e5, userZone());
    else if (key === 'contacts') await w.searchPeople('a', 1);
    else if (key === 'drive') await w.searchFiles('', 1);
    return { ok: true };
  } catch (e) {
    return workspaceFailure(e);
  }
}

// A failed pass, with Gmail's full answer when there is one.
const logFailure = (what, e) => log.error(`${what} stopped: ${e.message || e}`, e.detail || e.stack || '');

function costOf(model, usage = {}) {
  const m = MODELS[model];
  if (!m) return 0;
  const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) * 1.25 + (usage.cache_read_input_tokens || 0) * 0.1;
  return (input * m.inPerM + (usage.output_tokens || 0) * m.outPerM) / 1e6;
}

async function schedule() {
  const s = await getSettings();
  const state = await getState();
  await chrome.alarms.clearAll();
  // Snoozed mail comes back on time even while sorting is paused.
  chrome.alarms.create('wake', { delayInMinutes: 1, periodInMinutes: 5 });
  chrome.alarms.create('meetings', { delayInMinutes: 2, periodInMinutes: 15 });
  // Linked with Morrow for Windows: catch up with what you did there, paused or not.
  // Linked: every minute. Not yet: look for Morrow for Windows on this computer every 5 minutes.
  if (!chrome.morrowDesktop && !s.windowsLink?.off) chrome.alarms.create('link', { delayInMinutes: 0.1, periodInMinutes: s.windowsLink?.on && s.windowsLink?.key ? 1 : 5 });
  if (s.paused) return;
  // A GPU of your own is woken in batches: opening Morrow, or changing a setting, doesn't start one early.
  const every = checkMinutes(s);
  const sinceLast = (Date.now() - (state.lastRun || 0)) / 60000;
  chrome.alarms.create('sort', { delayInMinutes: ownGpu(s) ? Math.min(every, Math.max(1, every - sinceLast)) : 1, periodInMinutes: every });
  if (state.import?.active) chrome.alarms.create('import', { delayInMinutes: 1, periodInMinutes: 1 });
  const [h, m] = s.digestTime.split(':').map(Number);
  const next = new Date();
  next.setHours(h, m, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);
  chrome.alarms.create('digest', { when: next.getTime(), periodInMinutes: 24 * 60 });
}

async function setBadge(state) {
  const n = state.unseen || 0;
  await chrome.action.setBadgeBackgroundColor({ color: '#17201B' });
  await chrome.action.setBadgeText({ text: n ? String(n) : '' });
}

// Only one job touches Gmail and the saved state at a time.
let queue = Promise.resolve();
let busy = 0;
function exclusive(fn) {
  busy += 1;
  const run = queue.then(fn, fn);
  queue = run.catch(() => {}).finally(() => (busy -= 1));
  return run;
}

// Save after every email so a stopped worker never redoes finished mail. Keep the badge count from storage.
const saver = async (s) => {
  const latest = await getState();
  await setState({ ...s, unseen: latest.unseen || 0 });
};

async function needsSetup(settings, state) {
  if (aiReady(settings) && settings.account) return false;
  state.lastError = settings.account ? 'Finish setup in Settings' : 'Connect Gmail in Settings';
  await setState(state);
  return true;
}

async function finish(state, drafts, error) {
  const latest = await getState();
  state.unseen = (latest.unseen || 0) + drafts;
  state.needsAuth = error instanceof GmailAuthError;
  await setState(state);
  await setBadge(state);
}

// With hours between batches, one that failed (no internet, a GPU that didn't wake up) gets two more
// tries, half an hour apart. A wrong key or a reached spend limit waits for you instead.
async function retryBatch(settings, error) {
  const waits = !error || !ownGpu(settings) || settings.paused || error instanceof GmailAuthError || ['bad_key', 'no_key', 'no_credit', 'meta'].includes(error.code);
  if (waits) return session.remove('batchTries');
  const n = ((await session.get('batchTries')).batchTries || 0) + 1;
  if (n > 2) return session.remove('batchTries');
  await session.set({ batchTries: n });
  chrome.alarms.create('again', { delayInMinutes: 30 });
}

// A GPU of your own reads several emails in the time of one, and is paid by the minute.
const atOnce = (s) => (ownGpu(s) ? 6 : 1);

// Pause stops a pass between emails. A Sort now made while paused runs once to the end.
const isPaused = async () => !!(await getSettings()).paused;

function sortNow() {
  return exclusive(async () => {
    const settings = await getSettings();
    let state = await getState();
    if (await needsSetup(settings, state)) return { ok: false, error: state.lastError };
    try {
      if (!settings.aliases) {
        // Connected before Morrow knew about send-as addresses: look them up once.
        settings.aliases = await makeGmail().listOwnAddresses().catch(() => []);
        await local.set({ settings: { ...(await getSettings()), aliases: settings.aliases } });
      }
      await wakeNow(state);
      if (!state.restoredLabels) {
        // Once: bring back recent emails that sorting older mail pushed out of the list.
        const back = await restoreFromLabels({ gmail: makeGmail(), settings, state }).catch((e) => { log.warn(`Restoring sorted mail failed: ${e.message || e}`); return -1; });
        if (back >= 0) {
          state.restoredLabels = Date.now();
          await setState(state);
          if (back) log.info(`Brought back ${back} sorted emails`);
        }
      }
      const started = Date.now();
      const out = await runCycle({ parallel: atOnce(settings), gmail: makeGmail(), decide: makeDecider(settings, state), settings, state, myEmail: myEmailOf(settings), onProgress: saver, shouldStop: async () => !settings.paused && (await isPaused()) });
      state = out.state;
      log.info(`Check done: ${out.results.length} sorted, ${out.drafts} drafts, ${out.waiting} waiting`, { ms: Date.now() - started, ai: aiName(settings) });
      if (out.error) logFailure('Check', out.error);
      await retryBatch(settings, out.error);
      state.waitingCount = out.waiting;
      const startOfDay = new Date().setHours(0, 0, 0, 0);
      state.runs = [...(state.runs || []).filter((r) => r.at >= startOfDay), { at: Date.now(), sorted: out.results.length, drafts: out.drafts }];
      await finish(state, out.drafts, out.error);
      // Then one other account, so every inbox stays sorted.
      // With only a few batches a day, all of them.
      const turns = ownGpu(settings) && !out.error ? Math.max(1, (settings.accounts || []).length - 1) : 1;
      for (let n = 0; n < turns; n++) {
        const other = await sortOtherAccount();
        if (other) out.results.push(...other.results.filter((r) => r.priority === 'urgent' || r.ruleNotify));
      }
      // A standing rule that asks for a notification.
      for (const r of out.results.filter((x) => x.ruleNotify).slice(0, 3)) {
        chrome.notifications.create(`rule-${r.id}`, { type: 'basic', iconUrl: 'icons/icon128.png', title: `${r.from}: ${r.subject || '(no subject)'}`.slice(0, 120), message: `Your rule: ${r.ruleNotify}` });
      }
      const urgent = out.results.filter((r) => r.priority === 'urgent');
      if (urgent.length) {
        chrome.notifications.create(`urgent-${Date.now()}`, {
          type: 'basic',
          iconUrl: 'icons/icon128.png',
          title: urgent.length === 1 ? `Urgent: ${urgent[0].from}` : `${urgent.length} urgent emails`,
          message: urgent.length === 1 ? urgent[0].summary || urgent[0].subject : 'Open Morrow to see them.',
          priority: 2,
        });
      }
      return { ok: !out.error, error: state.lastError, sorted: out.results.length, drafts: out.drafts, followUps: out.followUps.length, waiting: out.waiting };
    } catch (e) {
      logFailure('Check', e);
      state.lastError = String(e.message || e);
      state.needsAuth = e instanceof GmailAuthError;
      await setState(state);
      return { ok: false, error: state.lastError };
    }
  });
}

// One batch. On a GPU of your own, everything that waits goes in one go while it is awake, about
// 15 emails at a time, so nothing has to wake it again an hour later.
const MAX_ROUNDS = 8;
async function sortBatch() {
  const out = await sortNow();
  if (!out.ok || !ownGpu(await getSettings())) return out;
  for (let n = 1, last = out; n < MAX_ROUNDS && last.waiting && last.sorted && !(await isPaused()); n++) {
    last = await sortNow();
    for (const k of ['sorted', 'drafts', 'followUps']) out[k] += last[k] || 0;
    Object.assign(out, { ok: last.ok, error: last.error, waiting: last.waiting || 0 });
    if (!last.ok) break;
  }
  return out;
}

// You just asked for a draft, a summary or an answer, so your GPU is awake: sort what waits now
// instead of waking it again for the next batch.
const WAKES_GPU = new Set(['ask', 'draftReply', 'redraft', 'summarize', 'translate']);
const AWAKE_AGAIN = 10 * 60000;
let awakeSort = null;
async function sortWhileAwake() {
  const settings = await getSettings();
  if (awakeSort || !ownGpu(settings) || settings.paused || !settings.account) return;
  if (Date.now() - ((await getState()).lastRun || 0) < AWAKE_AGAIN) return;
  awakeSort = sortTick().catch(() => {}).finally(() => { awakeSort = null; });
}

function importNow() {
  return exclusive(async () => {
    const settings = await getSettings();
    let state = await getState();
    if (!state.import?.active) {
      chrome.alarms.clear('import');
      return { ok: true, import: state.import };
    }
    // Paused: keep the place and carry on when sorting resumes.
    if (settings.paused) return { ok: true, paused: true, import: state.import };
    if (await needsSetup(settings, state)) return { ok: false, error: state.lastError };
    try {
      const out = await importStep({ parallel: atOnce(settings), batch: ownGpu(settings) ? 60 : undefined, gmail: makeGmail(), decide: makeDecider(settings, state), settings, state, myEmail: myEmailOf(settings), onProgress: saver, shouldStop: isPaused });
      state = out.state;
      log.info(`Older mail: ${out.results.length} sorted, ${state.import?.done || 0} of about ${state.import?.total || 0}`);
      if (out.error) logFailure('Sorting older mail', out.error);
      await finish(state, out.results.filter((r) => r.draftId).length, out.error);
      if (!state.import.active) chrome.alarms.clear('import');
      return { ok: !out.error, error: state.lastError, import: state.import };
    } catch (e) {
      logFailure('Sorting older mail', e);
      state.lastError = String(e.message || e);
      state.needsAuth = e instanceof GmailAuthError;
      await setState(state);
      return { ok: false, error: state.lastError };
    }
  });
}

async function beginImport(days) {
  const settings = await getSettings();
  const d = [7, 30, 90].includes(Number(days)) ? Number(days) : settings.importDays;
  await exclusive(async () => setState(startImport(await getState(), d)));
  chrome.alarms.create('import', { delayInMinutes: 1, periodInMinutes: 1 });
  // The first batch runs straight away; the alarm sorts about 20 more each minute.
  return importNow();
}

// Panel actions that need the AI and Gmail.
function panelDraft(fn, args) {
  return exclusive(async () => {
    const settings = await getSettings();
    const state = await getState();
    const out = await fn({ gmail: makeGmail(), decide: makeDecider(settings, state), state, ...args });
    await setState(out.state);
    return { ok: true, item: out.item };
  });
}

// Brings back snoozed mail that is due. Runs inside an exclusive job; changes state in place.
async function wakeNow(state) {
  const due = (state.items || []).some((i) => i.snoozedUntil && i.snoozedUntil <= Date.now());
  if (!due) return [];
  const out = await wakeDue({ gmail: makeGmail(), state });
  Object.assign(state, out.state);
  const batch = out.woke.filter((i) => i.batched);
  if (batch.length) {
    log.info(`Newsletters delivered: ${batch.length}`);
    for (const i of batch) delete i.batched;
    chrome.notifications.create(`papers-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: batch.length === 1 ? 'Your newsletter is here' : `Your ${batch.length} newsletters are here`,
      message: 'Morrow held them back so they come in together. Open Morrow to read them.',
    });
  }
  const snoozed = out.woke.filter((i) => !batch.includes(i));
  if (snoozed.length) {
    log.info(`Snoozed mail back: ${snoozed.length}`);
    state.unseen = (state.unseen || 0) + snoozed.length;
    chrome.notifications.create(`wake-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: snoozed.length === 1 ? `Back from snooze: ${snoozed[0].from}` : `${snoozed.length} emails are back from snooze`,
      message: snoozed.length === 1 ? snoozed[0].subject || '' : 'Open Morrow to see them.',
    });
  }
  return out.woke;
}

function wakeTick() {
  return exclusive(async () => {
    const state = await getState();
    try {
      const woke = await wakeNow(state);
      if (woke.length) {
        await setState(state);
        await setBadge(state);
      }
      return { ok: true, woke: woke.length };
    } catch (e) {
      logFailure('Snooze wake', e);
      return { ok: false, error: String(e.message || e) };
    }
  });
}

async function archiveMany(ids, undo) {
  return exclusive(async () => {
    const settings = await getSettings();
    let state = await getState();
    let done = 0;
    for (const id of ids) {
      try {
        state = (await (undo ? unarchive : archive)({ gmail: makeGmail(), settings, state, id })).state;
        done += 1;
      } catch (e) {
        logFailure(undo ? 'Unarchive' : 'Archive', e);
        if (e?.status === 429) break;
      }
    }
    await setState(state);
    return { ok: done > 0 || !ids.length, done };
  });
}

// A command from Ask, after the user pressed Confirm. Runs one email at a time and reports what it
// did, with what Undo needs: the status each email had before. Nothing here sends mail.
const ASK_RUN = {
  remove_draft: (a) => removeDraft(a),
  archive: (a) => archive(a),
  mark_done: (a) => markDone(a),
  move: (a) => setStatus(a),
};
async function runAction(action, undo) {
  const type = String(action?.type || '');
  const ids = (Array.isArray(action?.ids) ? action.ids : []).map(String).slice(0, 50);
  if (!ASK_RUN[type] || (undo && type === 'remove_draft')) return { ok: false, error: 'Morrow can’t do that' };
  return exclusive(async () => {
    const settings = await getSettings();
    let state = await getState();
    let done = 0;
    let kept = 0;
    const prev = {};
    for (const id of ids) {
      try {
        const item = state.items.find((i) => i.id === id);
        if (!item) continue;
        let out;
        if (undo) {
          const was = action.prev?.[id];
          if (type === 'move' && !was) continue;
          out = type !== 'move' ? await unarchive({ gmail: makeGmail(), settings, state, id })
            : was === 'done' ? await markDone({ gmail: makeGmail(), settings, state, id })
              : await setStatus({ gmail: makeGmail(), settings, state, id, status: was });
        } else {
          prev[id] = item.done ? 'done' : item.status;
          out = await ASK_RUN[type]({ gmail: makeGmail(), settings, state, id, status: action.status });
        }
        state = out.state;
        if (out.kept) kept += 1;
        else done += 1;
      } catch (e) {
        logFailure(undo ? 'Undo' : 'Ask action', e);
        if (e?.status === 429) break;
      }
    }
    await setState(state);
    log.info(`${undo ? 'Undid' : 'Ran'} an Ask action: ${type}`, { done, kept });
    return { ok: done > 0 || kept > 0, done, kept, prev };
  });
}

// Ask Morrow, in steps: the AI can search Gmail, read emails and conversations, look at the
// calendar, contacts and Drive, and write reply drafts, one step at a time. It runs outside the
// sorting queue so a question never waits for a check to finish; only a draft waits its turn.
// Each step is written to storage as it starts, so the panel can say what Morrow is doing.
const AGENT_STEPS = { ollama: 6, chrome: 4, online: 8, claude: 8 };
const AGENT_BODY = { ollama: 2500, chrome: 1500, online: 4000, claude: 6000 };
const WAKING = 'Waking up your model on Modal. This usually takes about a minute';
async function askInSteps(msg) {
  const settings = await getSettings();
  if (!aiReady(settings)) return { ok: false, error: 'Finish setup in Settings first' };
  const started = Date.now();
  const askId = String(msg.askId || started);
  const progress = (steps, finished = false) => local.set({ askProgress: { id: askId, at: Date.now(), steps, finished } }).catch(() => {});
  const shown = [];
  try {
    const tags = sanitizeTags(msg.tags) || {};
    if (tags.attachments?.length || tags.notes?.length) tags.docs = await readTaggedFiles(settings, tags);
    const gmail = makeGmail();
    const decide = makeDecider(settings, null, () => {
      if (shown.includes(WAKING)) return;
      shown.push(WAKING);
      progress([...shown]);
    });
    // A question about the calendar gets the next few days' events up front: titles and times only.
    // That saves a step, which matters on a slow computer.
    if (appOn(settings, 'calendar') && (asksCalendar(msg.question) || tags.times?.length)) {
      try {
        tags.events = (await makeWorkspaceClient().events(Date.now(), Date.now() + 7 * 864e5, 20)).map((e) => eventLine(e, userZone()));
      } catch (e) {
        workspaceFailure(e);
      }
    }
    const state = await getState();
    const before = { used: state.usedToday || 0, spent: state.spentToday || 0 };
    const writeDraft = (id, instruction) => exclusive(async () => {
      const st = normalizeState(await getState());
      const email = parseMessage(await gmail.getMessage(id));
      if (isMine(email, myEmailOf(settings))) return { kept: 'That email is from the user, so there is nobody to reply to. No draft was written.' };
      const d = await decide(email, { mode: 'draft', instruction });
      if (d?.cost) st.spentToday += d.cost;
      st.usedToday += 1;
      if (d.skipped || !d.draft) throw new Error('The AI did not write the draft');
      const placed = await placeReply(gmail, st, email, d.draft.slice(0, 4000));
      if (placed.answered) return { kept: 'The user already replied in that conversation, so no draft was written.' };
      if (!placed.draftId) return { kept: 'That conversation already has a draft the user wrote. Morrow left it alone.' };
      st.drafted[email.threadId] = placed.draftId;
      const item = st.items.find((i) => i.id === email.id);
      if (item) Object.assign(item, { draftId: placed.draftId, draftText: placed.draftText, draftedAt: Date.now(), userEdited: false });
      if (!st.replyHandled.includes(email.threadId)) st.replyHandled.push(email.threadId);
      await setState(st);
      log.info('Ask wrote a draft');
      return { id: email.id, to: email.from, subject: email.subject, text: placed.draftText };
    });
    const kit = makeTools({
      gmail,
      workspace: makeWorkspaceClient(),
      finder: timeFinder(),
      apps: { calendar: appOn(settings, 'calendar'), contacts: appOn(settings, 'contacts'), drive: appOn(settings, 'drive') },
      writeDraft,
      bodyMax: AGENT_BODY[settings.provider] || 2500,
      stateItems: state.items,
    });
    const out = await askAgent({
      decide,
      kit,
      state,
      question: msg.question,
      history: msg.history,
      tags,
      maxSteps: AGENT_STEPS[settings.provider] || 6,
      onStep: (s) => { shown.push(s.label); return progress([...shown]); },
    });
    // Only the use counts go back: the list may have changed while Ask worked.
    await exclusive(async () => {
      const st = normalizeState(await getState());
      st.usedToday += Math.max(0, (out.state.usedToday || 0) - before.used);
      st.spentToday += Math.max(0, (out.state.spentToday || 0) - before.spent);
      await setState(st);
    });
    log.info(`Ask answered in ${out.steps.length} ${out.steps.length === 1 ? 'step' : 'steps'}`, { ms: Date.now() - started, ai: aiName(settings), models: (out.models || []).join(', '), steppedUp: !!out.steppedUp, drafts: out.drafts.length });
    return { ok: true, answer: out.answer, itemIds: out.itemIds, refs: out.refs, action: out.action, drafts: out.drafts, steps: out.steps };
  } catch (e) {
    logFailure('Ask', e);
    return { ok: false, error: String(e.message || e) };
  } finally {
    progress(shown, true);
  }
}

// Panel actions on one email that change Gmail labels and Morrow's list. They wait their turn
// behind a running check so the saved state is never written twice at once.
function panelAction(fn, args) {
  return exclusive(async () => {
    const settings = await getSettings();
    const out = await fn({ gmail: makeGmail(), settings, state: await getState(), ...args });
    await setState(out.state);
    return { ok: true, item: out.item, prev: out.prev };
  });
}

// ---------- Send: only for the user's own press of Send ----------
// The words are saved as a Gmail draft, Send waits a few seconds for Undo, then the draft goes out.
// It doesn't queue behind a check that is running: the user is waiting on it. Only what Morrow
// remembers about it waits for its turn.
const outbox = new Map(); // token -> stop()
const stoppedEarly = new Set(); // Undo pressed before the wait began
const sendingNow = new Set(); // one send at a time for each email
const keptDrafts = new Map(); // email id -> what noteKept still has to write down

function waitForUndo(token, ms) {
  if (stoppedEarly.delete(token)) return Promise.resolve(false);
  return new Promise((done) => {
    // Chrome stops a worker that looks idle for 30 seconds; a small call now and then keeps it up.
    const awake = setInterval(() => local.get('settings').catch(() => {}), 8000);
    const finish = (go) => { clearTimeout(timer); clearInterval(awake); outbox.delete(token); done(go); };
    const timer = setTimeout(() => finish(true), ms);
    outbox.set(token, () => finish(false));
  });
}
function cancelSend(token) {
  const stop = outbox.get(token);
  if (stop) stop();
  else if (sendingNow.has(token)) stoppedEarly.add(token);
  else return { ok: true, stopped: false };
  return { ok: true, stopped: true };
}

async function sendMail(msg, isReply) {
  const token = String(msg.token || '').slice(0, 60);
  const key = isReply ? String(msg.id || '') : `new:${token}`;
  if (!token || !key) return { ok: false, error: 'Press Send again' };
  if (sendingNow.has(key)) return { ok: false, error: 'Morrow is already sending this' };
  sendingNow.add(key).add(token);
  const gmail = makeGmail({ canSend: true });
  const text = String(msg.text ?? '');
  try {
    const settings = await getSettings();
    let ready;
    if (isReply) {
      let state = await getState();
      if (keptDrafts.has(key)) state = noteKept({ state, settings, ready: keptDrafts.get(key) }).state;
      ready = await readyReply({ gmail, state, id: key, text, cc: String(msg.cc || '') });
    } else ready = await readyMail({ gmail, draftId: String(msg.draftId || ''), to: String(msg.to || ''), cc: String(msg.cc || ''), subject: String(msg.subject || ''), text });
    const keep = () => {
      if (!isReply) return;
      keptDrafts.set(key, ready);
      exclusive(async () => { await setState(noteKept({ state: await getState(), settings, ready }).state); }).catch(() => {}).finally(() => { if (keptDrafts.get(key) === ready) keptDrafts.delete(key); });
    };
    if (!(await waitForUndo(token, undoMs(settings)))) {
      keep();
      log.info('Send undone');
      return { ok: true, undone: true, draftId: ready.draftId };
    }
    sendingNow.delete(token); // From here Undo is too late, and says so.
    let sent;
    try {
      sent = await sendReady({ gmail, ready });
    } catch (e) {
      keep();
      return { ok: false, error: sendFailed(e), draftId: ready.draftId };
    }
    const at = Date.now();
    keptDrafts.delete(key);
    log.info(isReply ? 'Sent a reply' : 'Sent a new email');
    exclusive(async () => {
      const out = await noteSent({ gmail, state: await getState(), settings, myEmail: myEmailOf(settings), ready, threadId: sent?.threadId, now: at });
      await setState(out.state);
      linkSoon();
    }).catch((e) => logFailure('Noting a sent email', e));
    return { ok: true, sent: true, at };
  } finally {
    sendingNow.delete(key);
    sendingNow.delete(token);
    stoppedEarly.delete(token);
  }
}

async function openEmail(id) {
  const email = await readEmail(makeGmail(), id);
  // Remembering that it was opened can wait for a running check; the email can't.
  exclusive(async () => setState(markOpened(await getState(), id))).catch(() => {});
  return { ok: true, email };
}

// The newest mail in the inbox, sorted or not, for All mail. Kept for a minute and a half so
// switching categories doesn't ask Gmail again.
let recentCache = { key: '', at: 0, rows: [] };
async function recentInbox(force = false) {
  const settings = await getSettings();
  if (!settings.account) return { ok: false, error: 'Connect Gmail in Settings' };
  const key = settings.account;
  if (!force && recentCache.key === key && Date.now() - recentCache.at < 90_000) return { ok: true, rows: recentCache.rows };
  const gmail = makeGmail();
  const ids = await gmail.listMessageIds('', 40, { labelIds: ['INBOX'] });
  const rows = [];
  for (const { id } of ids) {
    try {
      const e = parseMessage(await gmail.getMessage(id, 'metadata'));
      rows.push({ id: e.id, threadId: e.threadId, from: e.fromName, fromEmail: e.fromEmail, subject: e.subject, summary: (e.snippet || '').slice(0, 140), date: e.internalDate, unread: e.labelIds.includes('UNREAD') });
    } catch { /* One email that can't be read shouldn't hide the rest. */ }
  }
  recentCache = { key, at: Date.now(), rows };
  return { ok: true, rows };
}

// Give an email Morrow hasn't sorted a status the user picked, as if Morrow had sorted it.
async function adoptEmail(id, status) {
  return exclusive(async () => {
    const settings = await getSettings();
    if (!STATUSES.includes(status)) return { ok: false, error: 'Unknown status' };
    const gmail = makeGmail();
    const state = await getState();
    const e = parseMessage(await gmail.getMessage(id, 'metadata'));
    await relabel(gmail, state, 'message', id, [statusLabelName(settings, status)]);
    const item = upsertItem(state, makeItem(e, { status, summary: '' }, Date.now(), { byHand: true }));
    if (!state.processed.includes(id)) state.processed.push(id);
    await setState(state);
    log.info('Sorted one email by hand');
    return { ok: true, item };
  });
}

// ---------- Meeting briefs and Granola ----------

const granolaOf = (settings) => (keyLooksRight(settings.granolaKey) ? makeGranola(settings.granolaKey, fetch) : null);
const noteCache = new Map(); // event id -> { at, note }

// What was said when you last met these people, from Granola: the newest note before the meeting.
async function lastNoteFor(granola, brief) {
  const hit = noteCache.get(brief.id);
  if (hit && Date.now() - hit.at < 30 * 60e3) return hit.note;
  let note = null;
  try {
    for (const p of brief.people.slice(0, 2)) {
      const found = (await granola.search({ participant: p.email, max: 5 })).filter((n) => n.at && n.at < brief.start - 10 * 60e3);
      if (!found.length) continue;
      const full = await granola.note(found[0].id);
      if (full) note = { id: full.id, title: full.title, at: full.at, summary: full.summary.slice(0, 900) };
      break;
    }
  } catch (e) {
    log.warn(`Granola: ${e.message}`, { status: e.status });
  }
  noteCache.set(brief.id, { at: Date.now(), note });
  return note;
}

async function briefsNow() {
  const settings = await getSettings();
  if (!settings.meetingBriefs) return { ok: true, briefs: [], off: 'briefs' };
  if (!appOn(settings, 'calendar')) return { ok: true, briefs: [], off: 'calendar' };
  const state = await getState();
  const now = Date.now();
  let events = [];
  try {
    events = await makeWorkspaceClient().meetings(now - 15 * 60e3, now + 24 * 3600e3);
  } catch (e) {
    return workspaceFailure(e);
  }
  const mine = myEmailOf(settings).split(',');
  let briefs = meetingBriefs(events, state, { mine, now });
  const granola = granolaOf(settings);
  if (granola) {
    for (const b of briefs.slice(0, 4)) b.lastNote = await lastNoteFor(granola, b);
  }
  briefs = briefs.map((b) => ({ ...b, granola: !!granola }));
  return { ok: true, briefs };
}

// Every quarter hour: a notification half an hour before each meeting with other people, once.
async function meetingTick() {
  const settings = await getSettings();
  if (!settings.meetingBriefs || !appOn(settings, 'calendar') || !settings.account) return;
  const res = await briefsNow().catch(() => null);
  if (!res?.ok || !res.briefs?.length) return;
  const { meetingNotified = {} } = await local.get('meetingNotified');
  const due = dueToNotify(res.briefs, meetingNotified);
  for (const b of due) {
    const mins = Math.max(0, Math.round((b.start - Date.now()) / 60e3));
    const who = b.people.map((p) => p.name || p.email).slice(0, 3).join(', ');
    chrome.notifications.create(`meeting-${b.id}`.slice(0, 200), {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: mins ? `In ${mins} min: ${b.title}` : `Now: ${b.title}`,
      message: `With ${who}. ${b.emails.length ? `${b.emails.length} recent ${b.emails.length === 1 ? 'email' : 'emails'}` : 'No recent emails'}${b.lastNote ? ' and notes from last time' : ''}. Open Morrow for the brief.`,
    });
    meetingNotified[b.id] = Date.now();
  }
  if (due.length) {
    const keep = Object.fromEntries(Object.entries(meetingNotified).filter(([, at]) => at > Date.now() - 3 * 864e5));
    await local.set({ meetingNotified: keep });
  }
}

// Files the user tagged in Ask: attachments are read from Gmail, Granola notes from Granola.
async function readTaggedFiles(settings, tags) {
  const docs = [...(tags.docs || [])];
  if (tags.attachments?.length) {
    const gmail = makeGmail();
    for (const a of tags.attachments) {
      try {
        const msg = await gmail.getMessage(a.itemId);
        const files = listAttachments(msg.payload).filter((f) => f.name === a.name);
        const [one] = await attachmentTexts(gmail, a.itemId, files, { maxChars: 2500 });
        docs.push(one || { name: a.name, text: '(Morrow could not read the text of this file.)' });
      } catch (e) {
        log.warn(`Tagged attachment not read: ${e.message || e}`);
      }
    }
  }
  const granola = tags.notes?.length ? granolaOf(settings) : null;
  for (const n of granola ? tags.notes : []) {
    try {
      const full = await granola.note(n.id);
      if (full) docs.push({ name: `Granola note: ${full.title}${full.at ? ` (${new Date(full.at).toDateString()})` : ''}`, text: full.summary.slice(0, 2500) });
    } catch (e) {
      log.warn(`Granola note not read: ${e.message}`);
    }
  }
  return docs.slice(0, 4);
}

// ---------- Other AI apps (MCP), Morrow for Windows only ----------
// Read mail and save reply drafts. Nothing here can send, delete or forward.
function mcpKit() {
  return {
    async listInbox({ status, limit }) {
      const state = await getState();
      return (state.items || []).filter((i) => !i.skipped && (status === 'any' || (status === 'waiting' ? false : (i.done ? 'done' : i.status) === status)))
        .slice(0, limit)
        .map((i) => ({ id: i.id, from: i.from, from_email: i.fromEmail, subject: i.subject, summary: i.summary, status: i.done ? 'done' : i.status, label: i.smartLabel || '', priority: i.priority || 'normal', date: new Date(i.date || i.at).toISOString(), draft_ready: !!i.draftId, archived: !!i.archived }));
    },
    async searchMail({ query, limit }) {
      const gmail = makeGmail();
      const out = [];
      for (const { id } of await gmail.listMessageIds(query, limit)) {
        const e = parseMessage(await gmail.getMessage(id, 'metadata'));
        out.push({ id: e.id, from: e.from, subject: e.subject, date: new Date(e.internalDate).toISOString(), snippet: e.snippet });
      }
      return out;
    },
    async readEmail(id) {
      const e = await readEmail(makeGmail(), id);
      return { id: e.id, from: e.from, to: e.to, cc: e.cc, date: e.date, subject: e.subject, text: String(e.body || '').slice(0, 8000) };
    },
    saveDraft: (id, body) => exclusive(async () => {
      const settings = await getSettings();
      const gmail = makeGmail();
      const st = normalizeState(await getState());
      const email = parseMessage(await gmail.getMessage(id));
      if (isMine(email, myEmailOf(settings))) return { saved: false, reason: 'That email is from the user, so there is nobody to reply to.' };
      const placed = await placeReply(gmail, st, email, body);
      if (placed.answered) return { saved: false, reason: 'The user already replied in that conversation.' };
      if (!placed.draftId) return { saved: false, reason: 'That conversation already has a draft the user wrote. Morrow left it alone.' };
      st.drafted[email.threadId] = placed.draftId;
      const item = st.items.find((i) => i.id === email.id);
      if (item) Object.assign(item, { draftId: placed.draftId, draftText: placed.draftText, draftedAt: Date.now(), userEdited: false });
      await setState(st);
      log.info('An AI app saved a reply draft');
      return { saved: true, to: email.from, subject: email.subject, note: 'Saved as a draft in Gmail for the user to review. It was not sent.' };
    }),
    async listPromises() {
      return openPromises(await getState()).map((p) => ({ kind: p.kind, what: p.what, due: p.due || '', to: p.to || '', from: p.from || '', subject: p.subject || '' }));
    },
    async listMeetings() {
      const res = await briefsNow();
      if (!res.ok) throw new Error(res.error || 'Morrow could not read the calendar');
      if (res.off) return { note: res.off === 'calendar' ? 'Google Calendar is off in Morrow.' : 'Meeting briefs are off in Morrow.' };
      return res.briefs.map((b) => ({ title: b.title, start: new Date(b.start).toISOString(), people: b.people, emails: b.emails.map((e) => ({ id: e.id, from: e.from, subject: e.subject, summary: e.summary })), last_note: b.lastNote ? { title: b.lastNote.title, summary: b.lastNote.summary } : null }));
    },
  };
}

// Morrow for Windows serves this on 127.0.0.1 when AI apps are on in Settings.
if (chrome.morrowDesktop) {
  const handle = makeMcp(mcpKit(), { version: chrome.runtime.getManifest?.()?.version || '' });
  globalThis.morrowMcp = {
    async settings() { return (await getSettings()).mcp; },
    async handle(msg, who = '') {
      const res = await handle(msg);
      if (msg?.method === 'tools/call') log.info(`AI app used ${String(msg.params?.name || '').slice(0, 40)}`, { app: who.slice(0, 60), error: !!res?.result?.isError });
      return res;
    },
  };
}

// Phone link: Morrow for iPhone asks this computer's AI to read an email, and sees Morrow's list.
if (chrome.morrowDesktop) {
  globalThis.morrowPhone = {
    handle: makePhone({
      async hello() {
        const settings = await getSettings();
        return { ok: true, app: 'morrow', link: 1, version: chrome.runtime.getManifest?.()?.version || '', account: settings.account || '', ai: aiName(settings), voice: { name: settings.voice?.name || settings.profile?.name || '', signOff: settings.voice?.signOff || '', notes: settings.voice?.notes || '', preset: settings.voice?.preset || 'friendly', sample: settings.voice?.sample || '' } };
      },
      async decide(email, opts) {
        const settings = await getSettings();
        if (!aiReady(settings)) throw Object.assign(new Error('Set up an AI in Morrow on your computer first'), { status: 409 });
        const started = Date.now();
        const d = await makeDecider(settings)(email, opts);
        log.info(`Phone asked the AI (${opts.mode})`, { ai: aiName(settings), ms: Date.now() - started });
        sortWhileAwake().catch(() => {});
        return d;
      },
      linkPull: (body, who) => linkPull(body, who),
      linkPush: (body, who) => linkPush(body, who),
      async list({ limit }) {
        const settings = await getSettings();
        const state = await getState();
        return {
          account: settings.account || '',
          items: (state.items || []).filter((i) => !i.skipped).slice(0, limit).map((i) => ({ id: i.id, threadId: i.threadId, from: i.from, fromEmail: i.fromEmail, subject: i.subject, summary: i.summary, status: i.status, smartLabel: i.smartLabel || '', priority: i.priority || '', draftId: i.draftId || '', draftText: i.draftText || '', done: !!i.done, archived: !!i.archived, date: i.date, org: !!i.org })),
          drafted: state.drafted || {},
        };
      },
    }),
  };
}

// ---------- Link: one record of what you did, in every Morrow app ----------
// Morrow for Windows holds it. The Chrome extension on the same computer and Morrow for iPhone pull
// what changed, merge it with their own and send back what Windows hasn't got (see lib/link.js).
// Only Morrow's own notes move: nothing here sends, deletes or forwards mail.

// Where Windows keeps the list for an account: the open one, or one parked beside it.
async function linkStateFor(account) {
  const acct = String(account || '').toLowerCase();
  if (!acct) return null;
  const settings = await getSettings();
  if (String(settings.account || '').toLowerCase() === acct) return { read: getState, write: async (st) => setState({ ...st, unseen: (await getState()).unseen || 0 }) };
  const key = stateKey(acct);
  if (!(await local.get(key))[key]) return null;
  return { read: async () => ({ ...freshState(), ...((await local.get(key))[key] || {}) }), write: (st) => local.set({ [key]: st }) };
}

// Whether this copy of Morrow sorts the account, so the app asking can leave sorting to it.
async function linkInfo(account = '') {
  const settings = await getSettings();
  const state = await getState();
  const mine = !!settings.account && String(settings.account).toLowerCase() === String(account || '').toLowerCase();
  const recent = Date.now() - (state.lastRun || 0) < Math.max(3 * checkMinutes(settings), 20) * 60000;
  return { app: 'morrow-windows', version: chrome.runtime.getManifest?.()?.version || '', account: settings.account || '', sorts: mine && !settings.paused && aiReady(settings) && !state.needsAuth && recent };
}

const linkStore = (who) => ({
  settings: getSettings,
  saveSettings: (s) => local.set({ settings: s, linkNote: { at: Date.now(), who } }),
  where: async (account) => {
    const w = await linkStateFor(account);
    return w && { read: async () => normalizeState(await w.read()), write: w.write };
  },
});

async function linkPull(body = {}, who = 'another app') {
  return { ...(await hubPull(linkStore(who), body)), info: await linkInfo(body.account) };
}

// In the queue, so a check that is running never writes over what came in.
function linkPush(body = {}, who = 'another app') {
  return exclusive(async () => {
    const out = await hubPush(linkStore(who), body);
    if (out.took) log.info(`Took ${out.took} changes from ${who}`, { skipped: out.skipped });
    return out;
  });
}

if (chrome.morrowDesktop) {
  globalThis.morrowLink = {
    handle: makeLinkRoutes({
      hello: () => linkInfo(''),
      pull: (body, who) => linkPull(body, who),
      push: (body, who) => linkPush(body, who),
      // Sort now, pressed in the Chrome extension while this app sorts.
      sort: () => sortBatch(),
      // Morrow's own extension asks for the key, so nobody has to copy a code.
      pair: async ({ account } = {}) => {
        const out = pairFor(await getSettings(), account);
        if (out.ok) log.info('Linked with the Chrome extension');
        return out;
      },
    }),
  };
  // The link is on by itself, so it needs a key from the start.
  (async () => {
    const s = await getSettings();
    if (s.chromeLink.on && !s.chromeLink.key) await local.set({ settings: { ...s, chromeLink: { ...s.chromeLink, key: newMcpKey() } } });
  })().catch(() => {});
}

// The Chrome extension's side: it asks Morrow for Windows on this computer.
async function windowsCall(key, method, path, body, timeout = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(`http://127.0.0.1:${LINK_PORT}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const j = await res.json().catch(() => ({}));
    if (res.status === 401) throw Object.assign(new Error('Morrow for Windows didn’t accept the link code. Copy a fresh one from Morrow for Windows: Settings, Chrome extension.'), { code: 'bad_key' });
    if (!res.ok) throw Object.assign(new Error(j?.error || `Morrow for Windows answered ${res.status}`), { code: 'http' });
    return j;
  } catch (e) {
    if (e.code) throw e;
    throw Object.assign(new Error('Morrow for Windows isn’t answering. Check that it’s running (it lives in the tray) and that the link is on in its Settings.'), { code: 'offline' });
  } finally {
    clearTimeout(t);
  }
}

const linkOn = (s) => !chrome.morrowDesktop && !!s.windowsLink?.on && !!s.windowsLink?.key;

// Not linked yet: ask Morrow for Windows on this computer for the key. It answers Morrow's own
// extension only, with a Gmail account it has too. Quiet when it isn't there.
async function linkPair(settings) {
  if (chrome.morrowDesktop || settings.windowsLink.off || !settings.account) return '';
  let res;
  try {
    res = await windowsCall('', 'POST', '/link/pair', { account: settings.account }, 5000);
  } catch {
    return '';
  }
  if (!res?.ok || !/^[0-9a-f]{64}$/.test(res.key || '')) {
    if (res?.error) await local.set({ linkStatus: { ok: false, at: Date.now(), error: res.error, code: res.code || '' } });
    return '';
  }
  await local.set({ settings: { ...(await getSettings()), windowsLink: { on: true, key: res.key, off: false } } });
  log.info('Linked with Morrow for Windows');
  return res.key;
}

async function linkOnce() {
  let settings = await getSettings();
  if (chrome.morrowDesktop) return null;
  if (!linkOn(settings)) {
    if (!(await linkPair(settings))) return null;
    settings = await getSettings();
  }
  const key = settings.windowsLink.key;
  const keyMark = hashOf(key);
  const saved = (await local.get('linkBase')).linkBase || {};
  // A new link code may be another computer: start from nothing rather than from its base.
  const base = saved.key === keyMark ? saved : {};
  const state = settings.account ? normalizeState(await getState()) : null;
  try {
    const out = await syncWithHub({
      pull: (b) => windowsCall(key, 'POST', '/link/pull', b),
      push: (b) => windowsCall(key, 'POST', '/link/push', b),
    }, { account: settings.account, settings, state, base });
    if (changed(out.cfg)) {
      // Settings changed here a moment ago keep the newer change; the next pass sends it.
      const now = await getSettings();
      const g = guard(settingsEntries(now), { ...out.cfg, seen: hashesOf(settingsEntries(settings)) });
      if (changed(g.ok)) await local.set({ settings: applySettings(now, g.ok), linkNote: { at: Date.now(), who: 'Morrow for Windows' } });
    }
    if (state && (changed(out.state) || out.lists)) {
      const a = applyState(state, out.state || {});
      const b = addLists(state, out.lists);
      if (a || b) await setState({ ...state, unseen: (await getState()).unseen || 0 });
    }
    const status = { ok: true, at: Date.now(), info: out.info, error: out.pushed ? '' : out.pushError || 'Morrow for Windows didn’t take the changes' };
    await local.set({ linkBase: { key: keyMark, ...out.base }, linkStatus: status });
    const took = Object.keys(out.cfg.set).length + out.cfg.del.length + (out.state ? Object.keys(out.state.set).length + out.state.del.length : 0);
    if (took || out.sent.cfg || out.sent.state) log.info(`Linked with Morrow for Windows: ${took} in, ${out.sent.cfg + out.sent.state} out`);
    return status;
  } catch (e) {
    const status = { ok: false, at: Date.now(), error: String(e.message || e), code: e.code || '' };
    await local.set({ linkStatus: status });
    // Morrow for Windows has a new key (a new code, or a new install): ask for it again next time.
    if (e.code === 'bad_key') await local.set({ settings: { ...(await getSettings()), windowsLink: { on: false, key: '', off: false } } });
    return status;
  }
}

// One pass at a time, in the queue with sorting. Asked again while one waits: the same pass.
let linkWaiting = null;
function linkSync() {
  if (chrome.morrowDesktop) return Promise.resolve(null);
  if (!linkWaiting) linkWaiting = exclusive(async () => { linkWaiting = null; return linkOnce(); });
  return linkWaiting;
}
const LINK_AFTER = new Set(['setStatus', 'archive', 'unarchive', 'snooze', 'unsnooze', 'wake', 'markDone', 'archiveMany', 'runAction', 'screen', 'unblockSender', 'promiseDone', 'forgetLearned', 'saveDraft', 'redraft', 'draftReply', 'openEmail', 'addPersonRule', 'imageSender', 'adopt', 'startOver', 'seen']);
let linkTimer = null;
function linkSoon(ms = 2500) {
  if (chrome.morrowDesktop) return;
  clearTimeout(linkTimer);
  linkTimer = setTimeout(() => linkSync().catch(() => {}), ms);
}

// The check on the timer. With Morrow for Windows sorting this inbox, this copy shows its work
// instead of sorting the same mail again.
async function sortTick() {
  const linked = await linkSync().catch(() => null);
  if (linked?.ok && linked.info?.sorts) return { ok: true, linked: true };
  const out = await sortBatch();
  if (linked) linkSoon(500);
  return out;
}

// Sort now, pressed here: Morrow for Windows sorts when it does the sorting, then this copy catches up.
async function sortPressed() {
  const linked = await linkSync().catch(() => null);
  if (linked?.ok && linked.info?.sorts) {
    const key = (await getSettings()).windowsLink.key;
    try {
      const out = await windowsCall(key, 'POST', '/link/sort', {}, 330000);
      await linkSync().catch(() => {});
      return { ...out, linked: true };
    } catch { /* Windows stopped answering: sort here. */ }
  }
  const out = await sortBatch();
  if (linked) linkSoon(500);
  return out;
}

// ---------- One inbox across accounts ----------
// Every Gmail account added to Morrow keeps getting sorted, not only the open one: each check also
// sorts one of the others, in turn, with a quiet sign-in for that account. All inboxes shows them
// together. Gmail is checked to make sure each token belongs to its own account.
async function quietToken(email) {
  const key = `auth:${email.toLowerCase()}`;
  const { [key]: hit } = await session.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.token;
  const s = await getSettings();
  const url = buildAuthUrl({ clientId: clientIdOf(s), redirectUri: chrome.identity.getRedirectURL(), interactive: false, loginHint: email, scopes: [SCOPE] });
  const redirect = await chrome.identity.launchWebAuthFlow({ url, interactive: false, abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 10000 });
  const auth = parseRedirect(redirect, Date.now(), [SCOPE]);
  await session.set({ [key]: auth });
  return auth.token;
}
const makeGmailFor = (email) => baseGmail(() => quietToken(email).catch(() => { throw new GmailAuthError(`Sign in to ${email} again`); }), fetch, () => session.remove(`auth:${email.toLowerCase()}`), {
  onCall: (c) => c.status >= 400 && log.warn(`Gmail (other account) ${c.method} ${c.path} answered ${c.status}`, { ms: c.ms }),
});

// Sorts the next other account. Runs inside the sorting queue, after the open account.
async function sortOtherAccount() {
  const settings = await getSettings();
  if (!settings.sortAllAccounts || !settings.account) return null;
  const others = (settings.accounts || []).filter((a) => a.email.toLowerCase() !== settings.account.toLowerCase());
  if (!others.length) return null;
  const { otherTurn = 0 } = await session.get('otherTurn');
  const entry = others[otherTurn % others.length];
  await session.set({ otherTurn: otherTurn + 1 });
  const key = stateKey(entry.email);
  const parked = (await local.get(key))[key] || {};
  const gmail = makeGmailFor(entry.email);
  try {
    const p = await gmail.profile();
    if (String(p.emailAddress || '').toLowerCase() !== entry.email.toLowerCase()) throw new GmailAuthError('Signed in to a different account');
    const own = { ...settings, account: entry.email, aliases: entry.aliases || [], googleApps: entry.googleApps || settings.googleApps };
    const out = await runCycle({ parallel: atOnce(settings), gmail, decide: makeDecider(own, parked), settings: own, state: parked, myEmail: [entry.email, ...(entry.aliases || [])].join(',') });
    out.state.needsAuth = false;
    // The open account may have switched while this ran; only this account's saved list is written.
    const now = await getSettings();
    if (now.account?.toLowerCase() !== entry.email.toLowerCase()) await local.set({ [key]: out.state });
    if (out.results.length) log.info(`Sorted ${out.results.length} for another account`, { drafts: out.drafts });
    return out;
  } catch (e) {
    if (e instanceof GmailAuthError) {
      const now = await getSettings();
      if (now.account?.toLowerCase() !== entry.email.toLowerCase()) await local.set({ [key]: { ...parked, needsAuth: true } });
      log.warn('Another account needs a sign-in before Morrow can sort it');
    } else logFailure('Sorting another account', e);
    return null;
  }
}

// Every account's mail, for All inboxes: the open account's items, then each other account's.
async function allInboxes() {
  const settings = await getSettings();
  const accounts = [settings.account, ...(settings.accounts || []).map((a) => a.email)].filter(Boolean)
    .filter((e, i, all) => all.findIndex((x) => x.toLowerCase() === e.toLowerCase()) === i);
  const out = [];
  for (const email of accounts) {
    const open = email.toLowerCase() === String(settings.account).toLowerCase();
    const st = open ? await getState() : (await local.get(stateKey(email)))[stateKey(email)] || {};
    out.push({ email, open, needsAuth: !!st.needsAuth, lastRun: st.lastRun || 0, items: (st.items || []).slice(0, 300) });
  }
  return { ok: true, accounts: out };
}

async function digest() {
  const state = await getState();
  const since = Date.now() - 24 * 3600 * 1000;
  const drafts = state.items.filter((i) => i.draftId && i.at > since).length;
  const archived = autoArchivedSince(state.items, since).length;
  const held = state.items.filter((i) => i.screening).length;
  if (!drafts && !archived && !held) return;
  const parts = [
    drafts ? `${drafts} ${drafts === 1 ? 'draft is' : 'drafts are'} ready for you to review.` : '',
    archived ? `Morrow archived ${archived} ${archived === 1 ? 'email' : 'emails'} for you.` : '',
    held ? `${held} from new senders ${held === 1 ? 'is' : 'are'} in the Screener.` : '',
  ];
  chrome.notifications.create(`digest-${Date.now()}`, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: 'Good morning',
    message: parts.filter(Boolean).join(' '),
  });
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  await schedule();
  if (reason === 'install') openApp('#welcome');
});
chrome.runtime.onStartup.addListener(schedule);

// Reschedule whenever a setting that shapes the schedule changes, however it was changed.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const a = withDefaults(changes.settings.oldValue);
  const b = withDefaults(changes.settings.newValue);
  if (checkMinutes(a) !== checkMinutes(b) || a.paused !== b.paused || a.digestTime !== b.digestTime || JSON.stringify(a.windowsLink) !== JSON.stringify(b.windowsLink)) schedule();
  // A setting you share changed: tell Morrow for Windows soon.
  if (linkOn(b) && hashOf(settingsEntries(a)) !== hashOf(settingsEntries(b))) linkSoon();
  // Everyone already in Morrow's list counts as known when the Screener is turned on.
  if (b.screener && !a.screener) exclusive(async () => { const st = await getState(); seedSenders(st); await setState(st); }).catch(() => {});
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'sort' || a.name === 'again') sortTick();
  if (a.name === 'link') linkSync().catch(() => {});
  // Skip an import tick while another job is running; the next minute picks it up.
  if (a.name === 'import' && !busy) importNow();
  if (a.name === 'digest') digest();
  if (a.name === 'wake') wakeTick();
  if (a.name === 'meetings') meetingTick().catch((e) => log.warn(`Meeting briefs: ${e.message || e}`));
});

chrome.notifications.onClicked.addListener((id) => {
  if (String(id).startsWith('meeting-')) return openApp('#box=meetings');
  if (String(id).startsWith('papers-')) return openApp('#box=snoozed');
  chrome.tabs.create({ url: 'https://mail.google.com/mail/u/0/#drafts' });
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target === 'offscreen') return false;
  // Something you did here, or the panel opened: catch up with Morrow for Windows soon.
  if (LINK_AFTER.has(msg?.type)) linkSoon(msg.type === 'seen' ? 300 : 2500);
  (async () => {
    switch (msg?.type) {
      case 'sort':
        return sortPressed();
      case 'connect': {
        // The welcome screen shows each step, so it never looks frozen. With add, Google asks which
        // account; a different one is added next to the open one, which keeps its mail.
        const before = await getSettings();
        const beforeState = await getState();
        await local.set({ connecting: 'browser' });
        try {
          await authFlow(true, undefined, msg.add ? { loginHint: '' } : {});
        } finally {
          await local.remove('connecting');
        }
        await local.set({ connecting: 'account' });
        const p = await makeGmail().profile().finally(() => local.remove('connecting'));
        const aliases = await makeGmail().listOwnAddresses().catch(() => []);
        const email = p.emailAddress;
        const other = before.account && before.account.toLowerCase() !== email.toLowerCase();
        if (other) {
          // Put the open account away with its mail, and bring back this one's if it was here before.
          const parked = (await local.get(stateKey(email)))[stateKey(email)];
          await local.set({ [stateKey(before.account)]: beforeState, state: parked || {} });
          await local.remove([stateKey(email), 'photos']);
        }
        const now = await getSettings();
        const known = findAccount(now, email);
        let settings = { ...(other ? remember({ ...now, ...{ account: before.account, profile: before.profile, aliases: before.aliases, googleScopes: before.googleScopes, googleApps: before.googleApps } }) : now) };
        settings = { ...settings, account: email, aliases, profile: now.profile, googleScopes: now.googleScopes, googleApps: other ? (known?.googleApps || appsOn(now.googleScopes)) : now.googleApps, signedOut: false };
        await local.set({ settings: remember(settings) });
        log.info(`Gmail connected as ${email}${other ? ' (added next to another account)' : ''}`);
        const state = await getState();
        await setState({ ...state, needsAuth: false, lastError: '' });
        if (other) await schedule();
        // After the first connect, start sorting the mail already in the inbox.
        if (!state.import && settings.onboarded) beginImport(settings.importDays);
        return { ok: true, account: email, added: other };
      }
      case 'useAccount':
        return exclusive(() => useAccount(String(msg.email || '')));
      case 'disconnect':
        await session.remove('auth');
        return { ok: true };
      case 'signOut':
        // Started from Settings after the user confirms. Gmail itself, its labels and drafts stay
        // as they are; Morrow forgets this inbox on this computer and gives up Google's access.
        // Another saved account, if there is one, opens in its place.
        return exclusive(async () => {
          const token = (await session.get('auth')).auth?.token;
          if (token) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST', mode: 'no-cors' }).catch(() => {});
          await session.remove('auth');
          const s = await getSettings();
          const gone = s.account;
          const next = nextAccount(s, gone);
          await local.remove(['state', 'photos', 'connecting', stateKey(gone)]);
          if (next) {
            await local.set({ settings: forget(openAccount(s, next), gone) });
            const parked = (await local.get(stateKey(next.email)))[stateKey(next.email)];
            await local.set({ state: parked || {} });
            await local.remove(stateKey(next.email));
            try { await authFlow(false); } catch { await setState({ ...(await getState()), needsAuth: true }); }
            await schedule();
          } else {
            await local.set({ settings: forget({ ...openAccount(s, ''), voice: { ...s.voice, sample: '' }, signedOut: true }, gone) });
          }
          await setBadge({ unseen: 0 }).catch(() => {});
          log.info(next ? 'Signed out of one Gmail account; opened another' : 'Signed out of Gmail');
          return { ok: true, account: next?.email || '' };
        });
      case 'reschedule':
        await schedule();
        return { ok: true };
      case 'startImport':
        return beginImport(msg.days);
      case 'importStep':
        return importNow();
      case 'redraft':
        return panelDraft(redraft, { id: msg.id, instruction: String(msg.instruction || '').slice(0, 500), previous: typeof msg.previous === 'string' ? msg.previous : undefined });
      case 'draftReply':
        return panelDraft(draftReply, { id: msg.id });
      case 'recentInbox':
        return recentInbox(!!msg.force);
      case 'adopt':
        return adoptEmail(String(msg.id || ''), msg.status);
      case 'openEmail':
        return openEmail(String(msg.id || ''));
      case 'saveDraft':
        return panelAction(saveDraft, { id: msg.id, text: String(msg.text ?? ''), cc: String(msg.cc || '') });
      case 'sendReply':
        return sendMail(msg, true);
      case 'sendNew':
        return sendMail(msg, false);
      case 'cancelSend':
        return cancelSend(String(msg.token || ''));
      case 'saveNew': {
        const out = await readyMail({ gmail: makeGmail(), draftId: String(msg.draftId || ''), to: String(msg.to || ''), cc: String(msg.cc || ''), subject: String(msg.subject || ''), text: String(msg.text ?? ''), sending: false });
        log.info('Saved a new email as a draft');
        return { ok: true, draftId: out.draftId };
      }
      case 'setStatus':
        return panelAction(setStatus, { id: msg.id, status: msg.status, undo: !!msg.undo });
      case 'archive':
        return panelAction(archive, { id: msg.id });
      case 'unarchive':
        return panelAction(unarchive, { id: msg.id });
      case 'snooze':
        return panelAction(snooze, { id: msg.id, until: Number(msg.until) });
      case 'unsnooze':
        return panelAction(unsnooze, { id: msg.id });
      case 'wake':
        return wakeTick();
      case 'runAction':
        return runAction(msg.action, !!msg.undo);
      case 'archiveMany':
        return archiveMany((Array.isArray(msg.ids) ? msg.ids : []).map(String).slice(0, 500), !!msg.undo);
      case 'addPersonRule': {
        const rule = normalizePerson(msg.rule || {});
        if (!rule.match) return { ok: false, error: 'Type an address, a domain or a name' };
        const settings = await getSettings();
        const people = [...(settings.people || []).filter((r) => r.match.toLowerCase() !== rule.match.toLowerCase()), rule];
        await local.set({ settings: { ...settings, people } });
        log.info('People rule saved');
        return { ok: true, rule };
      }
      case 'imageSender': {
        // Remember (or forget) a sender whose pictures load without asking.
        const email = String(msg.email || '').trim().toLowerCase();
        if (!email.includes('@')) return { ok: false, error: 'No sender address' };
        const settings = await getSettings();
        const rest = (settings.imageSenders || []).filter((x) => x !== email);
        await local.set({ settings: { ...settings, imageSenders: msg.on ? [...rest, email].slice(-300) : rest } });
        log.info(msg.on ? 'Pictures on for a sender' : 'Pictures off for a sender');
        return { ok: true };
      }
      case 'markDone':
        return panelAction(markDone, { id: msg.id });
      case 'translate':
        return exclusive(async () => {
          const settings = await getSettings();
          const out = await translate({ gmail: makeGmail(), decide: makeDecider(settings), state: await getState(), id: msg.id });
          await setState(out.state);
          return { ok: true, text: out.text };
        });
      case 'screen':
        return exclusive(async () => {
          const out = await screenSender({ gmail: makeGmail(), state: await getState(), id: String(msg.id || ''), allow: !!msg.allow });
          await setState(out.state);
          log.info(msg.allow ? 'Allowed a new sender' : 'Blocked a new sender', { emails: out.count });
          return { ok: true, count: out.count };
        });
      case 'unblockSender':
        return exclusive(async () => {
          const state = await getState();
          setSender(state, String(msg.email || ''), 'allowed');
          await setState(state);
          return { ok: true };
        });
      case 'allInboxes':
        return allInboxes();
      case 'mcpKey': {
        // A new key for AI apps; the old one stops working at once.
        const settings = await getSettings();
        const key = newMcpKey();
        await local.set({ settings: { ...settings, mcp: { ...settings.mcp, key } } });
        return { ok: true, key };
      }
      case 'phoneKey': {
        // A new pairing key for Morrow for iPhone; the old one stops working at once.
        const settings = await getSettings();
        const key = newMcpKey();
        await local.set({ settings: { ...settings, phone: { ...settings.phone, key } } });
        return { ok: true, key };
      }
      case 'chromeLinkKey': {
        // Morrow for Windows: a new link code for the Chrome extension; the old one stops working at once.
        const settings = await getSettings();
        const key = newMcpKey();
        await local.set({ settings: { ...settings, chromeLink: { ...settings.chromeLink, key } } });
        return { ok: true, key };
      }
      case 'chromeLinkInfo':
        return { ok: true, ...((await globalThis.morrowLinkInfo?.()) || { available: false }) };
      case 'windowsLink': {
        // The Chrome extension: unlink (and stay unlinked), link again by itself, or link with a code.
        const settings = await getSettings();
        if (msg.unlink) {
          await local.set({ settings: { ...settings, windowsLink: { on: false, key: '', off: true } } });
          await local.remove(['linkBase', 'linkStatus']);
          return { ok: true };
        }
        if (!msg.key) {
          await local.set({ settings: { ...settings, windowsLink: { ...settings.windowsLink, off: false } } });
          const status = await linkSync();
          if (status) return { ok: !!status.ok, error: status.error || '', status };
          const why = (await local.get('linkStatus')).linkStatus;
          return { ok: false, error: why?.error && Date.now() - why.at < 30000 ? why.error : 'Morrow for Windows isn’t answering on this computer. Check that it’s running (it lives in the tray).' };
        }
        try {
          const hello = await windowsCall(msg.key, 'GET', '/link/hello', null, 6000);
          await local.set({ settings: { ...(await getSettings()), windowsLink: { on: true, key: msg.key, off: false } } });
          const first = await linkSync();
          return { ok: !!first?.ok, error: first?.error || '', hello, status: first };
        } catch (e) {
          return { ok: false, error: e.message, code: e.code || '' };
        }
      }
      case 'linkNow':
        return { ok: true, status: await linkSync() };
      case 'phoneInfo':
        return { ok: true, ...((await globalThis.morrowPhoneInfo?.()) || { available: false }) };
      case 'mcpInfo':
        return { ok: true, ...(globalThis.morrowMcpInfo?.() || { available: false }) };
      case 'meetingBriefs':
        return briefsNow();
      case 'upcomingEvents': {
        const settings = await getSettings();
        if (!appOn(settings, 'calendar')) return { ok: true, events: [] };
        try {
          const list = await makeWorkspaceClient().events(Date.now() - 3600e3, Date.now() + 14 * 864e5, 25);
          return { ok: true, events: list.map((e) => { const line = eventLine(e, userZone()); return { id: `${e.start}-${e.title}`, title: e.title, when: line.slice(0, Math.max(0, line.length - e.title.length - 2)), line }; }) };
        } catch (e) {
          return workspaceFailure(e);
        }
      }
      case 'onlineCheck': {
        const base = await getSettings();
        return checkOnline({ ...base, onlineService: msg.service || base.onlineService, onlineKey: String(msg.key ?? base.onlineKey).trim(), onlineModel: msg.model ?? base.onlineModel, onlineAddress: msg.address ?? base.onlineAddress }, fetch, { test: !!msg.test });
      }
      case 'granolaCheck': {
        const key = String(msg.key || '').trim();
        if (!keyLooksRight(key)) return { ok: false, error: 'That doesn’t look like a Granola API key' };
        try {
          await makeGranola(key, fetch).check();
          return { ok: true };
        } catch (e) {
          return { ok: false, error: e.message };
        }
      }
      case 'searchNotes': {
        const granola = granolaOf(await getSettings());
        if (!granola) return { ok: true, notes: [], code: 'off' };
        try {
          const q = String(msg.query || '').trim().slice(0, 60);
          return { ok: true, notes: q.length > 1 ? await granola.search({ keywords: [q], max: 6 }) : await granola.recent(6) };
        } catch (e) {
          return { ok: false, error: e.message };
        }
      }
      case 'promiseDone':
        return exclusive(async () => {
          const state = await getState();
          markPromise(state, String(msg.id || ''), msg.done !== false);
          await setState(state);
          return { ok: true };
        });
      case 'forgetLearned':
        return exclusive(async () => {
          const state = await getState();
          state.learned = {};
          await setState(state);
          log.info('Forgot what Morrow learned from your changes');
          return { ok: true };
        });
      case 'summarize':
        return exclusive(async () => {
          const settings = await getSettings();
          const out = await summarize({ gmail: makeGmail(), decide: makeDecider(settings), state: await getState(), id: msg.id });
          await setState(out.state);
          return { ok: true, summary: out.summary };
        });
      case 'ask':
        return askInSteps(msg);
      case 'startOver': {
        // Started from the settings page, after the user confirms. Edited drafts are kept.
        const out = await exclusive(async () => {
          const settings = await getSettings();
          let state = await getState();
          const gmail = makeGmail();
          const d = msg.drafts ? await removeDrafts({ gmail, state }) : { state, deleted: 0, kept: 0 };
          state = d.state;
          const l = msg.labels ? await clearLabels({ gmail, state, settings }) : { state, cleared: 0 };
          state = { ...l.state, import: null, lastError: '' };
          await setState(state);
          return { deleted: d.deleted, kept: d.kept, cleared: l.cleared };
        });
        if (msg.labels && msg.resort) beginImport((await getSettings()).importDays);
        return { ok: true, ...out };
      }
      case 'findStaleDrafts': {
        // Read-only: lists Morrow's own unneeded drafts for Settings to show. Nothing changes here.
        const out = await findStaleDrafts({ gmail: makeGmail(), state: await getState() });
        log.info(`Draft clean-up found ${out.drafts.length} (kept ${out.kept} you edited)`);
        return { ok: true, ...out };
      }
      case 'deleteStaleDrafts': {
        // Started from Settings after the user picks the drafts and confirms.
        const out = await exclusive(async () => {
          const d = await deleteStaleDrafts({ gmail: makeGmail(), state: await getState(), ids: msg.ids });
          await setState(d.state);
          return { deleted: d.deleted, kept: d.kept };
        });
        log.info(`Draft clean-up deleted ${out.deleted}, kept ${out.kept}`);
        return { ok: true, ...out };
      }
      case 'learnStyle': {
        const out = await learnStyle({ gmail: makeGmail() });
        if (out.count) {
          const settings = await getSettings();
          await local.set({ settings: { ...settings, voice: { ...settings.voice, sample: out.sample } } });
        }
        return { ok: true, ...out };
      }
      case 'keepalive':
        return { ok: true };
      case 'googleApps':
        return setGoogleApps(msg.apps);
      case 'checkGoogleApp':
        if (!APP_KEYS.includes(msg.app)) return { ok: false, error: 'Unknown app' };
        return (await needApp(msg.app)) || checkGoogleApp(msg.app);
      case 'freeTimes': {
        const off = await needApp('calendar');
        if (off) return off;
        try {
          const f = timeFinder();
          return { ok: true, times: await f.times(Number(msg.minutes) === 60 ? 60 : 30), timeZone: f.timeZone };
        } catch (e) {
          return workspaceFailure(e);
        }
      }
      case 'photos': {
        // People's own photos, from Google Contacts. Kept for half a day, then fetched again.
        const s = await getSettings();
        if (!appOn(s, 'contacts') || s.showLogos === false) return { ok: true, photos: {}, off: !appOn(s, 'contacts') };
        const { photos: cached } = await local.get('photos');
        if (cached?.at && Date.now() - cached.at < 12 * 3600e3 && cached.account === s.account && !msg.fresh) return { ok: true, photos: cached.map || {} };
        try {
          const map = await makeWorkspaceClient().contactPhotos();
          const kept = Object.fromEntries(Object.entries(map).slice(0, 5000));
          await local.set({ photos: { at: Date.now(), account: s.account, map: kept } });
          log.info(`Contact photos: ${Object.keys(kept).length}`);
          return { ok: true, photos: kept };
        } catch (e) {
          if (cached?.map) return { ok: true, photos: cached.map };
          return workspaceFailure(e);
        }
      }
      case 'searchPeople': {
        const off = await needApp('contacts');
        if (off) return off;
        try {
          return { ok: true, people: await makeWorkspaceClient().searchPeople(String(msg.query || '').slice(0, 60), 6) };
        } catch (e) {
          return workspaceFailure(e);
        }
      }
      case 'searchFiles': {
        const off = await needApp('drive');
        if (off) return off;
        try {
          return { ok: true, files: await makeWorkspaceClient().searchFiles(String(msg.query || '').slice(0, 60), 6) };
        } catch (e) {
          return workspaceFailure(e);
        }
      }
      case 'logs': {
        await log.flush();
        const settings = await getSettings();
        const state = await getState();
        const { [LOG_KEY]: logs = [] } = await local.get(LOG_KEY);
        const text = formatLogs(logs, {
          version: chrome.runtime.getManifest().version,
          browser: navigator.userAgent,
          ai: aiName(settings),
          extra: `Sorted items: ${(state.items || []).length}. Last check: ${state.lastRun ? new Date(state.lastRun).toISOString() : 'never'}. Checks every ${checkMinutes(settings)} min${settings.paused ? ' (paused)' : ''}. Older mail: ${state.import ? `${state.import.done}/${state.import.total}${state.import.active ? ' running' : ''}` : 'none'}.`,
        });
        return { ok: true, text, count: logs.length };
      }
      case 'clearLogs':
        await local.remove(LOG_KEY);
        return { ok: true };
      case 'log':
        // A page reports something for the log. Only its own short text is kept, masked.
        log[msg.level === 'error' ? 'error' : msg.level === 'warn' ? 'warn' : 'info'](`${String(msg.where || 'page').slice(0, 20)}: ${String(msg.msg || '').slice(0, 300)}`, msg.detail);
        return { ok: true };
      case 'seen': {
        const state = await getState();
        state.unseen = 0;
        await setState(state);
        await setBadge(state);
        return { ok: true };
      }
      case 'pause': {
        // Pause or resume all sorting: new mail and older mail. Snoozed mail still comes back on time.
        const settings = await getSettings();
        await local.set({ settings: { ...settings, paused: !!msg.paused } });
        await schedule();
        log.info(msg.paused ? 'Sorting paused' : 'Sorting resumed');
        if (!msg.paused && (await getState()).import?.active) importNow();
        return { ok: true, paused: !!msg.paused };
      }
      case 'detect':
        return detectConnection();
      case 'status': {
        const a = await chrome.alarms.get('sort');
        return { ok: true, nextRun: a?.scheduledTime || 0, running: busy > 0 };
      }
      default:
        return { ok: false, error: 'Unknown message' };
    }
  })()
    .then((res) => {
      reply(res);
      if (res?.ok && WAKES_GPU.has(msg?.type)) sortWhileAwake().catch(() => {});
    })
    .catch((e) => {
      log.error(`${msg?.type || 'message'} failed: ${e.message || e}`, e.detail || e.stack || '');
      reply({ ok: false, error: String(e.message || e) });
    });
  return true;
});
