// What the side panel does with one email: read it, change its status, archive it, mark it done,
// summarize it, and answer questions about the inbox. Nothing here sends mail or deletes it.
import { parseMessage, extractBody, extractHtml, splitQuoted } from './mime.js';
import { countUse, normalizeState } from './run.js';
import { relabel, statusLabelName } from './labels.js';
import { STATUSES } from './settings.js';
import { ASK_MAX_ITEMS } from './prompt.js';

export const MAX_VIEW_BODY = 20000;
// Bigger HTML than this is shown as text instead.
export const MAX_VIEW_HTML = 400000;
export const KEEP_OPENED = 500;

function findItem(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new Error('That email is no longer in Morrow’s list');
  return item;
}

// The email, fresh from Gmail, as plain text. The quoted history is kept apart so the panel can fold it.
export async function readEmail(gmail, id) {
  const msg = await gmail.getMessage(id);
  const e = parseMessage(msg);
  const { main, earlier } = splitQuoted(extractBody(msg.payload || {}));
  const html = extractHtml(msg.payload || {});
  return {
    id: e.id,
    threadId: e.threadId,
    from: e.from,
    fromName: e.fromName,
    fromEmail: e.fromEmail,
    to: e.to,
    cc: e.cc,
    date: e.date,
    internalDate: e.internalDate,
    subject: e.subject,
    body: (main || e.snippet || '').slice(0, MAX_VIEW_BODY),
    earlier: earlier.slice(0, MAX_VIEW_BODY),
    html: html.length <= MAX_VIEW_HTML ? html : '',
  };
}

// Remember which emails the user has opened in the panel, so new ones stand out.
export function markOpened(state, id) {
  state = normalizeState(state);
  state.opened = [id, ...(state.opened || []).filter((x) => x !== id)].slice(0, KEEP_OPENED);
  return state;
}

const otherStatusNames = (settings, keep) => STATUSES.filter((s) => s !== keep).map((s) => statusLabelName(settings, s));

// Move an email to another status: the old Morrow status label comes off and the new one goes on.
export async function setStatus({ gmail, state, settings, id, status }) {
  if (!STATUSES.includes(status)) throw new Error('Unknown status');
  state = normalizeState(state);
  const item = findItem(state, id);
  const prev = { status: item.status, done: !!item.done, archived: !!item.archived };
  const remove = otherStatusNames(settings, status);
  const add = [statusLabelName(settings, status)];
  await relabel(gmail, state, 'message', id, add, remove);
  // Coming back from Done also brings the conversation back to the inbox.
  if (item.done) await gmail.modifyThread(item.threadId, ['INBOX'], []);
  Object.assign(item, { status, done: false, archived: item.done ? false : item.archived, prevStatus: '' });
  return { state, item, prev };
}

// Archive: take the conversation out of the inbox, as Gmail does. It stays in All Mail with its labels.
export async function archive({ gmail, state, id }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  await gmail.modifyThread(item.threadId, [], ['INBOX']);
  item.archived = true;
  return { state, item };
}

// Undo an archive, or a Mark done: back to the inbox, with the status it had before.
export async function unarchive({ gmail, state, settings, id }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  if (item.done && item.prevStatus) {
    await relabel(gmail, state, 'message', id, [statusLabelName(settings, item.prevStatus)]);
    Object.assign(item, { status: item.prevStatus, prevStatus: '', done: false });
  } else item.done = false;
  await gmail.modifyThread(item.threadId, ['INBOX'], []);
  item.archived = false;
  return { state, item };
}

// Mark done: the Needs Reply or To Do label comes off and the email is archived.
export async function markDone({ gmail, state, settings, id }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  const prevStatus = item.done ? item.prevStatus : item.status;
  const names = ['needs_reply', 'todo'].map((s) => statusLabelName(settings, s));
  await relabel(gmail, state, 'message', id, [], names);
  await gmail.modifyThread(item.threadId, [], ['INBOX']);
  Object.assign(item, { prevStatus, status: '', done: true, archived: true });
  return { state, item };
}

// Two or three sentences about the email shown in the panel.
export async function summarize({ gmail, decide, state, id }) {
  state = normalizeState(state);
  const email = parseMessage(await gmail.getMessage(id));
  const d = await decide(email, { mode: 'summarize' });
  countUse(state, d);
  if (d.skipped || !d.summary) throw new Error('The AI did not write a summary. Try again.');
  return { state, summary: d.summary };
}

// Answer a question about the inbox from Morrow's own list: sender, subject, summary, status,
// label, date and priority. No email bodies go to the AI, which keeps it fast and private.
export async function ask({ decide, state, question, history = [], now = Date.now(), tags }) {
  state = normalizeState(state);
  const q = String(question || '').trim().slice(0, 500);
  if (!q) throw new Error('Ask a question first');
  const items = state.items.filter((i) => !i.skipped).slice(0, ASK_MAX_ITEMS * 2);
  const turns = (Array.isArray(history) ? history : []).slice(-4).map((t) => ({ q: String(t?.q || ''), a: String(t?.a || '') }));
  // Tagged emails go to the AI even when they are older than the newest ones.
  const focus = new Set((tags?.items || []).map(String));
  const extra = focus.size ? state.items.filter((i) => focus.has(String(i.id)) && !items.includes(i)) : [];
  const d = await decide({}, { mode: 'ask', items: [...extra, ...items], question: q, history: turns, now, ...(tags ? { tags } : {}) });
  countUse(state, d);
  if (d.skipped || !d.answer) throw new Error('The AI did not answer. Try asking another way.');
  return { state, answer: d.answer, itemIds: d.itemIds || [] };
}
