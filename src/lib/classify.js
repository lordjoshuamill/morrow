import Anthropic from '@anthropic-ai/sdk';
import { buildPrompt, parseDecision, normalizeFor } from './prompt.js';

// Models with server-side refusal fallback support.
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-sonnet-5-5']);

export function makeClient(apiKey) {
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 2 });
}

// Claude reads much more at once, so Ask in steps sends it more of the list and longer results.
export const CLAUDE_AGENT_ITEMS = 60;
export const CLAUDE_AGENT_BUDGET = 24000;

export function buildRequest(email, settings, opts = {}) {
  if (opts.mode === 'agent') opts = { maxItems: CLAUDE_AGENT_ITEMS, budget: CLAUDE_AGENT_BUDGET, ...opts };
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
  if (res.stop_reason === 'refusal') return { ...normalizeFor({}, settings, mode, opts), skipped: 'refusal', usage: res.usage };
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return { ...parseDecision(text, settings, mode, mode === 'agent' ? { maxItems: CLAUDE_AGENT_ITEMS, budget: CLAUDE_AGENT_BUDGET, ...opts } : opts), usage: res.usage };
}
