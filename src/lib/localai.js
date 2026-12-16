// Free AI on this computer for people who don't have it yet: Ollama, then one model.
// The extension sends you to Ollama's own download page; Morrow for Windows downloads Ollama's
// installer itself, checks Ollama signed it, and opens it. Either way Morrow then waits for
// Ollama to answer and downloads the model with a progress bar.
import { listOllamaModelInfo, SUGGESTED_MODELS, DEFAULT_OLLAMA_URL } from './providers/ollama.js';

export const OLLAMA_DOWNLOAD_PAGE = 'https://ollama.com/download';

// A model that fits: the lighter one on machines with little memory, otherwise the one that
// writes the most natural drafts. Chrome reports memory in steps and never above 8 GB.
export function starterModel(memoryGB = globalThis.navigator?.deviceMemory) {
  const name = memoryGB && memoryGB < 8 ? 'qwen2.5:3b' : 'gemma3:4b';
  return SUGGESTED_MODELS.find((m) => m.name === name) || SUGGESTED_MODELS[0];
}

// Waits for Ollama to start answering, checking every few seconds. Resolves with its models,
// or null when it gives up or `signal` says stop.
export async function waitForOllama(baseUrl = DEFAULT_OLLAMA_URL, { every = 4000, tries = 150, signal, list = listOllamaModelInfo, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 0; i < tries && !signal?.aborted; i++) {
    try { return await list(baseUrl); } catch (e) { if (e?.code !== 'not_running') throw e; }
    await sleep(every);
  }
  return null;
}

// Starts getting Ollama: the Windows app installs it, the extension opens its download page.
export async function getOllama(d = globalThis.morrowDesktop, open = (url) => globalThis.chrome?.tabs?.create({ url })) {
  if (d?.setupOllama) return d.setupOllama();
  await open(OLLAMA_DOWNLOAD_PAGE);
  return { ok: true, opened: true };
}
