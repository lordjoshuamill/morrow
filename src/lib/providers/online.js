// Online AI: open-source models run by a hosting service, paid per use. Works when your computer is
// off. Your mail goes to that service to be read.
import { buildPrompt, parseDecision } from '../prompt.js';
import { isMetaModel } from './ollama.js';
import { jobOf, autoModelsOn } from '../jobs.js';
import { MODAL_ORIGIN, modalBase, modalKey, modalMain, modalModelFor, modalModelName, modalInfo, modalProblem, paysByGpu, findModels } from './modal.js';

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
  // Your models there are found with your key (see modal.js), so none are listed here.
  modal: {
    name: 'Modal',
    origin: MODAL_ORIGIN,
    keyPage: 'https://modal.com/settings/proxy-auth-tokens',
    models: {},
    defaultModel: '',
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
const onModal = (settings) => serviceOf(settings) === ONLINE_SERVICES.modal;
export const onlineModelOf = (settings = {}) => (onModal(settings) ? modalMain(settings) : settings.onlineModel || serviceOf(settings).defaultModel);
export const onlineModelName = (settings, id) => (onModal(settings) ? modalModelName(settings, id) : serviceOf(settings).models[id]?.name || id);
// What the service costs, for the list of AIs.
export const onlinePrice = (settings = {}) => (!onModal(settings) ? 'About $1 a month' : paysByGpu(settings) ? 'Paid by GPU time' : 'Paid per use');
// The model that does a job (see jobs.js): the service's pick for that job when it has one, else
// the model in Settings. A free model stays free: Morrow never moves a free key onto a paid model.
export function onlineModelFor(mode, settings = {}) {
  if (onModal(settings)) return modalModelFor(mode || 'sort', settings);
  const chosen = onlineModelOf(settings);
  if (!autoModelsOn(settings) || /:free$/.test(chosen)) return chosen;
  const svc = serviceOf(settings);
  const pick = svc.jobs?.[jobOf(mode)];
  return pick && svc.models[pick] ? pick : chosen;
}

export const onlineName = (settings = {}) => {
  const svc = serviceOf(settings);
  return `${onlineModelName(settings, onlineModelOf(settings))} on ${svc.name}`;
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
  const modal = onModal(settings);
  const user = !modal && qwen3(model) ? `${p.user}\n\n/no_think` : p.user;
  const format = opts.plain
    ? {}
    : opts.looseJson
      ? { response_format: { type: 'json_object' } }
      : { response_format: { type: 'json_schema', json_schema: { name: 'morrow', schema: p.schema } } };
  return {
    model,
    temperature: opts.retry || opts.mode === 'translate' ? 0 : 0.2,
    // Modal's models think first unless told not to. One that can't be told gets room for both.
    max_tokens: opts.roomy ? 8000 : opts.mode === 'translate' ? 3000 : 1500,
    ...(modal && !opts.thinks ? { reasoning_effort: 'none' } : {}),
    ...format,
    messages: [
      { role: 'system', content: opts.plain ? `${p.system}\nReply with only the answer, in plain text. No JSON.` : opts.looseJson ? `${p.system}\n\nReply with one JSON object that fits this JSON schema, and nothing else:\n${JSON.stringify(p.schema)}` : p.system },
      { role: 'user', content: user },
    ],
  };
}

// Some models still write their thinking in <think> tags. That part is not the answer.
export const stripThinking = (text = '') => String(text).replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();

export function costOfOnline(settings, usage = {}) {
  // A GPU of your own is paid by the second, so tokens don't say what it cost.
  if (paysByGpu(settings)) return 0;
  const id = onlineModelOf(settings);
  const m = onModal(settings) ? modalInfo(settings, id) : serviceOf(settings).models[id];
  if (!m?.inPerM) return 0;
  const read = usage.prompt_tokens || 0;
  const cached = m.cachedPerM ? Math.min(read, usage.prompt_tokens_details?.cached_tokens || 0) : 0;
  return ((read - cached) * m.inPerM + cached * (m.cachedPerM || 0) + (usage.completion_tokens || 0) * m.outPerM) / 1e6;
}

const headersFor = (settings, mode = 'sort') => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${settings.onlineKey}`,
  ...(serviceOf(settings) === ONLINE_SERVICES.openrouter ? { 'X-Title': 'Morrow' } : {}),
  // The same kind of job starts with the same words. Sent to the same place, they are cheaper to read.
  ...(onModal(settings) ? { 'Modal-Routing-Affinity-Key': `morrow-${mode}` } : {}),
});
const chatUrl = (settings) => (onModal(settings) ? `${modalBase(settings)}/v1/chat/completions` : serviceOf(settings).url);

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const LONGEST_WAIT = 8;
// How long Morrow waits for a sleeping GPU to wake up before it gives up on an answer.
export const WAKE_EVERY = 5000;
export const WAKE_LIMIT = 8 * 60000;

export async function classifyOnline(email, settings, fetchImpl = fetch, opts = {}) {
  const d = await askOnline(email, settings, fetchImpl, opts);
  // Where a stronger model writes the drafts, the cheap one only sorts: an email that needs a reply
  // goes to the writer too. If the writer can't answer, the sorter's own draft stays.
  if ((opts.mode || 'sort') !== 'sort' || !onModal(settings) || d.skipped || !d.needsReply || !d.draft) return d;
  if (onlineModelFor('draft', settings) === onlineModelFor('sort', settings)) return d;
  try {
    const w = await askOnline(email, settings, fetchImpl, { ...opts, mode: 'draft' });
    return { ...d, cost: (d.cost || 0) + (w.cost || 0), draft: !w.skipped && w.draft ? w.draft : d.draft };
  } catch {
    return d;
  }
}

async function askOnline(email, settings, fetchImpl, opts = {}) {
  const svc = serviceOf(settings);
  const modal = onModal(settings);
  if (!opts.modelChosen) {
    settings = { ...settings, onlineModel: onlineModelFor(opts.mode, settings) };
    opts = { ...opts, modelChosen: true };
  }
  if (!settings.onlineKey) throw new OnlineError(`Add your ${svc.name} key in Settings, under AI`, 'no_key', 401);
  const model = onlineModelOf(settings);
  if (modal && !model) throw new OnlineError('Press Connect under AI in Settings, so Morrow can find your models on Modal', 'no_key', 401);
  if (isMetaModel(model)) throw new OnlineError('Morrow does not use Meta models. Pick another model in Settings', 'meta');
  const again = (more) => askOnline(email, settings, fetchImpl, { ...opts, ...more });
  let res;
  try {
    res = await fetchImpl(chatUrl(settings), {
      method: 'POST',
      headers: headersFor(settings, opts.mode),
      body: JSON.stringify(buildOnlineRequest(email, settings, opts)),
    });
  } catch {
    throw new OnlineError(`Couldn't reach ${svc.name}. Check your internet connection`, 'offline');
  }
  const why = res.ok ? '' : await res.text().catch(() => '');
  if (modal && !res.ok) {
    // Too many at once: wait as long as Modal asks, once, when that is short.
    const wait = res.headers?.get?.('retry-after') ?? null;
    const seconds = wait === null || Number.isNaN(Number(wait)) ? 2 : Number(wait);
    const problem = modalProblem(res.status, why, settings);
    if (problem?.code === 'rate' && !opts.waited && seconds <= LONGEST_WAIT) {
      await pause(seconds * 1000);
      return again({ waited: true });
    }
    // Your own GPU was asleep. The request that found it asleep also woke it, so wait for it here.
    // opts.onWake hears how long it has been, and with false says to stop waiting.
    if (problem?.code === 'starting' && opts.onWake) {
      const since = opts.wakeSince ?? Date.now();
      const every = opts.wakeEvery ?? WAKE_EVERY;
      if (Date.now() - since + every < (opts.wakeLimit ?? WAKE_LIMIT) && (await opts.onWake(Date.now() - since)) !== false) {
        await pause(every);
        return again({ wakeSince: since });
      }
    }
    if (problem) throw new OnlineError(problem.text, problem.code, problem.status);
  }
  if (res.status === 401 || res.status === 403) throw new OnlineError(`${svc.name} didn't accept the key. Paste it again in Settings`, 'bad_key', 401);
  if (res.status === 402) throw new OnlineError(`Your ${svc.name} account is out of credit. Add some on their site`, 'no_credit', 402);
  if (res.status === 429) throw new OnlineError(`${svc.name} says too many requests. Morrow will try again soon`, 'rate', 429);
  if (res.status === 400 || res.status === 422) {
    // Not every model lets Morrow turn its thinking off. Let it think, with room for it.
    const canThink = modal && !opts.thinks;
    if (canThink && /reasoning/i.test(why)) return again({ thinks: true, roomy: true });
    // Not every model takes a strict JSON shape. Ask once more for plain JSON instead.
    if (!opts.plain && !opts.looseJson) return again({ looseJson: true });
    if (canThink) return again({ thinks: true, roomy: true });
  }
  if (!res.ok) throw new OnlineError(`${svc.name} answered ${res.status}: ${why.slice(0, 120)}`, 'http', res.status);
  const j = await res.json();
  const text = stripThinking(j.choices?.[0]?.message?.content || '');
  // It used up its room thinking and never got to the answer.
  if (modal && !text && !opts.roomy) return again({ roomy: true });
  const mode = opts.mode || 'sort';
  const d = { ...parseDecision(text, settings, mode, onlineOpts(opts)), usage: j.usage, cost: costOfOnline(settings, j.usage) };
  if (mode === 'ask' && !d.answer && !opts.plain) return again({ plain: true });
  if (d.skipped && !opts.retry && mode !== 'ask') return again({ retry: true });
  if (mode === 'agent') return { ...d, model: modal ? onlineModelName(settings, model) : model };
  return d;
}

// Modal: look up which models the key can use, which is free. With `test` (you pressed Connect), one
// of them also says OK, which costs far less than a cent and shows that paying works. A GPU of your
// own is only woken when you press Connect: opening Settings shouldn't start it.
async function checkModal(settings, fetchImpl, test) {
  const key = modalKey(settings.onlineKey);
  if (!key) return { ok: false, text: 'Paste both parts of your Modal key: the token ID, which starts with wk-, and the token secret, which starts with ws-.' };
  settings = { ...settings, onlineKey: key };
  if (paysByGpu(settings) && !test && settings.onlineServed?.length) return { ok: true, text: `Connected to ${onlineName(settings)}, on your own GPU. Morrow wakes it when there is mail to read.` };
  const fail = async (res) => {
    const p = modalProblem(res.status, await res.text().catch(() => ''), settings);
    return { ok: false, code: p?.code || 'http', text: p ? `${p.text}.` : `Modal answered ${res.status}.` };
  };
  try {
    const { res, served } = await findModels(settings, fetchImpl);
    if (!res.ok) return fail(res);
    if (!served.length) return { ok: false, code: 'no_models', text: 'The key works, but no models are turned on in Modal yet. Turn on Qwen4 35B A3B and DeepSeek V4.1 Flash 1214 under Model APIs on modal.com, then press Connect again.' };
    const now = { ...settings, onlineServed: served };
    if (test) {
      const ask = (extra) => fetchImpl(chatUrl(now), { method: 'POST', headers: headersFor(now, 'check'), body: JSON.stringify({ model: onlineModelOf(now), max_tokens: 5, messages: [{ role: 'user', content: 'Say OK.' }], ...extra }) });
      let hi = await ask({ reasoning_effort: 'none' });
      if (hi.status === 400 || hi.status === 422) hi = await ask({});
      if (!hi.ok) return fail(hi);
    }
    const names = [...new Set(['sort', 'draft'].map((m) => onlineModelName(now, onlineModelFor(m, now))))];
    return { ok: true, key, served, text: `Ready. Morrow uses ${names.join(' and ')} on Modal. Your mail is read there, not on this computer.` };
  } catch {
    return { ok: false, text: "Couldn't reach Modal. Check your internet connection." };
  }
}

// A tiny call to check the key, the credit and the model before saving.
export async function checkOnline(settings, fetchImpl = fetch, { test = false } = {}) {
  const svc = serviceOf(settings);
  if (!settings.onlineKey) return { ok: false, text: `Paste your ${svc.name} key to use it.` };
  if (onModal(settings)) return checkModal(settings, fetchImpl, test);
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
