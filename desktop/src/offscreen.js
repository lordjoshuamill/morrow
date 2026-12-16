// The extension runs AI calls in a hidden page so Chrome can't stop a slow model. The Windows app
// has no such limit, so Ollama is called straight from here. Node sends no Origin header, so
// Ollama accepts it with no setup.
import { classifyOllama } from '../../src/lib/providers/ollama.js';

export async function offscreen(msg) {
  try {
    if (msg.type === 'ollama-classify') return { ok: true, d: await classifyOllama(msg.email, msg.settings, fetch, msg.opts || {}) };
    return { ok: false, error: "Chrome's built-in AI only works inside Chrome. Pick Ollama or Claude in Settings." };
  } catch (e) {
    return { ok: false, error: String(e?.message || e), status: e?.status, code: e?.code };
  }
}
