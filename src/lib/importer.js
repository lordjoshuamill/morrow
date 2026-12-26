// Sorts the mail already in the inbox, newest first, a small batch at a time.
import { newDay, normalizeState, room, sortAhead, stopsPass, tidy } from './run.js';

export const IMPORT_BATCH = 20;
export const importQuery = (days) => `in:inbox -in:chats newer_than:${days}d`;

export function startImport(state, days, now = Date.now()) {
  return { ...state, import: { active: true, days, pageToken: '', total: 0, done: 0, counted: [], startedAt: now, finishedAt: 0 } };
}

// One batch. Mail older than seven days is labeled only (processEmail checks its age).
export async function importStep({ gmail, decide, settings, state, now = Date.now(), myEmail = '', batch = IMPORT_BATCH, onProgress = async () => {}, shouldStop = () => false, parallel = 1 }) {
  state = normalizeState(state);
  newDay(state, now);
  const imp = state.import;
  if (!imp?.active) return { state, results: [], error: null };
  const ctx = { gmail, decide, settings, state, now, myEmail };
  const page = await gmail.listMessages(importQuery(imp.days), { max: batch, pageToken: imp.pageToken });
  if (!imp.total) imp.total = page.resultSizeEstimate || page.messages.length;

  const seen = new Set(state.processed);
  const counted = new Set(imp.counted);
  let space = room(settings, state, batch);
  let finishedPage = true;
  let error = null;
  const results = [];
  let paused = false;
  const ahead = sortAhead(ctx, page.messages.map((m) => m.id).filter((id) => !seen.has(id)).slice(0, Math.max(0, space)), { parallel, onError: (e) => (error = e) });
  for (const ref of page.messages) {
    if (!seen.has(ref.id)) {
      if (await shouldStop()) {
        // Paused: keep this page's place and carry on from here on resume.
        paused = true;
        finishedPage = false;
        break;
      }
      if (space <= 0) {
        finishedPage = false;
        break;
      }
      space -= 1;
      try {
        const item = await ahead.get(ref.id);
        if (item) results.push(item);
      } catch (e) {
        error = e;
        finishedPage = false;
        break;
      }
      // A failed email gets one more try on the next batch before it is skipped.
      if (!state.processed.includes(ref.id)) {
        finishedPage = false;
        continue;
      }
    }
    if (!counted.has(ref.id)) {
      counted.add(ref.id);
      imp.done += 1;
    }
    await onProgress(state);
  }

  results.push(...(await ahead.settle()));

  if (finishedPage) {
    imp.pageToken = page.nextPageToken;
    imp.counted = [];
    if (!page.nextPageToken) Object.assign(imp, { active: false, finishedAt: now, total: imp.done });
  } else imp.counted = [...counted];
  imp.total = Math.max(imp.total, imp.done);
  tidy(state);
  state.lastError = error ? String(error.message || error) : '';
  return { state, results, error, stopped: !!error && stopsPass(error), capReached: !finishedPage && !error && !paused, paused };
}
