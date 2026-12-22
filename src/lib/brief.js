// The morning brief: what needs the person today, in one card.
import { groupItems } from './view.js';
import { duePromises } from './promises.js';

const DAY = 864e5;

export function greeting(now = Date.now()) {
  const h = new Date(now).getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export function briefData(state = {}, { now = Date.now() } = {}) {
  const g = groupItems(state, { now });
  const live = (state.items || []).filter((i) => !i.skipped && !i.done && !i.archived && !i.snoozedUntil && (i.date || i.at) >= now - 14 * DAY);
  const urgent = live.filter((i) => i.priority === 'urgent' && (i.status === 'needs_reply' || i.status === 'todo'));
  const drafts = live.filter((i) => i.draftId);
  const top = [...urgent, ...g.needs_reply.filter((i) => !urgent.includes(i)), ...g.todo.filter((i) => !urgent.includes(i))].slice(0, 3);
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  const waking = (state.items || []).filter((i) => i.snoozedUntil && i.snoozedUntil <= end.getTime());
  return {
    needsYou: g.needs_reply.length + g.todo.length,
    drafts: drafts.length,
    urgent: urgent.length,
    waiting: g.waiting.length,
    wakingToday: waking.length,
    autoArchived: (state.items || []).filter((i) => i.autoArchived && i.archived && !i.done && i.autoArchived >= now - DAY).length,
    screening: (state.items || []).filter((i) => i.screening && !i.done).length,
    promisesDue: duePromises(state, now).length,
    top: top.map((i) => i.id),
  };
}

// Whether to open the brief by itself: once a day, from 5 in the morning.
export function briefDue(lastShownDay, now = Date.now()) {
  const d = new Date(now);
  const day = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  return { due: d.getHours() >= 5 && lastShownDay !== day, day };
}
