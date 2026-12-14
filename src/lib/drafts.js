// Drafts the user asks for from the side panel, and learning their style from sent mail.
import { parseMessage, trimQuoted } from './mime.js';
import { countUse, createReply, normalizeState } from './run.js';

function findItem(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new Error('That email is no longer in Morrow’s list');
  return item;
}

// Write the reply again. The old draft is deleted only when Morrow made it.
export async function redraft({ gmail, decide, state, id, instruction = '', now = Date.now() }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  const email = parseMessage(await gmail.getMessage(id));
  const d = await decide(email, { mode: 'redraft', instruction, previousDraft: item.draftText });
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
  Object.assign(item, { draftId, draftText: d.draft.slice(0, 4000), redraftedAt: now });
  state.drafted[item.threadId] = draftId;
  return { state, item };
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
  const draftId = await createReply(gmail, email, d.draft);
  Object.assign(item, { draftId, draftText: d.draft.slice(0, 4000), draftedAt: now });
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
