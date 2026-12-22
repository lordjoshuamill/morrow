// Meeting briefs: before each meeting on your calendar with other people, a short card with your
// latest emails with them and, when Granola is connected, what was said when you last met.
// Built from Morrow's own list, Google Calendar (read only) and Granola (read only). No AI call.
export const BRIEF_AHEAD = 24 * 3600e3;
export const NOTIFY_BEFORE = 30 * 60e3;
const lower = (v) => String(v || '').trim().toLowerCase();
const domainOf = (a) => lower(a).split('@')[1] || '';
// Domains many people share: a match there says nothing about who the person is.
const SHARED = /^(gmail|googlemail|yahoo|outlook|hotmail|live|icloud|me|proton|protonmail|aol)\./;

// The other people at a meeting, without the user and rooms.
export function guests(event = {}, mine = []) {
  const me = new Set(mine.map(lower));
  return (event.attendees || []).filter((a) => a?.email && !a.self && !a.resource && !me.has(lower(a.email)) && !/resource\.calendar\.google\.com$/.test(a.email))
    .map((a) => ({ name: String(a.name || a.displayName || '').slice(0, 80), email: lower(a.email) }));
}

// Your newest emails with these people, from Morrow's list: mail from them, and threads you wrote to them.
export function emailsWith(state = {}, people = [], max = 3) {
  const emails = new Set(people.map((p) => p.email));
  const domains = new Set(people.map((p) => domainOf(p.email)).filter((d) => d && !SHARED.test(d)));
  const hit = (addr) => emails.has(lower(addr)) || domains.has(domainOf(addr));
  const fromThem = (state.items || []).filter((i) => !i.skipped && i.fromEmail && hit(i.fromEmail))
    .map((i) => ({ id: i.id, threadId: i.threadId, from: i.from, subject: i.subject, summary: i.summary, date: i.date || i.at, status: i.done ? 'done' : i.status, draftId: i.draftId || '' }));
  const toThem = Object.values(state.waiting || {}).filter((w) => (String(w.to || '').match(/[^\s<>,;"]+@[^\s<>,;"]+/g) || []).some(hit))
    .map((w) => ({ id: '', threadId: w.threadId, from: 'You', subject: w.subject, summary: 'Waiting for their answer', date: w.since, status: 'waiting' }));
  const seen = new Set();
  return [...fromThem, ...toThem].sort((a, b) => (b.date || 0) - (a.date || 0)).filter((e) => (seen.has(e.threadId) ? false : seen.add(e.threadId))).slice(0, max);
}

// A brief for each meeting with other people that starts in the next day.
export function meetingBriefs(events = [], state = {}, { mine = [], now = Date.now(), notes = {} } = {}) {
  return events
    .filter((e) => !e.allDay && e.start > now - 15 * 60e3 && e.start <= now + BRIEF_AHEAD)
    .map((e) => {
      const people = guests(e, mine);
      return people.length ? { id: e.id || `${e.start}-${e.title}`, title: e.title, start: e.start, end: e.end, link: e.link || '', people, emails: emailsWith(state, people), lastNote: notes[e.id] || null } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);
}

// Meetings to tell the user about now: starting within half an hour, once each.
export function dueToNotify(briefs = [], notified = {}, now = Date.now()) {
  return briefs.filter((b) => b.start - now <= NOTIFY_BEFORE && b.start > now - 5 * 60e3 && !notified[b.id]);
}
