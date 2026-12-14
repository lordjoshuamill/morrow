import Anthropic from '@anthropic-ai/sdk';
import { buildSystemPrompt, buildUserContent, decisionSchema, normalizeDecision } from './prompt.js';

// Models with server-side refusal fallback support.
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

export function makeClient(apiKey) {
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

export function buildRequest(email, settings) {
  const names = settings.labels.map((l) => l.name);
  const req = {
    model: settings.model,
    max_tokens: 4000,
    system: [{ type: 'text', text: buildSystemPrompt(settings), cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: buildUserContent(email) }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: decisionSchema(names) } },
  };
  if (FALLBACK_MODELS.has(settings.model)) {
    req.betas = ['server-side-fallback-2026-07-01'];
    req.fallbacks = 'default';
  }
  return req;
}

export async function classify(client, email, settings) {
  const names = settings.labels.map((l) => l.name);
  const req = buildRequest(email, settings);
  const res = req.betas ? await client.beta.messages.create(req) : await client.messages.create(req);
  if (res.stop_reason === 'refusal') return { ...normalizeDecision({}, names), skipped: 'refusal', usage: res.usage };
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let parsed = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ...normalizeDecision({}, names), skipped: 'unreadable', usage: res.usage };
  }
  return { ...normalizeDecision(parsed, names), usage: res.usage };
}
