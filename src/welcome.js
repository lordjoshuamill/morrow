// The welcome flow for new users: one short step at a time, in the order a new user needs them.
// Welcome, Connect Gmail, Choose your AI, Your voice, Google apps, Sort your inbox, then a short tour.
import { withDefaults, PROVIDERS, MODELS, onDesktop } from './lib/settings.js';
import { listOllamaModelInfo, pickModel } from './lib/providers/ollama.js';
import { chromeAIStatus } from './lib/providers/chromeai.js';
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
  spark: icon('<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>'),
  pen: icon('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'),
  grid: icon('<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'),
  inbox: icon('<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5 5h14l2 8v6H3v-6z"/>'),
  check: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  pin: icon('<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>'),
  expand: icon('<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>'),
  at: icon('<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>'),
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
  { id: 'welcome', draw: welcomeStep },
  { id: 'connect', draw: connectStep },
  { id: 'ai', draw: aiStep, enter: checkAI },
  { id: 'voice', draw: voiceStep },
  { id: 'apps', draw: appsStep },
  { id: 'sort', draw: sortStep },
  { id: 'tour', draw: tourStep, enter: () => patch({ onboarded: true }) },
];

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
  card.className = 'card';
  card.replaceChildren(...[STEPS[step].draw()].flat());
  if (anim) { void card.offsetWidth; card.classList.add(anim); }
}
const redraw = () => render();

// The bottom of each step: the main button, then Back and a quiet skip.
function nav({ primary, primaryLabel = 'Continue', disabled = false, skip = null, extra = [] }) {
  return el('div', { class: 'actions' },
    el('button', { type: 'button', class: 'primary', id: 'next', disabled, onclick: primary || (() => go(step + 1)) }, primaryLabel),
    extra,
    el('div', { class: 'nav' },
      step > 0 ? el('button', { type: 'button', class: 'quiet', id: 'back', onclick: () => go(step - 1, { back: true }) }, 'Back') : el('span', { class: 'spacer' }),
      skip ? el('button', { type: 'button', class: 'quiet', id: 'skip', onclick: skip.run || (() => go(step + 1)) }, skip.label || 'Skip for now') : el('span', { class: 'spacer' })));
}
const title = (text) => el('h1', { tabindex: '-1' }, text);
const lead = (text) => el('p', { class: 'lead' }, text);
const tile = (cls, svg) => el('div', { class: `icon-tile ${cls}`, html: svg });

// ---------- Steps ----------

function welcomeStep() {
  const feature = (cls, svg, head, text) => el('li', {}, el('span', { class: `ic ${cls}`, html: svg }), el('div', {}, el('b', {}, head), el('span', {}, text)));
  return [
    el('img', { class: 'hero', src: 'icons/icon128.png', alt: '', width: '76', height: '76' }),
    title(returning ? 'Welcome back' : 'Meet Morrow'),
    lead(returning
      ? `Morrow found your earlier connection for ${settings.account}, so there's less to set up this time.`
      : 'Your Gmail, sorted by morning. Morrow reads new mail, sorts it by what needs you, and leaves replies in your drafts.'),
    el('ul', { class: 'features' },
      feature('t-blue', IC.sort, 'Sorted for you', 'Every email gets one status: Needs Reply, To Do, FYI or Promotion, plus smart labels you describe in your own words.'),
      feature('t-violet', IC.draft, 'Drafts in your voice', 'Replies and follow-ups wait in Gmail for you to read, change and send.'),
      feature('t-green', IC.shield, 'Free and private', 'It can run on your own computer at no cost, and it never sends anything.')),
    nav({ primaryLabel: returning ? 'Continue' : 'Get started', primary: () => go(nextUndone(1)) }),
  ];
}

function connectStep() {
  const done = !!settings.account;
  const name = displayName(settings);
  return [
    tile('t-blue', IC.mail),
    title(done ? 'Gmail is connected' : 'Connect Gmail'),
    lead(done ? 'Morrow can now read, label and draft in this account.'
      : onDesktop() ? 'Sign in with Google once, in your browser. The first time, Morrow asks for the sign-in file you downloaded from Google Cloud.'
      : 'Sign in with Google once. Morrow asks only for what it needs.'),
    el('div', { class: 'body' },
      done
        ? el('div', { class: 'account', id: 'account' }, avatarEl(document, { name, email: settings.account, size: 40, photo: settings.profile?.photo }), el('div', {}, el('b', {}, name || settings.account), el('span', { class: 'muted' }, settings.account)))
        : el('ul', { class: 'checks' },
          el('li', {}, 'Reads your mail to sort it'),
          el('li', {}, 'Adds labels and saves drafts in Gmail'),
          el('li', {}, 'Shows your name and photo on your avatar'),
          el('li', { class: 'no' }, 'Can’t send email, ever'))),
    done
      ? nav({ primary: () => go(nextUndone(step + 1)), extra: el('button', { type: 'button', class: 'quiet', id: 'reconnect', onclick: (e) => connect(e.currentTarget) }, 'Use another account') })
      : nav({ primaryLabel: 'Connect Gmail', primary: (e) => connect(e.currentTarget) }),
  ];
}

async function connect(button) {
  button.disabled = true;
  const before = button.textContent;
  button.textContent = 'Waiting for Google…';
  const res = await send({ type: 'connect' });
  button.disabled = false;
  button.textContent = before;
  settings = withDefaults((await chrome.storage.local.get('settings')).settings);
  if (!res?.ok) return toast(res?.error || 'Google sign-in did not finish');
  toast('Gmail connected');
  redraw();
}

function aiStep() {
  const option = (id) => {
    const p = PROVIDERS[id];
    return el('label', { class: 'choice' },
      el('input', { type: 'radio', name: 'provider', value: id, checked: settings.provider === id, onchange: () => setProvider(id) }),
      el('b', {}, p.name, id === 'ollama' ? ' (recommended)' : ''),
      el('span', { class: 'badge' + (id === 'claude' ? '' : ' free') }, id === 'claude' ? 'Paid' : 'Free'),
      el('span', { class: 'note' }, p.note));
  };
  return [
    tile('t-violet', IC.spark),
    title('Choose your AI'),
    lead('This is what reads your mail and writes drafts. You can change it any time in Settings.'),
    el('div', { class: 'body' },
      ['ollama', 'chrome', 'claude'].filter((id) => id !== 'chrome' || !onDesktop()).map(option),
      settings.provider === 'claude'
        ? el('input', { class: 'key', type: 'password', id: 'anthropicKey', placeholder: 'Paste your Claude API key', autocomplete: 'off', value: settings.anthropicKey || '', onchange: async (e) => { await patch({ anthropicKey: e.target.value.trim() }); checkAI(); } })
        : null,
      el('p', { class: `status ${ai.busy ? '' : ai.ok ? 'ok' : 'bad'}`, id: 'aiStatus' }, ai.busy ? 'Checking…' : ai.text)),
    nav({ disabled: ai.busy, primaryLabel: ai.ok ? 'Continue' : 'Continue anyway', extra: !ai.ok && !ai.busy ? el('button', { type: 'button', class: 'quiet', id: 'checkAgain', onclick: checkAI }, 'Check again') : null }),
  ];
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
  } else {
    try {
      const models = await listOllamaModelInfo(settings.ollamaUrl);
      if (!models.length) r = { ok: false, text: 'Ollama is running but has no models yet. Get one in Settings, under AI, then check again.' };
      else {
        if (!models.some((m) => m.name === settings.ollamaModel)) await patch({ ollamaModel: pickModel(models) });
        r = { ok: true, text: `Ollama is running. Morrow will use ${settings.ollamaModel}.` };
      }
    } catch (e) {
      r = e.code === 'not_running'
        ? { ok: false, text: "Ollama isn't running. Install it from ollama.com, open it, then check again." }
        : e.code === 'blocked'
          ? { ok: false, text: 'Ollama is blocking Morrow. Settings, under AI, shows the one-line fix.' }
          : { ok: false, text: e.message };
    }
  }
  Object.assign(ai, r, { busy: false });
  if (STEPS[step].id === 'ai') redraw();
}

function voiceStep() {
  const learned = !!settings.voice?.sample;
  return [
    tile('t-pink', IC.pen),
    title('Sound like you'),
    lead('Morrow reads a few of your latest sent emails so its drafts sound like you. The samples stay on this computer, and you can edit them in Settings.'),
    el('div', { class: 'body' }, el('p', { class: `status ${learned ? 'ok' : ''}`, id: 'voiceStatus' }, learned ? 'Your writing samples are saved.' : '')),
    learned
      ? nav({})
      : nav({ primaryLabel: 'Learn from my sent mail', disabled: !settings.account, primary: (e) => learn(e.currentTarget), skip: { run: async () => { await patch({ styleSkipped: true }); go(step + 1); } } }),
  ];
}

async function learn(button) {
  button.disabled = true;
  button.textContent = 'Reading your sent mail…';
  const res = await send({ type: 'learnStyle' });
  if (!res?.ok) {
    button.disabled = false;
    button.textContent = 'Learn from my sent mail';
    return toast(res?.error || 'Morrow could not read your sent mail');
  }
  if (res.count) await patch({ voice: { ...settings.voice, sample: res.sample } });
  toast(res.count ? `Learned from ${plural(res.count, 'email')}` : 'No replies long enough to learn from yet');
  if (res.count) go(step + 1);
  else redraw();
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
    tile('t-teal', IC.grid),
    title('Bring in Google apps'),
    lead('Optional. Calendar lets drafts offer your free times, and Contacts and Drive let you @ mention people and files. Each is read-only.'),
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

function sortStep() {
  const imp = state.import;
  const total = imp ? Math.max(imp.total || 0, imp.done || 0) : 0;
  const pct = total ? Math.round((imp.done / total) * 100) : 0;
  const days = String(settings.importDays || 30);
  return [
    tile('t-orange', IC.inbox),
    title('Sort your inbox'),
    lead('Morrow can sort the mail already in your inbox, newest first, about 20 a minute. Mail older than a week gets labels but no drafts.'),
    el('div', { class: 'body' },
      imp
        ? [el('div', { class: 'meter', role: 'progressbar', 'aria-label': 'Sorting progress', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' }, el('i', { style: `width:${pct}%` })),
          el('p', { class: 'status', id: 'sortStatus' }, !imp.active ? `Sorted ${plural(imp.done, 'email')} from the last ${imp.days} days.` : settings.paused ? `Paused at ${imp.done} of about ${total}.` : `Sorting: ${imp.done} of about ${total}. You can carry on, it keeps going.`),
          imp.active ? el('div', { class: 'seg' }, el('button', { type: 'button', id: 'sortPause', onclick: async () => { await send({ type: 'pause', paused: !settings.paused }); settings = withDefaults((await chrome.storage.local.get('settings')).settings); redraw(); } }, settings.paused ? 'Resume sorting' : 'Pause sorting')) : null]
        : el('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'How far back' },
          [['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']].map(([v, label]) =>
            el('label', {}, el('input', { type: 'radio', name: 'days', value: v, checked: days === v, onchange: () => patch({ importDays: Number(v) }) }), el('span', {}, label))))),
    imp ? nav({}) : nav({ primaryLabel: 'Start sorting', disabled: !settings.account, primary: (e) => startSort(e.currentTarget), skip: { label: 'Only new mail' } }),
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
  redraw();
}

function tourStep() {
  const tip = (cls, svg, head, text) => el('div', { class: 'tip' }, el('span', { class: `ic ${cls}`, html: svg }), el('b', {}, head), el('span', {}, text));
  const keys = el('span', {}, el('kbd', {}, 'j'), ' ', el('kbd', {}, 'k'), ' move, ', el('kbd', {}, 'e'), ' archives, ', el('kbd', {}, '/'), ' searches, ', el('kbd', {}, 'r'), ' asks.');
  return [
    tile('t-green', IC.check),
    title('You’re all set'),
    lead(onDesktop()
      ? 'Morrow keeps sorting in the background, even with Chrome closed. Here’s how to get around.'
      : 'Morrow checks for new mail every few minutes while Chrome is open. Here’s how to get around.'),
    el('div', { class: 'body' },
      el('div', { class: 'tips' },
        ...(onDesktop()
          ? [tip('t-blue', IC.inbox, 'In your tray', 'Click Morrow’s icon by the clock to see what needs you next. Right-click it to pause or quit.'),
            tip('t-violet', IC.check, 'Always up to date', 'Morrow opens quietly when you sign in to Windows, and updates itself with one click.')]
          : [tip('t-blue', IC.pin, 'Pin Morrow', 'Click the puzzle icon in Chrome’s toolbar and pin Morrow. One click opens the side panel.'),
            tip('t-violet', IC.expand, 'Full view', 'The arrows button opens Morrow in a tab, with mailboxes like Apple Mail.')]),
        tip('t-pink', IC.at, 'Ask with @', 'Ask “what needs me today?”, and type @ to tag a person, email, label, file or free times.'),
        el('div', { class: 'tip' }, el('span', { class: 'ic t-orange', html: IC.keys }), el('b', {}, 'Keyboard'), keys))),
    el('div', { class: 'actions' },
      EMBED
        ? el('button', { type: 'button', class: 'primary', id: 'startUsing', onclick: () => tell({ morrow: 'close-welcome' }) }, 'Start using Morrow')
        : el('button', { type: 'button', class: 'primary', id: 'openPanel', onclick: openPanel }, 'Open the side panel'),
      el('div', { class: 'row' },
        (!EMBED || NARROW) && !onDesktop() ? el('button', { type: 'button', id: 'openFull', onclick: () => (EMBED ? tell({ morrow: 'full' }) : chrome.tabs.create({ url: chrome.runtime.getURL('panel.html?view=full') })) }, 'Open full view') : null,
        el('button', { type: 'button', id: 'openSettings', onclick: () => (EMBED ? tell({ morrow: 'settings', section: 'connect' }) : chrome.runtime.openOptionsPage()) }, 'Settings')),
      el('div', { class: 'nav' }, el('button', { type: 'button', class: 'quiet', onclick: () => go(step - 1, { back: true }) }, 'Back'), el('span', { class: 'spacer' }))),
  ];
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
  const fromHash = STEPS.findIndex((s) => `#${s.id}` === location.hash);
  go(fromHash >= 0 ? fromHash : settings.onboarded ? STEPS.length - 1 : 0);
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
    if (STEPS[step].id === 'welcome' || STEPS[step].id === 'connect') redraw();
  }
}

// Steps already done, so Get started skips straight to what's left.
function stepDone(id) {
  if (id === 'connect') return !!settings.account;
  if (id === 'voice') return !!settings.voice?.sample || !!settings.styleSkipped;
  if (id === 'apps') return APP_KEYS.some((k) => settings.googleApps?.[k]);
  if (id === 'sort') return !!state.import;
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
  if (c.settings && STEPS[step].id === 'connect') {
    settings = withDefaults(c.settings.newValue);
    redraw();
  }
});

addEventListener('keydown', (e) => {
  if (e.target.matches?.('input, textarea')) return;
  if (e.key === 'ArrowRight' && !$('#next')?.disabled && STEPS[step].id === 'welcome') go(step + 1);
});

start();
