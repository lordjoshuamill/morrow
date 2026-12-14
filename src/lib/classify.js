import Anthropic from '@anthropic-ai/sdk';
import { buildPrompt, parseDecision, normalizeDecision, smartNames } from './prompt.js';

// Models with server-side refusal fallback support.
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

export function makeClient(apiKey) {
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

export function buildRequest(email, settings, opts = {}) {
  const p = buildPrompt(email, settings, opts);
  const req = {
    model: settings.model,
    max_tokens: 4000,
    system: [{ type: 'text', text: p.system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: p.user }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: p.schema } },
  };
  if (FALLBACK_MODELS.has(settings.model)) {
    req.betas = ['server-side-fallback-2026-07-01'];
    req.fallbacks = 'default';
  }
  return req;
}

export async function classify(client, email, settings, opts = {}) {
  const mode = opts.mode || 'sort';
  const req = buildRequest(email, settings, opts);
  const res = req.betas ? await client.beta.messages.create(req) : await client.messages.create(req);
  if (res.stop_reason === 'refusal') return { ...normalizeDecision({}, smartNames(settings), mode), skipped: 'refusal', usage: res.usage };
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { ...parseDecision(text, settings, mode), usage: res.usage };
}
