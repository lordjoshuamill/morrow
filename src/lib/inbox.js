// What the side panel does with one email: read it, change its status, archive it, mark it done,
// summarize it, and answer questions about the inbox. Nothing here sends mail or deletes it.
import { parseMessage, extractBody, extractHtml, splitQuoted } from './mime.js';
import { countUse, normalizeState } from './run.js';
import { relabel, statusLabelName } from './labels.js';
import { STATUSES } from './settings.js';
import { ASK_MAX_ITEMS } from './prompt.js';
import { learningOn, recordStatusFix } from './smart.js';

export const MAX_VIEW_BODY = 20000;
// Bigger HTML than this is shown as text instead.
export const MAX_VIEW_HTML = 400000;
export const KEEP_OPENED = 500;

function findItem(state, id) {
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new Error('That email is no longer in Morrow’s list');
  return item;
}

// Pictures attached inside the email itself (src="cid:..."). Gmail stores them as parts with a
// Content-ID; they become data: pictures so the email shows them without loading anything outside.
export const MAX_INLINE_BYTES = 4_000_000;
export const MAX_INLINE_IMAGES = 24;
function inlineParts(part, out = []) {
  if (!part) return out;
  const cid = (part.headers || []).find((h) => /^content-id$/i.test(h.name))?.value || '';
  if (cid && /^image\//i.test(part.mimeType || '')) out.push({ cid: cid.replace(/^<|>$/g, '').trim(), mime: part.mimeType.toLowerCase(), data: part.body?.data || '', attachmentId: part.body?.attachmentId || '', size: part.body?.size || 0 });
  for (const p of part.parts || []) inlineParts(p, out);
  return out;
}
const toB64 = (b64url = '') => b64url.replace(/-/g, '+').replace(/_/g, '/');
const SAFE_IMAGE = /^image\/(png|jpe?g|gif|webp|bmp|x-icon|vnd\.microsoft\.icon)$/;

export async function inlineImages(gmail, msgId, payload, html) {
  if (!/cid:/i.test(html)) return html;
  let used = 0;
  let out = html;
  for (const p of inlineParts(payload).slice(0, MAX_INLINE_IMAGES)) {
    if (!SAFE_IMAGE.test(p.mime) || !p.cid) continue;
    const ref = new RegExp(`cid:${p.cid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=["'\s>)])`, 'gi');
    if (!ref.test(out)) continue;
    if (used + p.size > MAX_INLINE_BYTES) break;
    let data = p.data;
    if (!data && p.attachmentId && gmail.getAttachment) {
      try { data = (await gmail.getAttachment(msgId, p.attachmentId))?.data || ''; } catch { data = ''; }
    }
    if (!data) continue;
    used += p.size || data.length * 0.75;
    ref.lastIndex = 0;
    out = out.replace(ref, `data:${p.mime};base64,${toB64(data)}`);
  }
  return out;
}

// The email, fresh from Gmail, as plain text. The quoted history is kept apart so the panel can fold it.
export async function readEmail(gmail, id) {
  const msg = await gmail.getMessage(id);
  const e = parseMessage(msg);
  const { main, earlier } = splitQuoted(extractBody(msg.payload || {}));
  let html = extractHtml(msg.payload || {});
  if (html.length <= MAX_VIEW_HTML) html = await inlineImages(gmail, msg.id || id, msg.payload || {}, html);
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
    html: html.length <= MAX_VIEW_HTML + MAX_INLINE_BYTES * 1.4 ? html : '',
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
export async function setStatus({ gmail, state, settings, id, status, undo = false }) {
  if (!STATUSES.includes(status)) throw new Error('Unknown status');
  state = normalizeState(state);
  const item = findItem(state, id);
  const prev = { status: item.status, done: !!item.done, archived: !!item.archived };
  const remove = otherStatusNames(settings, status);
  const add = [statusLabelName(settings, status)];
  await relabel(gmail, state, 'message', id, add, remove);
  // Coming back from Done also brings the conversation back to the inbox.
  if (item.done) await gmail.modifyThread(item.threadId, ['INBOX'], []);
  Object.assign(item, { status, done: false, archived: item.done ? false : item.archived, prevStatus: '', touched: Date.now() });
  // Undo is not a lesson: it only puts back what the user just changed.
  if (!undo && !prev.done && learningOn(settings)) recordStatusFix(state, item, prev.status);
  return { state, item, prev };
}

// Archive: take the conversation out of the inbox, as Gmail does. It stays in All Mail with its labels.
export async function archive({ gmail, state, id }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  await gmail.modifyThread(item.threadId, [], ['INBOX']);
  Object.assign(item, { archived: true, touched: Date.now() });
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
  Object.assign(item, { archived: false, touched: Date.now() });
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
  Object.assign(item, { prevStatus, status: '', done: true, archived: true, touched: Date.now() });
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

// The email in the user's own language, for the email view's Translate button.
export async function translate({ gmail, decide, state, id }) {
  state = normalizeState(state);
  const email = parseMessage(await gmail.getMessage(id));
  const d = await decide(email, { mode: 'translate' });
  countUse(state, d);
  if (d.skipped || !d.summary) throw new Error('The AI did not translate it. Try again.');
  return { state, text: d.summary };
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
  return { state, answer: d.answer, itemIds: d.itemIds || [], action: d.action || null };
}

// Remove the reply draft Morrow wrote for an email. Drafts the user wrote or edited stay.
export async function removeDraft({ gmail, state, id }) {
  state = normalizeState(state);
  const item = findItem(state, id);
  const mine = item.draftId && state.drafted[item.threadId] === item.draftId;
  if (!mine || item.userEdited) return { state, item, kept: !!item.draftId };
  try {
    await gmail.deleteDraft(item.draftId);
  } catch (e) {
    // Already sent or deleted in Gmail.
    if (e?.status !== 404) throw e;
  }
  delete state.drafted[item.threadId];
  Object.assign(item, { draftId: '', draftText: '' });
  return { state, item };
}
