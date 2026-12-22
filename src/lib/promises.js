// The promises tracker: what you said you'd do in mail you sent ("I'll send it Friday"), and what
// people asked of you by a date. Morrow reads your newest sent mail once, lists the promises with
// their dates, and the morning brief shows what is due. Ticking one off only changes Morrow's list.

export const KEEP_PROMISES = 200;
export const PROMISE_CHECKS = 3;
const DAY = 864e5;

export const promisesOn = (settings = {}) => settings.promises !== false;

// The day a YYYY-MM-DD date starts, in the person's own time zone.
export const dayStart = (ymd) => {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1).getTime();
};

// Open promises, soonest first, both kinds: { kind: 'mine' | 'asked', what, due, ... }.
export function openPromises(state = {}, now = Date.now()) {
  const mine = (state.promises || []).filter((p) => !p.done && (!p.due || dayStart(p.due) >= now - 14 * DAY)).map((p) => ({ kind: 'mine', ...p }));
  const asked = (state.items || []).filter((i) => i.due && !i.done && !i.archived && ['needs_reply', 'todo'].includes(i.status) && dayStart(i.due) >= now - 14 * DAY)
    .map((i) => ({ kind: 'asked', id: i.id, itemId: i.id, threadId: i.threadId, what: i.summary || i.subject, from: i.from, subject: i.subject, due: i.due, at: i.at }));
  const key = (p) => (p.due ? dayStart(p.due) : Infinity);
  return [...mine, ...asked].sort((a, b) => key(a) - key(b) || (b.at || 0) - (a.at || 0));
}

// Due today or earlier.
export function duePromises(state = {}, now = Date.now()) {
  const end = new Date(now);
  end.setHours(23, 59, 59, 999);
  return openPromises(state, now).filter((p) => p.due && dayStart(p.due) <= end.getTime());
}

export function markPromise(state, id, done = true) {
  state.promises = (state.promises || []).map((p) => (p.id === id ? { ...p, done, doneAt: done ? Date.now() : 0 } : p));
  return state;
}

// "Fri", "Today", "Tomorrow", "Overdue since Mon".
export function dueWords(ymd, now = Date.now()) {
  if (!ymd) return '';
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const days = Math.round((dayStart(ymd) - start.getTime()) / DAY);
  const name = new Date(dayStart(ymd)).toLocaleDateString(undefined, days > -7 && days < 7 ? { weekday: 'short' } : { day: 'numeric', month: 'short' });
  if (days < 0) return `Overdue since ${name}`;
  if (days === 0) return 'Due today';
  if (days === 1) return 'Due tomorrow';
  return `Due ${name}`;
}
