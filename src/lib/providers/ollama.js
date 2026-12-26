// Ollama runs open-source models on your own computer, for free.
import { buildPrompt, parseDecision } from '../prompt.js';
import { jobOf, autoModelsOn } from '../jobs.js';

export const DEFAULT_OLLAMA_URL = 'http://localhost:11434';
export const SMALL_MODEL_B = 1.5;
// Bigger models write better, but past this size they are too slow to sort mail in the background.
export const MAX_AUTO_B = 14;

// code: 'not_running' | 'blocked' | 'no_models' | 'http' | 'meta'
export class OllamaError extends Error {
  constructor(message, code = 'http', status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// Meta's models are left out on purpose: Morrow doesn't offer them.
export const isMetaModel = (name = '') => /^(llama|codellama|llava|llama-guard|muse)/i.test(String(name).split('/').pop());
export const isEmbedModel = (name = '') => /embed/i.test(String(name));
const usable = (name) => !isMetaModel(name) && !isEmbedModel(name);

// Billions of parameters, from Ollama's details ("4B", "0.5B", "500M"), else the name, else the file size.
export function paramsB(model) {
  const m = typeof model === 'string' ? { name: model } : model || {};
  const fromText = (t) => {
    const x = String(t || '').match(/(\d+(?:\.\d+)?)\s*([bm])\b/i);
    return x ? Number(x[1]) / (x[2].toLowerCase() === 'm' ? 1000 : 1) : 0;
  };
  return fromText(m.details?.parameter_size) || fromText(String(m.name || '').split(':')[1]) || (m.size ? m.size / 0.6e9 : 0);
}

const family = (name) => (/^qwen/i.test(name) ? 2 : /^gemma/i.test(name) ? 1 : 0);

export async function listOllamaModelInfo(baseUrl = DEFAULT_OLLAMA_URL, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/api/tags`);
  } catch {
    throw new OllamaError('Ollama is not running on this computer', 'not_running');
  }
  if (res.status === 403) throw new OllamaError('Ollama is blocking Morrow. Set OLLAMA_ORIGINS to chrome-extension://* and restart Ollama', 'blocked');
  if (!res.ok) throw new OllamaError(`Ollama answered ${res.status}`, 'http');
  const j = await res.json();
  return (j.models || []).filter((m) => usable(m.name)).map((m) => ({ name: m.name, size: m.size || 0, params: paramsB(m) }));
}

export async function listOllamaModels(baseUrl = DEFAULT_OLLAMA_URL, fetchImpl = fetch) {
  return (await listOllamaModelInfo(baseUrl, fetchImpl)).map((m) => m.name);
}

// Pick the largest suitable installed model. Qwen, then Gemma, win ties.
export function pickModel(models = []) {
  const list = models
    .map((m) => (typeof m === 'string' ? { name: m, params: paramsB(m) } : { ...m, params: m.params ?? paramsB(m) }))
    .filter((m) => usable(m.name));
  const byBest = (a, b) => b.params - a.params || family(b.name) - family(a.name);
  const fits = list.filter((m) => m.params <= MAX_AUTO_B).sort(byBest);
  if (fits.length) return fits[0].name;
  // Everything is huge: take the smallest.
  return list.sort((a, b) => a.params - b.params || family(b.name) - family(a.name))[0]?.name || '';
}

export const isSmallModel = (model) => {
  const b = paramsB(model);
  return b > 0 && b < SMALL_MODEL_B;
};

// A question about the inbox reads a list of up to this many emails, which needs a bigger context.
export const OLLAMA_ASK_ITEMS = 40;

// Ask in steps sends the list again with every step, so it reads fewer emails and keeps results short.
export const OLLAMA_AGENT_ITEMS = 25;
export const OLLAMA_AGENT_BUDGET = 7000;

// Qwen3 thinks out loud before it answers, which is slow on a home computer. Morrow turns that off.
export const thinksByDefault = (name = '') => /^qwen3(?![\w.:-]*instruct)/i.test(String(name).split('/').pop());

export const localOpts = (opts = {}) => {
  if (opts.mode === 'ask') return { ...opts, maxItems: Math.min(opts.maxItems || OLLAMA_ASK_ITEMS, OLLAMA_ASK_ITEMS) };
  if (opts.mode === 'agent') return { ...opts, maxItems: Math.min(opts.maxItems || OLLAMA_AGENT_ITEMS, OLLAMA_AGENT_ITEMS), budget: Math.min(opts.budget || OLLAMA_AGENT_BUDGET, OLLAMA_AGENT_BUDGET) };
  return opts;
};

export function buildOllamaRequest(email, settings, opts = {}) {
  const ask = opts.mode === 'ask';
  const agent = opts.mode === 'agent';
  const p = buildPrompt(email, settings, localOpts(opts));
  return {
    model: settings.ollamaModel,
    ...(thinksByDefault(settings.ollamaModel) ? { think: false } : agent && reasonsAlways(settings.ollamaModel) ? { think: 'low' } : {}),
    // Streaming makes Ollama answer at once and keep sending, so slow computers don't hit Chrome's
    // 30-second wait limit for a first reply.
    stream: true,
    keep_alive: '30m',
    // A second try at a question goes without the JSON format, because some small models stall in it.
    ...(opts.plain ? {} : { format: p.schema }),
    // A cap on length and a nudge against repeating keep small local models from looping. Questions get
    // more room and no repeat penalty, which can push a model off the JSON it is writing.
    // A second try at sorting goes steadier: no randomness and no repeat penalty, which can push a
    // small model off the JSON it is writing.
    options: agent
      ? { temperature: opts.retry ? 0 : 0.2, num_predict: 700, num_ctx: 8192 }
      : ask
      ? { temperature: 0.2, num_predict: 900, num_ctx: 8192 }
      : opts.mode === 'translate'
        ? { temperature: 0, num_predict: 2400, num_ctx: 8192 }
      : opts.retry
        ? { temperature: 0, num_predict: 700 }
        : { temperature: 0.2, num_predict: 700, repeat_penalty: 1.15 },
    messages: [
      { role: 'system', content: opts.plain ? `${p.system}\nReply with only the answer, in plain text. No JSON.` : p.system },
      { role: 'user', content: p.user },
    ],
  };
}

// Ask in steps goes best with a model that is good with tools. Unless the user picked one for Ask,
// Morrow uses the biggest Qwen3 up to 8B that is installed, and otherwise the sorting model.
export const ASK_MAX_B = 8;
export function pickAskModel(models = [], fallback = '') {
  const list = models
    .map((m) => (typeof m === 'string' ? { name: m, params: paramsB(m) } : { ...m, params: m.params ?? paramsB(m) }))
    .filter((m) => usable(m.name) && /^qwen3(?![\w.:-]*(vl|coder|embed))/i.test(String(m.name).split('/').pop()) && m.params > 0 && m.params <= ASK_MAX_B)
    .sort((a, b) => b.params - a.params);
  return list[0]?.name || fallback;
}

// Models that are good with tools: Qwen3 and OpenAI's open gpt-oss first, then Qwen2.5. Vision
// and coding variants are left out.
const toolRank = (name = '') => {
  const n = String(name).split('/').pop();
  if (/(vl|coder|embed|math)/i.test(n)) return 0;
  return /^(qwen3|gpt-oss)/i.test(n) ? 3 : /^qwen2\.5/i.test(n) ? 2 : 0;
};
// gpt-oss always reasons before it answers. Low effort keeps each Ask step quick.
export const reasonsAlways = (name = '') => /^gpt-oss/i.test(String(name).split('/').pop());
const listed = (models = []) =>
  models.map((m) => (typeof m === 'string' ? { name: m, params: paramsB(m) } : { ...m, params: m.params ?? paramsB(m) })).filter((m) => usable(m.name));

// Without a Qwen3, Ask still goes better with Qwen2.5 than with a model that isn't trained on tools.
export function pickToolModel(models = [], fallback = '') {
  const list = listed(models)
    .filter((m) => toolRank(m.name) >= 2 && m.params > 0 && m.params <= ASK_MAX_B)
    .sort((a, b) => toolRank(b.name) - toolRank(a.name) || b.params - a.params);
  return list[0]?.name || fallback;
}

// When Ask gets stuck, the next bigger model that is good with tools, up to the size a home computer
// can still run. Empty when there is none.
export function pickStrongerModel(models = [], current = '') {
  const now = paramsB(current);
  const list = listed(models)
    .filter((m) => m.name !== current && toolRank(m.name) >= 2 && m.params > now && m.params <= MAX_AUTO_B)
    .sort((a, b) => toolRank(b.name) - toolRank(a.name) || b.params - a.params);
  return list[0]?.name || '';
}

// Translating goes to the biggest installed model that knows many languages well (Qwen or Gemma).
const knowsLanguages = (name = '') => /^(qwen|gemma)/i.test(String(name).split('/').pop()) && !/(vl|coder|embed|math)/i.test(String(name));
export function pickLanguageModel(models = [], main = '') {
  const list = listed(models)
    .filter((m) => knowsLanguages(m.name) && m.params > 0 && (m.params <= MAX_AUTO_B || m.name === main))
    .sort((a, b) => b.params - a.params || family(b.name) - family(a.name));
  return list[0]?.name || main;
}

// The installed model that does a job (see jobs.js). The main model does everyday work, so a home
// computer doesn't swap models in and out of memory for every email. A model the user picked wins.
// `strong`: Ask got stuck, so take the next bigger model that is good with tools.
export function ollamaModelFor(mode, models = [], settings = {}, { strong = false } = {}) {
  const main = settings.ollamaModel || pickModel(models);
  const job = jobOf(mode);
  const auto = autoModelsOn(settings);
  if (job === 'steps') {
    if (settings.ollamaAskModel) return settings.ollamaAskModel;
    // A main model that is already good with tools (Qwen3, gpt-oss) does Ask too. It is loaded
    // already and is usually the strongest the computer runs, so a smaller one would only do worse.
    if (toolRank(main) >= 3) return (auto && strong && pickStrongerModel(models, main)) || main;
    const base = pickAskModel(models, auto ? pickToolModel(models, main) : main);
    return (auto && strong && pickStrongerModel(models, base)) || base;
  }
  if (auto && job === 'language') return pickLanguageModel(models, main);
  return main;
}

let modelCache = { at: 0, base: '', models: null };
async function installed(base, fetchImpl) {
  if (modelCache.models && modelCache.base === base && Date.now() - modelCache.at < 60000) return modelCache.models;
  const models = await listOllamaModelInfo(base, fetchImpl);
  modelCache = { at: Date.now(), base, models };
  return models;
}

export async function classifyOllama(email, settings, fetchImpl = fetch, opts = {}) {
  const base = settings.ollamaUrl || DEFAULT_OLLAMA_URL;
  const mode = opts.mode || 'sort';
  const job = jobOf(mode);
  // Ask and translating may use another installed model than the one that sorts.
  if (!opts.modelChosen && (job === 'steps' || (job === 'language' && autoModelsOn(settings)))) {
    const models = await installed(base, fetchImpl).catch(() => []);
    const model = ollamaModelFor(mode, models, settings, { strong: !!opts.strong });
    const canStepUp = job === 'steps' && !opts.strong && !settings.ollamaAskModel && autoModelsOn(settings) && !!pickStrongerModel(models, model);
    if (model) settings = { ...settings, ollamaModel: model };
    opts = { ...opts, modelChosen: true, ...(canStepUp ? { canStepUp: true } : {}) };
  }
  if (!settings.ollamaModel) {
    const model = pickModel(await listOllamaModelInfo(base, fetchImpl));
    if (!model) throw new OllamaError('No model in Ollama yet. Run ollama pull qwen3:4b', 'no_models');
    settings = { ...settings, ollamaModel: model };
  }
  if (isMetaModel(settings.ollamaModel)) throw new OllamaError('Morrow does not use Meta models. Pick another model in Settings', 'meta');
  let res;
  try {
    res = await fetchImpl(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildOllamaRequest(trimForLocal(email), settings, opts)),
    });
  } catch {
    throw new OllamaError('Ollama is not running on this computer', 'not_running');
  }
  if (res.status === 403) throw new OllamaError('Ollama is blocking Morrow. Set OLLAMA_ORIGINS to chrome-extension://* and restart Ollama', 'blocked');
  if (!res.ok) throw new OllamaError(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 120)}`, 'http', res.status === 404 ? 503 : res.status);
  const d = parseDecision(await readOllamaText(res), settings, mode, localOpts(opts));
  if (mode === 'ask' && !d.answer && !opts.plain) return classifyOllama(email, settings, fetchImpl, { ...opts, plain: true });
  if (mode === 'agent' && d.skipped && !opts.retry) return classifyOllama(email, settings, fetchImpl, { ...opts, retry: true });
  // `stronger`: a bigger model is there if this one gets stuck.
  if (mode === 'agent') return { ...d, model: settings.ollamaModel, ...(opts.canStepUp ? { stronger: true } : {}) };
  if (mode !== 'ask' && d.skipped === 'unreadable' && !opts.retry) return classifyOllama(email, settings, fetchImpl, { ...opts, retry: true });
  return d;
}

// Local models are slow on long input, so they read less of each email.
export const OLLAMA_MAX_BODY = 3000;
export function trimForLocal(email) {
  return { ...(email || {}), body: String(email?.body || '').slice(0, OLLAMA_MAX_BODY) };
}

// Reads Ollama's reply: one JSON object per line when streaming, or a single object.
export async function readOllamaText(res) {
  const raw = await res.text();
  let out = '';
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    let j;
    try {
      j = JSON.parse(t);
    } catch {
      continue;
    }
    // A failure on one email (the model looped or ran out of room) skips that email, not the whole check.
    if (j.error) throw new OllamaError(`Ollama: ${String(j.error).slice(0, 160)}`, 'model', 500);
    out += j.message?.content || '';
  }
  return out;
}

// Models Morrow suggests, smallest first. None are Meta models.
export const SUGGESTED_MODELS = [
  { name: 'qwen2.5:3b', size: '1.9 GB', note: 'Light and quick. Fine without a graphics card.' },
  { name: 'qwen3:4b', size: '2.5 GB', note: 'Best for Ask: plans steps and uses tools well. Fine without a graphics card.' },
  { name: 'gemma3:4b', size: '3.3 GB', note: 'Natural drafts. Best pick for most graphics cards.' },
  { name: 'qwen3:8b', size: '5.2 GB', note: 'Ask at its sharpest. Needs about 8 GB of graphics memory.' },
  { name: 'qwen2.5:7b', size: '4.7 GB', note: 'Sharper sorting. Needs about 6 GB of graphics memory.' },
];

export const validModelName = (name) => /^[a-z0-9][a-z0-9._\-/]*(:[a-z0-9._-]+)?$/i.test(String(name || '').trim());

// Ask Ollama on this computer to download a model, reporting progress as it goes.
// onProgress gets { status, completed, total, percent }.
// Pass an AbortSignal to pause: Ollama keeps what it downloaded and carries on from there next time.
export async function pullOllamaModel(baseUrl = DEFAULT_OLLAMA_URL, name, onProgress = () => {}, fetchImpl = fetch, signal = undefined) {
  const model = String(name || '').trim();
  if (!validModelName(model)) throw new OllamaError('That model name doesn’t look right', 'name', 400);
  if (isMetaModel(model)) throw new OllamaError('Morrow does not use Meta models', 'meta', 400);
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: true }),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw new OllamaError('Download paused', 'paused');
    throw new OllamaError('Ollama is not running on this computer', 'not_running');
  }
  if (res.status === 403) throw new OllamaError('Ollama is blocking Morrow. Set OLLAMA_ORIGINS to chrome-extension://* and restart Ollama', 'blocked');
  if (!res.ok) throw new OllamaError(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 120)}`, 'http', res.status);
  const handle = (line) => {
    const t = line.trim();
    if (!t) return null;
    let j;
    try {
      j = JSON.parse(t);
    } catch {
      return null;
    }
    if (j.error) throw new OllamaError(`Ollama: ${String(j.error).slice(0, 160)}`, 'pull', 500);
    const percent = j.total ? Math.min(100, Math.round(((j.completed || 0) / j.total) * 100)) : null;
    onProgress({ status: j.status || '', completed: j.completed || 0, total: j.total || 0, percent });
    return j.status;
  };
  let last = '';
  if (res.body?.getReader) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      let chunk;
      try {
        chunk = await reader.read();
      } catch (e) {
        if (signal?.aborted) throw new OllamaError('Download paused', 'paused');
        throw e;
      }
      const { value, done } = chunk;
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const l of lines) last = handle(l) || last;
    }
    last = handle(buf) || last;
  } else {
    for (const l of (await res.text()).split('\n')) last = handle(l) || last;
  }
  if (last !== 'success') throw new OllamaError('The download stopped before it finished. Try again', 'pull', 500);
  return model;
}
