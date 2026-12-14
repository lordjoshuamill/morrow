// Free times for drafts, read from Google Calendar's busy blocks. Morrow only reads the calendar.
import { findFreeSlots, formatSlot, wantsMeeting, meetingMinutes } from './slots.js';

export const userZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
};

// times(minutes) -> slot strings for the next five working days. Busy blocks are cached a few
// minutes so a burst of meeting emails costs one Calendar call.
export function makeTimeFinder({ freeBusy, timeZone = userZone(), locale = undefined, now = () => Date.now(), cacheMs = 5 * 60000, days = 5 } = {}) {
  let cache = null;
  async function busy() {
    const t = now();
    if (cache && t - cache.at < cacheMs) return cache.busy;
    // Seven working days always fit in eleven calendar days.
    const b = await freeBusy(t, t + 11 * 864e5, timeZone);
    cache = { at: t, busy: b };
    return b;
  }
  async function slots(minutes = 30) {
    return findFreeSlots({ busy: await busy(), now: now(), timeZone, days, minutes });
  }
  async function times(minutes = 30) {
    return (await slots(minutes)).map((s) => formatSlot(s, timeZone, locale));
  }
  return { slots, times, timeZone };
}

const DRAFT_MODES = ['sort', 'draft', 'redraft'];

// Wrap decide so emails that ask to meet get the user's free times. The AI offers only those.
// A calendar problem never stops sorting: the email is decided without times.
export function withTimes(decide, { enabled = () => false, finder, onError = () => {} } = {}) {
  return async (email, opts = {}) => {
    const mode = opts.mode || 'sort';
    if (!opts.times && DRAFT_MODES.includes(mode) && email && wantsMeeting(email) && (await enabled())) {
      try {
        const times = await finder.times(meetingMinutes(email));
        if (times.length) return decide(email, { ...opts, times });
      } catch (e) {
        onError(e);
      }
    }
    return decide(email, opts);
  };
}

// Questions about the calendar get the next few days' events with the question.
export const asksCalendar = (q = '') => /\b(calendar|schedule|meeting|meetings|busy|free|available|availability|today|tomorrow|this week|next week|agenda|event)\b/i.test(q);

export function eventLine(e, timeZone = userZone(), locale = undefined) {
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(e.start));
  if (e.allDay) return `${day}, all day: ${e.title}`;
  const t = (x) => new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(x));
  return `${day}, ${t(e.start)} to ${t(e.end)}: ${e.title}`;
}
