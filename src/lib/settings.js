export const MODELS = {
  'claude-haiku-5-5': { name: 'Claude Haiku 5.5', note: 'Fast and very cheap', inPerM: 0.1, outPerM: 0.5 },
  'claude-sonnet-5-5': { name: 'Claude Sonnet 5.5', note: 'Sharper replies', inPerM: 2, outPerM: 10 },
  'claude-opus-5-5': { name: 'Claude Opus 5.5', note: 'Best writing, highest cost', inPerM: 4, outPerM: 20 },
};

export const DEFAULT_MODEL = 'claude-opus-5-5';

export const SWATCHES = ['#C2410C', '#B45309', '#4D7C0F', '#0F766E', '#1D4ED8', '#7C3AED', '#BE185D', '#57534E'];

export const DEFAULT_LABELS = [
  { name: 'Important', color: '#C2410C', description: 'Mail from a real person that needs my attention or a decision soon.' },
  { name: 'Clients', color: '#1D4ED8', description: 'Client and project work: briefs, feedback, approvals, deliverables.' },
  { name: 'Money', color: '#4D7C0F', description: 'Invoices, payments, quotes, bank and billing mail.' },
  { name: 'Updates', color: '#0F766E', description: 'Useful updates I should know about but needn\'t act on.' },
  { name: 'Newsletters', color: '#7C3AED', description: 'Newsletters, digests and reading.' },
  { name: 'Notifications', color: '#57534E', description: 'Automatic notices, receipts, sign-in alerts and promotions.' },
];

export const DEFAULTS = {
  anthropicKey: '',
  googleClientId: '',
  account: '',
  model: DEFAULT_MODEL,
  labels: DEFAULT_LABELS,
  rules: [],
  voice: { name: '', signOff: '', notes: 'Warm, direct and brief. Plain words. No filler.', sample: '' },
  everyMinutes: 120,
  digestTime: '07:30',
  dailyCap: 60,
  paused: false,
};

export function withDefaults(saved = {}) {
  return { ...DEFAULTS, ...saved, voice: { ...DEFAULTS.voice, ...(saved.voice || {}) } };
}
