// A hidden page for AI calls. Chrome stops the service worker when one reply takes longer than
// about 30 seconds, which a local model on a slow computer easily does. This page has no such limit.
import { classifyChromeAI } from './lib/providers/chromeai.js';
import { classifyOllama } from './lib/providers/ollama.js';

// msg.opts.mode picks the kind of call: sort, draft, followup, redraft, and the panel's summarize and ask.
const run = {
  'chromeai-classify': (msg) => classifyChromeAI(msg.email, msg.settings, globalThis.LanguageModel, msg.opts || {}),
  'ollama-classify': (msg) => classifyOllama(msg.email, msg.settings, fetch, msg.opts || {}),
};

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.target !== 'offscreen' || !run[msg.type]) return false;
  // Ping the service worker while the model works, so Chrome keeps it running.
  const ping = setInterval(() => chrome.runtime.sendMessage({ type: 'keepalive' }).catch(() => {}), 15000);
  run[msg.type](msg)
    .then((d) => reply({ ok: true, d }))
    .catch((e) => reply({ ok: false, error: String(e.message || e), status: e.status, code: e.code }))
    .finally(() => clearInterval(ping));
  return true;
});
