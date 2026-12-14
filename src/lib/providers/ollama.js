// Ollama runs open-source models on your own computer, for free.
import { buildSystemPrompt, buildUserContent, decisionSchema, normalizeDecision } from '../prompt.js';

export const DEFAULT_OLLAMA_URL = 'http://localhost:11434';

export class OllamaError extends Error {}

// Meta's models are left out on purpose: Morrow doesn't offer them.
export const isMetaModel = (name = '') => /^(llama|codellama|llava|llama-guard)/i.test(String(name).split('/').pop());

export async function listOllamaModels(baseUrl = DEFAULT_OLLAMA_URL, fetchImpl = fetch) {
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/api/tags`);
  } catch {
    throw new OllamaError('Ollama is not running on this computer');
  }
  if (res.status === 403) throw new OllamaError('Ollama blocked Morrow. Set OLLAMA_ORIGINS=chrome-extension://* and restart Ollama');
  if (!res.ok) throw new OllamaError(`Ollama answered ${res.status}`);
  const j = await res.json();
  return (j.models || []).map((m) => m.name).filter((n) => !isMetaModel(n));
}

// Pick a sensible installed model when the user hasn't chosen one.
export function pickModel(names = []) {
  const ok = names.filter((n) => !isMetaModel(n));
  return ok.find((n) => /^qwen/i.test(n)) || ok.find((n) => /^gemma/i.test(n)) || ok[0] || '';
}

export function buildOllamaRequest(email, settings) {
  return {
    model: settings.ollamaModel,
    stream: false,
    format: decisionSchema(settings.labels.map((l) => l.name)),
    options: { temperature: 0.2 },
    messages: [
      { role: 'system', content: buildSystemPrompt(settings) },
      { role: 'user', content: buildUserContent(email) },
    ],
  };
}

export async function classifyOllama(email, settings, fetchImpl = fetch) {
  const names = settings.labels.map((l) => l.name);
  if (!settings.ollamaModel) {
    const model = pickModel(await listOllamaModels(settings.ollamaUrl || DEFAULT_OLLAMA_URL, fetchImpl).catch((e) => { throw Object.assign(e, { status: 503 }); }));
    if (!model) throw Object.assign(new OllamaError('No model in Ollama yet. Run ollama pull qwen3:4b'), { status: 503 });
    settings = { ...settings, ollamaModel: model };
  }
  if (isMetaModel(settings.ollamaModel)) throw Object.assign(new OllamaError('Morrow does not use Meta models. Pick another model in Settings'), { status: 503 });
  let res;
  try {
    res = await fetchImpl(`${settings.ollamaUrl || DEFAULT_OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildOllamaRequest(email, settings)),
    });
  } catch {
    throw Object.assign(new OllamaError('Ollama is not running on this computer'), { status: 503 });
  }
  if (!res.ok) throw Object.assign(new OllamaError(`Ollama answered ${res.status}: ${(await res.text()).slice(0, 120)}`), { status: res.status === 404 ? 503 : res.status });
  const j = await res.json();
  try {
    return normalizeDecision(JSON.parse(j.message?.content || ''), names);
  } catch {
    return { ...normalizeDecision({}, names), skipped: 'unreadable' };
  }
}
