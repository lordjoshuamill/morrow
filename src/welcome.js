// The welcome flow for new users: one short step at a time, in the order a new user needs them.
// Welcome and Gmail, your AI, your voice, how sorting works, Google apps, then a tour of the real app.
import { withDefaults, onlineReady, PROVIDERS, MODELS, onDesktop } from './lib/settings.js';
import { EXTENSION_URL } from './lib/links.js';
import { listOllamaModelInfo, pickModel, pullOllamaModel } from './lib/providers/ollama.js';
import { starterModel, waitForOllama, getOllama } from './lib/localai.js';
import { chromeAIStatus } from './lib/providers/chromeai.js';
import { serviceOf, onlinePrice } from './lib/providers/online.js';
import { avatarEl, displayName } from './lib/avatar.js';
import { GOOGLE_APPS, APP_KEYS } from './lib/auth.js';
import { APP_ICONS } from './lib/appicons.js';
import { makeLogger, catchUncaught } from './lib/log.js';
import { moveIntoApp } from './lib/app.js';

const log = makeLogger('welcome');
catchUncaught(window, log);

const $ = (s) => document.querySelector(s);
const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: e.message }));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'html') n.innerHTML = v; // Only Morrow's own fixed markup goes here.
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'checked') n.checked = !!v;
    else if (k === 'value') n.value = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(typeof k === 'string' ? k : k);
  return n;
}
const icon = (paths) => `<svg viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
const IC = {
  sort: icon('<path d="M4 6h16M7 12h10M10 18h4"/>'),
  draft: icon('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>'),
  shield: icon('<path d="M12 3 5 6v6c0 4.4 3 7.6 7 9 4-1.4 7-4.6 7-9V6z"/><path d="m9 12 2 2 4-4"/>'),
  mail: icon('<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/>'),
  spark: icon('<path d="M3.5 17.5h17"/><path d="M7 17.5a5 5 0 0 1 10 0"/><path d="M12 5.5V8M6.2 8.6l1.6 1.6M17.8 8.6l-1.6 1.6"/>'), // Dawn, Morrow's AI mark: a small sun rising over a line.
  pen: icon('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  grid: icon('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'),
  inbox: icon('<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5 5h14l2 8v6H3v-6z"/>'),
  check: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  pin: icon('<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>'),
  expand: icon('<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>'),
  at: icon('<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>'),
  chrome: icon('<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/><path d="M12 8.5h8.5M8.97 13.75 4.7 6.4M15.03 13.75 10.8 21"/>'),
  keys: icon('<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M8 14h8"/>'),
};

const Q = new URLSearchParams(location.search);
const EMBED = Q.get('embed') === '1';
const NARROW = Q.get('layout') === 'narrow';
const tell = (msg) => parent.postMessage({ ...msg }, location.origin);
if (EMBED) document.documentElement.classList.add('embed', NARROW ? 'embed-narrow' : 'embed-wide');

let settings;
let state = {};
let detecting = false;
let returning = false;
let step = 0;
let windowId;
let toastTimer;
const ai = { ok: false, text: '', busy: false };
const appBusy = {};

function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// Read the freshest settings, change a few, and save. The background page writes settings too.
async function patch(change) {
  const fresh = withDefaults((await chrome.storage.local.get('settings')).settings);
  settings = { ...fresh, ...change };
  await chrome.storage.local.set({ settings });
}

const STEPS = [
  { id: 'welcome', draw: welcomeStep, chapter: 'Sign in' },
  { id: 'ai', draw: aiStep, enter: checkAI, chapter: 'Your AI' },
  { id: 'voice', draw: voiceStep, enter: autoLearn, chapter: 'Your voice' },
  { id: 'sort', draw: sortStep, chapter: 'Your inbox' },
  { id: 'apps', draw: appsStep, chapter: 'Your calendar and people' },
  // Morrow for Windows offers the Chrome extension too, for Morrow beside Gmail in Chrome.
  ...(onDesktop() ? [{ id: 'chrome', draw: chromeStep, chapter: 'Morrow in Chrome' }] : []),
  { id: 'ready', draw: readyStep, enter: () => patch({ onboarded: true }), chapter: 'A look around' },
];
// Old addresses from earlier versions still land on the right step.
const ALIASES = { connect: 'welcome', tour: 'ready' };

function go(to, { back = false } = {}) {
  step = Math.max(0, Math.min(STEPS.length - 1, to));
  location.hash = STEPS[step].id;
  render(back ? 'back-in' : 'in');
  STEPS[step].enter?.();
  $('#card').querySelector('h1')?.focus({ preventScroll: true });
}

function render(anim = '') {
  $('#dots').replaceChildren(...STEPS.map((s, i) => el('i', { class: i === step ? 'on' : i < step ? 'done' : '', 'aria-current': i === step ? 'step' : null, title: `Step ${i + 1} of ${STEPS.length}` })));
  const card = $('#card');
  card.className = `card step-${STEPS[step].id}`;
  const parts = [STEPS[step].draw()].flat().filter(Boolean);
  // Each step is a chapter of one short story, so you always know where you are.
  const h1 = parts.findIndex((n) => n.tagName === 'H1');
  if (STEPS[step].chapter && h1 >= 0) parts.splice(h1, 0, el('p', { class: 'chapter' }, `Chapter ${step + 1} of ${STEPS.length} · ${STEPS[step].chapter}`));
  card.replaceChildren(...parts);
  if (anim) { void card.offsetWidth; card.classList.add(anim); }
}
const redraw = () => render();

// The bottom of each step: the main button, then Back and a quiet skip.
function nav({ primary, primaryLabel = 'Continue', disabled = false, skip = null, extra = [], primaryHtml = null }) {
  const main = el('button', { type: 'button', class: 'primary', id: 'next', disabled, onclick: primary || (() => go(step + 1)) }, primaryLabel);
  if (primaryHtml) main.prepend(el('span', { class: 'g-logo', html: primaryHtml }));
  return el('div', { class: 'actions' },
    main,
    extra,
    el('div', { class: 'nav' },
      step > 0 ? el('button', { type: 'button', class: 'quiet', id: 'back', onclick: () => go(step - 1, { back: true }) }, 'Back') : el('span', { class: 'spacer' }),
      skip ? el('button', { type: 'button', class: 'quiet', id: 'skip', onclick: skip.run || (() => go(step + 1)) }, skip.label || 'Skip for now') : el('span', { class: 'spacer' })));
}
const title = (text) => el('h1', { tabindex: '-1' }, text);
const lead = (text) => el('p', { class: 'lead' }, text);
const tile = (cls, svg) => el('div', { class: `icon-tile ${cls}`, html: svg });
const firstName = () => (displayName(settings) || '').split(/\s+/)[0] || '';
// A small picture of what each chapter gives you, drawn from your own choices as you make them.
const scene = (...kids) => el('div', { class: 'scene', 'aria-hidden': 'true' }, ...kids);
const bars = (...widths) => widths.map((w) => el('i', { class: 'bar', style: `width:${w}%` }));
const mini = (dot, who, what) => el('div', { class: 'mini-row' }, el('i', { class: `sdot ${dot}` }), el('b', {}, who), el('span', {}, what));
const G_LOGO = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>';

// ---------- Steps ----------

// One screen to say hello and connect Gmail, so the first click does the first real thing.
function welcomeStep() {
  const done = !!settings.account;
  const name = displayName(settings);
  return [
    done ? el('div', { class: 'hero-done', html: IC.check }) : el('img', { class: 'hero', src: 'icons/icon128.png', alt: '', width: '76', height: '76' }),
    title(done ? (firstName() ? `You’re in, ${firstName()}` : 'You’re in') : returning ? 'Welcome back' : 'Welcome to Morrow'),
    lead(done
      ? (returning ? `Morrow found your earlier connection, so there's less to set up this time.` : 'Gmail is connected. Next, choose the AI that reads your mail and writes your drafts.')
      : 'Morrow reads your mail, sorts it, and leaves replies waiting in your drafts for you to send. It starts with your inbox, so first, sign in with Google. The whole story takes about three minutes.'),
    done
      ? el('div', { class: 'body' }, el('div', { class: 'account', id: 'account' }, avatarEl(document, { name, email: settings.account, size: 40, photo: settings.profile?.photo }), el('div', {}, el('b', {}, name || settings.account), el('span', { class: 'muted' }, settings.account))))
      : null,
    conn.busy
      ? connectingView()
      : done
        ? nav({ primary: () => go(nextUndone(1)), extra: el('button', { type: 'button', class: 'quiet', id: 'reconnect', onclick: connect }, 'Use another account') })
        : nav({ primaryLabel: detecting ? 'Checking…' : 'Continue with Google', disabled: detecting, primaryHtml: detecting ? null : G_LOGO, primary: connect }),
    done || conn.busy ? null : el('p', { class: 'fine' }, 'Your browser opens once so you can sign in with Google.'),
  ];
}

// Connecting Gmail happens partly in the browser, so this screen shows each step as it goes,
// and offers a way out when it takes long.
const conn = { busy: false, stage: 'open', slow: false, run: 0, timer: 0 };
const CONNECT_STEPS = [
  ['open', 'Opening Google sign-in'],
  ['browser', 'Sign in and allow Morrow in your browser, then come back here'],
  ['account', 'Connecting to your Gmail'],
];
function connectingView() {
  const at = Math.max(0, CONNECT_STEPS.findIndex(([k]) => k === conn.stage));
  return el('div', { class: 'body' },
    el('ol', { class: 'connect-steps', id: 'connectSteps', role: 'status', 'aria-live': 'polite' },
      CONNECT_STEPS.map(([k, text], i) => el('li', { class: i < at ? 'done' : i === at ? 'now' : '', 'data-stage': k },
        el('span', { class: 'mark', 'aria-hidden': 'true' }, i < at ? '✓' : i === at ? el('span', { class: 'spin' }) : ''),
        el('span', {}, text)))),
    conn.slow
      ? el('div', { class: 'connect-slow' },
        el('p', { class: 'muted small' }, conn.stage === 'account' ? 'Gmail is taking longer than usual to answer.' : 'Still waiting for Google. If you closed the browser tab or it didn’t open, start again.'),
        el('button', { type: 'button', class: 'quiet', id: 'connectAgain', onclick: connect }, 'Start again'))
      : null);
}
async function connect() {
  const run = ++conn.run;
  clearTimeout(conn.timer);
  Object.assign(conn, { busy: true, stage: 'open', slow: false });
  redraw();
  conn.timer = setTimeout(() => { if (conn.run === run) { conn.slow = true; redraw(); } }, 45000);
  const res = await send({ type: 'connect' });
  // A newer try took over: its answer counts, not this one.
  if (conn.run !== run) return;
  clearTimeout(conn.timer);
  conn.busy = false;
  settings = withDefaults((await chrome.storage.local.get('settings')).settings);
  if (!res?.ok) {
    redraw();
    return toast(res?.error || 'Google sign-in did not finish');
  }
  // Stay a moment on the good news, like any sign-in should, then carry on with Continue.
  render('in');
}

function aiStep() {
  const option = (id) => {
    const p = PROVIDERS[id];
    const ready = settings.provider === id && ai.ok && !ai.busy;
    return el('label', { class: 'row-choice' },
      el('input', { type: 'radio', name: 'provider', value: id, checked: settings.provider === id, onchange: () => setProvider(id) }),
      el('span', { class: 'radio', 'aria-hidden': 'true' }),
      el('span', { class: 'rc-text' }, el('b', {}, p.name), el('span', { class: 'note' }, `${id === 'claude' ? 'Paid' : id === 'online' ? onlinePrice(settings) : 'Free'} · ${p.note}`)),
      ready ? el('span', { class: 'ok-dot', 'aria-label': 'Ready' }) : null);
  };
  return [
    scene(el('div', { class: 'mini-draft' },
      el('div', { class: 'mini-head' }, el('span', { class: 'pill' }, 'Draft ready'), el('span', { class: 'muted' }, 'Reply to Thandiwe')),
      el('p', {}, 'Thursday at 10 works for me. I’ll bring the floor plans.'),
      el('div', { class: 'mini-foot', html: IC.spark }, `Written by ${PROVIDERS[settings.provider]?.name || 'your AI'}${['claude', 'online'].includes(settings.provider) ? '' : ', on this computer'}`))),
    title('Choose who reads your mail'),
    lead('Morrow needs an AI to read your mail and write your drafts. The free ones run right here on your computer, so your mail never leaves it. Morrow already checked what this computer has.'),
    el('div', { class: 'body' },
      el('div', { class: 'group-list' }, ['ollama', 'chrome', 'online', 'claude'].filter((id) => id !== 'chrome' || !onDesktop()).map(option)),
      settings.provider === 'claude'
        ? el('input', { class: 'key', type: 'password', id: 'anthropicKey', placeholder: 'Paste your Claude API key', autocomplete: 'off', value: settings.anthropicKey || '', onchange: async (e) => { await patch({ anthropicKey: e.target.value.trim() }); checkAI(); } })
        : null,
      // Modal's key has two parts and an address of its own, so that one is set up in Settings.
      settings.provider === 'online' && settings.onlineService !== 'modal'
        ? el('div', { class: 'row' },
          el('input', { class: 'key', type: 'password', id: 'onlineKey', placeholder: settings.onlineKey ? 'Connected. Paste a new key to change it' : `Paste your ${serviceOf(settings).name} API key`, autocomplete: 'off' }),
          el('button', { type: 'button', id: 'onlineConnect', onclick: connectOnline }, 'Connect'))
        : null,
      el('p', { class: `status ${ai.busy ? '' : ai.ok ? 'ok' : 'bad'}`, id: 'aiStatus' }, ai.busy ? 'Checking…' : ai.text),
      localSetupCard()),
    nav({ disabled: ai.busy, primaryLabel: ai.ok ? 'Continue' : 'Continue anyway', extra: !ai.ok && !ai.busy ? el('button', { type: 'button', class: 'quiet', id: 'checkAgain', onclick: checkAI }, 'Check again') : null }),
  ];
}

// ---------- Free AI on this computer ----------
// For people without Ollama or a model: one button gets Ollama (Windows installs it, Chrome opens
// its download page), waits for it to run, then downloads a model that fits, with progress.
const setup = { phase: '', text: '', percent: null, ctl: null };
function localSetupCard() {
  const need = settings.provider === 'ollama' && !ai.ok && !ai.busy && ['not_running', 'no_models'].includes(ai.code);
  if (!need && !setup.phase) return null;
  const m = starterModel();
  const getting = ai.code === 'not_running';
  const intro = getting
    ? `${onDesktop() ? 'Morrow downloads and opens Ollama’s installer' : 'Morrow opens Ollama’s download page'}, then downloads ${m.name} (${m.size}) once Ollama is running. It’s free, and your mail stays on this computer.`
    : `Morrow downloads ${m.name} (${m.size}) for Ollama. It’s free, and your mail stays on this computer.`;
  const idle = !setup.phase || setup.phase === 'error';
  return el('div', { class: 'local-setup', id: 'localSetup' },
    el('b', {}, getting ? 'Set up free AI on this computer' : 'Download a model'),
    el('p', { class: `small ${setup.phase === 'error' ? 'bad' : 'muted'}`, id: 'setupText' }, setup.text || intro),
    setup.percent != null ? el('div', { class: 'meter', id: 'setupMeter' }, el('i', { style: `width:${setup.percent}%` })) : null,
    idle ? el('button', { type: 'button', class: 'primary', id: 'setupAI', onclick: setUpLocalAI }, getting ? 'Set up free AI' : `Download ${m.name}`) : null);
}

function showSetup(patchIt) {
  Object.assign(setup, patchIt);
  const text = $('#setupText');
  const meter = $('#setupMeter i');
  // Small updates go straight into the card; anything else redraws the step.
  if (text && (meter || setup.percent == null) && !('phase' in patchIt)) {
    text.textContent = setup.text;
    if (meter) meter.style.width = `${setup.percent}%`;
  } else if (STEPS[step].id === 'ai') redraw();
}

const SETUP_STEPS = {
  downloading: (p) => `Downloading Ollama: ${p.percent || 0}%`,
  checking: () => 'Checking that Ollama signed the installer…',
  installing: () => 'Finish Ollama’s installer. Morrow carries on by itself once Ollama is running.',
  starting: () => 'Starting Ollama…',
};
chrome.runtime.onMessage.addListener((m) => {
  if (m?.type !== 'ollamaSetup' || !setup.phase) return;
  showSetup({ text: SETUP_STEPS[m.status]?.(m) || setup.text, percent: m.status === 'downloading' ? m.percent || 0 : null });
});

async function setUpLocalAI() {
  const m = starterModel();
  setup.ctl?.abort();
  setup.ctl = new AbortController();
  try {
    if (ai.code === 'not_running') {
      showSetup({ phase: 'getting', percent: null, text: onDesktop() ? 'Getting Ollama…' : 'Install Ollama from the page that opened, then open it. Morrow carries on by itself once Ollama is running.' });
      const r = await getOllama();
      if (!r?.ok) return showSetup({ phase: 'error', percent: null, text: r?.error || 'Morrow couldn’t get Ollama.' });
      showSetup({ phase: 'waiting', percent: null, text: r.installing ? SETUP_STEPS.installing() : r.started ? SETUP_STEPS.starting() : setup.text });
      const models = await waitForOllama(settings.ollamaUrl, { signal: setup.ctl.signal });
      if (!models) return showSetup({ phase: 'error', percent: null, text: 'Ollama hasn’t started yet. Open it, then press Set up free AI again.' });
      if (models.length) { showSetup({ phase: '', text: '', percent: null }); return checkAI(); }
    }
    showSetup({ phase: 'pulling', percent: 0, text: `Downloading ${m.name}…` });
    await pullOllamaModel(settings.ollamaUrl, m.name, (p) => showSetup({ percent: p.percent ?? setup.percent, text: p.total ? `Downloading ${m.name}: ${p.percent ?? setup.percent}%` : `${m.name}: ${p.status}` }), fetch, setup.ctl.signal);
    await patch({ ollamaModel: m.name });
    showSetup({ phase: '', text: '', percent: null });
    checkAI();
  } catch (e) {
    showSetup({ phase: 'error', percent: null, text: e?.code === 'paused' ? 'Download paused. Press the button to carry on from there.' : e?.message || 'Something went wrong.' });
  }
}

// Online Qwen: Chrome asks once for access to the service's address, then the key is checked.
async function connectOnline() {
  const key = document.getElementById('onlineKey')?.value.trim() || settings.onlineKey;
  const svc = serviceOf(settings);
  if (!key) return toast(`Paste your ${svc.name} key first`);
  if (chrome.permissions?.request) {
    const granted = await chrome.permissions.request({ origins: [svc.origin] }).catch(() => false);
    if (!granted) return toast(`Morrow needs your OK to reach ${svc.name}`);
  }
  const r = await send({ type: 'onlineCheck', key });
  if (!r?.ok) return toast(r?.text || `${svc.name} did not accept the key`);
  await patch({ onlineKey: key });
  checkAI();
}

async function setProvider(id) {
  await patch({ provider: id });
  send({ type: 'reschedule' });
  checkAI();
}

const CHROME_TEXT = {
  available: "Chrome's built-in AI is ready.",
  downloadable: 'Chrome needs to download its model once, about 2 GB. You can start it in Settings, under AI.',
  downloading: 'Chrome is downloading its model. You can carry on.',
  unavailable: "This computer can't run Chrome's built-in AI. Pick Ollama instead.",
  unsupported: "This version of Chrome doesn't have built-in AI. Pick Ollama instead.",
};

async function checkAI() {
  ai.busy = true;
  if (STEPS[step].id === 'ai') redraw();
  let r;
  if (settings.provider === 'claude') {
    r = settings.anthropicKey ? { ok: true, text: `Claude is ready. Morrow uses ${MODELS[settings.model]?.name || settings.model}.` } : { ok: false, text: 'Paste your Claude API key to use Claude.' };
  } else if (settings.provider === 'chrome') {
    const status = await chromeAIStatus();
    r = { ok: status === 'available', text: CHROME_TEXT[status] || CHROME_TEXT.unavailable };
  } else if (settings.provider === 'online') {
    const modal = settings.onlineService === 'modal';
    r = onlineReady(settings)
      ? (await send({ type: 'onlineCheck' })) || { ok: false, text: 'Morrow could not check the online AI.' }
      : { ok: false, text: modal ? 'Finish connecting Modal in Settings, under AI.' : `Make a key at ${new URL(serviceOf(settings).keyPage).host}, paste it here and press Connect. To use Modal or OpenRouter instead, carry on and pick it in Settings, under AI.` };
  } else {
    try {
      const models = await listOllamaModelInfo(settings.ollamaUrl);
      if (!models.length) r = { ok: false, code: 'no_models', text: 'Ollama is running but has no model yet.' };
      else {
        if (!models.some((m) => m.name === settings.ollamaModel)) await patch({ ollamaModel: pickModel(models) });
        r = { ok: true, text: `Ollama is running on this computer. Morrow will use ${settings.ollamaModel}, and your mail stays here.` };
      }
    } catch (e) {
      r = e.code === 'not_running'
        ? { ok: false, code: 'not_running', text: "Ollama isn't running on this computer yet." }
        : e.code === 'blocked'
          ? { ok: false, text: 'Ollama is blocking Morrow. Settings, under AI, shows the one-line fix.' }
          : { ok: false, text: e.message };
    }
  }
  Object.assign(ai, { code: '' }, r, { busy: false });
  if (STEPS[step].id === 'ai') redraw();
}

// Your voice: Morrow starts reading your sent mail as soon as you arrive, so it's usually one click.
const voice = { busy: false, count: 0, error: '' };
function voiceStep() {
  const learned = !!settings.voice?.sample;
  const text = voice.busy ? 'Reading your recent replies…'
    : learned ? (voice.count ? `Learned from ${plural(voice.count, 'of your replies', 'of your replies')}. You can edit them in Settings.` : 'Your writing samples are saved. You can edit them in Settings.')
      : voice.error || (settings.account ? '' : 'Connect Gmail first, so Morrow can read your sent mail.');
  return [
    scene(el('div', { class: 'mini-voice' },
      el('div', { class: 'bubble theirs' }, bars(80, 55)),
      el('div', { class: `bubble mine ${learned ? 'learned' : voice.busy ? 'busy' : ''}` }, el('span', {}, firstName() ? `Hi, it’s ${firstName()}.` : 'Hi there,'), bars(90, 70, 40)),
      el('span', { class: 'mini-cap' }, learned ? 'Sounds like you' : voice.busy ? 'Reading your replies…' : 'Your replies, your words'))),
    title('Teach Morrow how you write'),
    lead('Morrow reads a few of your recent replies, so the drafts it leaves you sound like you and not like a robot. They stay on this computer.'),
    el('div', { class: 'body' }, el('p', { class: `status ${learned ? 'ok' : voice.error ? 'bad' : ''}`, id: 'voiceStatus' }, voice.busy ? [el('span', { class: 'spin' }), ' ', text] : text)),
    learned
      ? nav({})
      : nav({ primaryLabel: voice.busy ? 'Reading…' : 'Try again', disabled: voice.busy || !settings.account, primary: () => autoLearn(true), skip: { run: async () => { await patch({ styleSkipped: true }); go(step + 1); } } }),
  ];
}

async function autoLearn(force = false) {
  if (voice.busy || settings.voice?.sample || !settings.account) return;
  if (!force && (settings.styleSkipped || voice.error)) return;
  Object.assign(voice, { busy: true, error: '' });
  redraw();
  const res = await send({ type: 'learnStyle' });
  voice.busy = false;
  if (!res?.ok) voice.error = res?.error || 'Morrow could not read your sent mail. You can try again or skip.';
  else if (!res.count) voice.error = 'There are no replies long enough to learn from yet. You can skip this for now.';
  else {
    voice.count = res.count;
    await patch({ voice: { ...settings.voice, sample: res.sample }, styleSkipped: false });
  }
  if (STEPS[step].id === 'voice') redraw();
}

// How sorting works: the four statuses, then the first sort starts right here.
function sortStep() {
  const imp = state.import;
  const total = imp ? Math.max(imp.total || 0, imp.done || 0) : 0;
  const pct = total ? Math.round((imp.done / total) * 100) : 0;
  const days = String(settings.importDays || 30);
  const status = (cls, name, text) => el('li', {}, el('i', { class: `sdot ${cls}`, 'aria-hidden': 'true' }), el('div', {}, el('b', {}, name), el('span', {}, text)));
  return [
    scene(el('div', { class: 'mini-inbox' },
      mini('s-red', 'Thandiwe', 'Gallery walk-through on Thursday?'),
      mini('s-orange', 'City Power', 'Your bill is ready'),
      mini('s-blue', 'Studio Nyika', 'Logo files are uploaded'),
      mini('s-gray', 'Weekly deals', '20% off this weekend'))),
    title('Let Morrow sort your inbox'),
    lead('Every email gets one status, so you can see at a glance what needs you. Pick how far back to start, and Morrow gets going while you carry on.'),
    el('div', { class: 'body' },
      el('ul', { class: 'statuses' },
        status('s-red', 'Needs Reply', 'Someone is waiting on you. Mail from people gets a draft.'),
        status('s-orange', 'To Do', 'Something to act on, like a bill or a form.'),
        status('s-blue', 'FYI', 'Worth knowing, nothing to do.'),
        status('s-gray', 'Promotion', 'Offers and newsletters, kept out of the way.')),
      imp
        ? [el('div', { class: 'meter', role: 'progressbar', 'aria-label': 'Sorting progress', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, el('i', { style: `width:${pct}%` })),
          el('p', { class: 'status', id: 'sortStatus' }, !imp.active ? `Sorted ${plural(imp.done, 'email')} from the last ${imp.days} days.` : settings.paused ? `Paused at ${imp.done} of about ${total}.` : `Sorting your inbox: ${imp.done} of about ${total}. It keeps going while you carry on.`)]
        : el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'How far back to sort' },
          [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']].map(([v, label]) =>
            el('label', {}, el('input', { type: 'radio', name: 'days', value: v, checked: days === v, onchange: () => patch({ importDays: Number(v) }) }), el('span', {}, label))))),
    imp ? nav({}) : nav({ primaryLabel: 'Sort my inbox', disabled: !settings.account, primary: (e) => startSort(e.currentTarget), skip: { label: 'Only new mail' } }),
  ];
}

async function startSort(button) {
  button.disabled = true;
  const days = Number(document.querySelector('input[name=days]:checked')?.value || settings.importDays || 30);
  await patch({ importDays: days });
  const res = await send({ type: 'startImport', days });
  if (!res?.ok && res?.error) {
    button.disabled = false;
    return toast(res.error);
  }
  state = (await chrome.storage.local.get('state')).state || state;
  go(step + 1);
}

function appsStep() {
  const row = (key) => {
    const a = GOOGLE_APPS[key];
    const on = !!settings.googleApps?.[key];
    return el('div', { class: 'app' },
      el('span', { class: 'logo', html: APP_ICONS[key] }),
      el('div', {}, el('b', {}, a.name), el('div', { class: 'note' }, appBusy[key] || a.note)),
      el('input', { type: 'checkbox', role: 'switch', 'aria-label': a.name, checked: on, disabled: !!appBusy[key] || !settings.account, onchange: (e) => toggleApp(key, e.target.checked) }));
  };
  return [
    scene(el('div', { class: 'mini-draft' },
      el('p', {}, 'I’m free ', el('span', { class: `chip-cal ${settings.googleApps?.calendar ? 'on' : ''}` }, 'Thursday 10:00'), ', and ', el('span', { class: `chip-at ${settings.googleApps?.contacts ? 'on' : ''}` }, '@Thandiwe'), ' can join us.'),
      el('div', { class: 'mini-foot', html: IC.grid }, 'Calendar times and people, straight into your drafts'))),
    title('Bring in your calendar and people'),
    lead('Optional. With Calendar, drafts can offer your free times. With Contacts and Drive, you can type @ to tag people and files, and see people’s photos. Each one is read-only.'),
    el('div', { class: 'body' }, el('div', { class: 'apps' }, APP_KEYS.map(row))),
    nav({ skip: APP_KEYS.some((k) => settings.googleApps?.[k]) ? null : { label: 'Not now' } }),
  ];
}

async function toggleApp(key, on) {
  appBusy[key] = on ? 'Waiting for Google…' : 'Turning off…';
  redraw();
  const res = await send({ type: 'googleApps', apps: { ...settings.googleApps, [key]: on } });
  delete appBusy[key];
  settings = withDefaults((await chrome.storage.local.get('settings')).settings);
  if (!res?.ok) toast(res?.error || 'Morrow could not reach Google');
  else if (res.warning) toast(res.warning);
  redraw();
}

// Morrow for Windows only: the same Morrow in Chrome's side panel, right beside Gmail.
function chromeStep() {
  const got = !!settings.extensionOffered;
  const getIt = () => { patch({ extensionOffered: true }); chrome.tabs.create({ url: EXTENSION_URL }); redraw(); };
  return [
    tile('t-blue', IC.chrome),
    title('Add Morrow to Chrome'),
    lead('Optional. The Chrome extension opens Morrow in Chrome’s side panel, right beside Gmail. It’s free, and you sign in there once with the same Google account.'),
    el('div', { class: 'body' },
      el('div', { class: 'chrome-get' },
        el('button', { type: 'button', class: got ? '' : 'primary', id: 'getExtension', onclick: getIt }, got ? 'Open the Chrome Web Store again' : 'Get it from the Chrome Web Store'),
        el('p', { class: 'muted small' }, got ? 'Click Add to Chrome there, then come back here.' : 'It opens in your browser. You can also find it later in Settings, under Chrome extension.'))),
    got ? nav({}) : el('div', { class: 'actions' }, el('div', { class: 'nav' },
      el('button', { type: 'button', class: 'quiet', id: 'back', onclick: () => go(step - 1, { back: true }) }, 'Back'),
      el('button', { type: 'button', class: 'quiet', id: 'skip', onclick: () => go(step + 1) }, 'Not now'))),
  ];
}

// Ready: greet by name, recap what Morrow set up in this story, then a short tour of the real app.
function greeting() {
  const h = new Date().getHours();
  const part = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  return firstName() ? `${part}, ${firstName()}` : part;
}
function readyStep() {
  const where = onDesktop()
    ? 'Morrow lives in your tray by the clock and keeps sorting with Chrome closed.'
    : EMBED ? 'Morrow checks for new mail every few minutes while Chrome is open.' : 'Pin Morrow from the puzzle icon in Chrome’s toolbar, so one click opens it.';
  const apps = APP_KEYS.filter((k) => settings.googleApps?.[k]).map((k) => GOOGLE_APPS[k].name);
  const line = (ok, head, text) => el('li', { class: ok ? 'ok' : '' }, el('span', { class: 'mark', html: ok ? IC.check : '' }), el('div', {}, el('b', {}, head), el('span', {}, text)));
  const recap = el('ul', { class: 'recap', id: 'recap' },
    line(!!settings.account, 'Gmail', settings.account || 'Not signed in yet'),
    line(true, 'AI', PROVIDERS[settings.provider]?.name || settings.provider),
    line(!!settings.voice?.sample, 'Your voice', settings.voice?.sample ? 'Learned from your replies' : 'Not yet, drafts use a plain voice'),
    line(!!state.import, 'Sorting', state.import ? `The last ${state.import.days || settings.importDays} days, then new mail` : 'New mail from now on'),
    line(apps.length > 0, 'Google apps', apps.length ? apps.join(', ') : 'None for now, you can add them in Settings'));
  return [
    el('div', { class: 'hero-done', html: IC.check }),
    title(settings.account ? greeting() : 'Almost there'),
    lead(settings.account ? `Your inbox is ready. ${where}` : 'Sign in with Google in chapter 1 so Morrow can start on your inbox.'),
    el('div', { class: 'body' }, recap),
    el('div', { class: 'actions' },
      settings.account
        ? el('button', { type: 'button', class: 'primary', id: 'startTour', onclick: startTour }, 'Show me around')
        : el('button', { type: 'button', class: 'primary', id: 'toSignIn', onclick: () => go(0, { back: true }) }, 'Sign in with Google'),
      EMBED
        ? el('button', { type: 'button', class: 'quiet', id: 'startUsing', onclick: () => tell({ morrow: 'close-welcome' }) }, 'I’ll explore on my own')
        : el('button', { type: 'button', class: 'quiet', id: 'openPanel', onclick: openPanel }, 'Open the side panel'),
      el('div', { class: 'nav' }, el('button', { type: 'button', class: 'quiet', id: 'back', onclick: () => go(step - 1, { back: true }) }, 'Back'), el('span', { class: 'spacer' }))),
  ];
}

// The tour runs on the real app, so it opens there.
function startTour() {
  if (EMBED) return tell({ morrow: 'tour' });
  if (onDesktop()) return;
  chrome.tabs.create({ url: chrome.runtime.getURL('panel.html?view=full#tour') });
}

function openPanel() {
  // Opening the side panel has to happen straight from the click, so the window id is ready beforehand.
  if (chrome.sidePanel?.open && windowId != null) {
    chrome.sidePanel.open({ windowId }).catch(() => toast('Click the Morrow icon in Chrome’s toolbar to open the side panel'));
  } else toast('Click the Morrow icon in Chrome’s toolbar to open the side panel');
}

// ---------- Start ----------

async function start() {
  if (!EMBED && Q.get('standalone') !== '1' && (await moveIntoApp('#welcome'))) return;
  if (EMBED) document.body.append(el('button', { type: 'button', class: 'close-x', id: 'closeWelcome', 'aria-label': 'Close the welcome', title: 'Close', onclick: () => tell({ morrow: 'close-welcome' }) }, '×'));
  const got = await chrome.storage.local.get(['settings', 'state']);
  settings = withDefaults(got.settings);
  state = got.state || {};
  chrome.windows?.getCurrent?.().then((w) => { windowId = w.id; }).catch(() => {});
  const hashId = ALIASES[location.hash.slice(1)] || location.hash.slice(1);
  const fromHash = STEPS.findIndex((s) => s.id === hashId);
  // Signed out, the story always starts at the beginning, with signing in.
  go(!settings.account ? 0 : fromHash >= 0 ? fromHash : settings.onboarded ? STEPS.length - 1 : 0);
  log.info('Welcome opened');
  // Look for an earlier connection while the first screen shows, so nothing is asked twice.
  if (!settings.account) {
    detecting = true;
    const res = await send({ type: 'detect' });
    detecting = false;
    settings = withDefaults((await chrome.storage.local.get('settings')).settings);
    if (res?.connected) {
      returning = true;
      toast(`Welcome back. ${settings.account} is already connected.`);
    }
    if (STEPS[step].id === 'welcome') redraw();
  }
}

// Steps already done, so Get started skips straight to what's left.
function stepDone(id) {
  if (id === 'welcome') return !!settings.account;
  if (id === 'voice') return !!settings.voice?.sample || !!settings.styleSkipped;
  if (id === 'apps') return APP_KEYS.some((k) => settings.googleApps?.[k]);
  if (id === 'sort') return !!state.import;
  if (id === 'chrome') return !!settings.extensionOffered;
  return false;
}
function nextUndone(from) {
  for (let i = from; i < STEPS.length - 1; i++) if (!stepDone(STEPS[i].id)) return i;
  return STEPS.length - 1;
}

chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local') return;
  if (c.state) {
    state = c.state.newValue || {};
    if (STEPS[step].id === 'sort') redraw();
  }
  if (c.connecting && conn.busy && c.connecting.newValue) {
    conn.stage = c.connecting.newValue;
    if (STEPS[step].id === 'welcome') redraw();
  }
  if (c.settings && STEPS[step].id === 'welcome') {
    settings = withDefaults(c.settings.newValue);
    redraw();
  }
});

addEventListener('keydown', (e) => {
  if (e.target.matches?.('input, textarea')) return;
  if (e.key === 'ArrowRight' && !$('#next')?.disabled && STEPS[step].id === 'welcome') go(step + 1);
});

start();
