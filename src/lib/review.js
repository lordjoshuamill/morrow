// Review: go through what needs you one email at a time, as a pop-up with keyboard shortcuts.
import { groupItems, statusOf } from './view.js';

// The order to review in: replies first (urgent ones on top), then to-dos.
export function reviewQueue(state = {}, { now = Date.now() } = {}) {
  const g = groupItems(state, { now });
  return [...g.needs_reply, ...g.todo].map((i) => i.id);
}

// Still worth showing: in the inbox and still needing a reply or a to-do.
export function stillOpen(item) {
  return !!item && !item.archived && !item.done && !item.snoozedUntil && ['needs_reply', 'todo'].includes(statusOf(item));
}

// "3 of 12 · 9 left": where you are and how many still need you, counting from here.
export function reviewPosition(queue = [], index = 0, find = () => null, handled = new Set()) {
  const left = queue.slice(index).filter((id) => !handled.has(id) && stillOpen(find(id))).length;
  return { at: Math.min(index + 1, queue.length), of: queue.length, left };
}

// The next email to show from a place in the list, skipping ones that left the inbox meanwhile.
// Emails you handled in this review stay in the list, so going back shows them.
export function nextIndex(queue = [], from = 0, step = 1, find = () => null, handled = new Set()) {
  let i = from;
  while (i >= 0 && i < queue.length) {
    const id = queue[i];
    if (handled.has(id) || stillOpen(find(id))) return i;
    i += step;
  }
  return step > 0 ? queue.length : -1;
}

// The keys, for the help card and the footer.
export const REVIEW_KEYS = [
  ['⏎', 'Keep draft, next'],
  ['D', 'Done'],
  ['E', 'Archive'],
  ['S', 'Snooze'],
  ['M', 'Move'],
  ['J', 'Skip'],
  ['K', 'Back'],
  ['V', 'Show the email'],
  ['R', 'Tell Morrow how'],
  ['O', 'Open in Gmail'],
  ['Z', 'Undo'],
  ['?', 'All shortcuts'],
  ['Esc', 'Leave'],
];
