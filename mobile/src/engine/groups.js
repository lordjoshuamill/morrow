// The inbox's sections, in the order they show.
import { statusOf } from '../../../src/lib/view.js';

export const GROUPS = [
  { key: 'needs_reply', name: 'Needs Reply', color: '#ff3b30' },
  { key: 'todo', name: 'To Do', color: '#0a84ff' },
  { key: 'waiting', name: 'Waiting', color: '#ff9500' },
  { key: 'fyi', name: 'FYI', color: '#30b0c7' },
  { key: 'promotion', name: 'Promotion', color: '#af52de' },
  { key: 'unsorted', name: 'Not sorted yet', color: '#8e8e93' },
];

export function groupFor(items) {
  const by = Object.fromEntries(GROUPS.map((g) => [g.key, []]));
  for (const i of items) {
    const key = i.unsorted ? 'unsorted' : i.status === '' && i.waiting ? 'waiting' : statusOf(i);
    (by[key] || by.fyi).push(i);
  }
  return GROUPS.map((g) => ({ ...g, items: by[g.key] })).filter((g) => g.items.length);
}
