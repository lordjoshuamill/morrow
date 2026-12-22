// Online Qwen: open-source models run by a hosting service, paid per use (about a dollar a month
// for most inboxes). Works when your computer is off. Your mail goes to that service to be read.
import { buildPrompt, parseDecision } from '../prompt.js';
import { isMetaModel } from './ollama.js';
import { jobOf, autoModelsOn } from '../jobs.js';

// Prices are dollars per million tokens, from each service's own pages on Dec 22, 2026.
export const ONLINE_SERVICES = {
  deepinfra: {
    name: 'DeepInfra',
    url: 'https://api.deepinfra.com/v1/openai/chat/completions',
    origin: 'https://api.deepinfra.com/*',
    keyPage: 'https://deepinfra.com/dash/api_keys',
    models: {
      'Qwen/Qwen3-32B': { name: 'Qwen3 32B', note: 'Good drafts, very cheap', inPerM: 0.08, outPerM: 0.28 },
      'Qwen/Qwen3.5-9B': { name: 'Qwen3.5 9B', note: 'Cheapest', inPerM: 0.1, outPerM: 0.15 },
      'Qwen/Qwen3-235B-A22B-Instruct-2507': { name: 'Qwen3 235B', note: 'Best writing, still cheap', inPerM: 0.09, outPerM: 0.55 },
    },
    defaultModel: 'Qwen/Qwen3-32B',
    // Ask plans in steps and uses tools, which the big Qwen does best. It costs about the same to
    // read and a little more to write, and Ask writes little.
    jobs: { steps: 'Qwen/Qwen3-235B-A22B-Instruct-2507' },
  },
  openrouter: {
    name: 'OpenRouter',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    origin: 'https://openrouter.ai/*',
    keyPage: 'https://openrouter.ai/settings/keys',
    models: {
      'qwen/qwen3-32b': { name: 'Qwen3 32B', note: 'Paid per use' },
      'qwen/qwen3-32b:free': { name: 'Qwen3 32B (free)', note: 'Free, with a daily limit. Free models can be taken away' },
    },
    defaultModel: 'qwen/qwen3-32b',
  },
};

export const ONLINE_ORIGINS = Object.values(ONLINE_SERVICES).map((s) => s.origin);

export class OnlineError extends Error {
  constructor(message, code = 'http', status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const serviceOf = (settings = {}) => ONLINE_SERVICES[settings.onlineService] || ONLINE_SERVICES.deepinfra;
export const onlineModelOf = (settings = {}) => settings.onlineModel || serviceOf(settings).defaultModel;
// The model that does a job (see jobs.js): the service's pick for that job when it has one, else
// the model in Settings. A free model stays free: Morrow never moves a free key onto a paid model.
export function onlineModelFor(mode, settings = {}) {
  const chosen = onlineModelOf(settings);
  if (!autoModelsOn(settings) || /:free$/.test(chosen)) return chosen;
  const svc = serviceOf(settings);
  const pick = svc.jobs?.[jobOf(mode)];
  return pick && svc.models[pick] ? pick : chosen;
}

export const onlineName = (settings = {}) => {
  const svc = serviceOf(settings);
  const m = onlineModelOf(settings);
  return `${svc.models[m]?.name || m} on ${svc.name}`;
};

// Hosted models read more than a home computer can, but less than Claude.
export const ONLINE_AGENT_ITEMS = 40;
export const ONLINE_AGENT_BUDGET = 12000;
export const ONLINE_MAX_BODY = 6000;
const onlineOpts = (opts = {}) => (opts.mode === 'agent' ? { maxItems: ONLINE_AGENT_ITEMS, budget: ONLINE_AGENT_BUDGET, ...opts } : opts);

// Qwen3 thinks out loud first unless told not to, which costs more and takes longer.
const qwen3 = (model = '') => /qwen3(?![.\d])(?![\w.:-]*instruct)/i.test(String(model).split('/').pop());

export function buildOnlineRequest(email, settings, opts = {}) {
  const model = onlineModelOf(settings);
  const p = buildPrompt({ ...(email || {}), body: String(email?.body || '').slice(0, ONLINE_MAX_BODY) }, settings, onlineOpts(opts));
  const user = qwen3(model) ? `${p.user}\n\n/no_think` : p.user;
  const format = opts.plain
    ? {}
    : opts.looseJson
      ? { response_format: { type: 'json_object' } }
      : { response_format: { type: 'json_schema', json_schema: { name: 'morrow', schema: p.schema } } };
  return {
    model,
    temperature: opts.retry || opts.mode === 'translate' ? 0 : 0.2,
    max_tokens: opts.mode === 'translate' ? 3000 : 1500,
    ...format,
    messages: [
      { role: 'system', content: opts.plain ? `${p.system}\nReply with only the answer, in plain text. No JSON.` : p.system },
      { role: 'user', content: user },
    ],
  };
}

// Some models still write their thinking in <think> tags. That part is not the answer.
export const stripThinking = (text = '') => String(text).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();

export function costOfOnline(settings, usage = {}) {
  const m = serviceOf(settings).models[onlineModelOf(settings)];
  if (!m?.inPerM) return 0;
  return ((usage.prompt_tokens || 0) * m.inPerM + (usage.completion_tokens || 0) * m.outPerM) / 1e6;
}

export async function classifyOnline(email, settings, fetchImpl = fetch, opts = {}) {
  const svc = serviceOf(settings);
  if (!opts.modelChosen) {
    settings = { ...settings, onlineModel: onlineModelFor(opts.mode, settings) };
    opts = { ...opts, modelChosen: true };
  }
  if (!settings.onlineKey) throw new OnlineError(`Add your ${svc.name} key in Settings, under AI`, 'no_key', 401);
  const model = onlineModelOf(settings);
  if (isMetaModel(model)) throw new OnlineError('Morrow does not use Meta models. Pick another model in Settings', 'meta');
  let res;
  try {
    res = await fetchImpl(svc.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.onlineKey}`, ...(svc === ONLINE_SERVICES.openrouter ? { 'X-Title': 'Morrow' } : {}) },
      body: JSON.stringify(buildOnlineRequest(email, settings, opts)),
    });
  } catch {
    throw new OnlineError(`Couldn't reach ${svc.name}. Check your internet connection`, 'offline');
  }
  if (res.status === 401 || res.status === 403) throw new OnlineError(`${svc.name} didn't accept the key. Paste it again in Settings`, 'bad_key', 401);
  if (res.status === 402) throw new OnlineError(`Your ${svc.name} account is out of credit. Add some on their site`, 'no_credit', 402);
  if (res.status === 429) throw new OnlineError(`${svc.name} says too many requests. Morrow will try again soon`, 'rate', 429);
  // Not every model takes a strict JSON shape. Ask once more for plain JSON instead.
  if ((res.status === 400 || res.status === 422) && !opts.plain && !opts.looseJson) return classifyOnline(email, settings, fetchImpl, { ...opts, looseJson: true });
  if (!res.ok) throw new OnlineError(`${svc.name} answered ${res.status}: ${(await res.text()).slice(0, 120)}`, 'http', res.status);
  const j = await res.json();
  const text = stripThinking(j.choices?.[0]?.message?.content || '');
  const mode = opts.mode || 'sort';
  const d = { ...parseDecision(text, settings, mode, onlineOpts(opts)), usage: j.usage, cost: costOfOnline(settings, j.usage) };
  if (mode === 'ask' && !d.answer && !opts.plain) return classifyOnline(email, settings, fetchImpl, { ...opts, plain: true });
  if (d.skipped && !opts.retry && mode !== 'ask') return classifyOnline(email, settings, fetchImpl, { ...opts, retry: true });
  if (mode === 'agent') return { ...d, model };
  return d;
}

// A tiny call to check the key, the credit and the model before saving.
export async function checkOnline(settings, fetchImpl = fetch) {
  const svc = serviceOf(settings);
  if (!settings.onlineKey) return { ok: false, text: `Paste your ${svc.name} key to use online Qwen.` };
  try {
    const res = await fetchImpl(svc.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.onlineKey}` },
      body: JSON.stringify({ model: onlineModelOf(settings), max_tokens: 5, messages: [{ role: 'user', content: 'Say OK. /no_think' }] }),
    });
    if (res.ok) return { ok: true, text: `Ready. Morrow uses ${onlineName(settings)}. Your mail is read by ${svc.name}, not on this computer.` };
    if (res.status === 401 || res.status === 403) return { ok: false, text: `${svc.name} didn't accept the key.` };
    if (res.status === 402) return { ok: false, text: `The key works, but your ${svc.name} account has no credit yet.` };
    if (res.status === 404) return { ok: false, text: `${svc.name} doesn't have that model. Pick another one.` };
    return { ok: false, text: `${svc.name} answered ${res.status}.` };
  } catch {
    return { ok: false, text: `Couldn't reach ${svc.name}. Check your internet connection.` };
  }
}
