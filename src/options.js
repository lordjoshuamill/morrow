import { parseLinkCode } from './lib/link.js';
import { withDefaults, MODELS, SWATCHES, PROVIDERS, STATUS_KEYS, VOICE_PRESETS, CHECK_OPTIONS, checkMinutes, onlineReady, onDesktop, LANGUAGES, undoMs } from './lib/settings.js';
import { listOllamaModelInfo, pickModel, ollamaModelFor, isSmallModel, SUGGESTED_MODELS, pullOllamaModel } from './lib/providers/ollama.js';
import { chromeAIStatus, chromeAIOptions } from './lib/providers/chromeai.js';
import { monthlyEstimate, formatUSD } from './lib/cost.js';
import { avatarEl, displayName } from './lib/avatar.js';
import { makeLogger, catchUncaught } from './lib/log.js';
import { GOOGLE_APPS, APP_KEYS, appsGranted } from './lib/auth.js';
import { APP_ICONS } from './lib/appicons.js';
import { moveIntoApp } from './lib/app.js';
import { updateText, runUpdateAction } from './lib/updatetext.js';
import { EXTENSION_URL } from './lib/links.js';
import { waitForOllama, getOllama } from './lib/localai.js';
import { GRANOLA_ORIGIN } from './lib/granola.js';
import { ONLINE_SERVICES, serviceOf, onlineModelOf, onlineModelName, onlinePrice } from './lib/providers/online.js';
import { modalAddress, modalInfo, modalKey, paysByGpu, gpuMinutes } from './lib/providers/modal.js';
import { jobModelsText } from './lib/jobmodels.js';
import { mcpConfig } from './lib/mcp.js';

const log = makeLogger('settings');
catchUncaught(window, log);

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else if (k === 'checked') n.checked = v;
    else if (k === 'style') n.style.cssText = v;
    else n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k);
  return n;
};
const send = (msg) => chrome.runtime.sendMessage(msg).catch((e) => ({ ok: false, error: e.message }));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

let settings;
let state = {};
let aiOk = false;
let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
}

// Keys the background page writes (sign-in, Google apps, your photo). Settings never writes stale
// copies of them back over newer ones.
const BACKGROUND_KEYS = ['account', 'windowsLink', 'accounts', 'signedOut', 'extensionOffered', 'aliases', 'profile', 'googleScopes', 'googleApps', 'imageSenders', 'paused', 'onboarded', 'tourDone', 'setupHidden', 'styleSkipped'];
async function freshen() {
  const stored = (await chrome.storage.local.get('settings')).settings || {};
  for (const k of BACKGROUND_KEYS) if (k in stored) settings[k] = stored[k];
}

let saveTimer;
function save(now = false) {
  clearTimeout(saveTimer);
  const run = async () => {
    await freshen();
    await chrome.storage.local.set({ settings });
    toast('Saved');
  };
  if (now) return run();
  saveTimer = setTimeout(run, 400);
}

function bindText(id, get, set) {
  const n = $(`#${id}`);
  n.value = get();
  n.addEventListener('input', () => {
    set(n.value);
    save();
  });
}

const copyButton = (text, label = 'Copy') =>
  el('button', { type: 'button', onclick: async () => { await navigator.clipboard.writeText(text); toast('Copied'); } }, label);

// Gmail treats "/" as nesting, so keep labels top-level.
const cleanName = (v) => v.replace(/\//g, '-');

function swatch(label, onChange) {
  return el('button', {
    type: 'button',
    class: 'swatch',
    style: `background:${label.color}`,
    'aria-label': `Change colour for ${label.name || 'label'}`,
    onclick: () => {
      label.color = SWATCHES[(SWATCHES.indexOf(label.color) + 1) % SWATCHES.length];
      onChange();
      save();
    },
  });
}

function renderStatusLabels() {
  $('#statusList').replaceChildren(
    ...STATUS_KEYS.map((k) => {
      const l = settings.statusLabels[k];
      return el('div', { class: 'label-row fixed' },
        swatch(l, renderStatusLabels),
        el('input', { value: l.name, 'aria-label': 'Label name', maxlength: '40', oninput: (e) => { l.name = cleanName(e.target.value); renderRules(); save(); } }),
        el('textarea', { rows: '2', 'aria-label': `What belongs in ${l.name}`, oninput: (e) => { l.description = e.target.value; save(); } }, l.description));
    })
  );
}

function renderSmartLabels() {
  $('#smartList').replaceChildren(
    ...settings.smartLabels.map((l, i) =>
      el('div', { class: 'label-row' },
        swatch(l, renderSmartLabels),
        el('input', {
          value: l.name, 'aria-label': 'Label name', maxlength: '40',
          oninput: (e) => {
            const before = l.name;
            l.name = cleanName(e.target.value);
            // Keep filters pointing at the renamed label.
            for (const r of settings.rules) if (r.target === `smart:${before}`) r.target = `smart:${l.name}`;
            renderRules();
            save();
          },
        }),
        el('textarea', { rows: '2', 'aria-label': 'What belongs in this label', oninput: (e) => { l.description = e.target.value; save(); } }, l.description),
        el('button', {
          type: 'button', class: 'remove', title: 'Remove label', 'aria-label': `Remove ${l.name}`,
          onclick: () => {
            settings.smartLabels.splice(i, 1);
            renderSmartLabels();
            renderRules();
            save();
          },
        }, '×'))
    )
  );
  if (!settings.smartLabels.length) $('#smartList').append(el('p', { class: 'muted small empty-row' }, 'No smart labels. Mail gets a status only.'));
}

function targetOptions(current) {
  const opt = (value, text) => el('option', { value, ...(current === value ? { selected: '' } : {}) }, text);
  return [
    el('optgroup', { label: 'Status' }, ['needs_reply', 'todo', 'fyi', 'promotion'].map((k) => opt(`status:${k}`, settings.statusLabels[k].name))),
    settings.smartLabels.length ? el('optgroup', { label: 'Smart label' }, settings.smartLabels.filter((l) => l.name).map((l) => opt(`smart:${l.name}`, l.name))) : null,
  ];
}

function renderRules() {
  $('#ruleList').replaceChildren(
    ...settings.rules.map((r, i) =>
      el('div', { class: 'rule-row' },
        el('select', { 'aria-label': 'Where to look', onchange: (e) => { r.field = e.target.value; save(); } },
          [['from', 'Sender has'], ['subject', 'Subject has'], ['any', 'Sender or subject']].map(([v, t]) => el('option', { value: v, ...(r.field === v ? { selected: '' } : {}) }, t))),
        el('input', { value: r.contains || '', placeholder: 'e.g. noreply@bank.com', 'aria-label': 'Text to match', oninput: (e) => { r.contains = e.target.value; save(); } }),
        el('select', { 'aria-label': 'Label to apply', onchange: (e) => { r.target = e.target.value; save(); } }, targetOptions(r.target)),
        el('button', { type: 'button', class: 'remove', title: 'Remove filter', 'aria-label': 'Remove filter', onclick: () => { settings.rules.splice(i, 1); renderRules(); save(); } }, '×'))
    )
  );
}

// Standing rules: a condition in plain words and one action Morrow takes.
const STANDING_ACTIONS = [['todo', 'Move to To Do'], ['needs_reply', 'Move to Needs Reply'], ['fyi', 'Move to FYI'], ['promotion', 'Move to Promotions'], ['archive', 'Archive it'], ['no_draft', "Don't write a draft"], ['notify', 'Notify me'], ['urgent', 'Mark it urgent']];
function renderStanding() {
  const list = $('#standingList');
  if (!list) return;
  const opt = (cur, v, t) => el('option', { value: v, ...(cur === v ? { selected: '' } : {}) }, t);
  list.replaceChildren(...settings.standing.map((r, i) =>
    el('div', { class: 'rule-row standing-row' },
      el('input', { type: 'checkbox', checked: r.on !== false, 'aria-label': 'Rule is on', title: 'On', onchange: (e) => { r.on = e.target.checked; save(); } }),
      el('input', { value: r.when || '', placeholder: 'When an email is an invoice from a client', 'aria-label': 'When', maxlength: '300', oninput: (e) => { r.when = e.target.value; save(); } }),
      el('select', { 'aria-label': 'Then', onchange: (e) => { r.then = e.target.value; save(); } },
        STANDING_ACTIONS.map(([v, t]) => opt(r.then, v, t)),
        settings.smartLabels.filter((l) => l.name).map((l) => opt(r.then, `label:${l.name}`, `Label ${l.name}`))),
      el('button', { type: 'button', class: 'remove', title: 'Remove rule', 'aria-label': 'Remove rule', onclick: () => { settings.standing.splice(i, 1); renderStanding(); save(); } }, '×'))));
  $('#addStanding').disabled = settings.standing.length >= 12;
}

// People rules: how Morrow treats one sender, a domain or a name.
function renderPeople() {
  const opt = (cur, v, t) => el('option', { value: v, ...(cur === v ? { selected: '' } : {}) }, t);
  $('#peopleList').replaceChildren(
    ...settings.people.map((r, i) =>
      el('div', { class: 'person-row' },
        el('div', { class: 'person-top' },
          el('input', { value: r.match || '', placeholder: 'ada@harbor.example, @harbor.example or Ada Banda', 'aria-label': 'Sender, domain or name', maxlength: '120', oninput: (e) => { r.match = e.target.value.trim(); save(); } }),
          el('button', { type: 'button', class: 'remove', title: 'Remove person', 'aria-label': 'Remove person', onclick: () => { settings.people.splice(i, 1); renderPeople(); save(); } }, '×')),
        el('div', { class: 'person-mid' },
          el('select', { 'aria-label': 'Always mark as', onchange: (e) => { r.status = e.target.value; save(); } },
            opt(r.status, '', 'Let Morrow decide'), ['needs_reply', 'todo', 'fyi', 'promotion'].map((k) => opt(r.status, k, settings.statusLabels[k].name))),
          el('select', { 'aria-label': 'Smart label', onchange: (e) => { r.smartLabel = e.target.value; save(); } },
            opt(r.smartLabel, '', 'No fixed label'), settings.smartLabels.filter((l) => l.name).map((l) => opt(r.smartLabel, l.name, l.name)))),
        el('div', { class: 'person-checks' },
          el('label', {}, el('span', {}, 'Urgent'), el('input', { type: 'checkbox', checked: !!r.urgent, onchange: (e) => { r.urgent = e.target.checked; save(); } })),
          el('label', {}, el('span', {}, 'Never draft'), el('input', { type: 'checkbox', checked: !!r.noDraft, onchange: (e) => { r.noDraft = e.target.checked; save(); } }))),
        el('textarea', { rows: '2', maxlength: '300', placeholder: 'A note for the AI, for example: my landlord. Keep replies short and polite.', 'aria-label': 'Note for the AI', oninput: (e) => { r.note = e.target.value; save(); } }, r.note || '')))
  );
}

function renderPresets() {
  $('#presetList').replaceChildren(
    ...Object.entries(VOICE_PRESETS).map(([id, p]) =>
      el('label', { class: 'pill' },
        el('input', { type: 'radio', name: 'preset', value: id, checked: settings.voice.preset === id, onchange: () => { settings.voice.preset = id; save(); } }),
        el('span', {}, p.name)))
  );
}

function renderModels() {
  const perDay = Math.min(settings.dailyCap, 40);
  $('#perDay').textContent = String(perDay);
  $('#modelList').replaceChildren(
    ...Object.entries(MODELS).map(([id, m]) =>
      el('label', { class: 'model' },
        el('input', { type: 'radio', name: 'model', value: id, checked: settings.model === id, onchange: () => { settings.model = id; save(); renderJobModels(); } }),
        el('span', {}, el('b', {}, m.name), el('br'), el('span', { class: 'muted' }, m.note)),
        el('span', { class: 'price' }, `about ${formatUSD(monthlyEstimate(id, perDay))}`, el('small', {}, 'a month'))))
  );
}

async function setProvider(id) {
  settings.provider = id;
  await save(true);
  renderProviders();
  renderEvery();
  // The default check interval depends on the provider.
  send({ type: 'reschedule' });
}

function renderProviders() {
  $('#providerList').replaceChildren(
    ...Object.entries(PROVIDERS).filter(([id]) => id !== 'chrome' || !onDesktop()).map(([id, p]) =>
      el('label', { class: 'model' },
        el('input', { type: 'radio', name: 'provider', value: id, checked: settings.provider === id, onchange: () => setProvider(id) }),
        el('span', {}, el('b', {}, p.name), el('br'), el('span', { class: 'muted' }, p.note)),
        el('span', { class: 'price' }, id === 'claude' ? el('span', {}, 'Paid') : id === 'online' ? el('span', { class: 'online-price' }, onlinePrice(settings)) : el('span', { class: 'free' }, 'Free'))))
  );
  document.querySelectorAll('.provider-panel').forEach((n) => n.classList.toggle('on', n.dataset.for === settings.provider));
  renderJobModels();
  checkAI();
}

// What's wrong with the chosen AI, in plain words, with the fix.
async function aiReport() {
  if (settings.provider === 'claude') {
    return settings.anthropicKey
      ? { ok: true, text: `Claude is ready. Morrow uses ${MODELS[settings.model]?.name || settings.model}.` }
      : { ok: false, text: 'Add your Claude API key under AI, further down this page.' };
  }
  if (settings.provider === 'chrome') {
    const status = await chromeAIStatus();
    return { ok: status === 'available', text: CHROME_TEXT[status] || CHROME_TEXT.unavailable };
  }
  if (settings.provider === 'online') {
    if (!onlineReady(settings)) return { ok: false, text: `Paste your ${serviceOf(settings).name} key under AI, then press Connect.` };
    const r = await send({ type: 'onlineCheck' });
    // A model turned on or off at Modal since the last look.
    if (r?.ok && r.served && JSON.stringify(r.served) !== JSON.stringify(settings.onlineServed)) {
      settings.onlineServed = r.served;
      save();
      fillOnline();
    }
    return r && typeof r.ok === 'boolean' ? r : { ok: false, text: 'Morrow could not check the online AI.' };
  }
  try {
    const models = await listOllamaModelInfo(settings.ollamaUrl);
    fillOllamaModels(models);
    drawPullList(models);
    if (!models.length) {
      return { ok: false, text: 'Ollama is running but has no models yet. Download one under Get a model in the AI section.' };
    }
    const chosen = models.find((m) => m.name === settings.ollamaModel) || { name: settings.ollamaModel };
    return { ok: true, text: `Ollama is running. Morrow uses ${chosen.name}.`, warn: isSmallModel(chosen) ? smallWarning(chosen.name) : '' };
  } catch (e) {
    if (e.code === 'blocked') {
      return {
        ok: false,
        text: 'Ollama is blocking Morrow. Set the user environment variable OLLAMA_ORIGINS to chrome-extension://* and restart Ollama.',
        fix: [['chrome-extension://*', 'Copy value'], ['setx OLLAMA_ORIGINS "chrome-extension://*"', 'Copy Windows command'], ['launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"', 'Copy Mac command']],
      };
    }
    if (e.code === 'not_running') return { ok: false, code: 'not_running', text: "Ollama isn't running on this computer. Press Set up Ollama for me, or pick another AI above." };
    return { ok: false, text: e.message };
  }
}

const smallWarning = (name) => `${name} is a very small model, and very small models write weak drafts. Download a bigger one under Get a model, such as gemma3:4b.`;

function drawReport(box, r) {
  box.replaceChildren(
    el('p', { class: r.ok ? 'ok' : 'bad' }, r.text),
    ...(r.fix || []).map(([cmd, label]) => el('span', { class: 'copy' }, el('code', {}, cmd), copyButton(cmd, label || 'Copy'))),
    ...(r.warn ? [el('p', { class: 'warn small' }, r.warn)] : [])
  );
}

let checking = null;
async function checkAI() {
  if (checking) return checking;
  checking = (async () => {
    const r = await aiReport();
    aiOk = r.ok;
    if (settings.provider === 'ollama') drawReport($('#ollamaCheck'), r);
    if (settings.provider === 'online') $('#onlineStatus').textContent = r.text;
    $('#getOllama').hidden = !(settings.provider === 'ollama' && r.code === 'not_running');
    if (settings.provider === 'chrome') {
      $('#chromeStatus').textContent = r.text;
      $('#chromeDownload').hidden = (await chromeAIStatus()) !== 'downloadable';
    }
    renderJobModels();
    renderSetup();
  })();
  try {
    await checking;
  } finally {
    checking = null;
  }
}

const CHROME_TEXT = {
  available: "Ready. Chrome's model is on this computer.",
  downloadable: 'Chrome needs to download its model once (about 2 GB). Use Download the model under AI below.',
  downloading: 'Downloading the model. You can keep using Chrome.',
  unavailable: "This computer can't run Chrome's built-in AI. It needs about 16 GB of memory and 22 GB of free disk. Pick Ollama instead.",
  unsupported: "This version of Chrome doesn't have built-in AI. Update Chrome, or pick Ollama.",
};

$('#chromeDownload').onclick = async () => {
  const b = $('#chromeDownload');
  b.disabled = true;
  try {
    const session = await LanguageModel.create({
      ...chromeAIOptions('You sort email.'),
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => ($('#chromeStatus').textContent = `Downloading the model: ${Math.round(e.loaded * 100)}%`));
      },
    });
    session.destroy?.();
  } catch (e) {
    toast(e.message || 'Download failed');
  }
  b.disabled = false;
  checkAI();
};

// Which model does which job, under the checkbox. Ollama's list comes from the last check.
let ollamaInstalled = [];
function renderJobModels() {
  const box = $('#autoModels');
  if (!box) return;
  box.checked = settings.autoModels !== false;
  $('#jobModels').textContent = jobModelsText(settings, ollamaInstalled);
}

function fillOllamaModels(models) {
  ollamaInstalled = models;
  const select = $('#ollamaModel');
  if (!settings.ollamaModel && models.length) {
    settings.ollamaModel = pickModel(models);
    save();
  }
  select.replaceChildren(
    el('option', { value: '' }, models.length ? 'Pick a model' : 'No models yet'),
    ...models.map((m) => el('option', { value: m.name, ...(m.name === settings.ollamaModel ? { selected: '' } : {}) }, m.params ? `${m.name} (${m.params < 1 ? m.params.toFixed(1) : Math.round(m.params)}B)` : m.name))
  );
  const chosen = models.find((m) => m.name === settings.ollamaModel);
  $('#ollamaWarn').hidden = !(chosen && isSmallModel(chosen));
  if (chosen) $('#ollamaWarn').textContent = smallWarning(chosen.name);
  fillAskModels(models);
}

// Ask can use its own model. Morrow picks the biggest Qwen3 up to 8B, else Qwen2.5, else the sorting model.
function fillAskModels(models) {
  const select = $('#ollamaAskModel');
  if (!select) return;
  const auto = ollamaModelFor('agent', models, { ...settings, ollamaAskModel: '' });
  const size = (m) => (m.params ? ` (${m.params < 1 ? m.params.toFixed(1) : Math.round(m.params)}B)` : '');
  select.replaceChildren(
    el('option', { value: '' }, auto ? `Morrow picks: ${auto}` : 'Morrow picks'),
    ...models.map((m) => el('option', { value: m.name, ...(m.name === settings.ollamaAskModel ? { selected: '' } : {}) }, `${m.name}${size(m)}`))
  );
  const qwen3 = models.some((m) => /^qwen3/i.test(m.name));
  $('#ollamaAskNote').textContent = qwen3
    ? 'Ask works in steps: it searches your mail, reads emails and your calendar, and writes drafts for you to check.'
    : 'Ask works in steps: it searches your mail, reads emails and your calendar, and writes drafts. Qwen3 models are best at this. Download qwen3:4b below, or qwen3:8b with a graphics card.';
}

const everyLabel = (m) => (m < 60 ? `Every ${m} minutes` : m === 60 ? 'Every hour' : `Every ${m / 60} hours`);
const renderedEvery = () => everyLabel(checkMinutes(settings)).toLowerCase();
function renderEvery() {
  const auto = checkMinutes({ ...settings, everyMinutes: 0 });
  const label = everyLabel;
  $('#everyMinutes').replaceChildren(
    el('option', { value: '0' }, `Automatic (${label(auto).toLowerCase()})`),
    ...CHECK_OPTIONS.map((m) => el('option', { value: String(m) }, label(m)))
  );
  $('#everyMinutes').value = String(settings.everyMinutes || 0);
}

function importText(imp) {
  if (!imp) return '';
  const total = Math.max(imp.total || 0, imp.done || 0);
  if (imp.active) return `Sorting your inbox: ${imp.done} of about ${total}.`;
  return `Sorted ${plural(imp.done, 'older email')} from the last ${imp.days} days.`;
}

async function startImport(days, button) {
  button.disabled = true;
  settings.importDays = Number(days);
  await save(true);
  const res = await send({ type: 'startImport', days: Number(days) });
  button.disabled = false;
  if (!res?.ok && res?.error) toast(res.error);
  else toast('Sorting older mail');
}

async function learn(button) {
  button.disabled = true;
  const before = button.textContent;
  button.textContent = 'Reading your sent mail';
  const res = await send({ type: 'learnStyle' });
  button.disabled = false;
  button.textContent = before;
  if (!res?.ok) {
    toast(res?.error || 'Could not read your sent mail');
    return false;
  }
  const line = res.count
    ? `Learned from ${plural(res.count, 'email')} you sent. Edit the samples above if you like.`
    : 'No replies long enough to learn from yet. Paste a few of your emails above instead.';
  $('#learnStatus').textContent = line;
  if (res.count) {
    settings.voice.sample = res.sample;
    $('#v_sample').value = res.sample;
    await save(true);
  }
  toast(res.count ? `Learned from ${plural(res.count, 'email')}` : 'Nothing to learn from yet');
  return true;
}

// Until setup is finished, a banner points to the welcome flow.
function renderSetup() {
  $('#setup').hidden = settings.onboarded;
}

async function connect(button) {
  await save(true);
  button.disabled = true;
  const res = await send({ type: 'connect', add: !!settings.account });
  button.disabled = false;
  if (res?.ok) {
    await freshen();
    settings.account = res.account;
    toast(res.added ? `Added ${res.account}` : 'Gmail connected');
    renderApps();
  } else toast(res?.error || 'Could not connect');
  renderAccount();
  renderSetup();
}

// ---------- Google apps ----------

const appStatus = {};

function appStateView(key) {
  const st = appStatus[key];
  const on = !!settings.googleApps?.[key];
  const box = el('div', { class: 'app-state', id: `app-state-${key}`, 'aria-live': 'polite' });
  if (st?.busy) {
    box.classList.add('wait');
    box.append(st.busy);
  } else if (st?.error) {
    box.classList.add('bad');
    box.append(el('span', {}, st.error));
    if (st.link) box.append(el('a', { href: st.link, target: '_blank', rel: 'noopener noreferrer' }, 'Open Google Cloud'));
    if (st.code === 'disabled') box.append(el('button', { type: 'button', class: 'quiet', onclick: () => checkApp(key) }, 'Check again'));
  } else if (on && st?.ok) {
    box.classList.add('ok');
    box.append(el('span', { class: 'pill' }, 'Working'));
  } else if (on) {
    box.classList.add('ok');
    box.append(el('span', { class: 'pill' }, 'On'));
  }
  return box;
}

function renderApps() {
  const list = $('#appList');
  if (!list) return;
  list.replaceChildren(...APP_KEYS.map((key) => {
    const app = GOOGLE_APPS[key];
    const busy = !!appStatus[key]?.busy;
    const sw = el('input', { type: 'checkbox', id: `app-${key}`, 'aria-label': `Use ${app.name}`, checked: !!settings.googleApps?.[key], disabled: busy || !settings.account || undefined, onchange: (e) => toggleApp(key, e.target.checked) });
    const tile = el('span', { class: 'app-tile', 'aria-hidden': 'true' });
    tile.innerHTML = APP_ICONS[key]; // Morrow's own fixed markup, never email content.
    return el('div', { class: 'app-row', role: 'listitem', 'data-app': key },
      tile,
      el('label', { class: 'app-text', for: `app-${key}` }, el('span', { class: 'app-name' }, app.name), el('span', { class: 'app-note' }, app.note)),
      sw,
      appStateView(key));
  }));
  if (!settings.account) list.append(el('p', { class: 'muted small app-hint' }, 'Connect Gmail first.'));
}

async function checkApp(key) {
  appStatus[key] = { busy: 'Checking…' };
  renderApps();
  const res = await send({ type: 'checkGoogleApp', app: key });
  appStatus[key] = res?.ok ? { ok: true } : { error: res?.error || 'Morrow could not reach Google', link: res?.link, code: res?.code };
  renderApps();
}

async function toggleApp(key, on) {
  await save(true);
  const apps = { ...settings.googleApps, [key]: on };
  const needsGoogle = on && !appsGranted(settings.googleScopes || [])[key];
  appStatus[key] = { busy: on ? (needsGoogle ? 'Waiting for Google…' : 'Turning on…') : 'Turning off…' };
  renderApps();
  const res = await send({ type: 'googleApps', apps });
  const fresh = withDefaults((await chrome.storage.local.get('settings')).settings);
  settings.googleApps = fresh.googleApps;
  settings.googleScopes = fresh.googleScopes;
  if (!res?.ok) {
    appStatus[key] = { error: res?.error || 'Morrow could not reach Google' };
    renderApps();
    return;
  }
  if (res.warning) toast(res.warning);
  delete appStatus[key];
  if (settings.googleApps[key]) return checkApp(key);
  if (on) appStatus[key] = { error: `Google did not give access to ${GOOGLE_APPS[key].name}. Turn it on again and tick its box on Google's screen.` };
  renderApps();
}

async function renderAccount() {
  const done = !!settings.account;
  const name = displayName(settings);
  $('#accountLine').textContent = done ? name || settings.account : 'Not connected';
  $('#accountSub').textContent = done ? settings.account : 'Connect Gmail so Morrow can start sorting.';
  $('#gmailFacts').hidden = !done;
  $('#signInAgain').hidden = !(done && state.needsAuth);
  const checked = state.lastRun ? new Date(state.lastRun).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  $('#gmailStatus').replaceChildren(
    el('span', { class: 'dot', style: `background: var(${state.needsAuth ? '--orange' : '--green'})` }),
    state.needsAuth ? 'Needs you to sign in again' : `Connected${checked ? ` · checked ${checked}` : ''}`);
  $('#accountName').textContent = done ? name || settings.account : 'Not connected';
  $('#accountEmail').textContent = done ? settings.account : 'Connect Gmail to start';
  $('#accountDot').classList.toggle('on', done && !state.needsAuth);
  $('#accountDot').title = !done ? 'Not connected' : state.needsAuth ? 'Needs you to sign in again' : 'Connected';
  $('#accountAvatar').replaceChildren(avatarEl(document, { name, email: settings.account, size: 40, photo: settings.profile?.photo }));
  $('#accountAvatarBig').replaceChildren(avatarEl(document, { name, email: settings.account, size: 44, photo: settings.profile?.photo }));
  $('#connectBtn').textContent = done ? 'Add Account…' : 'Connect Gmail';
  renderOtherAccounts();
  $('#connectBtn').classList.toggle('primary', !done);
  $('#signOutBtn').hidden = !done;
  onlineSpent();
  if (state?.spentToday) $('#spent').textContent = `Spent today: about ${formatUSD(state.spentToday)} on ${plural(state.usedToday, 'email')}.`;
  $('#importLine').textContent = importText(state.import);
}

// The other Gmail accounts added here, each a click away.
function renderOtherAccounts() {
  const others = (settings.accounts || []).filter((a) => a.email.toLowerCase() !== String(settings.account || '').toLowerCase());
  $('#otherAccounts').hidden = !others.length || !settings.account;
  $('#accountList').replaceChildren(...others.map((a) => el('div', { class: 'grow account-row' },
    avatarEl(document, { name: a.profile?.name || a.email, email: a.email, size: 32, photo: a.profile?.photo }),
    el('span', { class: 'gt' }, el('b', {}, a.profile?.name || a.email), a.profile?.name ? el('small', {}, a.email) : null),
    el('button', { type: 'button', class: 'switch-account', onclick: async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      const res = await send({ type: 'useAccount', email: a.email });
      if (!res?.ok) { btn.disabled = false; return toast(res?.error || 'Morrow could not switch accounts'); }
      await freshen();
      await renderAccount();
      renderApps();
      toast(res.needsAuth ? `Switched to ${a.email}. Sign in to keep sorting.` : `Switched to ${a.email}`);
    } }, 'Switch'))));
}

// ---------- Smart inbox ----------

function renderSmartState() {
  const fixes = (state.learned?.status || []).length;
  const drafts = (state.learned?.drafts || []).length;
  const line = $('#learnedLine');
  if (line) line.textContent = fixes || drafts ? `Learned from ${fixes} status ${fixes === 1 ? 'change' : 'changes'} and ${drafts} rewritten ${drafts === 1 ? 'draft' : 'drafts'}. When you move the same sender's mail twice, Morrow sorts it that way from then on.` : 'Nothing learned yet. Move an email to another status or rewrite a draft, and Morrow keeps it as an example.';
  const blocked = Object.entries(state.senders || {}).filter(([, v]) => v === 'blocked').map(([k]) => k).sort();
  const list = $('#blockedList');
  if (!list) return;
  list.hidden = !blocked.length;
  list.replaceChildren(...(blocked.length ? [el('p', { class: 'muted small' }, 'Blocked senders')] : []), ...blocked.map((addr) => el('div', { class: 'row' },
    el('span', { class: 'grow' }, addr),
    el('button', { type: 'button', class: 'quiet', onclick: async () => { await send({ type: 'unblockSender', email: addr }); toast('Unblocked'); } }, 'Unblock'))));
}

function bindSmart() {
  if (!$('#smart')) return;
  const check = (id, get, set) => {
    const box = $(`#${id}`);
    box.checked = get();
    box.onchange = () => { set(box.checked); save(); syncSmart(); };
  };
  check('learnFromFixes', () => settings.learnFromFixes, (v) => (settings.learnFromFixes = v));
  check('aa_on', () => settings.autoArchive.on, (v) => (settings.autoArchive = { ...settings.autoArchive, on: v }));
  for (const k of ['promotion', 'fyi']) {
    check(`aa_${k}`, () => settings.autoArchive.statuses.includes(k), (v) => {
      const set = new Set(settings.autoArchive.statuses);
      v ? set.add(k) : set.delete(k);
      settings.autoArchive = { ...settings.autoArchive, statuses: ['promotion', 'fyi'].filter((x) => set.has(x)) };
    });
  }
  check('screener', () => settings.screener, (v) => (settings.screener = v));
  check('sortAllAccounts', () => settings.sortAllAccounts, (v) => (settings.sortAllAccounts = v));
  check('meetingBriefs', () => settings.meetingBriefs, (v) => (settings.meetingBriefs = v));
  bindGranola();
  bindOnline();
  check('readAttachments', () => settings.readAttachments, (v) => (settings.readAttachments = v));
  check('promisesOn', () => settings.promises, (v) => (settings.promises = v));
  check('nl_batch', () => settings.newsletters.batch, (v) => (settings.newsletters = { ...settings.newsletters, batch: v }));
  const [t1, t2] = [$('#nl_time1'), $('#nl_time2')];
  t1.value = settings.newsletters.times[0] || '12:00';
  t2.value = settings.newsletters.times[1] || '';
  const times = () => { settings.newsletters = { ...settings.newsletters, times: [t1.value || '12:00', t2.value].filter(Boolean) }; save(); };
  t1.onchange = times;
  t2.onchange = times;
  const dl = $('#draftLanguage');
  dl.value = settings.draftLanguage;
  dl.onchange = () => { settings.draftLanguage = dl.value; save(); };
  $('#languages').replaceChildren(...LANGUAGES.map((l) => el('option', { value: l })));
  bindText('myLanguage', () => settings.myLanguage, (v) => (settings.myLanguage = v.trim().slice(0, 40)));
  $('#forgetLearned').onclick = async () => { await send({ type: 'forgetLearned' }); toast('Morrow forgot what it learned'); };
  syncSmart();
  renderSmartState();
}

// Online AI: the key is checked with the service before it is saved. In Chrome, Morrow asks for
// access to the service's address only when you connect it. Modal's key has two parts, its models are
// found with the key, and a GPU of your own there has its own address.
const onModal = () => settings.onlineService === 'modal';
const sayOnline = (t) => { $('#onlineStatus').textContent = t; };
const perM = (m) => `$${m.inPerM} in, $${m.outPerM} out per million tokens`;

const minutesText = (m) => (m < 60 ? plural(m, 'minute') : `${Math.floor(m / 60)} h ${m % 60} min`);
let gpuTime = null;

function onlineSpent() {
  const line = $('#onlineSpent');
  if (paysByGpu(settings)) line.textContent = `Your model ran for about ${minutesText(gpuMinutes(gpuTime))} this month for this copy of Morrow. That is Morrow’s own estimate. Modal’s count is under Usage & Billing on modal.com.`;
  else line.textContent = state?.spentToday && settings.provider === 'online' ? `Spent today: ${formatUSD(state.spentToday).replace(/^(?=[$\d])/, 'about ')} on ${plural(state.usedToday, 'email')} and questions.` : '';
}

function fillOnline() {
  const svc = serviceOf(settings);
  const modal = onModal();
  const input = $('#onlineKey');
  $('#onlineService').replaceChildren(...Object.entries(ONLINE_SERVICES).map(([id, x]) => el('option', { value: id, selected: id === (settings.onlineService || 'deepinfra') }, x.name)));
  const models = modal
    ? settings.onlineServed.map((m) => [m.id, onlineModelName(settings, m.id), paysByGpu(settings) ? '' : modalInfo(settings, m.id) ? perM(modalInfo(settings, m.id)) : 'price on modal.com'])
    : Object.entries(svc.models).map(([id, m]) => [id, m.name, `${m.note}${m.inPerM ? `, ${perM(m)}` : ''}`]);
  $('#onlineModel').replaceChildren(...(models.length ? models : [['', 'Connect first', '']]).map(([id, name, note]) =>
    el('option', { value: id, selected: id === onlineModelOf(settings) }, note ? `${name}: ${note}` : name)));
  $('#onlineModel').disabled = !models.length;
  $('#onlineModelName').textContent = modal && settings.autoModels !== false ? 'Model for sorting' : 'Model';
  $('#modalSteps').hidden = $('#modalAddressField').hidden = $('#onlineSecret').hidden = !modal;
  $('#onlineKeyName').textContent = modal ? 'Proxy token' : 'API key';
  $('#onlineKeyHelp').textContent = modal ? 'Its two parts, from Settings, Proxy Auth Tokens on modal.com.' : `Make one at ${new URL(svc.keyPage).host}, then paste it here.`;
  input.value = $('#onlineSecret').value = '';
  input.placeholder = settings.onlineKey ? 'Connected. Paste a new key to change it' : modal ? 'Token ID, starts with wk-' : `${svc.name} API key`;
  $('#onlineSecret').placeholder = settings.onlineKey ? 'Connected' : 'Token secret, starts with ws-';
  $('#modalAddress').value = settings.onlineAddress;
  $('#onlineConnect').textContent = modal ? (settings.onlineKey ? 'Connect again' : 'Connect') : settings.onlineKey ? 'Change key' : 'Connect';
  document.querySelectorAll('.online-price').forEach((n) => { n.textContent = onlinePrice(settings); });
  onlineSpent();
}

function bindOnline() {
  const svcSel = $('#onlineService');
  const modelSel = $('#onlineModel');
  let starting = 0;
  svcSel.onchange = async () => {
    if (svcSel.value === settings.onlineService) return;
    starting += 1;
    // A key from one service doesn't work at the other.
    Object.assign(settings, { onlineService: svcSel.value, onlineModel: '', onlineKey: '', onlineAddress: '', onlineServed: [] });
    await save(true);
    fillOnline();
    renderJobModels();
    renderEvery();
    sayOnline(`Paste your ${serviceOf(settings).name} key, then press Connect.`);
  };
  modelSel.onchange = async () => {
    settings.onlineModel = modelSel.value;
    await save(true);
    renderJobModels();
    checkAI();
  };
  $('#onlineConnect').onclick = async () => {
    const run = (starting += 1);
    const svc = serviceOf(settings);
    const typed = `${$('#onlineKey').value} ${onModal() ? $('#onlineSecret').value : ''}`.trim();
    const key = (onModal() ? modalKey(typed) : typed) || (typed ? '' : settings.onlineKey);
    if (!key) return sayOnline(onModal() ? 'Paste both parts of the token: the ID (wk-…) and the secret (ws-…).' : `Paste your ${svc.name} key first.`);
    const address = onModal() ? modalAddress($('#modalAddress').value) : '';
    if (address === null) return sayOnline('That isn’t an address from Modal. It ends in modal.direct.');
    if (chrome.permissions?.request) {
      const granted = await chrome.permissions.request({ origins: [svc.origin] }).catch(() => false);
      if (!granted) return sayOnline(`Morrow needs your OK to reach ${svc.name}. Press Connect again and choose Allow.`);
    }
    sayOnline(`Checking the key with ${svc.name}…`);
    const ask = () => send({ type: 'onlineCheck', key, service: settings.onlineService, model: onlineModelOf(settings), address, test: true });
    let r = await ask();
    // A GPU of your own sleeps when idle, and takes longest the first time.
    for (let n = 0; r?.code === 'starting' && n < 40 && run === starting; n++) {
      sayOnline('Waking up your model on Modal. This usually takes about a minute, so keep this page open.');
      await new Promise((done) => setTimeout(done, 15000));
      if (run === starting) r = await ask();
    }
    if (run !== starting) return;
    if (!r?.ok) return sayOnline(r?.text || `${svc.name} did not accept the key.`);
    Object.assign(settings, { onlineKey: r.key || key, onlineAddress: address, onlineServed: r.served || [] });
    // Checking every few minutes would keep a rented GPU running all day. Back to four batches a day,
    // unless you had picked something calm already.
    if (paysByGpu(settings) && settings.everyMinutes && settings.everyMinutes < 120) settings.everyMinutes = 0;
    await save(true);
    fillOnline();
    renderJobModels();
    renderEvery();
    send({ type: 'reschedule' });
    // The model is awake now, so the mail that waits gets sorted straight away.
    if (paysByGpu(settings) && settings.account && !settings.paused) send({ type: 'sort' });
    sayOnline(paysByGpu(settings) ? `${r.text} New mail is sorted ${renderedEvery()}, to save GPU time. Change that under Rhythm.` : r.text);
    checkAI();
  };
  fillOnline();
}

// Granola: the key is checked with Granola before it is saved. In Chrome, Morrow asks for access
// to Granola's address only when you connect it.
function bindGranola() {
  const input = $('#granolaKey');
  const say = (t) => { $('#granolaStatus').textContent = t; };
  const show = () => {
    const on = !!settings.granolaKey;
    $('#granolaRemove').hidden = !on;
    $('#granolaConnect').textContent = on ? 'Change key' : 'Connect';
    input.value = '';
    input.placeholder = on ? 'Connected. Paste a new key to change it' : 'Granola API key';
    say(on ? 'Connected. Meeting briefs and @ tags in Ask can use your Granola notes.' : '');
  };
  $('#granolaConnect').onclick = async () => {
    const key = input.value.trim();
    if (!key) return say('Paste your Granola API key first.');
    if (chrome.permissions?.request) {
      const granted = await chrome.permissions.request({ origins: [GRANOLA_ORIGIN] }).catch(() => false);
      if (!granted) return say('Morrow needs your OK to reach Granola. Press Connect again and choose Allow.');
    }
    say('Checking the key with Granola…');
    const res = await send({ type: 'granolaCheck', key });
    if (!res?.ok) return say(res?.error || 'Granola did not accept the key.');
    settings.granolaKey = key;
    await save(true);
    show();
  };
  $('#granolaRemove').onclick = async () => {
    settings.granolaKey = '';
    await save(true);
    show();
    say('Disconnected. Morrow no longer reads your Granola notes.');
  };
  show();
}

// AI apps (MCP), in Morrow for Windows only.
async function bindAiApps() {
  if (!$('#aiapps') || !onDesktop()) return;
  const box = $('#mcpOn');
  const render = async () => {
    box.checked = !!settings.mcp?.on;
    $('#mcpSetup').hidden = !settings.mcp?.on || !settings.mcp?.key;
    if ($('#mcpSetup').hidden) return;
    const info = await send({ type: 'mcpInfo' });
    const cfg = mcpConfig({ exe: info?.exe || 'Morrow.exe', bridge: info?.bridge || '', key: settings.mcp.key });
    $('#mcpDesktop').textContent = cfg.desktop;
    $('#mcpCode').textContent = cfg.code;
    $('#mcpStatus').textContent = info?.running ? 'Morrow is ready for AI apps.' : 'Starting…';
  };
  const newKey = async () => {
    const res = await send({ type: 'mcpKey' });
    if (res?.ok) settings.mcp = { ...settings.mcp, key: res.key };
  };
  box.onchange = async () => {
    if (box.checked && !settings.mcp?.key) await newKey();
    await freshen();
    settings.mcp = { ...settings.mcp, on: box.checked };
    await save(true);
    setTimeout(render, 600);
  };
  $('#mcpNewKey').onclick = async () => { await newKey(); await freshen(); await save(true); setTimeout(render, 600); toast('New key made'); };
  $('#copyMcpDesktop').onclick = async () => { await navigator.clipboard.writeText($('#mcpDesktop').textContent); toast('Copied'); };
  $('#copyMcpCode').onclick = async () => { await navigator.clipboard.writeText($('#mcpCode').textContent); toast('Copied'); };
  render();
}

// iPhone (Phone link), in Morrow for Windows only.
async function bindPhone() {
  if (!$('#phonelink') || !onDesktop()) return;
  const box = $('#phoneOn');
  let code = '';
  const render = async () => {
    box.checked = !!settings.phone?.on;
    $('#phoneSetup').hidden = !settings.phone?.on || !settings.phone?.key;
    if ($('#phoneSetup').hidden) return;
    const info = await send({ type: 'phoneInfo' });
    code = info?.text || '';
    const qr = $('#phoneQr');
    qr.replaceChildren();
    if (info?.qr) {
      const img = document.createElement('img');
      img.alt = 'Pairing code for Morrow for iPhone';
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(info.qr)}`;
      qr.append(img);
    }
    $('#phoneStatus').textContent = !info?.hosts?.length ? 'This computer has no private network address yet. Connect to Wi-Fi or Tailscale.'
      : !info?.running ? 'Starting…'
        : info.tailscale ? 'Ready. Your iPhone can reach this computer through Tailscale.' : 'Ready on your Wi-Fi. Add Tailscale to use it away from home.';
  };
  const newKey = async () => {
    const res = await send({ type: 'phoneKey' });
    if (res?.ok) settings.phone = { ...settings.phone, key: res.key };
  };
  box.onchange = async () => {
    if (box.checked && !settings.phone?.key) await newKey();
    await freshen();
    settings.phone = { ...settings.phone, on: box.checked };
    await save(true);
    setTimeout(render, 600);
  };
  $('#phoneNewKey').onclick = async () => { await newKey(); await freshen(); await save(true); setTimeout(render, 600); toast('New code made'); };
  $('#copyPhoneCode').onclick = async () => { if (code) { await navigator.clipboard.writeText(code); toast('Copied'); } };
  render();
}

// Link with the Chrome extension, in Morrow for Windows.
async function bindChromeLink() {
  if (!$('#chromeLinkOn') || !onDesktop()) return;
  const box = $('#chromeLinkOn');
  let code = '';
  const render = async () => {
    box.checked = !!settings.chromeLink?.on;
    $('#chromeLinkSetup').hidden = !settings.chromeLink?.on || !settings.chromeLink?.key;
    if ($('#chromeLinkSetup').hidden) return;
    const info = await send({ type: 'chromeLinkInfo' });
    code = info?.code || '';
    $('#chromeLinkCode').textContent = code;
    $('#chromeLinkStatus').textContent = info?.running ? 'On. The Chrome extension links by itself when it has the same Gmail open.' : 'Starting…';
  };
  const newKey = async () => {
    const res = await send({ type: 'chromeLinkKey' });
    if (res?.ok) settings.chromeLink = { ...settings.chromeLink, key: res.key };
  };
  box.onchange = async () => {
    if (box.checked && !settings.chromeLink?.key) await newKey();
    await freshen();
    settings.chromeLink = { ...settings.chromeLink, on: box.checked };
    await save(true);
    setTimeout(render, 600);
  };
  $('#chromeLinkNewKey').onclick = async () => { await newKey(); await freshen(); await save(true); setTimeout(render, 600); toast('New code made'); };
  $('#copyChromeLink').onclick = async () => { if (code) { await navigator.clipboard.writeText(code); toast('Copied'); } };
  render();
}

// Link with Morrow for Windows, in the Chrome extension. It links by itself; the code is a fallback.
function linkWords(st, linked) {
  if (!linked) return st?.error && Date.now() - (st.at || 0) < 10 * 60000 ? `Not linked yet. ${st.error}.` : 'Not linked yet. It links by itself when Morrow for Windows is running on this computer with the same Gmail open.';
  if (!st) return 'Linked. Catching up…';
  const when = st.at ? new Date(st.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  if (!st.ok) return `Linked, but Morrow for Windows didn’t answer at ${when}. ${st.error || ''}`.trim();
  if (st.error) return `Linked, last caught up at ${when}. ${st.error}`;
  const other = st.info?.account && settings.account && st.info.account.toLowerCase() !== settings.account.toLowerCase();
  if (other) return `Linked, but Morrow for Windows has ${st.info.account} open. Your settings are shared; the list is shared for an account open in both.`;
  return `Linked, last caught up at ${when}. ${st.info?.sorts ? 'Morrow for Windows is sorting your mail.' : 'This extension sorts your mail.'}`;
}
async function bindWindowsLink() {
  if (!$('#windowslink') || onDesktop()) return;
  const fresh = async () => { settings = withDefaults((await chrome.storage.local.get('settings')).settings); };
  const render = async () => {
    const linked = !!settings.windowsLink?.on && !!settings.windowsLink?.key;
    $('#windowsLinkAuto').hidden = linked;
    $('#windowsLinkNow').hidden = !linked;
    $('#windowsUnlink').hidden = !linked;
    $('#windowsLinkForm').hidden = linked;
    $('#windowsLinkStatus').textContent = settings.windowsLink?.off && !linked ? 'Unlinked. Press Link now to link again.' : linkWords((await chrome.storage.local.get('linkStatus')).linkStatus, linked);
  };
  const run = async (btn, msg, done) => {
    btn.disabled = true;
    $('#windowsLinkStatus').textContent = 'Linking…';
    const res = await send(msg);
    btn.disabled = false;
    await fresh();
    await render();
    if (res?.ok) toast(done);
    else if (res?.error) $('#windowsLinkStatus').textContent = res.error;
    return res;
  };
  $('#windowsLinkAuto').onclick = (e) => run(e.currentTarget, { type: 'windowsLink' }, 'Linked with Morrow for Windows');
  $('#windowsLinkBtn').onclick = async (e) => {
    const key = parseLinkCode($('#windowsLinkCode').value);
    if (!key) return toast('That isn’t a link code. Copy it from Morrow for Windows.');
    const res = await run(e.currentTarget, { type: 'windowsLink', key }, 'Linked with Morrow for Windows');
    if (res?.hello) $('#windowsLinkCode').value = '';
  };
  $('#windowsLinkNow').onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    await send({ type: 'linkNow' });
    btn.disabled = false;
    render();
  };
  $('#windowsUnlink').onclick = async () => {
    await send({ type: 'windowsLink', unlink: true });
    await fresh();
    toast('Unlinked');
    render();
  };
  chrome.storage.onChanged.addListener(async (c, area) => {
    if (area !== 'local' || !(c.linkStatus || c.settings)) return;
    if (c.settings && JSON.stringify(c.settings.oldValue?.windowsLink) === JSON.stringify(c.settings.newValue?.windowsLink)) return;
    if (c.settings) settings.windowsLink = withDefaults(c.settings.newValue).windowsLink;
    render();
  });
  render();
}

function syncSmart() {
  for (const k of ['promotion', 'fyi']) $(`#aa_${k}`).disabled = !settings.autoArchive.on;
  $('#nl_time1').disabled = !settings.newsletters.batch;
  $('#nl_time2').disabled = !settings.newsletters.batch;
}

async function init() {
  settings = withDefaults((await chrome.storage.local.get('settings')).settings);
  state = (await chrome.storage.local.get('state')).state || {};
  gpuTime = (await chrome.storage.local.get('gpuTime')).gpuTime || null;
  // Save migrated settings straight away so the background reads the same shape.
  if (!(await chrome.storage.local.get('settings')).settings?.version) await chrome.storage.local.set({ settings });

  $('#redirect').textContent = chrome.identity.getRedirectURL();
  $('#copyRedirect').onclick = async () => {
    await navigator.clipboard.writeText(chrome.identity.getRedirectURL());
    toast('Copied');
  };

  bindText('anthropicKey', () => settings.anthropicKey, (v) => { settings.anthropicKey = v.trim(); checkAI(); });
  bindText('googleClientId', () => settings.googleClientId, (v) => { settings.googleClientId = v.trim(); });
  for (const k of ['name', 'signOff', 'notes', 'sample']) bindText(`v_${k}`, () => settings.voice[k], (v) => { settings.voice[k] = v; renderSetup(); if (k === 'name') renderAccount(); });
  bindText('instructions', () => settings.instructions.join('\n'), (v) => { settings.instructions = v.split('\n').map((x) => x.trim()).filter(Boolean); });

  $('#connectBtn').onclick = (e) => connect(e.currentTarget);
  $('#replayWelcome').onclick = () => (EMBED ? tell({ morrow: 'welcome', step: 'welcome' }) : chrome.tabs.create({ url: chrome.runtime.getURL('panel.html?view=full#welcome') }));
  $('#signOutBtn').onclick = async (e) => {
    const btn = e.currentTarget;
    const others = (settings.accounts || []).some((a) => a.email.toLowerCase() !== settings.account.toLowerCase());
    if (!confirm(`Sign out of ${settings.account}? Morrow forgets this inbox on this computer${others ? ' and opens your other account' : ' and stops sorting'}. Your mail, labels and drafts in Gmail stay as they are.`)) return;
    btn.disabled = true;
    const res = await send({ type: 'signOut' });
    btn.disabled = false;
    if (!res?.ok) return toast(res?.error || 'Morrow could not sign out');
    settings = withDefaults((await chrome.storage.local.get('settings')).settings);
    state = (await chrome.storage.local.get('state')).state || {};
    await renderAccount();
    toast(res.account ? `Signed out. ${res.account} is open now.` : 'Signed out');
    // Signed out of the last account: the welcome story starts again from chapter 1.
    if (!res.account) tell({ morrow: 'welcome', step: 'welcome' });
  };
  $('#signInBtn').onclick = (e) => connect(e.currentTarget);
  $('#learnBtn').onclick = (e) => learn(e.currentTarget);
  $('#importBtn').onclick = (e) => startImport($('#importDays').value, e.currentTarget);

  $('#addSmart').onclick = () => {
    settings.smartLabels.push({ name: 'New label', color: SWATCHES[settings.smartLabels.length % SWATCHES.length], description: '' });
    renderSmartLabels();
    renderRules();
    save();
    $('#smartList').lastElementChild.querySelector('input').select();
  };
  $('#addPerson').onclick = () => {
    settings.people.push({ match: '', status: '', urgent: false, smartLabel: '', noDraft: false, note: '' });
    renderPeople();
    $('#peopleList').lastElementChild.querySelector('input').focus();
  };
  if ($('#addStanding')) $('#addStanding').onclick = () => {
    const used = new Set(settings.standing.map((r) => r.id));
    let n = 1;
    while (used.has(`r${n}`)) n += 1;
    settings.standing.push({ id: `r${n}`, when: '', then: 'todo', on: true });
    renderStanding();
    $('#standingList').lastElementChild.querySelectorAll('input')[1].focus();
  };
  $('#addRule').onclick = () => {
    settings.rules.push({ field: 'from', contains: '', target: 'status:fyi' });
    renderRules();
    $('#ruleList').lastElementChild.querySelector('input').focus();
  };

  const every = $('#everyMinutes');
  every.onchange = async () => { settings.everyMinutes = Number(every.value); await save(true); send({ type: 'reschedule' }); };
  const digest = $('#digestTime');
  digest.value = settings.digestTime;
  digest.onchange = async () => { settings.digestTime = digest.value || '07:30'; await save(true); send({ type: 'reschedule' }); };
  const paused = $('#paused');
  paused.checked = settings.paused;
  paused.onchange = async () => { settings.paused = paused.checked; await send({ type: 'pause', paused: paused.checked }); toast(paused.checked ? 'Sorting paused' : 'Sorting resumed'); };
  for (const key of ['loadImages', 'showLogos']) {
    const box = $(`#${key}`);
    if (!box) continue;
    box.checked = settings[key] !== false;
    box.onchange = () => { settings[key] = box.checked; save(); };
  }
  if ($('#replayTour')) $('#replayTour').onclick = () => (EMBED ? tell({ morrow: 'tour' }) : chrome.tabs.create({ url: chrome.runtime.getURL('panel.html?view=full#tour') }));
  const fu = $('#followUps');
  fu.checked = settings.followUps;
  fu.onchange = () => { settings.followUps = fu.checked; save(); };
  const us = $('#undoSeconds');
  us.value = String(undoMs(settings) / 1000);
  us.onchange = () => { settings.undoSeconds = Number(us.value); save(); };
  const fd = $('#followUpDays');
  fd.value = String(settings.followUpDays);
  fd.oninput = () => { settings.followUpDays = Math.max(1, Math.min(30, Number(fd.value) || 3)); save(); };
  $('#importDays').value = String(settings.importDays);
  $('#importDays').onchange = (e) => { settings.importDays = Number(e.target.value); save(); };
  const cap = $('#dailyCap');
  cap.value = String(settings.dailyCap);
  cap.oninput = () => { settings.dailyCap = Math.max(5, Math.min(500, Number(cap.value) || 60)); renderModels(); save(); };

  const ou = $('#ollamaUrl');
  ou.value = settings.ollamaUrl;
  ou.oninput = () => { settings.ollamaUrl = ou.value.trim().replace(/\/+$/, ''); save(); };
  $('#ollamaModel').onchange = (e) => { settings.ollamaModel = e.target.value; save(); checkAI(); };
  $('#ollamaAskModel').onchange = (e) => { settings.ollamaAskModel = e.target.value; save(); renderJobModels(); };
  $('#autoModels').onchange = (e) => { settings.autoModels = e.target.checked; save(); fillAskModels(ollamaInstalled); renderJobModels(); };
  $('#ollamaRefresh').onclick = async () => { await checkAI(); toast('Checked Ollama'); };
  // Gets Ollama (Windows installs it, Chrome opens its download page) and waits for it to run.
  $('#getOllama').onclick = async () => {
    const say = (t) => { $('#getOllamaStatus').textContent = t; };
    $('#getOllama').disabled = true;
    say(onDesktop() ? 'Getting Ollama…' : 'Install Ollama from the page that opened, then open it.');
    const r = await getOllama();
    if (!r?.ok) { say(r?.error || 'Morrow couldn’t get Ollama.'); $('#getOllama').disabled = false; return; }
    if (r.installing) say('Finish Ollama’s installer. Morrow carries on by itself once Ollama is running.');
    const models = await waitForOllama(settings.ollamaUrl).catch(() => null);
    say(models ? (models.length ? 'Ollama is running.' : 'Ollama is running. Download a model under Get a model.') : 'Ollama hasn’t started yet. Open it, then press Check Ollama.');
    $('#getOllama').disabled = false;
    await checkAI();
  };
  chrome.runtime.onMessage.addListener((m) => {
    if (m?.type === 'ollamaSetup' && m.status === 'downloading') $('#getOllamaStatus').textContent = `Downloading Ollama: ${m.percent || 0}%`;
    else if (m?.type === 'ollamaSetup' && m.status === 'checking') $('#getOllamaStatus').textContent = 'Checking that Ollama signed the installer…';
  });

  bindSmart();
  bindAiApps();
  bindPhone();
  bindChromeLink();
  bindWindowsLink();
  // The other app changed a shared setting: show it, unless you're typing here right now.
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'local' || !c.linkNote?.newValue) return;
    if (document.activeElement?.matches?.('input, textarea, select, [contenteditable]')) return;
    location.reload();
  });
  renderApps();
  for (const k of APP_KEYS) if (settings.googleApps?.[k] && appsGranted(settings.googleScopes)[k]) checkApp(k);
  renderStatusLabels();
  renderSmartLabels();
  renderRules();
  renderStanding();
  renderPeople();
  // The worker keeps the granted Google scopes current: take its copy so a later save keeps them.
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'local' || !c.settings?.newValue) return;
    const fresh = withDefaults(c.settings.newValue);
    const before = JSON.stringify([settings.googleApps, settings.googleScopes, settings.account]);
    const photoBefore = JSON.stringify(settings.profile);
    for (const k of BACKGROUND_KEYS) settings[k] = fresh[k];
    if (JSON.stringify([settings.googleApps, settings.googleScopes, settings.account]) !== before) renderApps();
    if (JSON.stringify(settings.profile) !== photoBefore) renderAccount();
    if ($('#paused')) $('#paused').checked = !!settings.paused;
  });
  // A rule added from an email shows up here straight away.
  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'local' || !c.settings?.newValue || document.activeElement?.closest?.('#peopleList')) return;
    const fresh = withDefaults(c.settings.newValue).people;
    if (JSON.stringify(fresh) !== JSON.stringify(settings.people.filter((r) => r.match))) {
      settings.people = fresh;
      renderPeople();
    }
  });
  renderPresets();
  renderModels();
  renderEvery();
  renderAccount();
  renderSetup();
  renderProviders();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.gpuTime) { gpuTime = changes.gpuTime.newValue; onlineSpent(); }
    if (area !== 'local' || !changes.state) return;
    state = changes.state.newValue || {};
    renderAccount();
    renderSetup();
    renderSmartState();
  });

  const links = [...document.querySelectorAll('nav a')];
  // Highlight one link: the last section whose top has passed the upper third of the window.
  const sections = links.map((a) => document.querySelector(a.getAttribute('href'))).filter(Boolean);
  const mark = () => {
    const line = innerHeight / 3;
    let current = sections[0];
    for (const s of sections) if (s.getBoundingClientRect().top <= line) current = s;
    if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) current = sections[sections.length - 1];
    links.forEach((a) => a.classList.toggle('on', a.getAttribute('href') === `#${current?.id}`));
  };
  // A link that was just clicked stays chosen, even when the page can't scroll its section to the top.
  let pinned = 0;
  links.forEach((a) => a.addEventListener('click', () => {
    pinned = Date.now();
    links.forEach((x) => x.classList.toggle('on', x === a));
  }));
  addEventListener('wheel', () => (pinned = 0), { passive: true });
  addEventListener('keydown', () => (pinned = 0));
  addEventListener('mousedown', () => (pinned = 0));
  addEventListener('touchmove', () => (pinned = 0), { passive: true });
  addEventListener('scroll', () => { if (!pinned) mark(); }, { passive: true });
  addEventListener('resize', mark);
  mark();
  const pinHash = () => {
    const opened = links.find((a) => a.getAttribute('href') === location.hash);
    if (!opened) return;
    pinned = Date.now();
    links.forEach((x) => x.classList.toggle('on', x === opened));
  };
  addEventListener('hashchange', pinHash);
  pinHash();
}

// Start over: the user picks what to undo and confirms before anything is deleted.
function bindStartOver() {
  const btn = $('#startOverBtn');
  const status = $('#startOverStatus');
  btn.onclick = async () => {
    const drafts = $('#so_drafts').checked;
    const labels = $('#so_labels').checked;
    if (!drafts && !labels) return;
    const what = [drafts && 'delete the unedited drafts Morrow wrote', labels && "take Morrow's labels off and sort your mail again"].filter(Boolean).join(' and ');
    if (!confirm(`Morrow will ${what}. Drafts you've edited stay. Go ahead?`)) return;
    btn.disabled = true;
    status.textContent = 'Working…';
    const res = await chrome.runtime.sendMessage({ type: 'startOver', drafts, labels, resort: labels }).catch((e) => ({ ok: false, error: e.message }));
    btn.disabled = false;
    status.textContent = res?.ok
      ? [drafts && `${res.deleted} drafts deleted${res.kept ? `, ${res.kept} edited ones kept` : ''}`, labels && `${res.cleared} emails unlabeled and sorting again`].filter(Boolean).join('. ') + '.'
      : res?.error || 'Something went wrong';
  };
}

// Get a model: download a suggested model (or one by name) through Ollama, with progress.
let pulling = false;
function drawPullList(installed = []) {
  const have = new Set(installed.map((m) => m.name));
  const list = $('#pullList');
  list.replaceChildren(
    ...SUGGESTED_MODELS.map((m) => {
      const done = have.has(m.name);
      const btn = el('button', { type: 'button' }, done ? 'Use it' : 'Download');
      btn.disabled = pulling || (done && settings.ollamaModel === m.name);
      if (done && settings.ollamaModel === m.name) btn.textContent = 'In use';
      btn.onclick = () => (done ? useModel(m.name) : startPull(m.name, li));
      const li = el('li', {},
        el('div', { class: 'pull-name' }, el('b', {}, m.name), el('span', { class: 'muted small' }, ` ${m.size}`)),
        el('p', { class: 'muted small' }, m.note),
        el('div', { class: 'pull-progress', hidden: '' }, el('div', { class: 'meter' }, el('i', {})), el('span', { class: 'small muted', role: 'status' })),
        btn);
      return li;
    })
  );
}

async function useModel(name) {
  settings.ollamaModel = name;
  await save(true);
  await checkAI();
  toast(`Morrow now uses ${name}`);
}

let pullCtl = null;
async function startPull(name, li) {
  if (pulling) return;
  pulling = true;
  pullCtl = new AbortController();
  document.querySelectorAll('#pullList button:not(.pause-btn), #pullOther').forEach((b) => (b.disabled = true));
  const box = li?.querySelector('.pull-progress') || $('#pullOther').parentElement;
  const bar = li?.querySelector('.meter i');
  const label = li?.querySelector('.pull-progress span') || $('#ollamaCheck');
  // One button that pauses the download and resumes it from where it stopped.
  const pause = li?.querySelector('.pause-btn') || (li ? el('button', { type: 'button', class: 'pause-btn small' }) : null);
  if (pause && !pause.isConnected) box.append(pause);
  if (pause) { pause.textContent = 'Pause'; pause.disabled = false; pause.onclick = () => pullCtl?.abort(); }
  if (li) box.hidden = false;
  let pct = 0;
  try {
    await pullOllamaModel(settings.ollamaUrl, name, (p) => {
      pct = p.percent ?? pct;
      if (bar) bar.style.width = `${pct}%`;
      label.textContent = p.total ? `Downloading ${name}: ${pct}%` : `${name}: ${p.status}`;
    }, fetch, pullCtl.signal);
    pause?.remove();
    toast(`${name} downloaded`);
    await useModel(name);
  } catch (e) {
    if (e.code === 'paused') {
      label.textContent = `Paused at ${pct}%. Resume carries on from there.`;
      if (pause) { pause.textContent = 'Resume'; pause.onclick = () => startPull(name, li); }
      toast('Download paused');
    } else {
      pause?.remove();
      label.textContent = e.message;
      toast('Download stopped');
    }
  } finally {
    pulling = false;
    pullCtl = null;
    document.querySelectorAll('#pullList button, #pullOther').forEach((b) => (b.disabled = false));
    await checkAI();
  }
}

function bindPull() {
  $('#pullOther').onclick = () => {
    const name = $('#pullName').value.trim();
    if (name) startPull(name, null);
  };
  if (!$('#pullList').children.length) drawPullList([]);
}

// Updates live only in Morrow for Windows: Chrome updates the extension by itself.
if (!onDesktop()) document.querySelectorAll('[data-desktop]').forEach((n) => n.remove());
else document.querySelectorAll('[data-chromeonly]').forEach((n) => n.remove());

function showUpdates(u) {
  const t = updateText(u || {});
  $('#updTitle').textContent = t.title;
  $('#updDetail').textContent = t.detail;
  $('#updBar').hidden = t.progress == null;
  $('#updBar').style.setProperty('--p', `${t.progress || 0}%`);
  $('#updAction').hidden = !t.action && !t.busy;
  $('#updAction').disabled = !!t.busy;
  $('#updAction').textContent = t.busy ? (u?.status === 'checking' ? 'Checking…' : 'Downloading…') : t.label || '';
  $('#updAction').onclick = () => runUpdateAction(t.action);
  $('#updAlt').hidden = !t.alt;
  $('#updAlt').textContent = t.altLabel || '';
  $('#updAlt').onclick = () => runUpdateAction(t.alt);
}

function bindUpdates() {
  const get = $('#getExtension');
  if (get) get.onclick = () => chrome.tabs.create({ url: EXTENSION_URL });
  const d = globalThis.morrowDesktop;
  if (!d || !$('#updates')) return;
  d.onUpdate(showUpdates);
  d.updateInfo().then(showUpdates);
  // Opening Updates from the tray's Check for Updates starts a check straight away.
  addEventListener('hashchange', () => { if (location.hash === '#updates') d.updateInfo().then(showUpdates); });
}

// Clean up drafts: find first (read-only), then delete only the ones you leave ticked.
const WHY = { answered: 'You replied', done: 'Marked done', archived: 'Archived', quiet: 'No reply in 2 weeks', gone: 'Email deleted' };
let cleanFound = [];

function renderClean() {
  const list = $('#cleanList');
  list.hidden = !cleanFound.length;
  $('#cleanActions').hidden = !cleanFound.length;
  list.replaceChildren(...cleanFound.map((d) => el('label', { class: 'clean-row' },
    el('input', { type: 'checkbox', class: 'box', checked: d.pick !== false, onchange: (e) => { d.pick = e.target.checked; countClean(); } }),
    el('span', { class: 'who' }, el('b', {}, d.from || 'Unknown sender'), el('small', {}, d.subject || '(no subject)')),
    el('span', { class: `why ${d.reason}` }, WHY[d.reason] || 'Not needed'))));
  countClean();
}

function countClean() {
  const n = cleanFound.filter((d) => d.pick !== false).length;
  $('#deleteDrafts').textContent = n ? `Delete ${plural(n, 'draft')}` : 'Delete drafts';
  $('#deleteDrafts').disabled = !n;
  $('#cleanAll').textContent = n === cleanFound.length ? 'Select none' : 'Select all';
}

function bindCleanup() {
  $('#findDrafts').onclick = async () => {
    $('#findDrafts').disabled = true;
    $('#cleanStatus').textContent = 'Looking through your drafts…';
    const res = await send({ type: 'findStaleDrafts' }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
    $('#findDrafts').disabled = false;
    if (!res?.ok) { $('#cleanStatus').textContent = res?.error || 'Morrow could not read your drafts.'; return; }
    cleanFound = res.drafts.map((d) => ({ ...d, pick: true }));
    const edited = res.kept ? ` ${plural(res.kept, 'draft')} you edited ${res.kept === 1 ? 'stays' : 'stay'} as ${res.kept === 1 ? 'it is' : 'they are'}.` : '';
    $('#cleanStatus').textContent = (cleanFound.length ? `Found ${plural(cleanFound.length, 'draft')} you probably don't need.` : 'Nothing to clean up. Every draft Morrow left is still useful.') + edited;
    renderClean();
  };
  $('#cleanAll').onclick = () => {
    const all = cleanFound.every((d) => d.pick !== false);
    cleanFound.forEach((d) => { d.pick = !all; });
    renderClean();
  };
  $('#deleteDrafts').onclick = async () => {
    const ids = cleanFound.filter((d) => d.pick !== false).map((d) => d.id);
    if (!ids.length || !confirm(`Delete ${plural(ids.length, 'draft')} from Gmail? This can't be undone.`)) return;
    $('#deleteDrafts').disabled = true;
    $('#cleanStatus').textContent = 'Deleting…';
    const res = await send({ type: 'deleteStaleDrafts', ids }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
    if (!res?.ok) { $('#cleanStatus').textContent = res?.error || 'Morrow could not delete the drafts.'; countClean(); return; }
    cleanFound = cleanFound.filter((d) => !ids.includes(d.id));
    renderClean();
    $('#cleanStatus').textContent = `Deleted ${plural(res.deleted, 'draft')}.${res.kept ? ` Kept ${plural(res.kept, 'draft')} you edited in the meantime.` : ''}`;
    toast(`Deleted ${plural(res.deleted, 'draft')}`);
  };
}

const afterInit = () => { bindStartOver(); bindPull(); bindLogs(); bindCleanup(); bindUpdates(); bindEmbed(); };

// ---------- Inside the app ----------
// Settings runs inside Morrow: wide in the full view (the app's left column lists the sections) and
// narrow in the side panel (a list of sections, then one section at a time, like iOS Settings).
const Q = new URLSearchParams(location.search);
const EMBED = Q.get('embed') === '1';
const NARROW = EMBED && Q.get('layout') === 'narrow';
const tell = (msg) => parent.postMessage({ ...msg }, location.origin);
if (EMBED) document.documentElement.classList.add('embed', NARROW ? 'embed-narrow' : 'embed-wide');
else moveIntoApp(`#settings${location.hash ? `/${location.hash.slice(1)}` : ''}`);

function bindEmbed() {
  if (!EMBED) return;
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.target.closest?.('input, textarea, select')) tell({ morrow: 'close-settings' }); });
  $('#obOpen')?.addEventListener('click', (e) => { e.preventDefault(); tell({ morrow: 'welcome' }); });
  if (NARROW) {
    // The list of sections that opens Settings in the side panel.
    const home = el('div', { class: 'home-list', id: 'home' },
      $('#accountCard'),
      el('div', { class: 'home-group' }, [...document.querySelectorAll('nav a')].map((a) => {
        const row = el('a', { class: 'home-row', href: a.getAttribute('href') }, a.querySelector('.nav-ic').cloneNode(true), el('span', {}, a.textContent.trim()), el('span', { class: 'chev', 'aria-hidden': 'true' }));
        return row;
      })),
      el('p', { class: 'promise muted' }, 'Morrow labels mail and writes drafts. It sends only when you press Send.'));
    $('main').before(home);
    const show = () => {
      const id = location.hash.slice(1);
      const section = id && id !== 'home' ? document.getElementById(id) : null;
      document.documentElement.classList.toggle('at-home', !section);
      document.querySelectorAll('main > section').forEach((n) => n.classList.toggle('current', n === section));
      scrollTo(0, 0);
      tell({ morrow: 'section', id: section ? id : '' });
    };
    addEventListener('hashchange', show);
    show();
  } else {
    // Full view: one section per page, like Linear's settings. The app's left column picks it.
    // Which sections this build shows, read before paging hides all but one.
    const sections = [...document.querySelectorAll('main > section[id]')].filter((n) => n.id !== 'setup' && !n.hidden && getComputedStyle(n).display !== 'none');
    const show = () => {
      const id = location.hash.slice(1);
      const section = sections.find((n) => n.id === id) || sections[0];
      document.documentElement.classList.add('paged');
      sections.forEach((n) => n.classList.toggle('current', n === section));
      scrollTo(0, 0);
      if (section) tell({ morrow: 'section', id: section.id });
    };
    addEventListener('hashchange', show);
    show();
  }
}
init().then(afterInit, (e) => { log.error('Settings failed to load', e?.stack || String(e)); afterInit(); });

// Logs: shown here, copied or downloaded as text for whoever is helping.
async function loadLogs() {
  const res = await send({ type: 'logs' });
  if (!res?.ok) {
    $('#logView').textContent = res?.error || 'Morrow could not read its log.';
    return '';
  }
  const lines = res.text.split('\n');
  $('#logView').textContent = lines.slice(-60).join('\n');
  $('#logView').scrollTop = $('#logView').scrollHeight;
  $('#logCount').textContent = res.count ? plural(res.count, 'entry', 'entries') : 'Nothing logged yet';
  return res.text;
}

function bindLogs() {
  $('#copyLogs').onclick = async () => {
    const text = await loadLogs();
    if (!text) return;
    await navigator.clipboard.writeText(text);
    toast('Logs copied. Paste them into a message.');
  };
  $('#downloadLogs').onclick = async () => {
    const text = await loadLogs();
    if (!text) return;
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: `morrow-logs-${new Date().toISOString().slice(0, 10)}.txt` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  $('#clearLogs').onclick = async () => {
    if (!confirm('Clear Morrow\'s log?')) return;
    await send({ type: 'clearLogs' });
    await loadLogs();
    toast('Log cleared');
  };
  loadLogs();
}
