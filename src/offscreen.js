// Runs Chrome's built-in model from a hidden page when the service worker can't reach it.
import { classifyChromeAI } from './lib/providers/chromeai.js';

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.target !== 'offscreen' || msg.type !== 'chromeai-classify') return false;
  classifyChromeAI(msg.email, msg.settings, globalThis.LanguageModel, msg.opts || {})
    .then((d) => reply({ ok: true, d }))
    .catch((e) => reply({ ok: false, error: String(e.message || e), status: e.status }));
  return true;
});
