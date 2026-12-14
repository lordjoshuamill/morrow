import { withDefaults, MODELS, aiReady } from './lib/settings.js';
import { runCycle, freshState } from './lib/run.js';
import { makeGmail as baseGmail, GmailAuthError } from './lib/gmail.js';
import { buildAuthUrl, parseRedirect } from './lib/auth.js';
import { makeClient, classify } from './lib/classify.js';
import { classifyOllama } from './lib/providers/ollama.js';
import { classifyChromeAI } from './lib/providers/chromeai.js';

// Chrome's model may not be exposed to service workers, so fall back to a hidden page.
async function chromeAIDecide(email, settings) {
  if ('LanguageModel' in self) return classifyChromeAI(email, settings);
  if (!(await chrome.offscreen.hasDocument?.())) {
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: ['DOM_PARSER'],
      justification: "Run Chrome's on-device language model to sort email",
    });
  }
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'chromeai-classify', email, settings });
  if (!res?.ok) throw Object.assign(new Error(res?.error || "Chrome's built-in AI didn't answer"), { status: res?.status });
  return res.d;
}

function makeDecider(settings) {
  if (settings.provider === 'ollama') return (email) => classifyOllama(email, settings);
  if (settings.provider === 'chrome') return (email) => chromeAIDecide(email, settings);
  const client = makeClient(settings.anthropicKey);
  return async (email) => {
    const d = await classify(client, email, settings);
    return { ...d, cost: costOf(settings.model, d.usage) };
  };
}

const local = chrome.storage.local;
const session = chrome.storage.session;

const getSettings = async () => withDefaults((await local.get('settings')).settings);
const getState = async () => ({ ...freshState(), ...((await local.get('state')).state || {}) });
const setState = (state) => local.set({ state });

async function authFlow(interactive) {
  const s = await getSettings();
  if (!s.googleClientId) throw new GmailAuthError('Add your Google client ID in Settings first');
  const url = buildAuthUrl({
    clientId: s.googleClientId,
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

const makeGmail = () => baseGmail(getToken, fetch, () => session.remove('auth'));

function costOf(model, usage = {}) {
  const m = MODELS[model];
  if (!m) return 0;
  const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) * 1.25 + (usage.cache_read_input_tokens || 0) * 0.1;
  return (input * m.inPerM + (usage.output_tokens || 0) * m.outPerM) / 1e6;
}

async function schedule() {
  const s = await getSettings();
  await chrome.alarms.clearAll();
  if (s.paused) return;
  chrome.alarms.create('sort', { delayInMinutes: 1, periodInMinutes: Math.max(30, s.everyMinutes) });
  const [h, m] = s.digestTime.split(':').map(Number);
  const next = new Date();
  next.setHours(h, m, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);
  chrome.alarms.create('digest', { when: next.getTime(), periodInMinutes: 24 * 60 });
}

async function setBadge(state) {
  const n = state.unseen || 0;
  await chrome.action.setBadgeBackgroundColor({ color: '#1C1917' });
  await chrome.action.setBadgeText({ text: n ? String(n) : '' });
}

let running = null;
async function sortNow() {
  if (running) return running;
  running = (async () => {
    const settings = await getSettings();
    let state = await getState();
    if (!aiReady(settings) || !settings.googleClientId) {
      state.lastError = 'Finish setup in Settings';
      await setState(state);
      return { ok: false, error: state.lastError };
    }
    const decide = makeDecider(settings);
    try {
      // Save after every email so a stopped worker never redoes finished mail.
      const save = async (s) => {
        const latest = await getState();
        await setState({ ...s, unseen: latest.unseen || 0 });
      };
      const out = await runCycle({ gmail: makeGmail(), decide, settings, state, myEmail: settings.account, onProgress: save });
      const latest = await getState();
      state = out.state;
      const drafts = out.results.filter((r) => r.draftId);
      state.unseen = (latest.unseen || 0) + drafts.length;
      state.needsAuth = out.error instanceof GmailAuthError;
      state.waiting = out.waiting;
      const startOfDay = new Date().setHours(0, 0, 0, 0);
      state.runs = [...(state.runs || []).filter((r) => r.at >= startOfDay), { at: Date.now(), sorted: out.results.length, drafts: drafts.length }];
      await setState(state);
      await setBadge(state);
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
      return { ok: !out.error, error: state.lastError, sorted: out.results.length, drafts: drafts.length };
    } catch (e) {
      state.lastError = String(e.message || e);
      state.needsAuth = e instanceof GmailAuthError;
      await setState(state);
      return { ok: false, error: state.lastError };
    }
  })();
  try {
    return await running;
  } finally {
    running = null;
  }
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

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'sort') sortNow();
  if (a.name === 'digest') digest();
});

chrome.notifications.onClicked.addListener(() => {
  chrome.tabs.create({ url: 'https://mail.google.com/mail/u/0/#drafts' });
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    switch (msg?.type) {
      case 'sort':
        return sortNow();
      case 'connect': {
        await authFlow(true);
        const p = await makeGmail().profile();
        const settings = await getSettings();
        await local.set({ settings: { ...settings, account: p.emailAddress } });
        const state = await getState();
        await setState({ ...state, needsAuth: false, lastError: '' });
        return { ok: true, account: p.emailAddress };
      }
      case 'disconnect':
        await session.remove('auth');
        return { ok: true };
      case 'reschedule':
        await schedule();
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
        return { ok: true, nextRun: a?.scheduledTime || 0, running: !!running };
      }
      default:
        return { ok: false, error: 'Unknown message' };
    }
  })()
    .then(reply)
    .catch((e) => reply({ ok: false, error: String(e.message || e) }));
  return true;
});
