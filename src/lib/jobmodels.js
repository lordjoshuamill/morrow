// Which model does which job, in words for Settings. `installed` is Ollama's list of models.
import { JOB_NAMES, autoModelsOn, claudeModelFor } from './jobs.js';
import { ollamaModelFor, pickStrongerModel, pickModel } from './providers/ollama.js';
import { onlineModelFor, onlineModelName } from './providers/online.js';
import { MODELS } from './settings.js';

const MODE_OF = { everyday: 'sort', quick: 'summarize', language: 'translate', steps: 'agent' };
const MODAL_JOBS = { sorting: 'sort', quick: 'summarize', drafts: 'draft', language: 'translate', steps: 'agent' };
const NAMES = { ...JOB_NAMES, sorting: 'Sorting', drafts: 'Drafts' };

// [{ job, name, model, stronger }], one line per job that gets its own model, everyday first.
export function jobModels(settings = {}, installed = []) {
  const auto = autoModelsOn(settings);
  const rows = [];
  const add = (job, model, label, stronger = '') => {
    if (!model) return;
    const same = rows.find((r) => r.model === model && !r.stronger && !stronger);
    if (same) same.jobs.push(job);
    else rows.push({ jobs: [job], model, label, stronger });
  };
  if (settings.provider === 'ollama') {
    if (!installed.length && !settings.ollamaModel) return [];
    for (const job of Object.keys(MODE_OF)) {
      const model = ollamaModelFor(MODE_OF[job], installed, settings);
      const up = job === 'steps' && auto && !settings.ollamaAskModel ? pickStrongerModel(installed, model) : '';
      add(job, model, model, up);
    }
    if (!rows.length) add('everyday', pickModel(installed), pickModel(installed));
  } else if (settings.provider === 'online') {
    // On Modal one model sorts and another writes, so sorting and drafts each get their own line.
    const jobs = settings.onlineService === 'modal' ? MODAL_JOBS : MODE_OF;
    for (const job of Object.keys(jobs)) {
      const model = onlineModelFor(jobs[job], settings);
      add(job, model, onlineModelName(settings, model));
    }
  } else if (settings.provider === 'claude') {
    for (const job of Object.keys(MODE_OF)) {
      const model = claudeModelFor(MODE_OF[job], settings);
      add(job, model, MODELS[model]?.name || model);
    }
  }
  return rows.map((r) => ({ ...r, name: r.jobs.map((j) => NAMES[j]).join(', ') }));
}

// One sentence per row, for the line under the checkbox.
export function jobModelsText(settings = {}, installed = []) {
  if (settings.provider === 'chrome') return "Chrome's built-in AI has one model, so it does every job.";
  const rows = jobModels(settings, installed);
  if (!rows.length) return '';
  if (rows.length === 1) return `${rows[0].label} does every job.`;
  return rows.map((r) => `${r.name}: ${r.label}${r.stronger ? `, or ${r.stronger} when it gets stuck` : ''}.`).join(' ');
}
