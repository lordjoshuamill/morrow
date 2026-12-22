// Chrome's built-in model (Gemini Nano) runs on this computer, for free.
import { buildPrompt, parseDecision } from '../prompt.js';

// The on-device model has a small context window, so send less of each email.
export const CHROME_MAX_BODY = 2500;
// For the same reason, a question about the inbox reads fewer emails.
export const CHROME_ASK_ITEMS = 30;
// Ask in steps resends the list with each step, so it reads fewer still.
export const CHROME_AGENT_ITEMS = 15;
export const CHROME_AGENT_BUDGET = 3000;
const LANG = [{ type: 'text', languages: ['en'] }];

export const chromeAIOptions = (system) => ({
  initialPrompts: [{ role: 'system', content: system }],
  expectedInputs: LANG,
  expectedOutputs: LANG,
});

export async function chromeAIStatus(LM = globalThis.LanguageModel) {
  if (!LM) return 'unsupported';
  try {
    return await LM.availability({ expectedInputs: LANG, expectedOutputs: LANG });
  } catch {
    return 'unavailable';
  }
}

export async function classifyChromeAI(email, settings, LM = globalThis.LanguageModel, opts = {}) {
  if (!LM) throw Object.assign(new Error("Chrome's built-in AI isn't available here"), { status: 503 });
  const status = await chromeAIStatus(LM);
  if (status !== 'available') {
    throw Object.assign(new Error(status === 'unavailable' || status === 'unsupported'
      ? "This computer can't run Chrome's built-in AI. Pick Ollama or Claude in Settings"
      : "Chrome's built-in AI is still downloading. Open Settings to finish it"), { status: 503 });
  }
  if (opts.mode === 'ask') opts = { ...opts, maxItems: Math.min(opts.maxItems || CHROME_ASK_ITEMS, CHROME_ASK_ITEMS) };
  if (opts.mode === 'agent') opts = { ...opts, maxItems: Math.min(opts.maxItems || CHROME_AGENT_ITEMS, CHROME_AGENT_ITEMS), budget: Math.min(opts.budget || CHROME_AGENT_BUDGET, CHROME_AGENT_BUDGET) };
  const p = buildPrompt(email, settings, opts, CHROME_MAX_BODY);
  const session = await LM.create(chromeAIOptions(p.system));
  try {
    const text = await session.prompt(p.user, { responseConstraint: p.schema });
    return parseDecision(text, settings, p.mode, opts);
  } finally {
    session.destroy?.();
  }
}
