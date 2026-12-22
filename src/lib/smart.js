// Smart inbox features that change what happens to new mail after it is sorted:
//   learning   - each status the user changes and each draft they rewrite is kept as an example
//   auto-archive - noise the user picked leaves the inbox, listed in the morning brief with undo
//   screener   - mail from someone who never wrote before waits in the Screener until allowed
//   newsletters on a schedule - bulk mail is held and comes back together at the times picked
// All of these are off until the user turns them on, except learning. Nothing here sends mail.

const DAY = 864e5;
export const KEEP_STATUS_FIXES = 40;
export const KEEP_DRAFT_FIXES = 6;
export const PROMPT_STATUS_FIXES = 12;
export const PROMPT_DRAFT_FIXES = 2;

const lower = (v) => String(v || '').trim().toLowerCase();
const short = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const domainOf = (addr) => lower(addr).split('@')[1] || '';

// ---------- Learning from corrections ----------

export const learningOn = (settings = {}) => settings.learnFromFixes !== false;

// The user moved an email from one status to another. The newest fix for a sender replaces
// older ones for the same sender, so a change of mind wins.
export function recordStatusFix(state, item, was, now = Date.now()) {
  if (!item || !was || was === item.status || ['done', 'waiting', ''].includes(was)) return;
  const fromEmail = lower(item.fromEmail);
  const fix = { fromEmail, from: short(item.from, 80), subject: short(item.subject, 120), summary: short(item.summary, 160), was, now: item.status, at: now };
  const kept = (state.learned?.status || []).filter((f) => !(fromEmail && f.fromEmail === fromEmail && f.subject === fix.subject));
  state.learned = { ...(state.learned || {}), status: [fix, ...kept].slice(0, KEEP_STATUS_FIXES) };
}

// How different two drafts are, roughly: 0 is the same, 1 shares no words.
export function draftDistance(a = '', b = '') {
  const words = (t) => new Set(lower(t).split(/[^\p{L}\p{N}']+/u).filter(Boolean));
  const x = words(a);
  const y = words(b);
  if (!x.size && !y.size) return 0;
  let same = 0;
  for (const w of x) if (y.has(w)) same += 1;
  return 1 - same / Math.max(x.size, y.size);
}

// The user rewrote Morrow's draft before saving it. Small touch-ups aren't worth learning from.
export function recordDraftFix(state, item, aiText, userText, now = Date.now()) {
  if (!aiText || !userText || draftDistance(aiText, userText) < 0.25) return false;
  const fix = { fromEmail: lower(item?.fromEmail), subject: short(item?.subject, 120), ai: String(aiText).trim().slice(0, 700), mine: String(userText).trim().slice(0, 700), at: now };
  const kept = (state.learned?.drafts || []).filter((f) => !(f.fromEmail === fix.fromEmail && f.subject === fix.subject));
  state.learned = { ...(state.learned || {}), drafts: [fix, ...kept].slice(0, KEEP_DRAFT_FIXES) };
  return true;
}

// What goes to the AI with each call: the newest fixes, and the ones about this sender first.
export function learnedFor(state = {}, email = null) {
  const from = lower(email?.fromEmail);
  const dom = domainOf(from);
  const rank = (f) => (from && f.fromEmail === from ? 2 : dom && domainOf(f.fromEmail) === dom ? 1 : 0);
  const status = [...(state.learned?.status || [])].sort((a, b) => rank(b) - rank(a) || b.at - a.at).slice(0, PROMPT_STATUS_FIXES);
  const drafts = [...(state.learned?.drafts || [])].sort((a, b) => rank(b) - rank(a) || b.at - a.at).slice(0, PROMPT_DRAFT_FIXES);
  return { status, drafts };
}

// The user moved this sender's mail to the same status at least twice in a row: use it without
// waiting for the AI to agree. Needs Reply is left to the AI, which also writes the draft.
export function learnedStatus(state = {}, email = {}) {
  const from = lower(email.fromEmail);
  if (!from) return '';
  const mine = (state.learned?.status || []).filter((f) => f.fromEmail === from).slice(0, 2);
  if (mine.length < 2 || mine[0].now !== mine[1].now) return '';
  return mine[0].now === 'needs_reply' ? '' : mine[0].now;
}

export function learnedCount(state = {}) {
  return (state.learned?.status || []).length + (state.learned?.drafts || []).length;
}

// ---------- Auto-archive ----------

export const ARCHIVE_STATUSES = ['promotion', 'fyi'];

export function autoArchives(settings = {}, d = {}, item = {}) {
  const a = settings.autoArchive || {};
  if (!a.on || !Array.isArray(a.statuses) || !a.statuses.includes(d.status)) return false;
  // Never urgent mail, mail with a draft, or mail from a person when the user only picked FYI.
  if (d.priority === 'urgent' || item.draftId) return false;
  if (d.status === 'fyi' && item.org !== true && d.fromPerson !== false) return false;
  return true;
}

// Mail Morrow archived by itself in the last day, for the morning brief.
export function autoArchivedSince(items = [], since) {
  return items.filter((i) => i.autoArchived && i.archived && !i.done && i.autoArchived >= since);
}

// ---------- Screener ----------

export const screenerOn = (settings = {}) => !!settings.screener;

export function senderState(state = {}, addr) {
  return state.senders?.[lower(addr)] || '';
}

export function setSender(state, addr, value) {
  const key = lower(addr);
  if (!key) return;
  const senders = { ...(state.senders || {}) };
  if (value) senders[key] = value;
  else delete senders[key];
  // Keep the newest few thousand: allowed and blocked always stay.
  const entries = Object.entries(senders);
  if (entries.length > 4000) {
    const drop = entries.filter(([, v]) => v === 'known').slice(0, entries.length - 4000).map(([k]) => k);
    for (const k of drop) delete senders[k];
  }
  state.senders = senders;
}

// Everyone Morrow has already seen counts as known when the screener is first turned on.
export function seedSenders(state) {
  for (const i of state.items || []) if (i.fromEmail && !senderState(state, i.fromEmail)) setSender(state, i.fromEmail, 'known');
  for (const w of Object.values(state.waiting || {})) {
    for (const addr of String(w.to || '').match(/[^\s<>,;"]+@[^\s<>,;"]+/g) || []) if (!senderState(state, addr)) setSender(state, addr, 'known');
  }
}

// Is this the first email from this address? Asks Gmail once, then remembers the answer.
export async function isNewSender(gmail, state, email) {
  const addr = lower(email.fromEmail);
  if (!addr || senderState(state, addr)) return false;
  let found = [];
  try {
    found = await gmail.listMessageIds(`(from:${addr} OR to:${addr}) -in:spam -in:trash`, 5);
  } catch {
    return false;
  }
  if ((found || []).some((m) => m.id !== email.id)) {
    setSender(state, addr, 'known');
    return false;
  }
  return true;
}

// ---------- Newsletters on a schedule ----------

export const parseTime = (t) => {
  const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? [h, min] : null;
};

// The next time newsletters come in, from the times the user picked.
export function nextDelivery(times = [], now = Date.now()) {
  let best = Infinity;
  for (const t of times) {
    const hm = parseTime(t);
    if (!hm) continue;
    const d = new Date(now);
    d.setHours(hm[0], hm[1], 0, 0);
    if (d.getTime() <= now + 60e3) d.setDate(d.getDate() + 1);
    best = Math.min(best, d.getTime());
  }
  return Number.isFinite(best) ? best : 0;
}

export function batchesNewsletter(settings = {}, d = {}, email = {}, item = {}) {
  const b = settings.newsletters || {};
  if (!b.batch || !(b.times || []).some(parseTime)) return false;
  if (!(email.listUnsubscribe || item.unsub) || d.priority === 'urgent' || item.draftId) return false;
  return ['promotion', 'fyi'].includes(d.status);
}

export const DAY_MS = DAY;

// The user's answer in the Screener. Allow puts the sender's waiting mail back in the inbox, and
// Morrow writes a reply draft for it on the next check if it needs one. Block keeps it out, and
// later mail from the sender is archived as it arrives. Either can be changed later in Settings.
export async function screenSender({ gmail, state, id, allow }) {
  const item = (state.items || []).find((i) => i.id === id);
  if (!item) throw new Error('That email is no longer in Morrow’s list');
  const addr = lower(item.fromEmail);
  setSender(state, addr, allow ? 'allowed' : 'blocked');
  const held = (state.items || []).filter((i) => i.screening && lower(i.fromEmail) === addr);
  for (const i of held.length ? held : [item]) {
    if (allow) {
      await gmail.modifyThread(i.threadId, ['INBOX'], []);
      Object.assign(i, { screening: 0, archived: false, allowedAt: Date.now() });
      // Let the next check write the reply this email was waiting for.
      if (i.status === 'needs_reply' && !i.draftId) state.replyHandled = (state.replyHandled || []).filter((t) => t !== i.threadId);
    } else Object.assign(i, { screening: 0, archived: true, blocked: true });
  }
  return { state, item, count: held.length || 1 };
}

// Mail held in the Screener, newest first.
export const screening = (items = []) => items.filter((i) => i.screening && !i.done).sort((a, b) => (b.date || b.at || 0) - (a.date || a.at || 0));

export function blockedSenders(state = {}) {
  return Object.entries(state.senders || {}).filter(([, v]) => v === 'blocked').map(([k]) => k).sort();
}
