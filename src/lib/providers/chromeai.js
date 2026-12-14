// Chrome's built-in model (Gemini Nano) runs on this computer, for free.
import { buildSystemPrompt, buildUserContent, decisionSchema, normalizeDecision } from '../prompt.js';

// The on-device model has a small context window, so send less of each email.
export const CHROME_MAX_BODY = 2500;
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

export async function classifyChromeAI(email, settings, LM = globalThis.LanguageModel) {
  const names = settings.labels.map((l) => l.name);
  if (!LM) throw Object.assign(new Error("Chrome's built-in AI isn't available here"), { status: 503 });
  const status = await chromeAIStatus(LM);
  if (status !== 'available') {
    throw Object.assign(new Error(status === 'unavailable' || status === 'unsupported'
      ? "This computer can't run Chrome's built-in AI. Pick Ollama or Claude in Settings"
      : "Chrome's built-in AI is still downloading. Open Settings to finish it"), { status: 503 });
  }
  const session = await LM.create(chromeAIOptions(buildSystemPrompt(settings)));
  try {
    const text = await session.prompt(buildUserContent({ ...email, body: (email.body || '').slice(0, CHROME_MAX_BODY) }), {
      responseConstraint: decisionSchema(names),
    });
    try {
      return normalizeDecision(JSON.parse(text), names);
    } catch {
      return { ...normalizeDecision({}, names), skipped: 'unreadable' };
    }
  } finally {
    session.destroy?.();
  }
}
