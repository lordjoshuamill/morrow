// Standing rules in plain words: "When an email is from my bank, move it to To Do."
// The AI only judges whether the condition fits; Morrow carries out the action, and the actions
// are limited to sorting, labeling, archiving, skipping the draft and a notification.
// Nothing here sends mail. Every rule can be paused, and archived mail can be put back.
import { STATUSES } from './settings.js';
import { activeRules } from './prompt.js';

export const MAX_RULES = 12;
export const RULE_ACTIONS = [
  ['todo', 'Move to To Do'],
  ['needs_reply', 'Move to Needs Reply'],
  ['fyi', 'Move to FYI'],
  ['promotion', 'Move to Promotions'],
  ['archive', 'Archive it'],
  ['no_draft', "Don't write a draft"],
  ['notify', 'Notify me'],
  ['urgent', 'Mark it urgent'],
];

// A label action is 'label:<smart label name>'.
export function actionOk(then, settings = {}) {
  if (RULE_ACTIONS.some(([k]) => k === then)) return true;
  if (String(then).startsWith('label:')) return (settings.smartLabels || []).some((l) => l.name === String(then).slice(6));
  return false;
}

// Change a decision by the rules that fit. Returns the new decision and what else to do.
export function applyRules(d, ruleIds = [], settings = {}) {
  const rules = activeRules(settings).filter((r) => ruleIds.includes(r.id));
  if (!rules.length) return { d, archive: false, notify: [], used: [] };
  let out = { ...d };
  let archive = false;
  const notify = [];
  for (const r of rules) {
    const then = r.then;
    if (STATUSES.includes(then)) {
      out = { ...out, status: then };
      // A reply is only drafted for a person's mail; the hand-marked pass writes it otherwise.
      if (then !== 'needs_reply') out = { ...out, needsReply: false, draft: '' };
    } else if (then === 'archive') archive = true;
    else if (then === 'no_draft') out = { ...out, needsReply: false, draft: '', noDraft: true };
    else if (then === 'notify') notify.push(r.when);
    else if (then === 'urgent') out = { ...out, priority: 'urgent' };
    else if (String(then).startsWith('label:')) out = { ...out, smartLabel: String(then).slice(6) };
  }
  return { d: out, archive, notify, used: rules.map((r) => r.id) };
}

export const ruleText = (settings, id) => activeRules(settings).find((r) => r.id === id)?.when || '';
