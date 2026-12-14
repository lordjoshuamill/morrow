import { MODELS } from './settings.js';

// Rough per-email token use: system prompt + one trimmed email in,
// reasoning + a short JSON decision with a draft out.
export const TOKENS_IN = 1800;
export const TOKENS_OUT = 700;

export function costPerEmail(model) {
  const m = MODELS[model];
  if (!m) return 0;
  return (TOKENS_IN * m.inPerM + TOKENS_OUT * m.outPerM) / 1e6;
}

export function monthlyEstimate(model, emailsPerDay) {
  return costPerEmail(model) * emailsPerDay * 30;
}

export function formatUSD(n) {
  if (n < 0.01) return 'under 1¢';
  if (n < 1) return `${Math.round(n * 100)}¢`;
  return `$${n.toFixed(n < 10 ? 2 : 0)}`;
}
