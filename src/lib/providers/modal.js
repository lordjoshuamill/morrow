// Modal (modal.com) runs open models online, in two ways that speak the same language:
//   Model APIs   paid per use. One address serves every model you turn on there, so Morrow only
//                needs your key and finds the models by itself.
//   An endpoint  a GPU of your own, paid by the second while it runs, with its own address. It goes
//                to sleep when idle and takes a minute or more to wake up.
// This file holds what is particular to Modal; online.js makes the calls.
import { isMetaModel, isEmbedModel } from './ollama.js';

export const MODAL_GATEWAY = 'https://inference.us-west.modal.direct';
export const MODAL_ORIGIN = 'https://*.modal.direct/*';

// Dollars per million tokens, from Modal's Models and pricing page on Dec 25, 2026. cached is for
// the start of a prompt that Modal has just read. Meta's models are left out on purpose.
export const MODAL_MODELS = {
  'qwen4-35b-a3b': { name: 'Qwen4 35B', inPerM: 0.06, cachedPerM: 0.003, outPerM: 0.36 },
  'deepseek-v4-1-flash-1214': { name: 'DeepSeek V4.1 Flash', inPerM: 0.25, cachedPerM: 0.005, outPerM: 1 },
  'deepseek-v4-1-flash-1214-eu': { name: 'DeepSeek V4.1 Flash EU', inPerM: 0.375, cachedPerM: 0.0075, outPerM: 1.5 },
  'deepseek-v4-1-flash-1214-fast': { name: 'DeepSeek V4.1 Flash Fast', inPerM: 0.5, cachedPerM: 0.01, outPerM: 2 },
  'deepseek-v4-1-flash-1017': { name: 'DeepSeek V4.1 Flash 1017', inPerM: 0.25, cachedPerM: 0.005, outPerM: 1 },
  'deepseek-v4-1-flash-1017-eu': { name: 'DeepSeek V4.1 Flash 1017 EU', inPerM: 0.375, cachedPerM: 0.0075, outPerM: 1.5 },
  'deepseek-v4-1-flash-1017-fast': { name: 'DeepSeek V4.1 Flash 1017 Fast', inPerM: 0.5, cachedPerM: 0.01, outPerM: 2 },
  'deepseek-v4-1-flash': { name: 'DeepSeek V4.1 Flash (first version)', inPerM: 0.3, cachedPerM: 0.03, outPerM: 1.2 },
  'glm-5-3-flash-nvfp4': { name: 'GLM 5.3 Flash (FP4)', inPerM: 0.15, cachedPerM: 0.03, outPerM: 0.5 },
  'glm-5-3-flash': { name: 'GLM 5.3 Flash', inPerM: 0.45, cachedPerM: 0.09, outPerM: 1.5 },
  'glm-5-4': { name: 'GLM 5.4', inPerM: 1.4, cachedPerM: 0.26, outPerM: 4.4 },
  'glm-5-3': { name: 'GLM 5.3', inPerM: 1.4, cachedPerM: 0.26, outPerM: 4.4 },
  'qwen3-8-max': { name: 'Qwen3.8 Max', inPerM: 2, cachedPerM: 0.25, outPerM: 6 },
  'kimi-k3-1-pro': { name: 'Kimi K3.1 Pro', inPerM: 2, cachedPerM: 0.2, outPerM: 10 },
  'kimi-k3': { name: 'Kimi K3', inPerM: 3, cachedPerM: 0.3, outPerM: 15 },
};

// Who writes drafts, plans Ask and translates, when it is turned on: good at both, best value first.
const WRITERS = [
  'deepseek-v4-1-flash-1214', 'deepseek-v4-1-flash-1017', 'deepseek-v4-1-flash', 'deepseek-v4-1-flash-1214-eu', 'deepseek-v4-1-flash-1017-eu',
  'deepseek-v4-1-flash-1214-fast', 'deepseek-v4-1-flash-1017-fast', 'glm-5-3-flash', 'glm-5-4', 'glm-5-3', 'qwen3-8-max', 'kimi-k3-1-pro', 'kimi-k3',
];
const WRITER_MODES = new Set(['draft', 'redraft', 'followup', 'ask', 'translate', 'agent']);

const slug = (t = '') => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// A host such as morrow-qwen4-35b-a3b.us-west.modal.direct without its region and domain.
const HOST = /^([a-z0-9-]+)\.[a-z0-9-]+\.modal\.direct$/i;
const label = (id = '') => (HOST.exec(String(id))?.[1] || String(id).split('/').pop() || '');

// Which model of the list above a name is. '' when it is another one, or another version of one:
// its price would be wrong.
export function knownModel(name = '') {
  const t = slug(label(name));
  const hit = Object.keys(MODAL_MODELS).filter((k) => `-${t}-`.includes(`-${k}-`)).sort((a, b) => b.length - a.length)[0];
  if (!hit) return '';
  const next = `-${t}-`.split(`-${hit}-`)[1].split('-')[0];
  return /^(\d+|eu|fast|vl|pro|max|mini|lite|flash|fp\d+|nvfp\d+)$/.test(next) ? '' : hit;
}

// Meta's models on Modal are called Muse.
const isMeta = (names) => names.some((n) => isMetaModel(n) || /^meta(-llama)?\//i.test(n) || /(^|-)(muse|llama)(-|$)/.test(slug(label(n))));

// The key is a proxy token: an ID (wk-...) and a secret (ws-...), sent as one with a full stop
// between them. Morrow takes them pasted either way. '' when a part is missing.
export function modalKey(text = '') {
  const id = String(text).match(/\bwk-[A-Za-z0-9_-]+/)?.[0];
  const secret = String(text).match(/\bws-[A-Za-z0-9_-]+/)?.[0];
  return id && secret ? `${id}.${secret}` : '';
}

// The address of an endpoint of your own. '' for none, null when it isn't one of Modal's: the key
// goes to this address, so nothing else is taken.
export function modalAddress(text = '') {
  const t = String(text || '').trim();
  if (!t) return '';
  const m = t.match(/^(?:https:\/\/)?([a-z0-9-]+\.[a-z0-9-]+\.modal\.direct)(?:[/?#].*)?$/i);
  return m ? `https://${m[1].toLowerCase()}` : null;
}

const isGateway = (address) => /^https:\/\/inference\./.test(address);
// A GPU of your own, paid by the second, so tokens don't say what a call cost.
export const paysByGpu = (settings = {}) => settings.onlineService === 'modal' && !!settings.onlineAddress && !isGateway(settings.onlineAddress);
export const modalBase = (settings = {}) => settings.onlineAddress || MODAL_GATEWAY;

// ---------- Which model does what ----------

const served = (settings = {}) => (Array.isArray(settings.onlineServed) ? settings.onlineServed : []);
const entryOf = (settings, id) => served(settings).find((m) => m.id === id);
export const modalInfo = (settings, id) => MODAL_MODELS[entryOf(settings, id)?.model] || null;
// "Qwen3.6-35B-A3B-FP8" as people say it: Qwen3.6 35B.
const plainName = (t = '') => t.replace(/-(fp\d+|nvfp\d+|int\d+|awq|gptq)$/i, '').replace(/-A\d+B$/i, '').replace(/-/g, ' ');
export const modalModelName = (settings, id) => modalInfo(settings, id)?.name || plainName(entryOf(settings, id)?.name || label(id)) || 'Modal';

// The model that sorts: the one picked in Settings, else the cheapest one that is turned on.
export function modalMain(settings = {}) {
  const all = served(settings);
  if (entryOf(settings, settings.onlineModel)) return settings.onlineModel;
  const priced = all.filter((m) => MODAL_MODELS[m.model]).sort((a, b) => MODAL_MODELS[a.model].inPerM - MODAL_MODELS[b.model].inPerM);
  return (priced[0] || all[0])?.id || '';
}

// Drafts, Ask and translating go to the best-value stronger model that is turned on. A main model
// that is stronger still does them itself.
export function modalModelFor(mode, settings = {}) {
  const main = modalMain(settings);
  if (settings.autoModels === false || !WRITER_MODES.has(mode)) return main;
  const writer = WRITERS.map((k) => served(settings).find((m) => m.model === k)).find(Boolean);
  if (!writer) return main;
  const [a, b] = [modalInfo(settings, main), MODAL_MODELS[writer.model]];
  return a && a.outPerM >= b.outPerM ? main : writer.id;
}

// ---------- Finding the models ----------

// Modal's list of models, as { id, model, name }. Meta and embedding models are left out.
export function readServed(list) {
  const out = [];
  for (const m of Array.isArray(list?.data) ? list.data : []) {
    const id = String(m?.id || '').trim();
    if (!id || id.length > 200 || out.some((x) => x.id === id)) continue;
    const names = [m.root, m.name, id].filter((x) => typeof x === 'string' && x);
    if (isMeta(names) || names.some(isEmbedModel)) continue;
    out.push({ id, model: names.map(knownModel).find(Boolean) || '', name: label(typeof m.root === 'string' && m.root ? m.root : id).slice(0, 80) });
  }
  return out.slice(0, 30);
}

const getList = (base, key, fetchImpl) => fetchImpl(`${base}/v1/models`, { headers: { Authorization: `Bearer ${key}` } });

// Asks Modal which models this key can use. Free: it runs no model. A model whose own name doesn't
// say what it is gets asked at its own address.
export async function findModels(settings, fetchImpl = fetch) {
  const res = await getList(modalBase(settings), settings.onlineKey, fetchImpl);
  if (!res.ok) return { res, served: [] };
  const found = readServed(await res.json());
  const out = [];
  for (const m of found) {
    if (m.model || !HOST.test(m.id) || paysByGpu(settings)) { out.push(m); continue; }
    try {
      const own = await getList(`https://${m.id}`, settings.onlineKey, fetchImpl);
      const list = own.ok ? await own.json() : null;
      const names = (list?.data || []).flatMap((x) => [x?.root, x?.id]).filter((x) => typeof x === 'string' && x);
      if (isMeta(names) || names.some(isEmbedModel)) continue;
      out.push({ ...m, model: names.map(knownModel).find(Boolean) || '' });
    } catch {
      out.push(m);
    }
  }
  return { res, served: out };
}

// ---------- How long your GPU ran ----------

// Morrow's own setup (hosting/morrow_model.py) lets the GPU sleep a minute after the last request.
export const SLEEPS_AFTER = 60000;
const monthOf = (at) => { const d = new Date(at); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };

// Adds a call to this month's time: { month, ms, until }. The GPU runs from the call that woke it to
// the moment it goes back to sleep, and calls in between don't add up twice. An estimate, from this
// app's side only: Modal counts by itself.
export function addGpuTime(saved, from, to) {
  const month = monthOf(to);
  const g = saved?.month === month ? saved : { month, ms: 0, until: saved?.until || 0 };
  const end = to + SLEEPS_AFTER;
  return { month, ms: g.ms + Math.max(0, end - Math.max(from, g.until || 0)), until: Math.max(end, g.until || 0) };
}
export const gpuMinutes = (saved, now = Date.now()) => (saved?.month === monthOf(now) ? Math.round(saved.ms / 60000) : 0);

// ---------- What went wrong, in plain words ----------

// A reached spend limit, as opposed to too many words a minute.
const LIMIT = /(spend|spending|usage|billing)[ _-]?(limit|cap)|(workspace|environment|monthly) budget|payment method|insufficient (credit|fund)/i;

// { code, status, text } for an answer that isn't OK. The status decides whether Morrow stops the
// check and tries those emails again later (see stopsPass in run.js).
export function modalProblem(status, body = '', settings = {}) {
  if (status === 402 || (![400, 422].includes(status) && !/input_token_limit/.test(body) && LIMIT.test(body))) return { code: 'no_credit', status: 402, text: 'Modal stopped at your spend limit or has no payment method. Check Usage & Billing on modal.com. Morrow carries on once that is sorted' };
  if (status === 401 || status === 403) return { code: 'bad_key', status: 401, text: "Modal didn't accept the key. Paste both parts of it again in Settings" };
  if (status === 429) return { code: 'rate', status: 429, text: 'Modal says too many requests at once. Morrow will try again soon' };
  if (status === 404) return { code: 'gone', status: 503, text: 'Modal no longer has that model. Press Connect under AI in Settings to look for your models again' };
  if ([502, 503, 504].includes(status)) {
    return paysByGpu(settings)
      ? { code: 'starting', status: 503, text: 'Modal is starting your model. After a quiet spell that takes about a minute, now and then a few. Morrow keeps trying' }
      : { code: 'busy', status: 503, text: 'Modal is busy right now. Morrow will try again soon' };
  }
  return null;
}
