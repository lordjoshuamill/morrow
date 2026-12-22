// Morrow picks the model that fits each job, unless the user turns that off in Settings.
//   everyday - sorting with its draft, drafts, follow-ups and quick questions: the main model,
//              so a home computer doesn't load a second model for every email.
//   quick    - short reads that write no draft: summaries, standing rules, promises in sent mail.
//   language - translating: a model that knows many languages well.
//   steps    - Ask, which plans one step at a time and uses tools: a model good with tools.
//              When it gets stuck, Morrow moves up to a stronger model for the rest of the question.
export const JOBS = {
  sort: 'everyday',
  draft: 'everyday',
  redraft: 'everyday',
  followup: 'everyday',
  ask: 'everyday',
  summarize: 'quick',
  rules: 'quick',
  promises: 'quick',
  translate: 'language',
  agent: 'steps',
};

export const jobOf = (mode = 'sort') => JOBS[mode] || 'everyday';

// On unless the user turned it off.
export const autoModelsOn = (settings = {}) => settings.autoModels !== false;

export const JOB_NAMES = {
  everyday: 'Sorting and drafts',
  quick: 'Summaries and quick checks',
  language: 'Translating',
  steps: 'Ask, in steps',
};

// Claude: short reads that write no draft go to Haiku, which costs far less. Everything else uses
// the model in Settings.
export const QUICK_CLAUDE = 'claude-haiku-5-5';
export function claudeModelFor(mode, settings = {}) {
  return autoModelsOn(settings) && jobOf(mode) === 'quick' ? QUICK_CLAUDE : settings.model;
}
