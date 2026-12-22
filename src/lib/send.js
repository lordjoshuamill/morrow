// Sending, only ever because the user pressed Send in Morrow. Sorting, Ask, rules, other AI apps
// and the phone never come here: only the background worker's Send messages do.
//
// The words go into a Gmail draft first, then that draft is sent. If anything stops in between
// (Undo, a lost connection, Morrow closing), the draft is still in Gmail and nothing is lost.
import { parseMessage, extractBody, extractHtml, header, splitAddresses } from './mime.js';
import { buildReplyRaw, buildMailRaw, parseRecipients, formatRecipients } from './reply.js';
import { normalizeState, markReplyHandled, myAddresses } from './run.js';
import { relabel, statusLabelName } from './labels.js';
import { noteSaved } from './drafts.js';

export const MAX_MAIL = 20000;

const same = (a, b) => String(a || '').replace(/\s+/g, ' ').trim() === String(b || '').replace(/\s+/g, ' ').trim();
const sameList = (a, b) => [...new Set(a)].sort().join() === [...new Set(b)].sort().join();
const hasFile = (p = {}) => !!p.filename || (p.parts || []).some(hasFile);
const changedInGmail = () => Object.assign(new Error('This draft was changed in Gmail after Morrow saved it. Open it in Gmail to send it, so nothing you added is lost.'), { code: 'changed' });

// What is in the Gmail draft now, compared with what the user sees in Morrow.
// 'send': it is exactly that. 'write': Morrow can put the user's words in it. Throws when the
// draft holds something the user added in Gmail that rewriting it would lose.
export function draftPlan(draft, { text, saved = '', to, cc = [], savedCc = [] }) {
  const p = draft?.message?.payload || {};
  const full = extractBody(p);
  const main = parseMessage(draft?.message || {}).body;
  const emails = (name) => splitAddresses(header(p, name));
  const plain = (want) => sameList(emails('To'), [to]) && sameList(emails('Cc'), want) && !emails('Bcc').length;
  if ((same(full, text) || same(main, text)) && plain(cc)) return 'send';
  if (!(same(full, saved) || same(main, saved)) || !plain(savedCc) || hasFile(p) || extractHtml(p)) throw changedInGmail();
  return 'write';
}

const cleanBody = (text) => {
  const body = String(text ?? '').replace(/\r\n/g, '\n');
  if (!body.trim()) throw new Error('There is nothing to send yet');
  if (body.length > MAX_MAIL) throw new Error('This email is too long for Morrow. Send it from Gmail.');
  return body;
};

// Put the reply in the thread's draft, ready to send. Changes Gmail, not state.
export async function readyReply({ gmail, state, id, text, cc = '' }) {
  state = normalizeState(state);
  const item = state.items.find((i) => i.id === id);
  if (!item) throw new Error('That email is no longer in Morrow’s list');
  const body = cleanBody(text);
  const ccList = parseRecipients(cc);
  const email = parseMessage(await gmail.getMessage(id));
  const mine = item.draftId && state.drafted[item.threadId] === item.draftId;
  const raw = buildReplyRaw({ to: email.from, cc: formatRecipients(ccList), subject: email.subject, inReplyTo: email.messageId, references: email.references, body });
  let draftId = '';
  let asIs = false;
  if (mine) {
    try {
      const plan = draftPlan(await gmail.getDraft(item.draftId), { text: body, saved: item.draftText, to: email.fromEmail, cc: ccList.map((r) => r.email), savedCc: splitAddresses(item.draftCc || '') });
      asIs = plan === 'send';
      draftId = asIs ? item.draftId : (await gmail.updateDraft(item.draftId, raw, email.threadId))?.id || item.draftId;
    } catch (e) {
      // Sent or deleted in Gmail since: this one starts fresh.
      if (e?.status !== 404) throw e;
    }
  }
  if (!draftId) draftId = (await gmail.createDraft(raw, email.threadId)).id;
  return { id, raw: asIs ? '' : raw, threadId: email.threadId, draftId, oldDraftId: mine ? item.draftId : '', body, cc: formatRecipients(ccList), to: email.from, subject: email.subject };
}

// Undone, or Gmail said no: what the user wrote stays as the thread's draft.
export function noteKept({ state, settings, ready, now = Date.now() }) {
  state = normalizeState(state);
  const item = state.items.find((i) => i.id === ready.id);
  if (item) noteSaved({ state, settings, item, draftId: ready.draftId, body: ready.body, cc: ready.cc, now });
  return { state, item };
}

// A new email, as a draft. An earlier draft of the same email is used again.
export async function readyMail({ gmail, draftId = '', to = '', cc = '', subject = '', text = '', sending = true }) {
  const toList = parseRecipients(to);
  const ccList = parseRecipients(cc);
  if (sending && !toList.length) throw new Error('Add who this goes to');
  const body = sending ? cleanBody(text) : String(text ?? '').replace(/\r\n/g, '\n').slice(0, MAX_MAIL);
  const mail = { to: formatRecipients(toList), cc: formatRecipients(ccList), subject: String(subject || '').trim().slice(0, 300), body };
  const raw = buildMailRaw(mail);
  let id = '';
  if (draftId) {
    try {
      id = (await gmail.updateDraft(draftId, raw))?.id || draftId;
    } catch (e) {
      if (e?.status !== 404) throw e;
    }
  }
  if (!id) id = (await gmail.createDraft(raw)).id;
  return { ...mail, draftId: id, raw };
}

// The send itself. While Undo ran, a check may have rewritten the thread's draft for a newer email,
// so the user's own words go along with it. A draft that goes out as it is (it can hold files) is
// looked at once more first.
export async function sendReady({ gmail, ready }) {
  if (ready.raw) return gmail.sendDraft(ready.draftId, ready.raw, ready.threadId);
  const now = await gmail.getDraft(ready.draftId);
  const same = { text: ready.body, to: splitAddresses(ready.to)[0], cc: splitAddresses(ready.cc) };
  if (draftPlan(now, { ...same, saved: ready.body, savedCc: same.cc }) !== 'send') throw changedInGmail();
  return gmail.sendDraft(ready.draftId);
}

// After it went out: the draft is gone, and the thread waits on the other side.
export async function noteSent({ gmail, state, settings, myEmail = '', ready, threadId, now = Date.now() }) {
  state = normalizeState(state);
  const thread = threadId || ready.threadId;
  const item = ready.id ? state.items.find((i) => i.id === ready.id) : null;
  if (item) {
    // What the user changed before sending is a lesson too, the same as when they save it.
    if (ready.oldDraftId && item.draftId === ready.oldDraftId && !same(item.draftText, ready.body)) noteSaved({ state, settings, item, draftId: ready.draftId, body: ready.body, cc: ready.cc, now });
    if (!item.draftId || [ready.draftId, ready.oldDraftId].includes(item.draftId)) Object.assign(item, { draftId: '', draftText: '', draftCc: '', userEdited: false });
    Object.assign(item, { repliedAt: now, ...(item.status === 'needs_reply' ? { status: 'fyi' } : {}) });
  }
  if ([ready.draftId, ready.oldDraftId].includes(state.drafted[thread])) delete state.drafted[thread];
  markReplyHandled(state, thread);
  const mine = myAddresses(myEmail);
  if (thread && splitAddresses(ready.to).some((a) => !mine.includes(a))) {
    state.waiting = { ...(state.waiting || {}), [thread]: { followUpDraftId: '', threadId: thread, to: ready.to, subject: ready.subject || '(no subject)', since: now } };
    // The next check puts the labels right if Gmail is busy now.
    await relabel(gmail, state, 'thread', thread, [statusLabelName(settings, 'waiting')], [statusLabelName(settings, 'needs_reply')]).catch(() => {});
  }
  return { state, item };
}

// What to tell the user when sending failed. Without an answer from Gmail nobody knows whether it
// went, so it never says "try again" there: that could send it twice.
export function sendFailed(e) {
  if (e?.code === 'changed') return `Not sent. ${e.message}`;
  const status = Number(e?.status || 0);
  if (status === 429) return 'Not sent. Gmail asked Morrow to slow down, so try again in a minute. Your words are saved as a draft.';
  if (status >= 400 && status < 500) return `Not sent. ${String(e.message || '').replace(/^Gmail \d+: /, 'Gmail said: ')}. Your words are saved as a draft.`;
  if (e?.constructor?.name === 'GmailAuthError' || /sign-in expired/i.test(e?.message || '')) return 'Not sent. Your Gmail sign-in expired. Connect Gmail again in Settings; your words are saved as a draft.';
  return 'Morrow couldn’t tell whether Gmail sent this. Check Sent in Gmail before you send it again.';
}
