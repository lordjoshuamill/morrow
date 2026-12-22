// Drafts the user asks for from the side panel, and learning their style from sent mail.
import { parseMessage, trimQuoted } from './mime.js';
import { countUse, createReply, placeReply, normalizeState } from './run.js';
import { buildReplyRaw, parseRecipients, formatRecipients } from './reply.js';
import { learningOn, recordDraftFix } from './smart.js';

export const MAX_DRAFT = 4000;

function findItem(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new Error('That email is no longer in Morrow’s list');
  return item;
}

// Write the reply again. The old draft is deleted only when Morrow made it.
// previous is the text in the panel's editor, which may have changes the user hasn't saved yet.
export async function redraft({ gmail, decide, state, id, instruction = '', previous, now = Date.now() }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  const email = parseMessage(await gmail.getMessage(id));
  const previousDraft = typeof previous === 'string' && previous.trim() ? previous.slice(0, MAX_DRAFT) : item.draftText;
  const d = await decide(email, { mode: 'redraft', instruction, previousDraft });
  countUse(state, d);
  if (d.skipped || !d.draft) throw new Error('The AI did not write a new draft. Try again.');
  const mine = item.draftId && state.drafted[item.threadId] === item.draftId;
  if (mine) {
    try {
      await gmail.deleteDraft(item.draftId);
    } catch (e) {
      // Already sent or deleted in Gmail.
      if (e?.status !== 404) throw e;
    }
  }
  const draftId = await createReply(gmail, email, d.draft);
  // The AI wrote this one, so it is Morrow's draft again, not the user's.
  Object.assign(item, { draftId, draftText: d.draft.slice(0, MAX_DRAFT), draftCc: '', redraftedAt: now, userEdited: false });
  state.drafted[item.threadId] = draftId;
  return { state, item };
}

// "Save to Gmail" in the panel's draft editor. Morrow's own draft is updated in place; a draft
// Morrow didn't make is never touched, so a new one is made instead. The reply goes to the sender.
// The saved text is the user's own version: Start over keeps it.
export async function saveDraft({ gmail, state, settings, id, text, cc = '', now = Date.now() }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  const body = String(text ?? '').replace(/\r\n/g, '\n').slice(0, MAX_DRAFT);
  if (!body.trim()) throw new Error('The draft is empty');
  const email = parseMessage(await gmail.getMessage(id));
  const ccLine = formatRecipients(parseRecipients(cc));
  const raw = buildReplyRaw({ to: email.from, cc: ccLine, subject: email.subject, inReplyTo: email.messageId, references: email.references, body });
  let draftId = '';
  const mine = item.draftId && state.drafted[item.threadId] === item.draftId;
  if (mine) {
    try {
      draftId = (await gmail.updateDraft(item.draftId, raw, email.threadId))?.id || item.draftId;
    } catch (e) {
      // Sent or deleted in Gmail since: save a new draft instead.
      if (e?.status !== 404) throw e;
    }
  }
  if (!draftId) draftId = (await gmail.createDraft(raw, email.threadId)).id;
  noteSaved({ state, settings, item, draftId, body, cc: ccLine, now });
  return { state, item };
}

// The user's own words are now the thread's draft: remember that. Changes state in place.
export function noteSaved({ state, settings, item, draftId, body, cc = '', now = Date.now() }) {
  const mine = item.draftId && state.drafted[item.threadId] === item.draftId;
  // The first time the user rewrites Morrow's own draft, keep both versions as a lesson.
  if (mine && !item.userEdited && learningOn(settings)) recordDraftFix(state, item, item.draftText, body, now);
  Object.assign(item, { draftId, draftText: body, draftCc: cc, userEdited: true, savedAt: now });
  state.drafted[item.threadId] = draftId;
  if (!state.replyHandled.includes(item.threadId)) state.replyHandled.push(item.threadId);
}

// "Draft reply" on a To Do or FYI item.
export async function draftReply({ gmail, decide, state, id, now = Date.now() }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  if (item.draftId) return { state, item };
  const email = parseMessage(await gmail.getMessage(id));
  const d = await decide(email, { mode: 'draft' });
  countUse(state, d);
  if (d.skipped || !d.draft) throw new Error('The AI did not write a draft. Try again.');
  // One draft per thread: a draft already in it is shown, not joined by a second.
  const { draftId, draftText } = await placeReply(gmail, state, email, d.draft.slice(0, MAX_DRAFT));
  if (!draftId) throw new Error('This conversation already has a draft in Gmail');
  Object.assign(item, { draftId, draftText, draftCc: '', draftedAt: now });
  state.drafted[item.threadId] = draftId;
  if (!state.replyHandled.includes(item.threadId)) state.replyHandled.push(item.threadId);
  return { state, item };
}

export const SAMPLE_MIN = 120;
export const SAMPLE_MAX = 1500;
export const SAMPLE_CAP = 3000;

// Read the user's latest sent mail and keep three or four of their own replies as style samples.
export async function learnStyle({ gmail, max = 25, keep = 4 }) {
  const refs = await gmail.listMessageIds('in:sent', max);
  const samples = [];
  let read = 0;
  for (const ref of refs) {
    if (samples.length >= keep) break;
    const m = parseMessage(await gmail.getMessage(ref.id));
    read += 1;
    const text = trimQuoted(m.body).trim();
    if (text.length < SAMPLE_MIN || text.length > SAMPLE_MAX) continue;
    if (/forwarded message|begin forwarded/i.test(text)) continue;
    if (samples.join('\n\n---\n\n').length + text.length > SAMPLE_CAP) continue;
    samples.push(text);
  }
  return { count: samples.length, read, sample: samples.join('\n\n---\n\n').slice(0, SAMPLE_CAP) };
}
