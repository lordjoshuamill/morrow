import { withDefaults, MODELS, aiReady, clientIdOf, checkMinutes } from './lib/settings.js';
import { runCycle, freshState } from './lib/run.js';
import { startImport, importStep } from './lib/importer.js';
import { redraft, draftReply, saveDraft, learnStyle } from './lib/drafts.js';
import { readEmail, markOpened, setStatus, archive, unarchive, markDone, summarize, ask } from './lib/inbox.js';
import { removeDrafts, clearLabels } from './lib/cleanup.js';
import { snooze, unsnooze, wakeDue } from './lib/snooze.js';
import { normalizePerson } from './lib/people.js';
import { makeGmail as baseGmail, GmailAuthError } from './lib/gmail.js';
import { buildAuthUrl, parseRedirect } from './lib/auth.js';
import { makeClient, classify } from './lib/classify.js';
import { classifyChromeAI } from './lib/providers/chromeai.js';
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
function makeDecider(settings) {
  return logged(settings, baseDecider(settings));
}

function baseDecider(settings) {
  if (settings.provider === 'ollama') return (email, opts = {}) => viaOffscreen('ollama-classify', email, settings, opts, 'Ollama');
  if (settings.provider === 'chrome') return (email, opts = {}) => chromeAIDecide(email, settings, opts);
  const client = makeClient(settings.anthropicKey);
  return async (email, opts = {}) => {
    const d = await classify(client, email, settings, opts);
    return { ...d, cost: costOf(settings.model, d.usage) };
  };
}

const aiName = (s) => (s.provider === 'ollama' ? `Ollama ${s.ollamaModel || '(auto)'}` : s.provider === 'chrome' ? "Chrome's built-in AI" : `Claude ${s.model}`);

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

async function authFlow(interactive) {
  const s = await getSettings();
  const url = buildAuthUrl({
    clientId: clientIdOf(s),
    redirectUri: chrome.identity.getRedirectURL(),
    interactive,
    loginHint: s.account,
  });
  const redirect = await chrome.identity.launchWebAuthFlow({
    url,
    interactive,
    // Let Google's silent prompt=none redirect finish before giving up.
    ...(interactive ? {} : { abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 10000 }),
  });
  const auth = parseRedirect(redirect);
  await session.set({ auth });
  return auth.token;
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

const makeGmail = () => baseGmail(getToken, fetch, () => session.remove('auth'), {
  onCall: (c) => c.status >= 400 && log.warn(`Gmail ${c.method} ${c.path} answered ${c.status}`, { ms: c.ms }),
});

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
  if (s.paused) return;
  chrome.alarms.create('sort', { delayInMinutes: 1, periodInMinutes: checkMinutes(s) });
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
      const started = Date.now();
      const out = await runCycle({ gmail: makeGmail(), decide: makeDecider(settings), settings, state, myEmail: myEmailOf(settings), onProgress: saver });
      state = out.state;
      log.info(`Check done: ${out.results.length} sorted, ${out.drafts} drafts, ${out.waiting} waiting`, { ms: Date.now() - started, ai: aiName(settings) });
      if (out.error) logFailure('Check', out.error);
      state.waitingCount = out.waiting;
      const startOfDay = new Date().setHours(0, 0, 0, 0);
      state.runs = [...(state.runs || []).filter((r) => r.at >= startOfDay), { at: Date.now(), sorted: out.results.length, drafts: out.drafts }];
      await finish(state, out.drafts, out.error);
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
      return { ok: !out.error, error: state.lastError, sorted: out.results.length, drafts: out.drafts, followUps: out.followUps.length };
    } catch (e) {
      logFailure('Check', e);
      state.lastError = String(e.message || e);
      state.needsAuth = e instanceof GmailAuthError;
      await setState(state);
      return { ok: false, error: state.lastError };
    }
  });
}

function importNow() {
  return exclusive(async () => {
    const settings = await getSettings();
    let state = await getState();
    if (!state.import?.active) {
      chrome.alarms.clear('import');
      return { ok: true, import: state.import };
    }
    if (await needsSetup(settings, state)) return { ok: false, error: state.lastError };
    try {
      const out = await importStep({ gmail: makeGmail(), decide: makeDecider(settings), settings, state, myEmail: myEmailOf(settings), onProgress: saver });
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
    const out = await fn({ gmail: makeGmail(), decide: makeDecider(settings), state: await getState(), ...args });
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
  if (out.woke.length) {
    log.info(`Snoozed mail back: ${out.woke.length}`);
    state.unseen = (state.unseen || 0) + out.woke.length;
    chrome.notifications.create(`wake-${Date.now()}`, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: out.woke.length === 1 ? `Back from snooze: ${out.woke[0].from}` : `${out.woke.length} emails are back from snooze`,
      message: out.woke.length === 1 ? out.woke[0].subject || '' : 'Open Morrow to see them.',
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

async function openEmail(id) {
  const email = await readEmail(makeGmail(), id);
  // Remembering that it was opened can wait for a running check; the email can't.
  exclusive(async () => setState(markOpened(await getState(), id))).catch(() => {});
  return { ok: true, email };
}

async function digest() {
  const state = await getState();
  const since = Date.now() - 24 * 3600 * 1000;
  const drafts = state.items.filter((i) => i.draftId && i.at > since).length;
  if (!drafts) return;
  chrome.notifications.create(`digest-${Date.now()}`, {
    type: 'basic',
    iconUrl: 'icons/icon128.png',
    title: 'Good morning',
    message: `${drafts} ${drafts === 1 ? 'draft is' : 'drafts are'} ready for you to review.`,
  });
}

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  await schedule();
  if (reason === 'install') chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(schedule);

// Reschedule whenever a setting that shapes the schedule changes, however it was changed.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  const a = withDefaults(changes.settings.oldValue);
  const b = withDefaults(changes.settings.newValue);
  if (checkMinutes(a) !== checkMinutes(b) || a.paused !== b.paused || a.digestTime !== b.digestTime) schedule();
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'sort') sortNow();
  // Skip an import tick while another job is running; the next minute picks it up.
  if (a.name === 'import' && !busy) importNow();
  if (a.name === 'digest') digest();
  if (a.name === 'wake') wakeTick();
});

chrome.notifications.onClicked.addListener(() => {
  chrome.tabs.create({ url: 'https://mail.google.com/mail/u/0/#drafts' });
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.target === 'offscreen') return false;
  (async () => {
    switch (msg?.type) {
      case 'sort':
        return sortNow();
      case 'connect': {
        await authFlow(true);
        const p = await makeGmail().profile();
        const settings = await getSettings();
        const aliases = await makeGmail().listOwnAddresses().catch(() => []);
        await local.set({ settings: { ...settings, account: p.emailAddress, aliases } });
        log.info(`Gmail connected as ${p.emailAddress}`);
        const state = await getState();
        await setState({ ...state, needsAuth: false, lastError: '' });
        // After the first connect, start sorting the mail already in the inbox.
        if (!state.import && settings.onboarded) beginImport(settings.importDays);
        return { ok: true, account: p.emailAddress };
      }
      case 'disconnect':
        await session.remove('auth');
        return { ok: true };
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
      case 'openEmail':
        return openEmail(String(msg.id || ''));
      case 'saveDraft':
        return panelAction(saveDraft, { id: msg.id, text: String(msg.text ?? '') });
      case 'setStatus':
        return panelAction(setStatus, { id: msg.id, status: msg.status });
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
      case 'markDone':
        return panelAction(markDone, { id: msg.id });
      case 'summarize':
        return exclusive(async () => {
          const settings = await getSettings();
          const out = await summarize({ gmail: makeGmail(), decide: makeDecider(settings), state: await getState(), id: msg.id });
          await setState(out.state);
          return { ok: true, summary: out.summary };
        });
      case 'ask':
        return exclusive(async () => {
          const settings = await getSettings();
          if (!aiReady(settings)) return { ok: false, error: 'Finish setup in Settings first' };
          const out = await ask({ decide: makeDecider(settings), state: await getState(), question: msg.question, history: msg.history });
          await setState(out.state);
          return { ok: true, answer: out.answer, itemIds: out.itemIds };
        });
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
      case 'status': {
        const a = await chrome.alarms.get('sort');
        return { ok: true, nextRun: a?.scheduledTime || 0, running: busy > 0 };
      }
      default:
        return { ok: false, error: 'Unknown message' };
    }
  })()
    .then(reply)
    .catch((e) => {
      log.error(`${msg?.type || 'message'} failed: ${e.message || e}`, e.detail || e.stack || '');
      reply({ ok: false, error: String(e.message || e) });
    });
  return true;
});
