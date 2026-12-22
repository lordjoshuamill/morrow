// Thread-level work: drafts for threads marked Needs Reply by hand, Waiting, and follow-ups.
import { parseMessage, header, splitAddresses } from './mime.js';
import { relabel, labelId, statusLabelName } from './labels.js';
import { buildReplyRaw } from './reply.js';
import { DAY, room, countUse, isMine, markReplyHandled, createReply, upsertItem, makeItem } from './run.js';
import { promisesOn, PROMISE_CHECKS, KEEP_PROMISES } from './promises.js';

export const MANUAL_PER_PASS = 3;
export const THREAD_CHECKS = 10;
export const FOLLOWUPS_PER_PASS = 3;

const isDraft = (m) => (m.labelIds || []).includes('DRAFT');
const byDate = (a, b) => Number(a.internalDate || 0) - Number(b.internalDate || 0);
const threadMessages = (thread) => [...(thread?.messages || [])].sort(byDate);

// Someone marked a thread Needs Reply in Gmail and Morrow hasn't drafted for it: write a draft now.
export async function manualDrafts({ gmail, decide, settings, state, now, myEmail }, limit = MANUAL_PER_PASS) {
  const made = [];
  const needsReply = await labelId(gmail, state, statusLabelName(settings, 'needs_reply'));
  const { messages } = await gmail.listMessages('newer_than:14d', { max: 50, labelIds: [needsReply] });
  const handled = new Set(state.replyHandled);
  const threads = [...new Set(messages.map((m) => m.threadId))].filter((t) => t && !handled.has(t) && !state.drafted[t]);
  for (const threadId of threads) {
    if (made.length >= limit || room(settings, state, 1) === 0) break;
    const all = threadMessages(await gmail.getThread(threadId, 'full'));
    const sent = all.filter((m) => !isDraft(m));
    const last = sent.length ? parseMessage(sent[sent.length - 1]) : null;
    // Leave threads that already hold a draft, or where the user wrote last.
    if (!last || all.some(isDraft) || isMine(last, myEmail)) {
      markReplyHandled(state, threadId);
      continue;
    }
    const d = await decide(last, { mode: 'draft' });
    countUse(state, d);
    markReplyHandled(state, threadId);
    if (d.skipped || !d.draft) continue;
    const item = makeItem(last, { ...d, status: 'needs_reply' }, now, { manual: true });
    item.draftId = await createReply(gmail, last, d.draft);
    item.draftText = d.draft.slice(0, 4000);
    state.drafted[threadId] = item.draftId;
    made.push(upsertItem(state, item));
  }
  return made;
}

// Threads where the user wrote last get Waiting. A reply removes it. After followUpDays with no
// answer, Morrow drafts one short follow-up to the same To addresses, once per thread.
export async function followUps({ gmail, decide, settings, state, now, myEmail }, { checks = THREAD_CHECKS, drafts = FOLLOWUPS_PER_PASS } = {}) {
  const made = [];
  let promiseRuns = 0;
  const waitingName = statusLabelName(settings, 'waiting');
  const waitingId = await labelId(gmail, state, waitingName);
  const { messages } = await gmail.listMessages('in:sent newer_than:14d', { max: 50 });
  const candidates = [...new Set([...Object.keys(state.waiting), ...messages.map((m) => m.threadId)])].filter(Boolean);
  // Look at the threads checked longest ago first, so every thread gets its turn.
  candidates.sort((a, b) => (state.sentChecked[a] || 0) - (state.sentChecked[b] || 0));

  for (const threadId of candidates.slice(0, checks)) {
    state.sentChecked[threadId] = now;
    const all = threadMessages(await gmail.getThread(threadId, 'metadata'));
    const sent = all.filter((m) => !isDraft(m));
    if (!sent.length) {
      delete state.waiting[threadId];
      continue;
    }
    const lastRaw = sent[sent.length - 1];
    const last = parseMessage(lastRaw);

    if (!isMine(last, myEmail)) {
      // Someone answered.
      if (state.waiting[threadId] || all.some((m) => (m.labelIds || []).includes(waitingId))) {
        await relabel(gmail, state, 'thread', threadId, [], [waitingName]);
        delete state.waiting[threadId];
      }
      continue;
    }

    const to = header(lastRaw.payload, 'To');
    const others = splitAddresses(to).filter((a) => a !== String(myEmail).toLowerCase());
    if (!others.length) continue; // a note to self
    const since = Number(lastRaw.internalDate || now);
    if (!state.waiting[threadId] || state.waiting[threadId].since !== since) {
      // The user has answered, so the thread no longer needs a reply from them.
      await relabel(gmail, state, 'thread', threadId, [waitingName], [statusLabelName(settings, 'needs_reply')]);
    }
    const entry = (state.waiting[threadId] = { followUpDraftId: '', ...state.waiting[threadId], threadId, to, subject: last.subject, since });

    // Promises the user made in this email, read once, for mail sent in the last three days.
    if (promisesOn(settings) && now - since < 3 * DAY && !state.promiseChecked?.[last.id] && promiseRuns < PROMISE_CHECKS) {
      promiseRuns += 1;
      try {
        await notePromises({ gmail, decide, settings, state, now }, { id: last.id, threadId, to, subject: last.subject });
      } catch (e) {
        if ([401, 403, 429].includes(e?.status)) throw e;
      }
    }

    const days = (now - since) / DAY;
    if (!settings.followUps || days < settings.followUpDays || state.followedUp[threadId]) continue;
    if (all.some(isDraft) || made.length >= drafts || room(settings, state, 1) === 0) continue;

    const mine = parseMessage(await gmail.getMessage(last.id, 'full'));
    const d = await decide(mine, { mode: 'followup', days: Math.floor(days) });
    countUse(state, d);
    // Once per thread, even when the AI thinks no follow-up is needed (a plain thank-you, say).
    state.followedUp[threadId] = { at: now, draftId: '' };
    if (d.skipped || !d.draft) continue;
    // Only the people the user wrote to. Never Cc, Reply-To or anyone else.
    const raw = buildReplyRaw({ to, subject: mine.subject, inReplyTo: mine.messageId, references: mine.references, body: d.draft });
    const draftId = (await gmail.createDraft(raw, threadId)).id;
    state.followedUp[threadId].draftId = draftId;
    entry.followUpDraftId = draftId;
    made.push({ threadId, draftId, to });
  }
  return made;
}

// Read one sent email for promises, once.
export async function notePromises({ gmail, decide, settings, state, now }, { id, threadId, to, subject }) {
  state.promiseChecked = { ...(state.promiseChecked || {}), [id]: now };
  if (room(settings, state, 1) === 0) return [];
  const mine = parseMessage(await gmail.getMessage(id, 'full'));
  const d = await decide(mine, { mode: 'promises' });
  countUse(state, d);
  const found = (d?.promises || []).map((p, n) => ({ id: `${id}-${n}`, msgId: id, threadId, to: String(to || '').slice(0, 200), subject: String(subject || '').slice(0, 160), what: p.what, due: p.due || '', at: now, done: false }));
  if (found.length) state.promises = [...found, ...(state.promises || []).filter((p) => p.msgId !== id)].slice(0, KEEP_PROMISES);
  return found;
}

