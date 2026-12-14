import { withDefaults, MODELS, SWATCHES, PROVIDERS } from './lib/settings.js';
import { listOllamaModels, pickModel } from './lib/providers/ollama.js';
import { chromeAIStatus, chromeAIOptions } from './lib/providers/chromeai.js';
import { monthlyEstimate, formatUSD } from './lib/cost.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else if (k === 'checked') n.checked = v;
    else n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) n.append(k);
  return n;
};

let settings;
let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}

let saveTimer;
function save(now = false) {
  clearTimeout(saveTimer);
  const run = async () => {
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

function renderLabels() {
  const list = $('#labelList');
  list.replaceChildren(
    ...settings.labels.map((l, i) =>
      el(
        'div',
        { class: 'label-row' },
        el('button', {
          type: 'button',
          class: 'swatch',
          style: `background:${l.color}`,
          'aria-label': `Change colour for ${l.name || 'label'}`,
          onclick: () => {
            l.color = SWATCHES[(SWATCHES.indexOf(l.color) + 1) % SWATCHES.length];
            renderLabels();
            save();
          },
        }),
        el('input', { value: l.name, 'aria-label': 'Label name', maxlength: '40', oninput: (e) => { l.name = e.target.value.replace(/\//g, '-'); renderRules(); save(); } }),
        el('textarea', { rows: '2', 'aria-label': 'What belongs in this label', oninput: (e) => { l.description = e.target.value; save(); } }, l.description),
        el('button', {
          type: 'button',
          class: 'remove',
          title: 'Remove label',
          'aria-label': `Remove ${l.name}`,
          onclick: () => {
            if (settings.labels.length <= 1) return toast('Keep at least one label');
            settings.labels.splice(i, 1);
            renderLabels();
            renderRules();
            save();
          },
        }, '×')
      )
    )
  );
  for (const r of list.querySelectorAll('[style]')) r.style.cssText = r.getAttribute('style');
}

function renderRules() {
  const names = settings.labels.map((l) => l.name).filter(Boolean);
  $('#ruleList').replaceChildren(
    ...settings.rules.map((r, i) =>
      el(
        'div',
        { class: 'rule-row' },
        el('select', { 'aria-label': 'Where to look', onchange: (e) => { r.field = e.target.value; save(); } },
          [['from', 'Sender has'], ['subject', 'Subject has'], ['any', 'Sender or subject']].map(([v, t]) => el('option', { value: v, ...(r.field === v ? { selected: '' } : {}) }, t))),
        el('input', { value: r.contains || '', placeholder: 'e.g. noreply@bank.com', 'aria-label': 'Text to match', oninput: (e) => { r.contains = e.target.value; save(); } }),
        el('select', { 'aria-label': 'Label to apply', onchange: (e) => { r.label = e.target.value; save(); } },
          names.map((n) => el('option', { value: n, ...(r.label === n ? { selected: '' } : {}) }, n))),
        el('button', { type: 'button', class: 'remove', title: 'Remove rule', 'aria-label': 'Remove rule', onclick: () => { settings.rules.splice(i, 1); renderRules(); save(); } }, '×')
      )
    )
  );
}

function renderModels() {
  const perDay = Math.min(settings.dailyCap, 40);
  $('#perDay').textContent = String(perDay);
  $('#modelList').replaceChildren(
    ...Object.entries(MODELS).map(([id, m]) =>
      el(
        'label',
        { class: 'model' },
        el('input', { type: 'radio', name: 'model', value: id, checked: settings.model === id, onchange: () => { settings.model = id; save(); } }),
        el('span', {}, el('b', {}, m.name), el('br'), el('span', { class: 'muted' }, m.note)),
        el('span', { class: 'price' }, `about ${formatUSD(monthlyEstimate(id, perDay))}`, el('small', {}, 'a month'))
      )
    )
  );
}

function renderProviders() {
  $('#providerList').replaceChildren(
    ...Object.entries(PROVIDERS).map(([id, p]) =>
      el(
        'label',
        { class: 'model' },
        el('input', { type: 'radio', name: 'provider', value: id, checked: settings.provider === id, onchange: () => { settings.provider = id; renderProviders(); save(); } }),
        el('span', {}, el('b', {}, p.name), el('br'), el('span', { class: 'muted' }, p.note)),
        el('span', { class: 'price' }, id === 'claude' ? el('span', {}, 'Paid') : el('span', { class: 'free' }, 'Free'))
      )
    )
  );
  document.querySelectorAll('.provider-panel').forEach((n) => n.classList.toggle('on', n.dataset.for === settings.provider));
  if (settings.provider === 'chrome') checkChromeAI();
  if (settings.provider === 'ollama') refreshOllama(false);
}

const CHROME_TEXT = {
  available: "Ready. Chrome's model is on this computer.",
  downloadable: 'Chrome needs to download its model once (about 2 GB).',
  downloading: 'Downloading the model. You can keep using Chrome.',
  unavailable: "This computer can't run Chrome's built-in AI. It needs about 16 GB of memory and 22 GB of free disk. Pick Ollama instead.",
  unsupported: "This version of Chrome doesn't have built-in AI. Update Chrome, or pick Ollama.",
};

async function checkChromeAI() {
  const status = await chromeAIStatus();
  $('#chromeStatus').textContent = CHROME_TEXT[status] || CHROME_TEXT.unavailable;
  $('#chromeDownload').hidden = status !== 'downloadable';
}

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
  checkChromeAI();
};

async function refreshOllama(announce = true) {
  const status = $('#ollamaStatus');
  const select = $('#ollamaModel');
  try {
    const names = await listOllamaModels(settings.ollamaUrl);
    select.replaceChildren(el('option', { value: '' }, names.length ? 'Pick a model' : 'No models yet'), ...names.map((n) => el('option', { value: n, ...(n === settings.ollamaModel ? { selected: '' } : {}) }, n)));
    if (!settings.ollamaModel && names.length) {
      settings.ollamaModel = pickModel(names);
      select.value = settings.ollamaModel;
      save();
    }
    status.textContent = names.length ? `Connected. ${names.length} ${names.length === 1 ? 'model' : 'models'} found.` : 'Connected, but no models yet. Run ollama pull qwen3:4b.';
  } catch (e) {
    status.textContent = e.message;
    if (settings.ollamaModel) select.replaceChildren(el('option', { value: settings.ollamaModel, selected: '' }, settings.ollamaModel));
  }
  if (announce) toast('Checked Ollama');
}

async function renderAccount() {
  const done = !!settings.account;
  $('#accountLine').textContent = done ? `Connected as ${settings.account}` : 'Not connected';
  $('#connectBtn').textContent = done ? 'Reconnect' : 'Connect Gmail';
  const steps = document.querySelectorAll('ol.steps > li');
  steps[0].classList.toggle('done', !!settings.googleClientId);
  steps[1].classList.toggle('done', done);
  const { state } = await chrome.storage.local.get('state');
  if (state?.spentToday) $('#spent').textContent = `Spent today: about ${formatUSD(state.spentToday)} on ${state.usedToday} emails.`;
}

async function init() {
  settings = withDefaults((await chrome.storage.local.get('settings')).settings);
  $('#redirect').textContent = chrome.identity.getRedirectURL();
  $('#copyRedirect').onclick = async () => {
    await navigator.clipboard.writeText(chrome.identity.getRedirectURL());
    toast('Copied');
  };

  bindText('anthropicKey', () => settings.anthropicKey, (v) => { settings.anthropicKey = v.trim(); renderAccount(); });
  bindText('googleClientId', () => settings.googleClientId, (v) => { settings.googleClientId = v.trim(); renderAccount(); });
  for (const k of ['name', 'signOff', 'notes', 'sample']) bindText(`v_${k}`, () => settings.voice[k], (v) => (settings.voice[k] = v));

  $('#connectBtn').onclick = async () => {
    await save(true);
    const b = $('#connectBtn');
    b.disabled = true;
    const res = await chrome.runtime.sendMessage({ type: 'connect' }).catch((e) => ({ ok: false, error: e.message }));
    b.disabled = false;
    if (res?.ok) {
      settings.account = res.account;
      toast('Gmail connected');
    } else toast(res?.error || 'Could not connect');
    renderAccount();
  };

  $('#addLabel').onclick = () => {
    settings.labels.push({ name: 'New label', color: SWATCHES[settings.labels.length % SWATCHES.length], description: '' });
    renderLabels();
    renderRules();
    save();
    $('#labelList').lastElementChild.querySelector('input').select();
  };
  $('#addRule').onclick = () => {
    settings.rules.push({ field: 'from', contains: '', label: settings.labels[0].name });
    renderRules();
    $('#ruleList').lastElementChild.querySelector('input').focus();
  };

  const every = $('#everyMinutes');
  every.value = String(settings.everyMinutes);
  every.onchange = async () => { settings.everyMinutes = Number(every.value); await save(true); chrome.runtime.sendMessage({ type: 'reschedule' }); };
  const digest = $('#digestTime');
  digest.value = settings.digestTime;
  digest.onchange = async () => { settings.digestTime = digest.value || '07:30'; await save(true); chrome.runtime.sendMessage({ type: 'reschedule' }); };
  const paused = $('#paused');
  paused.checked = settings.paused;
  paused.onchange = async () => { settings.paused = paused.checked; await save(true); chrome.runtime.sendMessage({ type: 'reschedule' }); };
  const cap = $('#dailyCap');
  cap.value = String(settings.dailyCap);
  cap.oninput = () => { settings.dailyCap = Math.max(5, Math.min(500, Number(cap.value) || 60)); renderModels(); save(); };

  const ou = $('#ollamaUrl');
  ou.value = settings.ollamaUrl;
  ou.oninput = () => { settings.ollamaUrl = ou.value.trim().replace(/\/+$/, ''); save(); };
  $('#ollamaModel').onchange = (e) => { settings.ollamaModel = e.target.value; save(); };
  $('#ollamaRefresh').onclick = () => refreshOllama(true);

  renderLabels();
  renderRules();
  renderModels();
  renderProviders();
  renderAccount();

  const links = [...document.querySelectorAll('nav a')];
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) links.forEach((a) => a.classList.toggle('on', a.getAttribute('href') === `#${e.target.id}`));
  }, { rootMargin: '-40% 0px -55% 0px' });
  document.querySelectorAll('main section').forEach((s) => io.observe(s));
}

init();
