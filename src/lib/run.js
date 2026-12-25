// The sorting pass: new mail first, then threads marked Needs Reply by hand, then follow-ups.
// Everything external (Gmail, the AI) is passed in, so all of it can be tested.
import { parseMessage } from './mime.js';
import { listAttachments, attachmentTexts } from './attachments.js';
import { applyRules } from './standing.js';
import { activeRules } from './prompt.js';
import { matchRule, ruleDecision } from './rules.js';
import { buildReplyRaw } from './reply.js';
import { GmailAuthError } from './gmail.js';
import { relabel, statusLabelName, labelId } from './labels.js';
import { usesCap } from './settings.js';
import { manualDrafts, followUps } from './threads.js';
import { automatedDecision } from './automated.js';
import { findPerson, personSkipsAI, personDecision, applyPerson } from './people.js';
import { parseUnsubscribe } from './newsletters.js';
import { learnedStatus, learningOn, screenerOn, senderState, isNewSender, autoArchives, batchesNewsletter, nextDelivery } from './smart.js';

export const MAX_PER_RUN = 15;
export const DAY = 24 * 3600 * 1000;
// Older mail is labeled but never drafted: a reply that late would read oddly.
export const DRAFT_MAX_AGE = 7 * DAY;
const KEEP_IDS = 6000;
export const KEEP_ITEMS = 600;
const KEEP_THREADS = 2000;
const MAX_ATTEMPTS = 2;

// Errors that will fail for every email (bad key, no credit, signed out, rate limit, model not running) stop the pass.
export function stopsPass(e) {
  return e instanceof GmailAuthError || [401, 402, 403, 429, 503, 529].includes(e?.status);
}

export function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function freshState() {
  return {
    processed: [], labelIds: {}, day: '', usedToday: 0, spentToday: 0, items: [], lastRun: 0, lastError: '',
    attempts: {},
    replyHandled: [], // threads Morrow already labeled or drafted as Needs Reply
    drafted: {}, // threadId -> id of the draft Morrow made there
    waiting: {}, // threadId -> { threadId, to, subject, since, followUpDraftId }
    followedUp: {}, // threadId -> when Morrow drafted its one follow-up
    sentChecked: {}, // threadId -> when Morrow last looked at it
    opened: [], // ids of emails the user opened in the side panel, newest first
    senders: {}, // address -> known | allowed | blocked, for the Screener
    learned: {}, // { status: [...], drafts: [...] } from the user's own changes
    promises: [], // what the user promised in mail they sent
    promiseChecked: {}, // id of a sent email -> when Morrow read it for promises
    import: null,
  };
}

export function normalizeState(state = {}) {
  const s = { ...freshState(), ...state };
  for (const k of ['attempts', 'drafted', 'waiting', 'followedUp', 'sentChecked', 'labelIds', 'senders', 'learned', 'promiseChecked']) s[k] = { ...(s[k] || {}) };
  for (const k of ['processed', 'items', 'replyHandled', 'opened', 'promises']) s[k] = [...(s[k] || [])];
  if (s.import) s.import = { ...s.import, counted: [...(s.import.counted || [])] };
  return s;
}

// Keep the newest n entries of a { key: value } map, newest by the given number.
export function trimMap(obj, n, by = (v) => (typeof v === 'number' ? v : v?.at || v?.since || 0)) {
  const entries = Object.entries(obj);
  if (entries.length <= n) return obj;
  return Object.fromEntries(entries.sort((a, b) => by(b[1]) - by(a[1])).slice(0, n));
}

export function newDay(state, now) {
  const today = dayKey(now);
  if (state.day !== today) Object.assign(state, { day: today, usedToday: 0, spentToday: 0 });
}

// How many more AI calls this pass may make. Only Claude, which costs money, has a daily cap.
export function room(settings, state, limit) {
  return usesCap(settings) ? Math.max(0, Math.min(limit, settings.dailyCap - state.usedToday)) : limit;
}

export function countUse(state, d) {
  state.usedToday += 1;
  if (d?.cost) state.spentToday += d.cost;
}

// myEmail may list several addresses (the account and its send-as aliases), separated by commas.
export const myAddresses = (myEmail = '') => String(myEmail).toLowerCase().split(',').map((a) => a.trim()).filter(Boolean);
export const isMine = (email, myEmail) => (email.labelIds || []).includes('SENT') || myAddresses(myEmail).includes(String(email.fromEmail || '').toLowerCase());

export function markReplyHandled(state, threadId) {
  if (!state.replyHandled.includes(threadId)) state.replyHandled.push(threadId);
}

// Always reply to the sender. Reply-To is set by the sender and can point anywhere.
export async function createReply(gmail, email, body, to = email.from) {
  const raw = buildReplyRaw({ to, subject: email.subject, inReplyTo: email.messageId, references: email.references, body });
  return (await gmail.createDraft(raw, email.threadId)).id;
}

const isDraftMessage = (m) => (m.labelIds || []).includes('DRAFT');

// One draft per thread, and none once the user has answered. Before writing a reply, look in Gmail first: the user, or another copy of
// Morrow on the same Gmail (the Chrome extension and the Windows app, say), may have left one.
// Morrow's own unedited draft for an earlier email in the thread is rewritten for the newest one.
// Returns { draftId, draftText }, with an empty draftId when a draft is there that Morrow can't use.
export async function placeReply(gmail, state, email, body) {
  const thread = await Promise.resolve().then(() => gmail.getThread(email.threadId, 'minimal')).catch(() => null);
  const messages = thread?.messages || [];
  // Already answered: the user wrote in the thread after this email, so it needs no draft.
  const after = (m) => Number(m.internalDate || 0) > Number(email.internalDate || 0);
  if (messages.some((m) => !isDraftMessage(m) && after(m) && (m.labelIds || []).includes('SENT'))) return { draftId: '', draftText: '', answered: true };
  if (!messages.some(isDraftMessage)) return { draftId: await createReply(gmail, email, body), draftText: body };
  const ownId = state.drafted[email.threadId];
  const owner = ownId ? state.items.find((i) => i.draftId === ownId) : null;
  const handOver = (draftId, draftText) => {
    // The draft now answers the newest email, so the older item lets go of it.
    if (owner && owner.id !== email.id) owner.draftId = '';
    state.drafted[email.threadId] = draftId;
    return { draftId, draftText };
  };
  if (ownId && !owner?.userEdited) {
    try {
      const raw = buildReplyRaw({ to: email.from, subject: email.subject, inReplyTo: email.messageId, references: email.references, body });
      return handOver((await gmail.updateDraft(ownId, raw, email.threadId))?.id || ownId, body);
    } catch (e) {
      if (e?.status !== 404) throw e;
    }
  }
  const drafts = await Promise.resolve().then(() => gmail.listDrafts()).catch(() => []);
  const found = drafts.find((d) => d.id === ownId && d.message?.threadId === email.threadId) || drafts.find((d) => d.message?.threadId === email.threadId);
  if (!found) return { draftId: '', draftText: '' };
  let text = '';
  try {
    text = parseMessage((await gmail.getDraft(found.id))?.message || {}).body || '';
  } catch { /* Keep the draft even if its text won't load. */ }
  return handOver(found.id, text.slice(0, 4000));
}

export function upsertItem(state, item) {
  state.items = [item, ...state.items.filter((i) => i.id !== item.id)];
  return item;
}

export function makeItem(email, d, now, extra = {}) {
  return {
    id: email.id,
    threadId: email.threadId,
    from: email.fromName,
    fromEmail: email.fromEmail || '',
    subject: email.subject,
    status: d.skipped ? '' : d.status,
    smartLabel: d.skipped ? '' : d.smartLabel || '',
    priority: d.priority,
    summary: d.summary || (email.snippet || '').slice(0, 140),
    draftId: '',
    draftText: '',
    byRule: !!d.byRule,
    skipped: d.skipped || '',
    date: email.internalDate || now,
    at: now,
    ...(d.automated || d.fromPerson === false ? { org: true } : {}),
    ...(email.listUnsubscribe && parseUnsubscribe(email.listUnsubscribe) ? { unsub: parseUnsubscribe(email.listUnsubscribe) } : {}),
    ...extra,
  };
}

// Morrow already left a draft in this thread for this email or a newer one.
function alreadyDrafted(state, email) {
  if (!state.drafted[email.threadId]) return false;
  return state.items.some((i) => i.threadId === email.threadId && i.draftId && (i.date || 0) >= (email.internalDate || 0));
}

// Sort one email: one status label, at most one smart label, and a draft when it needs a reply.
export async function processEmail({ gmail, decide, settings, state, now, live = false }, email) {
  // A rule for this person comes first, then filters, then mail from machines, then the AI.
  // A sender the user blocked in the Screener skips all of it.
  const person = findPerson(email, settings.people);
  const blocked = screenerOn(settings) && senderState(state, email.fromEmail) === 'blocked';
  const rule = person || blocked ? null : matchRule(email, settings.rules);
  let d;
  const auto = rule || person || blocked ? null : automatedDecision(email, settings);
  // Only new mail goes through the Screener: sorting older mail never hides anything.
  const screen = live && !blocked && !person && !rule && !auto && screenerOn(settings) && (await isNewSender(gmail, state, email));
  if (blocked) d = { status: 'promotion', priority: 'low', summary: (email.snippet || '').slice(0, 140), byRule: true, noDraft: true };
  else if (person && personSkipsAI(person)) d = personDecision(person, settings, email);
  else if (rule) d = ruleDecision(rule, settings);
  else if (auto) d = auto;
  else {
    // The text of attached PDFs, Word and Excel files goes with the email, so the summary and the draft know what is in them.
    if (settings.readAttachments !== false && email.files?.length && !email.attachments) {
      email.attachments = await attachmentTexts(gmail, email.id, email.files, { maxChars: settings.provider === 'chrome' ? 1500 : 3000 });
    }
    d = await decide(email, person?.note ? { personNote: person.note } : undefined);
    countUse(state, d);
    if (person) d = applyPerson(d, person, settings);
  }
  // The user moved this sender's mail to the same status twice: that wins over the AI and the
  // guess for machine mail. A rule the user wrote still comes first.
  const learned = (auto || !(person || rule || blocked)) && !d.skipped && learningOn(settings) ? learnedStatus(state, email) : '';
  if (learned && learned !== d.status) d = { ...d, status: learned, needsReply: false, draft: '', learned: true };
  // Standing rules: the AI said which fit while sorting. Mail sorted without the AI gets a short
  // check of its own, only when there are rules.
  let ruleOut = { archive: false, notify: [], used: [] };
  if (!blocked && !d.skipped && activeRules(settings).length) {
    let ids = d.ruleIds;
    if (!ids && (auto || rule || person)) {
      const r = await decide(email, { mode: 'rules' }).catch(() => null);
      if (r) countUse(state, r);
      ids = r?.ruleIds || [];
    }
    ruleOut = applyRules(d, ids || [], settings);
    d = ruleOut.d;
  }
  if (screen) d = { ...d, needsReply: false, draft: '' };
  if (!d.skipped) await relabel(gmail, state, 'message', email.id, [statusLabelName(settings, d.status), d.smartLabel]);

  const item = makeItem(email, d, now, {
    ...(d.learned ? { learned: true } : {}),
    ...(email.files?.length ? { files: email.files.map((f) => f.name).slice(0, 5) } : {}),
    ...(email.attachments?.length ? { filesRead: email.attachments.map((a) => a.name).slice(0, 3) } : {}),
    ...(ruleOut.used.length ? { rules: ruleOut.used } : {}),
    ...(ruleOut.notify.length && live ? { ruleNotify: ruleOut.notify[0].slice(0, 120) } : {}),
    ...(d.due && ['needs_reply', 'todo'].includes(d.status) ? { due: d.due } : {}),
  });
  // A filter's Needs Reply is left for the hand-marked pass, which writes the draft.
  if (d.status === 'needs_reply' && (!d.byRule || d.noDraft || screen)) markReplyHandled(state, email.threadId);
  const recent = !email.internalDate || now - email.internalDate <= DRAFT_MAX_AGE;
  if (recent && d.needsReply && d.draft && !alreadyDrafted(state, email)) {
    const placed = await placeReply(gmail, state, email, d.draft.slice(0, 4000));
    item.draftId = placed.draftId;
    item.draftText = placed.draftId ? placed.draftText : '';
    if (placed.draftId) state.drafted[email.threadId] = placed.draftId;
  }
  if (!d.skipped) await afterSort({ gmail, settings, state, now, live }, email, d, item, { screen, blocked, ruleArchive: ruleOut.archive });
  return upsertItem(state, item);
}

// What happens to new mail once it is sorted: the Screener holds first-time senders, blocked
// senders' mail is archived, newsletters wait for their time, and noise the user picked is archived.
// Each one only takes the mail out of the inbox; it stays in Gmail with its labels.
async function afterSort({ gmail, settings, state, now, live }, email, d, item, { screen, blocked, ruleArchive }) {
  if (blocked) {
    await gmail.modifyThread(email.threadId, [], ['INBOX']);
    Object.assign(item, { archived: true, blocked: true });
    return;
  }
  if (!live) return;
  if (screen) {
    await gmail.modifyThread(email.threadId, [], ['INBOX']);
    Object.assign(item, { archived: true, screening: now });
    return;
  }
  if (batchesNewsletter(settings, d, email, item)) {
    const until = nextDelivery(settings.newsletters.times, now);
    if (until) {
      await gmail.modifyThread(email.threadId, [], ['INBOX']);
      Object.assign(item, { snoozedUntil: until, snoozedAt: now, batched: true });
      return;
    }
  }
  if ((ruleArchive && d.priority !== 'urgent' && !item.draftId) || autoArchives(settings, d, item)) {
    await gmail.modifyThread(email.threadId, [], ['INBOX']);
    Object.assign(item, { archived: true, autoArchived: now });
  }
}

// Run one email with retry bookkeeping. Returns the item, null when skipped, or throws a pass-stopping error.
export async function sortOne(ctx, id, { onError } = {}) {
  const { gmail, state, myEmail } = ctx;
  try {
    const msg = await gmail.getMessage(id);
    const email = parseMessage(msg);
    email.files = listAttachments(msg.payload);
    let item = null;
    if (!isMine(email, myEmail)) item = await processEmail(ctx, email);
    state.processed.push(id);
    delete state.attempts[id];
    return item;
  } catch (e) {
    onError?.(e);
    if (stopsPass(e)) throw e;
    // One bad email shouldn't block the rest. Give it one more try next pass, then move on.
    state.attempts[id] = (state.attempts[id] || 0) + 1;
    if (state.attempts[id] >= MAX_ATTEMPTS) {
      state.processed.push(id);
      delete state.attempts[id];
    }
    return null;
  }
}

// One thing at a time, in the order it was asked for.
function makeLock() {
  let last = Promise.resolve();
  return () => {
    let free;
    const mine = last;
    last = new Promise((r) => { free = r; });
    return mine.then(() => free);
  };
}

// Sorts a list of emails, a few at once when `parallel` says so. A GPU of your own is paid by the
// minute and reads several emails in the time of one, so that is what makes a batch short. Only the AI
// calls overlap: Gmail and Morrow's notes still change one email at a time, in turn. get(id) starts the
// next few and waits for that one; settle() waits for what was started and returns what nobody asked for.
export function sortAhead(ctx, ids, { parallel = 1, onError } = {}) {
  const started = new Map();
  const lock = makeLock();
  const start = (id) => {
    if (started.has(id)) return started.get(id);
    const job = parallel <= 1 ? sortOne(ctx, id, { onError }) : (async () => {
      let free = await lock();
      const decide = async (...args) => {
        free();
        try { return await ctx.decide(...args); } finally { free = await lock(); }
      };
      try { return await sortOne({ ...ctx, decide }, id, { onError }); } finally { free(); }
    })();
    job.catch(() => {});
    started.set(id, job);
    return job;
  };
  const taken = new Set();
  return {
    get(id) {
      const job = start(id);
      const at = ids.indexOf(id);
      for (const next of ids.slice(at + 1, at + parallel)) start(next);
      taken.add(id);
      return job;
    },
    async settle() {
      const rest = await Promise.allSettled([...started].filter(([id]) => !taken.has(id)).map(([, job]) => job));
      await Promise.allSettled(started.values());
      return rest.map((r) => r.value).filter(Boolean);
    },
  };
}

// The emails Morrow keeps on this computer: everything that still needs you, then the newest.
// Sorting older mail adds old emails one by one, so trimming by the order they arrived in
// would push the newest mail out of the list.
const whenOf = (i) => i.date || i.at || 0;
const stillOpen = (i) => !i.archived && !i.done && ['needs_reply', 'todo'].includes(i.status);
export function keepItems(items, max = KEEP_ITEMS) {
  const sorted = [...items].sort((a, b) => whenOf(b) - whenOf(a));
  if (sorted.length <= max) return sorted;
  const keep = new Set(sorted.filter(stillOpen).slice(0, max));
  for (const i of sorted) {
    if (keep.size >= max) break;
    keep.add(i);
  }
  return sorted.filter((i) => keep.has(i));
}

export function tidy(state) {
  state.processed = state.processed.slice(-KEEP_IDS);
  state.items = keepItems(state.items);
  state.replyHandled = state.replyHandled.slice(-KEEP_THREADS);
  state.drafted = trimMap(state.drafted, KEEP_THREADS, () => 0);
  state.followedUp = trimMap(state.followedUp, KEEP_THREADS);
  state.sentChecked = trimMap(state.sentChecked, 500);
  state.promiseChecked = trimMap(state.promiseChecked || {}, 500);
  state.waiting = trimMap(state.waiting, 300);
  if (state.opened) state.opened = state.opened.slice(0, 500);
  return state;
}

// One sorting pass.
// shouldStop is checked before each email, so Pause takes effect within one email.
export async function runCycle({ gmail, decide, settings, state, now = Date.now(), myEmail = '', onProgress = async () => {}, shouldStop = () => false, parallel = 1 }) {
  state = normalizeState(state);
  newDay(state, now);
  const ctx = { gmail, decide, settings, state, now, myEmail, live: true };

  const seen = new Set(state.processed);
  const space = room(settings, state, MAX_PER_RUN);
  const listed = await gmail.listMessageIds('in:inbox newer_than:3d -in:chats -in:sent', 100);
  const fresh = listed.filter((m) => !seen.has(m.id));
  const batch = fresh.slice(0, space);
  const results = [];
  let error = null;

  let paused = false;
  const ahead = sortAhead(ctx, batch.map((m) => m.id), { parallel, onError: (e) => (error = e) });
  for (const [n, ref] of batch.entries()) {
    if (await shouldStop()) { paused = true; break; }
    try {
      const item = await ahead.get(ref.id);
      if (item) results.push(item);
      // The panel's Sort now button shows how far the pass has got.
      state.progress = { done: n + 1, total: batch.length, at: now };
      await onProgress(state);
    } catch (e) {
      error = e;
      break;
    }
  }

  results.push(...(await ahead.settle()));

  // Threads marked Needs Reply by hand, then Waiting and follow-ups.
  const extra = { manual: [], followUps: [] };
  if (!paused && (!error || !stopsPass(error))) {
    try {
      extra.manual = await manualDrafts(ctx);
      extra.followUps = await followUps(ctx);
    } catch (e) {
      error = e;
    }
  }

  tidy(state);
  delete state.progress;
  state.lastRun = now;
  state.lastError = error ? String(error.message || error) : '';
  return {
    state,
    results,
    manual: extra.manual,
    followUps: extra.followUps,
    drafts: results.filter((r) => r.draftId).length + extra.manual.length + extra.followUps.length,
    error,
    waiting: Math.max(0, fresh.length - batch.length),
    capReached: space === 0 || fresh.length > space,
    paused,
  };
}

// Brings back recent emails Morrow sorted but no longer lists. Before 0.25.1, sorting older mail
// could push the newest emails out of the list; their status labels are still on them in Gmail,
// so they come back from the labels alone, without asking the AI again.
export async function restoreFromLabels({ gmail, settings, state, now = Date.now(), days = 21, perStatus = 150 }) {
  const have = new Set(state.items.map((i) => i.id));
  let added = 0;
  for (const status of ['needs_reply', 'todo', 'fyi', 'promotion']) {
    const name = statusLabelName(settings, status);
    if (!name) continue;
    const label = await labelId(gmail, state, name, false, false).catch(() => '');
    if (!label) continue;
    const ids = await gmail.listMessageIds(`newer_than:${days}d`, perStatus, { labelIds: [label] }).catch(() => []);
    for (const { id } of ids) {
      if (have.has(id)) continue;
      const msg = await gmail.getMessage(id, 'metadata').catch(() => null);
      if (!msg) continue;
      const email = parseMessage(msg);
      if (!(email.labelIds || []).includes('INBOX')) continue;
      upsertItem(state, makeItem(email, { status }, now, { restored: true }));
      have.add(id);
      added += 1;
    }
  }
  state.items = keepItems(state.items);
  return added;
}
