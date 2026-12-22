// Snooze: the conversation leaves the inbox until a time, then comes back to the top, unread.
import { normalizeState } from './run.js';

const at = (d, h, m = 0) => {
  const x = new Date(d);
  x.setHours(h, m, 0, 0);
  return x;
};
const addDays = (d, n) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};

// The quick choices, in the person's own time zone.
export function snoozeChoices(now = Date.now()) {
  const d = new Date(now);
  const tonight = at(d, 18);
  const sat = addDays(at(d, 8), ((6 - d.getDay() + 7) % 7) || 7);
  const mon = addDays(at(d, 8), ((1 - d.getDay() + 7) % 7) || 7);
  const later = now + 3 * 3600e3;
  const sameDay = new Date(later).toDateString() === d.toDateString();
  return [
    { key: 'later', label: sameDay ? 'Later today' : 'In 3 hours', at: later },
    // This evening only while there is still some day left before 6pm.
    ...(tonight.getTime() - now > 30 * 60e3 ? [{ key: 'tonight', label: 'This evening', at: tonight.getTime() }] : []),
    { key: 'tomorrow', label: 'Tomorrow', at: addDays(at(d, 8), 1).getTime() },
    { key: 'weekend', label: 'This weekend', at: sat.getTime() },
    { key: 'nextweek', label: 'Next week', at: mon.getTime() },
  ];
}

function findItem(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new Error('That email is no longer in Morrow’s list');
  return item;
}

export async function snooze({ gmail, state, id, until, now = Date.now() }) {
  state = normalizeState(state);
  const when = Number(until);
  if (!Number.isFinite(when) || when <= now + 60e3) throw new Error('Pick a time in the future');
  const item = findItem(state, id);
  await gmail.modifyThread(item.threadId, [], ['INBOX']);
  Object.assign(item, { snoozedUntil: when, snoozedAt: now, touched: now });
  return { state, item };
}

export async function unsnooze({ gmail, state, id }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  await gmail.modifyThread(item.threadId, ['INBOX'], []);
  delete item.snoozedUntil;
  delete item.snoozedAt;
  Object.assign(item, { archived: false, touched: Date.now() });
  return { state, item };
}

// Brings back every snoozed email that is due: back in the inbox, unread, at the top of Morrow's list.
export async function wakeDue({ gmail, state, now = Date.now() }) {
  state = normalizeState(state);
  const due = state.items.filter((i) => i.snoozedUntil && i.snoozedUntil <= now);
  const woke = [];
  for (const item of due) {
    await gmail.modifyThread(item.threadId, ['INBOX', 'UNREAD'], []);
    delete item.snoozedUntil;
    delete item.snoozedAt;
    Object.assign(item, { wokeAt: now, archived: false, done: false, touched: now });
    state.opened = (state.opened || []).filter((x) => x !== item.id);
    woke.push(item);
  }
  if (woke.length) state.items = [...woke, ...state.items.filter((i) => !woke.includes(i))];
  return { state, woke };
}

export const nextWake = (state = {}) => Math.min(Infinity, ...(state.items || []).filter((i) => i.snoozedUntil).map((i) => i.snoozedUntil));
