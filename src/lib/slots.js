// Free times to offer in a reply: open stretches in working hours over the next few working days,
// in the user's own time zone. Pure functions, so they test without a calendar.
const MIN = 60000;

// Minutes the zone is ahead of UTC at that moment.
export function zoneOffset(ts, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(new Date(ts))
      .filter((p) => p.type !== 'literal')
      .map((p) => [p.type, Number(p.value)]),
  );
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second);
  return Math.round((asUtc - Math.floor(ts / 1000) * 1000) / MIN);
}

// The UTC moment of a wall-clock time in a zone. Checked twice so it holds across a DST change.
export function zonedTime(y, m, d, h, mi, timeZone) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - zoneOffset(guess, timeZone) * MIN;
  t = guess - zoneOffset(t, timeZone) * MIN;
  return t;
}

// The calendar day and weekday (0 Sunday) of a moment in a zone.
export function localDay(ts, timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', weekday: 'short' })
      .formatToParts(new Date(ts))
      .filter((x) => x.type !== 'literal')
      .map((x) => [x.type, x.value]),
  );
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), weekday };
}

// Sorted, overlapping or touching busy blocks joined into one.
export function mergeBusy(busy = []) {
  const list = busy
    .map((b) => ({ start: +b.start, end: +b.end }))
    .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start)
    .sort((a, b) => a.start - b.start);
  const out = [];
  for (const b of list) {
    const last = out[out.length - 1];
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end);
    else out.push({ ...b });
  }
  return out;
}

// The working days to look at: today (if any working hours are left) and the following ones.
export function workingDays({ now, timeZone, days = 5, endHour = 17, weekend = [0, 6] }) {
  const out = [];
  let { y, m, d } = localDay(now, timeZone);
  for (let i = 0; out.length < days && i < days * 3 + 3; i++) {
    const noon = zonedTime(y, m, d, 12, 0, timeZone);
    const day = localDay(noon, timeZone);
    if (!weekend.includes(day.weekday) && zonedTime(day.y, day.m, day.d, endHour, 0, timeZone) > now) out.push(day);
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    y = next.getUTCFullYear(); m = next.getUTCMonth() + 1; d = next.getUTCDate();
  }
  return out;
}

const overlaps = (s, e, busy) => busy.some((b) => s < b.end && e > b.start);

// Up to `count` open slots of `minutes`, preferring one a day so the person has real choice.
// Slots start on the half hour, at least `leadMinutes` from now, inside startHour to endHour.
export function findFreeSlots({ busy = [], now = Date.now(), timeZone = 'UTC', days = 5, startHour = 9, endHour = 17, minutes = 30, count = 3, leadMinutes = 120, step = 30 } = {}) {
  const merged = mergeBusy(busy);
  const earliest = now + leadMinutes * MIN;
  const perDay = [];
  for (const day of workingDays({ now, timeZone, days, endHour })) {
    const open = zonedTime(day.y, day.m, day.d, startHour, 0, timeZone);
    const close = zonedTime(day.y, day.m, day.d, endHour, 0, timeZone);
    const found = [];
    for (let s = open; s + minutes * MIN <= close; s += step * MIN) {
      const e = s + minutes * MIN;
      if (s < earliest || overlaps(s, e, merged)) continue;
      // Leave a gap between two picks on the same day.
      if (found.length && s < found[found.length - 1].end + 90 * MIN) continue;
      found.push({ start: s, end: e });
    }
    if (found.length) perDay.push(found);
  }
  const picks = [];
  for (let round = 0; picks.length < count && perDay.some((f) => f.length > round); round++) {
    for (const f of perDay) if (f[round] && picks.length < count) picks.push(f[round]);
  }
  return picks.sort((a, b) => a.start - b.start);
}

// "Tuesday 16 December, 10:00 to 10:30 (CAT)" in the user's language and zone. Never an em dash.
export function formatSlot(slot, timeZone = 'UTC', locale = 'en-GB') {
  const day = new Intl.DateTimeFormat(locale, { timeZone, weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(slot.start));
  const t = (ts) => new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
  const zone = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short' }).formatToParts(new Date(slot.start)).find((p) => p.type === 'timeZoneName')?.value || timeZone;
  return `${day}, ${t(slot.start)} to ${t(slot.end)} (${zone})`;
}

// Does this email look like it asks to meet or find a time? A cheap check before reading the calendar.
const MEET = /\b(meet(ing|up)?|call|catch[- ]?up|zoom|google meet|teams call|hop on|jump on|available|availability|free (on|this|next|for|to|at)|schedule|book (a|some) time|time (to|for) (talk|chat|speak)|slot|when (are|is|would) you|coffee|sync|demo|interview|appointment)\b/i;
export function wantsMeeting(email = {}) {
  if (email.listUnsubscribe) return false;
  const text = `${email.subject || ''}\n${String(email.body || email.snippet || '').slice(0, 3000)}`;
  return MEET.test(text);
}

// An hour when the email says so, half an hour otherwise.
export const meetingMinutes = (email = {}) => (/\b(1|one|an) ?h(ou)?r\b|\b60 ?min/i.test(`${email.subject || ''} ${String(email.body || '').slice(0, 3000)}`) ? 60 : 30);
