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
