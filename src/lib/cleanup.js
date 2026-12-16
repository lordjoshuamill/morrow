// Undo Morrow's work: remove the drafts it wrote that the user hasn't touched, and take its labels
// off so the mail can be sorted again. Drafts the user edited, in Gmail or in the panel, are always kept.
import { parseMessage } from './mime.js';
import { normalizeState } from './run.js';
import { relabel, statusLabelName } from './labels.js';

const same = (a, b) => String(a || '').replace(/\s+/g, ' ').trim() === String(b || '').replace(/\s+/g, ' ').trim();

export async function removeDrafts({ gmail, state }) {
  state = normalizeState(state);
  let deleted = 0;
  let kept = 0;
  for (const item of state.items) {
    if (!item.draftId || state.drafted[item.threadId] !== item.draftId) continue;
    // Saved from the panel's editor: the user's own version.
    if (item.userEdited) {
      kept += 1;
      continue;
    }
    let draft = null;
    try {
      draft = await gmail.getDraft(item.draftId);
    } catch (e) {
      if (e?.status !== 404) throw e;
    }
    if (draft) {
      const body = parseMessage(draft.message || {}).body;
      if (item.draftText && !same(body, item.draftText)) {
        kept += 1;
        continue;
      }
      await gmail.deleteDraft(item.draftId);
      deleted += 1;
    }
    delete state.drafted[item.threadId];
    item.draftId = '';
    item.draftText = '';
  }
  return { state, deleted, kept };
}

// Take off the status and smart labels Morrow added and forget those emails, so the next import sorts them again.
export async function clearLabels({ gmail, state, settings }) {
  state = normalizeState(state);
  let cleared = 0;
  const forget = new Set();
  for (const item of state.items) {
    const names = [statusLabelName(settings, item.status), item.smartLabel].filter(Boolean);
    if (names.length) {
      try {
        await relabel(gmail, state, 'message', item.id, [], names);
        cleared += 1;
      } catch (e) {
        if (e?.status !== 404) throw e;
      }
    }
    forget.add(item.id);
  }
  state.processed = state.processed.filter((id) => !forget.has(id));
  state.items = state.items.filter((i) => i.draftId);
  state.replyHandled = [];
  state.attempts = {};
  return { state, cleared };
}

// ---------- Clean up drafts ----------
// Finds Morrow's own drafts that nobody needs any more: on threads you already answered, on mail you
// marked done or archived, and on mail that has had no reply for `days`. Only drafts Morrow wrote and
// you haven't changed are offered; nothing is deleted until you pick them. Gmail is asked as little as
// possible: one list of drafts, then a thread only where it decides the answer.
export const STALE_DAYS = 14;
const DAY_MS = 24 * 3600 * 1000;

async function unedited(gmail, item) {
  if (item.userEdited) return false;
  let draft = null;
  try { draft = await gmail.getDraft(item.draftId); } catch (e) { if (e?.status === 404) return null; throw e; }
  if (!draft) return null;
  const body = parseMessage(draft.message || {}).body;
  return !item.draftText || same(body, item.draftText);
}

export async function findStaleDrafts({ gmail, state, now = Date.now(), days = STALE_DAYS }) {
  state = normalizeState(state);
  const live = new Set((await gmail.listDrafts(500)).map((d) => d.id));
  const found = [];
  let kept = 0;
  for (const item of state.items) {
    if (!item.draftId || !live.has(item.draftId)) continue;
    let reason = item.done ? 'done' : item.archived ? 'archived' : '';
    if (!reason) {
      const thread = await Promise.resolve().then(() => gmail.getThread(item.threadId, 'minimal')).catch((e) => (e?.status === 404 ? { messages: [] } : null));
      const msgs = thread?.messages || [];
      const mailDate = Number(item.date || 0);
      if (thread && msgs.some((m) => !(m.labelIds || []).includes('DRAFT') && (m.labelIds || []).includes('SENT') && Number(m.internalDate || 0) > mailDate)) reason = 'answered';
      else if (thread && !msgs.some((m) => !(m.labelIds || []).includes('DRAFT'))) reason = 'gone';
      else if (mailDate && now - mailDate > days * DAY_MS) reason = 'quiet';
    }
    if (!reason) continue;
    const mine = await unedited(gmail, item);
    if (mine === null) continue;
    if (!mine) { kept += 1; continue; }
    found.push({ id: item.id, threadId: item.threadId, draftId: item.draftId, from: item.from || item.fromEmail || '', subject: item.subject || '', date: item.date || 0, reason });
  }
  return { drafts: found, kept };
}

// Deletes the picked drafts, checking each again first: a draft you edited in the meantime stays.
export async function deleteStaleDrafts({ gmail, state, ids }) {
  state = normalizeState(state);
  const pick = new Set(ids || []);
  let deleted = 0;
  let kept = 0;
  for (const item of state.items) {
    if (!pick.has(item.id) || !item.draftId) continue;
    const mine = await unedited(gmail, item);
    if (mine === false) { kept += 1; continue; }
    if (mine) {
      try { await gmail.deleteDraft(item.draftId); } catch (e) { if (e?.status !== 404) throw e; }
      deleted += 1;
    }
    if (state.drafted[item.threadId] === item.draftId) delete state.drafted[item.threadId];
    item.draftId = '';
    item.draftText = '';
  }
  return { state, deleted, kept };
}
