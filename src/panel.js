import { openApp } from './lib/app.js';
import { withDefaults, aiReady, ownGpu, onDesktop } from './lib/settings.js';
import { updateText, runUpdateAction } from './lib/updatetext.js';
import { isSmallModel } from './lib/providers/ollama.js';
import { cleanText, splitAddresses } from './lib/mime.js';
import { parseRecipients } from './lib/reply.js';
import { hasRemoteImages, emailDocument } from './lib/emailhtml.js';
import { avatarEl, displayName, senderDomain, isCompanySender } from './lib/avatar.js';
import { makeLogger, catchUncaught } from './lib/log.js';
import { morph } from './lib/morph.js';
import { makeEl, relTime, statusOf, groupItems, boxItems, EXTRA_BOXES, emailView, answerView, STATUS_NAMES, DAY, CATEGORIES, inCategory, noticeWords } from './lib/view.js';
import { snoozeChoices } from './lib/snooze.js';
import { reviewQueue, reviewPosition, nextIndex, stillOpen, REVIEW_KEYS } from './lib/review.js';
import { newsletterSenders, unsubscribeCompose } from './lib/newsletters.js';
import { briefData, briefDue, greeting } from './lib/brief.js';
import { openPromises, dueWords } from './lib/promises.js';
import { appOn } from './lib/auth.js';
import { attachMention } from './lib/mention.js';
import { suggest, peopleFromItems, emailsFromItems, labelsFrom, serializeTokens, draftInsert, replaceAt, attachmentsFromItems, DOC_CHARS } from './lib/tags.js';
import { fileText } from './lib/attachments.js';

export { relTime };

const $ = (s) => document.querySelector(s);
const el = makeEl(document);

// The same page runs in the side panel and, opened with ?view=full, as a full page in its own tab.
const FULL = new URLSearchParams(location.search).get('view') === 'full';

const DAY_START = 6;
const DAY_END = 24;
const pos = (ts) => {
  const d = new Date(ts);
  const h = d.getHours() + d.getMinutes() / 60;
  return Math.min(100, Math.max(0, ((h - DAY_START) / (DAY_END - DAY_START)) * 100));
};

const clock = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const log = makeLogger(new URLSearchParams(location.search).get('view') === 'full' ? 'full view' : 'panel');
catchUncaught(window, log);
const send = (msg) => chrome.runtime.sendMessage(msg)
  .then((r) => {
    if (r && r.ok === false && r.error && msg.type !== 'status') log.warn(`${msg.type} failed: ${r.error}`);
    return r;
  })
  .catch((e) => {
    log.error(`${msg.type} could not reach Morrow: ${e.message}`);
    return { ok: false, error: e.message };
  });

function threadLink(threadId, account) {
  const u = account ? `?authuser=${encodeURIComponent(account)}` : '';
  return `https://mail.google.com/mail/${u}#all/${threadId}`;
}

const STATUS_CHOICES = ['needs_reply', 'todo', 'fyi', 'promotion'];
const TABS = [
  ['all', 'All'],
  ['needs_reply', 'Needs reply'],
  ['todo', 'To do'],
  ['waiting', 'Waiting'],
  ['fyi', 'FYI'],
  ['promotion', 'Promotions'],
];
const QUICK = [
  ['Shorter', 'Make it shorter.'],
  ['More formal', 'Make it more formal.'],
  ['Warmer', 'Make it warmer and friendlier.'],
  ['Say no politely', 'Say no politely and kindly.'],
  ['Ask for more time', 'Ask politely for a little more time before giving a full answer.'],
];
const SUGGEST = ['What needs me today?', 'Archive all promotions', 'Find emails about invoices this month', 'What’s on my calendar this week?'];

// What the panel knows. The saved state comes from storage; the rest lives only while the panel is open.
const ui = {
  settings: withDefaults(),
  state: {},
  status: {},
  tab: 'all',
  query: '',
  sorting: false,
  view: null, // { id, email, loading, error, summary, busy, saveState }
  opened: new Set(),
  patches: new Map(), // id -> changes shown before Gmail confirms them
  edits: new Map(), // id -> draft text the user typed but hasn't saved
  chat: [], // { q, a, ids, error, pending, tags }
  askTokens: [], // what the user @ tagged in the next question
  cat: localStorage.getItem('morrow.category') || 'primary', // the inbox's category in the full view
  photos: {}, // email -> the person's own photo, from Google Contacts
  photosAt: 0,
  recent: { rows: [], at: 0, loading: false }, // the newest inbox mail, for All mail
  askRefs: new Map(), // emails Ask found in Gmail that aren't in Morrow's list
  asking: null, // the Ask turn waiting for its answer
};

// Mail sorted by older versions can still hold codes like &#39; in its subject or summary.
const tidy = (i) => ({ ...i, from: cleanText(i.from || ''), subject: cleanText(i.subject || ''), summary: cleanText(i.summary || '') });

function items() {
  return (ui.state.items || []).map((i) => tidy(ui.patches.has(i.id) ? { ...i, ...ui.patches.get(i.id) } : i));
}
// Mail in the inbox that Morrow hasn't sorted, shown in All mail. It opens like any email.
const recentItem = (id) => { const r = (ui.recent?.rows || []).find((x) => x.id === id); return r ? { ...r, from: cleanText(r.from || ''), subject: cleanText(r.subject || ''), summary: cleanText(r.summary || ''), status: '', unsorted: true } : null; };
// Emails Ask found by searching Gmail that aren't in Morrow's list. They open like All mail's.
const askRef = (id) => { const r = ui.askRefs?.get(id); return r ? { ...r, from: cleanText(r.from || ''), subject: cleanText(r.subject || ''), summary: cleanText(r.summary || ''), status: '', unsorted: true } : null; };
const itemById = (id) => items().find((i) => i.id === id) || recentItem(id) || askRef(id);
// An email Morrow hasn't sorted gets a status first; the other actions wait for it.
function sortedFirst(id) {
  if (!itemById(id)?.unsorted) return true;
  showNotice('Pick a status for this email first. Press m or use Move.');
  return false;
}
const colorOf = (status) => ui.settings.statusLabels[status]?.color || 'var(--muted)';

// ---------- Notices and the undo toast ----------

// Puts the log on the clipboard, for sending to whoever is helping.
async function copyLogs() {
  const res = await send({ type: 'logs' });
  if (!res?.ok) return toast('Morrow could not read its log');
  await navigator.clipboard.writeText(res.text);
  toast('Logs copied. Paste them into a message.');
}

function showNotice(text, button, kind = 'error') {
  const notice = $('#notice');
  const key = `${kind}\n${text}`;
  // Dismissed: stays away until something new goes wrong.
  if (ui.dismissedNotice === key) { notice.hidden = true; return; }
  ui.noticeShown = true;
  // Already showing: leave it be, so a redraw doesn't replay it or pop the same toast again.
  if (!notice.hidden && notice.dataset.key === key) return;
  notice.dataset.key = key;
  notice.hidden = false;
  notice.className = `notice ${kind || 'plain'}`;
  const words = kind === 'error' ? noticeWords(text) : { title: text, detail: '' };
  const copy = kind === 'error' ? el('button', { type: 'button', class: 'link copy-logs', onclick: copyLogs }, 'Copy logs') : null;
  const actions = [button, copy].filter(Boolean);
  const close = el('button', { type: 'button', class: 'notice-close', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => { ui.dismissedNotice = key; notice.hidden = true; hideToast(); } }, '×');
  notice.replaceChildren(
    el('span', { class: 'notice-ic', 'aria-hidden': 'true' }, kind === 'error' ? '!' : 'i'),
    el('div', { class: 'notice-body' },
      el('p', { class: 'notice-title' }, words.title),
      words.detail ? el('p', { class: 'notice-detail' }, words.detail) : null,
      actions.length ? el('div', { class: 'notice-actions' }, ...actions) : null),
    close);
  if (ui.view) toast(words.title, null, { close: true });
}

let toastTimer = 0;
function toast(text, undo, { close = false, stay = false } = {}) {
  const t = $('#toast');
  clearTimeout(toastTimer);
  const kids = [el('span', {}, text)];
  if (undo) {
    kids.push(el('button', { type: 'button', class: 'link toast-undo', onclick: () => { hideToast(); undo(); } }, 'Undo'));
  }
  if (close) kids.push(el('button', { type: 'button', class: 'toast-close', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: hideToast }, '×'));
  t.replaceChildren(...kids);
  t.hidden = false;
  if (!stay) toastTimer = setTimeout(hideToast, 6000);
}
function hideToast() {
  clearTimeout(toastTimer);
  $('#toast').hidden = true;
}

// ---------- Actions on one email ----------

// Run a Gmail action, showing its result straight away and putting it right if Gmail says no.
async function act(type, id, patch, { toastText, undo, extra } = {}) {
  if (patch) ui.patches.set(id, { ...(ui.patches.get(id) || {}), ...patch });
  if (toastText) toast(toastText, undo);
  rerender();
  const res = await send({ type, id, ...(patch?.status && type === 'setStatus' ? { status: patch.status } : {}), ...extra });
  ui.patches.delete(id);
  if (!res?.ok) {
    hideToast();
    showNotice(res?.error || 'Morrow could not do that');
  }
  await load();
  return res;
}

function setStatus(id, status, { undo = false } = {}) {
  const before = itemById(id);
  if (before?.unsorted) return adopt(id, status);
  if (!before || statusOf(before) === status) return;
  const prev = statusOf(before);
  act('setStatus', id, { status, done: false }, {
    ...(undo ? { extra: { undo: true } } : {}),
    toastText: `Moved to ${STATUS_NAMES[status]}`,
    undo: () => (prev === 'done' ? markDone(id, { quiet: true }) : setStatus(id, prev, { undo: true })),
  });
}

function archive(id) {
  if (!itemById(id) || !sortedFirst(id)) return;
  leaveIfOpen(id);
  act('archive', id, { archived: true }, { toastText: 'Archived', undo: () => act('unarchive', id, { archived: false }) });
}

function markDone(id, { quiet = false } = {}) {
  if (!itemById(id) || !sortedFirst(id)) return;
  leaveIfOpen(id);
  act('markDone', id, { done: true, archived: true }, quiet ? {} : { toastText: 'Marked done', undo: () => act('unarchive', id, { done: false, archived: false }) });
}

// When a snoozed email comes back, in words: "3:00 PM", "Tomorrow, 8:00 AM", "Sat, 8:00 AM".
function wakeWords(ts, now = Date.now()) {
  const d = new Date(ts);
  const days = Math.round((new Date(ts).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / DAY);
  const t = clock(ts);
  if (days <= 0) return `Today, ${t}`;
  if (days === 1) return `Tomorrow, ${t}`;
  if (days < 7) return `${d.toLocaleDateString(undefined, { weekday: 'short' })}, ${t}`;
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${t}`;
}

function snoozeItem(id, until) {
  if (!itemById(id) || !sortedFirst(id)) return;
  closePop();
  leaveIfOpen(id);
  act('snooze', id, { snoozedUntil: until }, {
    extra: { until },
    toastText: `Snoozed until ${wakeWords(until).replace(/^Today, /, '')}`,
    undo: () => act('unsnooze', id, { snoozedUntil: 0 }),
  });
}

async function adopt(id, status) {
  toast(`Moved to ${STATUS_NAMES[status]}`);
  const res = await send({ type: 'adopt', id, status });
  if (!res?.ok) { hideToast(); showNotice(res?.error || 'Morrow could not do that'); }
  await load();
  if (ui.view?.id === id) renderDetail();
}

function unsnoozeItem(id) {
  if (!itemById(id)) return;
  act('unsnooze', id, { snoozedUntil: 0, archived: false }, { toastText: 'Back in your inbox' });
}

// Archive many at once, for newsletter clean-up. Undo puts them all back.
async function archiveIds(ids, what) {
  const todo = ids.filter((id) => { const i = itemById(id); return i && !i.archived && !i.done; });
  if (!todo.length) return toast('Nothing left to archive');
  for (const id of todo) ui.patches.set(id, { ...(ui.patches.get(id) || {}), archived: true });
  const undo = async () => {
    for (const id of todo) ui.patches.set(id, { ...(ui.patches.get(id) || {}), archived: false });
    rerender();
    const r = await send({ type: 'archiveMany', ids: todo, undo: true });
    for (const id of todo) ui.patches.delete(id);
    if (!r?.ok) showNotice(r?.error || 'Morrow could not put them back');
    await load();
  };
  toast(`Archived ${plural(todo.length, 'email')} from ${what}`, undo);
  rerender();
  const res = await send({ type: 'archiveMany', ids: todo });
  for (const id of todo) ui.patches.delete(id);
  if (!res?.ok) {
    hideToast();
    showNotice(res?.error || 'Morrow could not archive them');
  }
  await load();
}

// Undo auto-archive for a whole list at once.
async function putAllBack(ids) {
  const todo = ids.filter((id) => itemById(id)?.archived);
  if (!todo.length) return;
  for (const id of todo) ui.patches.set(id, { ...(ui.patches.get(id) || {}), archived: false });
  toast(`Put ${plural(todo.length, 'email')} back in your inbox`);
  rerender();
  const res = await send({ type: 'archiveMany', ids: todo, undo: true });
  for (const id of todo) ui.patches.delete(id);
  if (!res?.ok) { hideToast(); showNotice(res?.error || 'Morrow could not put them back'); }
  await load();
}

function leaveIfOpen(id) {
  if (ui.view?.id === id) back();
}

// ---------- The overview ----------

function drawStrip(state, nextRun) {
  const strip = $('#strip');
  const now = Date.now();
  morph(strip, [
    [...strip.children].filter((n) => !n.matches('.past,.run,.next,.now')).map((n) => n.cloneNode(true)),
    el('div', { class: 'past', style: `width:${pos(now)}%` }),
    (state.runs || []).map((r) => el('div', { class: `run${r.drafts ? ' drafted' : ''}`, style: `left:${pos(r.at)}%`, title: `${clock(r.at)}: ${r.sorted} sorted, ${r.drafts} drafts` })),
    nextRun && new Date(nextRun).toDateString() === new Date().toDateString() ? el('div', { class: 'next', style: `left:${pos(nextRun)}%`, title: `Next check at ${clock(nextRun)}` }) : null,
    el('div', { class: 'now', style: `left:${pos(now)}%` }),
  ]);
}

function headline(drafts, state, nextRun) {
  const parts = [drafts ? `${plural(drafts, 'draft')} ready in Gmail` : 'No replies waiting on you'];
  if (state.lastRun) parts.push(`Checked ${clock(state.lastRun)}`);
  if (nextRun) parts.push(`next at ${clock(nextRun)}`);
  return parts.join('. ').replace('. next', ', next') + '.';
}

function importBlock(imp) {
  const total = Math.max(imp.total || 0, imp.done || 0);
  const pct = total ? Math.round((imp.done / total) * 100) : 0;
  const paused = !!ui.settings.paused;
  return el('section', { class: `import${paused ? ' paused' : ''}`, 'aria-live': 'polite' },
    el('div', { class: 'import-head' },
      el('p', {}, el('b', {}, paused ? 'Sorting paused: ' : 'Sorting your inbox: '), `${imp.done} of about ${total}`),
      el('button', { type: 'button', class: 'small import-pause', id: 'import-pause', onclick: () => setPaused(!paused) }, paused ? 'Resume' : 'Pause')),
    el('div', { class: 'meter', role: 'progressbar', 'aria-label': 'Sorting progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, el('i', { style: `width:${pct}%` })),
    el('p', { class: 'muted small' }, `Going back ${imp.days} days, newest first. Mail older than a week is labeled, not drafted.`));
}

const QUICK_ICONS = {
  allow: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M3 19.5a6 6 0 0 1 12 0"/><path d="m15.5 12 2 2 4-4.5"/></svg>',
  block: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 13h5l2 3h4l2-3h5"/><path d="M12 3v9m-3.5-3.5L12 12l3.5-3.5"/></svg>',
  archive: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/></svg>',
  done: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
};
// Archive and Mark done, one tap from the list, on hover or keyboard focus.
function quickActions(item, status) {
  const btn = (kind, label, fn) => {
    const b = el('button', { type: 'button', class: `quick-btn ${kind}`, title: label, 'aria-label': `${label}: ${item.subject || '(no subject)'}`, onclick: (e) => { e.stopPropagation(); fn(item.id); } });
    b.innerHTML = QUICK_ICONS[kind];
    return b;
  };
  if (item.screening) return el('span', { class: 'quick' }, btn('allow', 'Allow sender', (id) => screenSender(id, true)), btn('block', 'Block sender', (id) => screenSender(id, false)));
  return el('span', { class: 'quick' },
    status === 'needs_reply' || status === 'todo' ? btn('done', 'Mark done', markDone) : null,
    item.archived ? (item.snoozedUntil ? null : btn('back', 'Move to inbox', putBack)) : btn('archive', 'Archive', archive));
}

// The Screener: Allow brings the sender's held mail back to the inbox; Block keeps it out.
async function screenSender(id, allow) {
  const item = itemById(id);
  if (!item) return;
  leaveIfOpen(id);
  ui.patches.set(id, { ...(ui.patches.get(id) || {}), screening: 0, archived: !allow });
  toast(allow ? `${item.from || 'Sender'} allowed` : `${item.from || 'Sender'} blocked. Their mail stays out of your inbox.`);
  rerender();
  const res = await send({ type: 'screen', id, allow });
  ui.patches.delete(id);
  if (!res?.ok) { hideToast(); showNotice(res?.error || 'Morrow could not do that'); }
  await load();
}

function putBack(id) {
  if (!itemById(id)) return;
  act('unarchive', id, { archived: false, autoArchived: 0 }, { toastText: 'Back in your inbox', undo: () => act('archive', id, { archived: true }) });
}

function row(item, { newest = false } = {}) {
  const status = statusOf(item);
  const isNew = item.unsorted ? !!item.unread && !ui.opened.has(item.id) : !ui.opened.has(item.id);
  return el('li', { class: [isNew ? 'new' : '', ui.view?.id === item.id ? 'sel' : ''].join(' ').trim(), 'data-key': item.id },
    item.done || item.unsorted ? null : quickActions(item, status),
    el('button', { type: 'button', class: 'open', 'data-row': '', 'data-id': item.id, onclick: () => openEmail(item.id),
      'aria-label': `${isNew ? 'New. ' : ''}${item.from || 'Unknown sender'}: ${item.subject || '(no subject)'}. ${STATUS_NAMES[status] || ''}${item.draftId ? ', draft ready' : ''}` },
      el('span', { class: 'who' }, isNew ? el('i', { class: 'unread', 'aria-hidden': 'true' }) : null, item.from || 'Unknown sender'),
      item.snoozedUntil
        ? el('span', { class: 'when num snoozed-when', title: `Comes back ${new Date(item.snoozedUntil).toLocaleString()}` }, wakeWords(item.snoozedUntil))
        : el('span', { class: 'when num' }, relTime(item.wokeAt || item.date || item.at)),
      el('span', { class: 'subject' }, item.priority === 'urgent' ? el('span', { class: 'urgent' }, 'Urgent') : null, item.subject || '(no subject)'),
      item.summary ? el('span', { class: 'summary' }, item.summary) : null,
      newest || item.draftId || item.smartLabel || (item.wokeAt && !item.snoozedUntil) || item.screening || item.autoArchived || item.batched || item.learned || item.due || item.filesRead?.length || item.rules?.length
        ? el('span', { class: 'item-tags' },
          item.due && !item.done ? el('span', { class: /^Overdue|today/.test(dueWords(item.due)) ? 'mark-new' : 'muted' }, dueWords(item.due)) : null,
          item.filesRead?.length ? el('span', { class: 'muted', title: `Morrow read ${item.filesRead.join(', ')}` }, `Read ${item.filesRead[0]}${item.filesRead.length > 1 ? ` +${item.filesRead.length - 1}` : ''}`) : null,
          item.rules?.length ? el('span', { class: 'muted', title: 'One of your standing rules' }, 'By your rule') : null,
          item.screening ? el('span', { class: 'mark-new' }, 'New sender') : null,
          item.autoArchived && item.archived ? el('span', { class: 'muted' }, 'Archived for you') : null,
          item.batched && item.snoozedUntil ? el('span', { class: 'muted' }, 'Newsletter, comes in with the rest') : null,
          item.learned ? el('span', { class: 'muted', title: 'You moved this sender’s mail here before' }, 'Sorted like last time') : null,
          newest ? (item.unsorted ? el('span', { class: 'tag st unsorted' }, el('i', { class: 'dot ring', 'aria-hidden': 'true' }), 'Not sorted yet')
            : el('span', { class: 'tag st' }, el('i', { class: 'dot', style: `background:${colorOf(status)}`, 'aria-hidden': 'true' }), STATUS_NAMES[status] || 'Sorted')) : null,
          item.wokeAt && !item.snoozedUntil ? el('span', { class: 'mark-woke' }, 'Back from snooze') : null,
          item.draftId ? el('span', { class: 'mark-ok' }, 'Draft ready') : null,
          item.smartLabel ? el('span', { class: 'tag' }, item.smartLabel) : null)
        : null));
}

function waitingRow(w, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - w.since) / DAY));
  const to = (w.to || '').replace(/<[^>]+>/g, '').replace(/"/g, '').split(',')[0].trim() || 'Someone';
  return el('li', { 'data-key': `waiting:${w.threadId}` },
    el('a', { class: 'open', 'data-row': '', href: threadLink(w.threadId, ui.settings.account), target: '_blank', rel: 'noopener', title: 'Open in Gmail' },
      el('span', { class: 'who' }, to),
      el('span', { class: 'when num' }, days ? plural(days, 'day') : 'today'),
      el('span', { class: 'subject' }, w.subject || '(no subject)'),
      el('span', { class: 'item-tags' }, w.followUpDraftId ? el('span', { class: 'mark-ok' }, 'Follow-up drafted') : el('span', { class: 'muted' }, days ? `Waiting ${plural(days, 'day')} for a reply` : 'Waiting for a reply'))));
}

// A long section shows its first rows and a Show more button. Morrow remembers which sections
// you opened up, so the next check doesn't fold them back.
const shownAll = new Set();
function list(rows, limit, key = '') {
  const all = rows.length <= limit || shownAll.has(key);
  const ul = el('ul', { class: 'mail' }, all ? rows : rows.slice(0, limit));
  if (all) return [ul];
  const more = el('button', { class: 'quiet more', type: 'button', onclick: () => { shownAll.add(key); renderOverview(); } }, `Show ${rows.length - limit} more`);
  return [ul, more];
}

// Every section folds, like Linear's groups, and Morrow remembers which ones you folded.
const FOLD_KEY = 'morrow.folded';
const folded = () => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) || '{}'); } catch { return {}; } };
const SECTION_STATUS = { 'Needs reply': 'needs_reply', 'To do': 'todo', FYI: 'fyi', Promotions: 'promotion', Waiting: 'waiting' };
function section(title, rows, { cls = '', limit = 6, collapsed = false } = {}) {
  const count = el('span', { class: 'num' }, String(rows.length));
  const status = SECTION_STATUS[title];
  const dot = status && LIVE[status] ? liveIcon(status, colorOf(status), 'group-dot') : el('i', { class: 'group-dot', 'aria-hidden': 'true', style: status ? `background:${colorOf(status)}` : null });
  const saved = folded()[title];
  const d = el('details', { class: `group ${cls}`, 'data-key': title },
    el('summary', {}, el('h2', {}, dot, el('span', { class: 'group-name' }, title), count)), list(rows, limit, `${ui.tab}:${ui.cat}:${title}`));
  d.open = !(saved ?? collapsed);
  d.addEventListener('toggle', () => {
    const all = folded();
    all[title] = !d.open;
    try { localStorage.setItem(FOLD_KEY, JSON.stringify(all)); } catch {}
  });
  return d;
}

function skeleton(n = 3) {
  return el('ul', { class: 'mail skeleton', 'aria-hidden': 'true' },
    Array.from({ length: n }, () => el('li', {}, el('span', { class: 'sk sk-who' }), el('span', { class: 'sk sk-line' }), el('span', { class: 'sk sk-line short' }))));
}

const EMPTY = {
  all: ['A quiet inbox', 'New mail is sorted every few minutes. Tap Sort now to check straight away.'],
  needs_reply: ['Nobody is waiting on you', 'Replies Morrow thinks you owe will show up here, with a draft ready.'],
  todo: ['Nothing to do', 'Bills to pay, forms to sign and things to book land here.'],
  waiting: ['Not waiting on anyone', 'Threads where you wrote last show up here until someone answers.'],
  fyi: ['Nothing to read', 'Updates and confirmations that need nothing from you land here.'],
  promotion: ['No promotions', 'Newsletters and offers land here, out of your way.'],
  drafts: ['No drafts waiting', 'Replies Morrow writes for you show up here until you send or delete them in Gmail.'],
  urgent: ['Nothing urgent', 'Mail with a real deadline today or tomorrow shows up here.'],
  snoozed: ['Nothing snoozed', 'Press s on an email to snooze it. It leaves your inbox and comes back, unread, at the time you pick.'],
  newsletters: ['No newsletters yet', 'Senders of bulk mail in the last 30 days show up here, with a way to unsubscribe.'],
  done: ['Nothing done yet', 'Mail you mark done in Morrow lands here for 30 days.'],
  archived: ['Nothing archived', 'Mail you archive from Morrow lands here for 30 days.'],
  promises: ['No promises to keep', 'When you write “I’ll send it Friday”, Morrow lists it here with the date. Mail that asks you for something by a date shows up here too.'],
  screener: ['Nobody new is waiting', 'When the Screener is on, mail from people who have never written to you waits here until you allow them.'],
  autoarchived: ['Nothing archived for you', 'When auto-archive is on in Settings, the noise Morrow takes out of your inbox is listed here, ready to put back.'],
  label: ['Nothing here yet', 'Mail Morrow gives this label in the last 30 days shows up here.'],
};

// The name of any mailbox key: a status tab, a Morrow box or a smart label.
const VIEWS = { today: 'Today', newsletters: 'Newsletters', promises: 'Promises', meetings: 'Meetings', everyone: 'All inboxes' };
const boxName = (key) => (key === 'all' && FULL ? 'Inbox' : key.startsWith('label:') ? key.slice(6) : VIEWS[key] || EXTRA_BOXES[key]?.name || TABS.find(([k]) => k === key)?.[1] || key);
// A smart label's leading emoji, if it has one, and its name without it.
const EMOJI_START = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u;
const splitEmoji = (name) => { const m = String(name).match(EMOJI_START); return m ? [m[1], name.slice(m[0].length)] : ['', name]; };

function renderTabs(groups) {
  const counts = { all: groups.needs_reply.length + groups.todo.length + groups.waiting.length + groups.fyi.length + groups.promotion.length, ...Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])) };
  morph($('#tabs'), TABS.map(([key, label]) =>
    el('button', { type: 'button', role: 'tab', id: `tab-${key}`, 'aria-selected': String(ui.tab === key), 'aria-controls': 'main', tabindex: ui.tab === key ? '0' : '-1',
      class: ui.tab === key ? 'tab on' : 'tab', onclick: () => { if (ui.tab === key) return; ui.tab = key; renderOverview(); animateIn($('#main')); } },
      label, el('span', { class: 'count num' }, String(counts[key])))));
  if (!FULL) $('#main').setAttribute('aria-labelledby', `tab-${ui.tab}`);
  requestAnimationFrame(() => { if (FULL) return; document.getElementById(`tab-${ui.tab}`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); tabEdges(); });
}

// The tabs sit on one line; fades show when there are more to either side.
function tabEdges() {
  const t = $('#tabs');
  t.classList.toggle('more-left', t.scrollLeft > 2);
  const more = t.scrollLeft + t.clientWidth < t.scrollWidth - 2;
  t.classList.toggle('more-right', more);
  $('#tabs-next').hidden = FULL || !more;
}
$('#tabs-next').addEventListener('click', () => $('#tabs').scrollBy({ left: 160, behavior: 'smooth' }));
$('#tabs').addEventListener('scroll', tabEdges, { passive: true });
// A mouse wheel scrolls the tab row sideways.
$('#tabs').addEventListener('wheel', (e) => {
  const t = e.currentTarget;
  if (t.scrollWidth <= t.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
  t.scrollLeft += e.deltaY;
  e.preventDefault();
}, { passive: false });
addEventListener('resize', tabEdges);

// Apple-style title: once the big date scrolls away, it moves into the title bar. Tap the bar's
// title to go back to the top.
if (!FULL && 'IntersectionObserver' in window) {
  new IntersectionObserver(([e]) => {
    $('#top-date').textContent = new Date().toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
    document.body.classList.toggle('titled', !e.isIntersecting && e.boundingClientRect.top < 60 && !$('#overview').hidden);
  }, { rootMargin: '-56px 0px 0px 0px' }).observe($('#date'));
  $('.brand').addEventListener('click', () => scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
}

function renderOverview() {
  const { state } = ui;
  const now = Date.now();
  const main = $('#main');
  const focusedId = document.activeElement?.closest?.('#main') ? document.activeElement.dataset.id || document.activeElement.getAttribute('href') : null;
  const allGroups = groupItems({ ...state, items: items() }, { now, query: ui.query });
  renderTabs(allGroups);
  // In the full view the inbox has Apple Mail style categories on top.
  const cats = FULL && ui.tab === 'all';
  renderCategories(cats ? allGroups : null);
  const groups = cats ? inCategory(allGroups, ui.cat) : allGroups;
  const fold = !cats || ui.cat === 'everything';
  const running = ui.sorting || ui.status.running;
  $('#loading').hidden = !running;

  const out = [];
  const make = (i) => row(i);
  const t = ui.tab;
  if (t === 'today') out.push(briefCard(groups, now, false));
  else if (briefShowing() && !ui.briefShown) showBriefPopup(groups, now);
  if (state.import?.active) out.push(importBlock(state.import));
  if (!FULL && t === 'all' && !ui.query) { const card = setupCard(); if (card) out.push(card); }
  if (t === 'today') {
    // The brief is the whole view.
  } else if (t === 'newsletters') {
    const block = newslettersBlock(now);
    if (block) out.push(block);
  } else if (t === 'everyone') {
    out.push(everyoneBlock(now));
  } else if (t === 'meetings') {
    out.push(meetingsBlock(now));
  } else if (t === 'promises') {
    const block = promisesBlock(now);
    if (block) out.push(block);
  } else if (t === 'all' && cats && ui.cat === 'everything') {
    // All mail: the newest mail in the inbox in time order, sorted or not.
    if (Date.now() - (ui.recent.at || 0) > 90_000) loadRecent();
    const rows = newestItems(groups).map((i) => row(i, { newest: true }));
    if (rows.length) out.push(section('Newest', rows, { cls: 'first', limit: 50 }));
  } else if (t === 'all') {
    if (groups.needs_reply.length) out.push(section('Needs reply', groups.needs_reply.map(make), { cls: 'first' }));
    if (groups.todo.length) out.push(section('To do', groups.todo.map(make)));
    if (groups.waiting.length) out.push(section('Waiting', groups.waiting.map((w) => waitingRow(w, now))));
    if (groups.fyi.length) out.push(section(cats && ui.cat !== 'everything' && ui.cat !== 'primary' ? CATEGORY_NAMES[ui.cat] : 'FYI', groups.fyi.map(make), { collapsed: fold && !ui.query, limit: fold ? 10 : 50, cls: !groups.needs_reply.length && !groups.todo.length && !groups.waiting.length ? 'first' : '' }));
    if (groups.promotion.length) out.push(section('Promotions', groups.promotion.map(make), { collapsed: fold && !ui.query, limit: fold ? 10 : 50, cls: cats && ui.cat === 'promotions' ? 'first' : '' }));
  } else if (groups[t]) {
    const rows = t === 'waiting' ? groups.waiting.map((w) => waitingRow(w, now)) : groups[t].map(make);
    if (rows.length) out.push(section(boxName(t), rows, { cls: 'first', limit: 50 }));
  } else {
    const list = boxItems({ ...state, items: items() }, t, { now, query: ui.query });
    if (list.length && t === 'screener') out.push(el('p', { class: 'muted small box-note' }, 'These people have never written to you before. Allow brings their mail into your inbox, and Morrow drafts a reply if one is needed. Block keeps it out.'));
    if (list.length && t === 'autoarchived') {
      out.push(el('div', { class: 'box-note row' },
        el('p', { class: 'muted small' }, 'Morrow archived these for you. They are still in Gmail with their labels.'),
        el('button', { type: 'button', class: 'small quiet', onclick: () => putAllBack(list.map((i) => i.id)) }, 'Put all back')));
    }
    const rows = list.map(make);
    if (rows.length) out.push(section(boxName(t), rows, { cls: 'first', limit: 100 }));
  }
  const hasRows = out.some((n) => n.classList?.contains('group') || n.classList?.contains('brief') || n.classList?.contains('empty') || n.dataset?.view);
  if (!hasRows && running) out.push(skeleton());
  else if (!hasRows && !state.import?.active) {
    const [title, text] = ui.query ? ['No matches', `Nothing in the last two weeks matches “${ui.query}”.`]
      : cats && ui.cat !== 'everything' && ui.cat !== 'primary' ? [`Nothing in ${CATEGORY_NAMES[ui.cat]}`, 'Mail sorted here shows up as it comes in.']
        : EMPTY[t] || EMPTY.label;
    out.push(el('section', { class: 'empty' }, el('h2', {}, title), el('p', { class: 'muted' }, text)));
  }
  morph(main, out);
  if (FULL) { if (ui.place === 'settings') renderSettingsRail(); else renderSidebar(allGroups, now); }
  if (focusedId) {
    const back = [...main.querySelectorAll('[data-row]')].find((n) => (n.dataset.id || n.getAttribute('href')) === focusedId);
    back?.focus();
  }
}

// Sorted mail still in the inbox, with the newest unsorted mail from Gmail, newest first.
function newestItems(groups) {
  const sorted = [...groups.needs_reply, ...groups.todo, ...groups.fyi, ...groups.promotion];
  const known = new Set((ui.state.items || []).map((i) => i.id));
  const q = (ui.query || '').toLowerCase();
  const fresh = (ui.recent.rows || []).filter((r) => !known.has(r.id)).map((r) => recentItem(r.id))
    .filter((r) => !q || `${r.from} ${r.fromEmail} ${r.subject} ${r.summary}`.toLowerCase().includes(q));
  return [...sorted, ...fresh].sort((a, b) => (b.wokeAt || b.date || b.at || 0) - (a.wokeAt || a.date || a.at || 0));
}
async function loadRecent(force = false) {
  if (ui.recent.loading || !ui.settings.account) return;
  ui.recent.loading = true;
  ui.recent.at = Date.now();
  const res = await send({ type: 'recentInbox', force });
  ui.recent.loading = false;
  if (res?.ok) ui.recent.rows = res.rows || [];
  if (ui.tab === 'all' && ui.cat === 'everything' && ui.place !== 'settings') renderOverview();
}

const CATEGORY_NAMES = Object.fromEntries(CATEGORIES);
const CAT_ICONS = {
  primary: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4.5 20a7.5 7.5 0 0 1 15 0"/></svg>',
  transactions: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h2.5l2.2 11h10.6L20.5 7H6.3"/><circle cx="9" cy="19.5" r="1.3"/><circle cx="17" cy="19.5" r="1.3"/></svg>',
  updates: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
  promotions: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 12.5V4.5h8l9 9-8 8z"/><circle cx="8" cy="9" r="1.4"/></svg>',
  everything: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 13.5 6 5h12l2.5 8.5V19h-17z"/><path d="M3.5 13.5H9a3 3 0 0 0 6 0h5.5"/></svg>',
};
// The chosen category shows its name; the others show an icon, as in Apple Mail.
function renderCategories(groups) {
  const bar = $('#cats');
  if (!bar) return;
  bar.hidden = !groups;
  if (!groups) return;
  const count = (key) => { const g = inCategory(groups, key); return g.needs_reply.length + g.todo.length + g.fyi.length + g.promotion.length; };
  morph(bar, CATEGORIES.map(([key, name]) => {
    const on = ui.cat === key;
    const b = el('button', { type: 'button', class: `cat${on ? ' on' : ''}`, id: `cat-${key}`, role: 'tab', 'aria-selected': String(on), title: `${name} (${count(key)})`, 'aria-label': `${name}, ${count(key)}`,
      onclick: () => { if (on) return; ui.cat = key; localStorage.setItem('morrow.category', key); renderOverview(); animateIn($('#main')); $('#main').scrollTop = 0; } });
    b.innerHTML = CAT_ICONS[key];
    if (on) b.append(el('span', { class: 'cat-name' }, name));
    return b;
  }));
}

const REFRESH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
function sortWords() {
  const p = ui.state.progress;
  if (ui.waking && (ui.sorting || ui.status.running)) return 'Waking up your model';
  return ui.sorting || ui.status.running ? (p?.total ? `Sorting ${p.done} of ${p.total}` : 'Sorting') : 'Sort now';
}
const PAUSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg>';
const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
function renderPauseButton() {
  const p = $('#pause');
  const paused = !!ui.settings.paused;
  const shape = paused ? 'play' : 'pause';
  if (p.dataset.shape !== shape) { p.innerHTML = paused ? PLAY_ICON : PAUSE_ICON; p.dataset.shape = shape; } // Morrow's own fixed icons.
  p.title = paused ? 'Resume sorting' : 'Pause sorting';
  p.setAttribute('aria-label', p.title);
  p.setAttribute('aria-pressed', String(paused));
  p.classList.toggle('on', paused);
  p.hidden = !ui.settings.account;
}

function renderSortButton() {
  renderPauseButton();
  const b = $('#sort');
  const running = ui.sorting || ui.status.running;
  b.disabled = running;
  b.classList.toggle('busy', running);
  if (FULL) {
    // A quiet round button in the title bar; the words show in the line under the date. The icon
    // is drawn once, so its spin while sorting doesn't start over with every check.
    if (!b.querySelector('svg')) b.innerHTML = REFRESH;
    b.title = running ? sortWords() : 'Sort now: check for new mail';
    b.setAttribute('aria-label', b.title);
    return;
  }
  morph(b, [running ? el('span', { class: 'spin', 'aria-hidden': 'true' }) : null, sortWords()]);
}

// ---------- The email view ----------

function back() {
  if (!ui.view) return;
  const id = ui.view.id;
  ui.view = null;
  $('#detail').hidden = true;
  $('#detail').replaceChildren();
  $('#compose')?.remove();
  $('#overview').hidden = false;
  $('#chat').hidden = !ready();
  if (FULL) { $('#reader-empty').hidden = false; document.body.classList.remove('reading'); }
  else animateIn($('#overview'));
  renderOverview();
  const row = document.querySelector(`#main [data-id="${CSS.escape(id)}"]`);
  (row || $('#search')).focus();
}

async function openEmail(id) {
  const item = itemById(id);
  if (!item) return;
  if (ui.view?.id && ui.view.id !== id) stashEdit();
  ui.view = { id, email: null, loading: true, error: '', summary: '', busy: '', saveState: '', images: false, plain: false };
  ui.opened.add(id);
  if (FULL) {
    $('#reader-empty').hidden = true;
    // On a narrow window the email takes the list's place, with a back button.
    document.body.classList.add('reading');
    renderOverview();
  } else {
    $('#overview').hidden = true;
    $('#chat').hidden = true;
  }
  $('#detail').hidden = false;
  if (!ui.sending) hideToast(); // Undo for an email on its way stays in reach.
  renderDetail();
  animateIn($('#detail'));
  if (FULL) $('.reader').scrollTop = 0;
  else scrollTo(0, 0);
  $('#detail h2')?.focus();
  const res = await send({ type: 'openEmail', id });
  if (ui.view?.id !== id) return;
  ui.view.loading = false;
  if (res?.ok) {
    ui.view.email = res.email;
    ui.view.images = ui.settings.loadImages || (ui.settings.imageSenders || []).includes(String(res.email.fromEmail || '').toLowerCase());
  }
  else ui.view.error = res?.error || 'Morrow could not load this email';
  renderEmailPart();
  // Who else is on the email is known now, for Reply all.
  if (refs.draft && !itemById(id)?.unsorted) renderDraft();
}

function stashEdit() {
  const t = $('#draft-text');
  if (t && ui.view && ui.view.saveState === 'dirty') ui.edits.set(ui.view.id, t.value);
}

const refs = {};

function renderDetail() {
  const v = ui.view;
  const item = itemById(v.id);
  if (!item) return back();
  const d = $('#detail');
  refs.meta = el('div', { class: 'detail-meta' });
  refs.actions = el('div', { class: 'detail-actions' });
  refs.summary = el('section', { class: 'summary-card', 'aria-label': 'Summary' });
  refs.email = el('section', { class: 'email-wrap', 'aria-label': 'Email text', 'aria-busy': 'true' });
  refs.draft = el('section', { class: 'draft', 'aria-label': 'Draft reply' });
  refs.tools = el('div', { class: 'glass tools', role: 'toolbar', 'aria-label': 'Email actions' });
  const when = item.date || item.at;
  d.replaceChildren(
    el('div', { class: 'detail-nav' },
      el('button', { type: 'button', class: 'quiet back', onclick: back, 'aria-label': 'Back to inbox', title: 'Back (Esc)' }, el('span', { 'aria-hidden': 'true' }, '←'), el('span', { class: 'back-text' }, 'Inbox')),
      el('button', { type: 'button', class: 'primary reply-btn', id: 'reply-btn', title: 'Reply (r)', onclick: openReply }, tbIcon('reply'), 'Reply'),
      refs.tools,
      el('span', { class: 'nav-gap' }),
      el('div', { class: 'glass' },
        el('a', { class: 'tb', href: threadLink(item.threadId, ui.settings.account), target: '_blank', rel: 'noopener', title: 'Open in Gmail', 'aria-label': 'Open in Gmail' }, tbIcon('gmail')))),
    el('div', { class: 'detail-head' },
      avatarEl(document, { name: item.from || item.fromEmail, email: item.fromEmail, size: 40, photo: photoFor(item), logo: logoFor(item) }),
      el('div', { class: 'who' }, el('b', {}, item.from || item.fromEmail || 'Unknown sender'), el('span', {}, item.fromEmail || '')),
      el('span', { class: 'when', title: when ? new Date(when).toLocaleString() : '' }, relTime(when))),
    el('h2', { class: 'detail-subject', tabindex: '-1' }, item.subject || '(no subject)'),
    ...[refs.meta, refs.actions, refs.summary, refs.email, FULL || item.unsorted ? null : refs.draft].filter(Boolean));
  // In the full view, the end of the pane says what comes next, so a short email doesn't end in
  // empty space.
  if (FULL) {
    refs.next = el('div', { class: 'up-next-slot' });
    d.append(refs.next);
    renderUpNext();
  }
  // In the full view the email gets the whole pane, and the draft sits in a reply window
  // at the bottom, as in Gmail. It opens small, and r or a click opens it.
  $('#compose')?.remove();
  if (FULL && !item.unsorted) {
    refs.compose = el('div', { class: `compose${ui.composeOpen ? '' : ' min'}${ui.composeBig ? ' big' : ''}`, id: 'compose' }, refs.draft);
    $('.reader').append(refs.compose);
  }
  renderDetailMeta();
  renderSummary();
  renderEmailPart();
  if (!item.unsorted) renderDraft();
}

function chip(text, color, cls = '') {
  return el('span', { class: `chip-label ${cls}` }, color ? el('i', { class: 'dot', style: `background:${color}`, 'aria-hidden': 'true' }) : null, text);
}

// Toolbar icons, drawn like SF Symbols: thin strokes, round ends.
const TB_ICONS = {
  reply: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/></svg>',
  archive: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/></svg>',
  done: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12.5 2.6 2.6L16 9.5"/></svg>',
  snooze: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 1.5M5 4 2.5 6.5M19 4l2.5 2.5"/></svg>',
  move: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  gmail: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg>',
};

// The icons are fixed markup written here, parsed as SVG, never page or email content.
const tbIcon = (name) => document.importNode(new DOMParser().parseFromString(TB_ICONS[name].replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" '), 'image/svg+xml').documentElement, true);

function renderDetailMeta() {
  const item = itemById(ui.view.id);
  if (!item) return;
  const status = statusOf(item);
  if (item.unsorted) {
    morph(refs.meta, el('span', { class: 'chip-label unsorted' }, el('i', { class: 'dot ring', 'aria-hidden': 'true' }), 'Not sorted yet'));
    morph(refs.tools, el('span', { class: 'pop-wrap' }, el('button', { type: 'button', class: 'tb', id: 'move-btn', title: 'Move to… (m)', 'aria-label': 'Move to…', 'aria-haspopup': 'true', 'aria-expanded': 'false', onclick: (e) => { e.stopPropagation(); toggleMove(item.id); } }, tbIcon('move'))));
    morph(refs.actions, []);
    return;
  }
  morph(refs.meta, [
    item.repliedAt && ui.state.waiting?.[item.threadId] ? chip('Replied', colorOf('waiting'), 'status') : chip(STATUS_NAMES[status] || 'Sorted', colorOf(status), 'status'),
    item.smartLabel ? chip(item.smartLabel, '', 'smart') : null,
    item.priority === 'urgent' ? chip('Urgent', '', 'urgent') : null,
    el('button', { type: 'button', class: 'link', id: 'person-rule', onclick: () => personSheet(itemById(item.id) || item) }, 'Rule for this sender'),
  ]);
  const tb = (icon, label, attrs) => el('button', { type: 'button', class: 'tb', title: label, 'aria-label': label.replace(/ \(.\)$/, ''), ...attrs }, tbIcon(icon));
  morph(refs.tools, [
    tb('archive', 'Archive (e)', { onclick: () => archive(item.id) }),
    status === 'needs_reply' || status === 'todo' ? tb('done', 'Mark done (d)', { onclick: () => markDone(item.id) }) : null,
    el('span', { class: 'pop-wrap' }, tb('snooze', item.snoozedUntil ? 'Change snooze (s)' : 'Snooze (s)', { id: 'snooze-btn', 'aria-haspopup': 'true', 'aria-expanded': 'false', onclick: (e) => { e.stopPropagation(); toggleSnooze(item.id); } })),
    el('span', { class: 'pop-wrap' }, tb('move', 'Move to… (m)', { id: 'move-btn', 'aria-haspopup': 'true', 'aria-expanded': 'false', onclick: (e) => { e.stopPropagation(); toggleMove(item.id); } })),
  ]);
  morph(refs.actions, [
    item.snoozedUntil
      ? el('div', { class: 'snooze-banner' },
        el('span', {}, `Snoozed until ${wakeWords(item.snoozedUntil).replace(/^Today, /, 'today at ')}. It comes back to your inbox, unread.`),
        el('button', { type: 'button', class: 'small', onclick: () => unsnoozeItem(item.id) }, 'Unsnooze'))
      : null,
  ]);
}

// The Move menu: one status for the email, with a tick on the one it has now.
function toggleMove(id) {
  const btn = $('#move-btn');
  if (!btn) return;
  if (document.querySelector('.pop')) return closePop();
  const item = itemById(id);
  const status = item?.unsorted ? '' : statusOf(item);
  const pop = el('div', { class: 'pop move-pop', role: 'menu', 'aria-label': 'Move to' },
    el('p', { class: 'pop-title' }, 'Move to'),
    ...STATUS_CHOICES.map((st) => el('button', { type: 'button', role: 'menuitemradio', class: `pop-item seg${status === st ? ' on' : ''}`, 'aria-pressed': String(status === st), 'aria-checked': String(status === st),
      onclick: () => { closePop(); setStatus(id, st); } },
      el('span', { class: 'pop-label' }, el('i', { class: 'dot', style: `background:${colorOf(st)}`, 'aria-hidden': 'true' }), STATUS_NAMES[st]),
      status === st ? el('span', { class: 'tick', 'aria-hidden': 'true' }, '✓') : el('kbd', { 'aria-hidden': 'true' }, String(STATUS_CHOICES.indexOf(st) + 1)))),
    el('p', { class: 'pop-note' }, 'Morrow moves the Gmail label too.'));
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closePop(); btn.focus(); }
    // Like Linear's menus, a number picks the line it labels.
    const n = Number(e.key);
    if (n >= 1 && n <= STATUS_CHOICES.length) { e.preventDefault(); e.stopPropagation(); closePop(); setStatus(id, STATUS_CHOICES[n - 1]); return; }
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && e.target.matches('.pop-item')) {
      e.preventDefault();
      e.stopPropagation();
      const all = [...pop.querySelectorAll('.pop-item')];
      all[(all.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length].focus();
    }
  });
  btn.after(pop);
  btn.setAttribute('aria-expanded', 'true');
  pop.querySelector('.pop-item.on, .pop-item')?.focus();
}

// ---------- Snooze menu ----------

function closePop() {
  document.querySelectorAll('.pop').forEach((n) => n.remove());
  $('#snooze-btn')?.setAttribute('aria-expanded', 'false');
  $('#move-btn')?.setAttribute('aria-expanded', 'false');
}
document.addEventListener('click', (e) => { if (!e.target.closest?.('.pop')) closePop(); });

const pad = (n) => String(n).padStart(2, '0');
const localInput = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function toggleSnooze(id) {
  const btn = $('#snooze-btn');
  if (!btn) return;
  if (document.querySelector('.pop')) return closePop();
  const now = Date.now();
  const input = el('input', { type: 'datetime-local', id: 'snooze-custom', value: localInput(now + DAY), min: localInput(now + 5 * 60e3), 'aria-label': 'Pick a date and time' });
  const custom = () => {
    const at = new Date(input.value).getTime();
    if (!Number.isFinite(at) || at <= Date.now() + 60e3) return toast('Pick a time in the future');
    snoozeItem(id, at);
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); custom(); } });
  const pop = el('div', { class: 'pop', role: 'menu', 'aria-label': 'Snooze until' },
    el('p', { class: 'pop-title' }, 'Snooze until'),
    ...snoozeChoices(now).map((c) => el('button', { type: 'button', role: 'menuitem', class: 'pop-item', 'data-snooze': c.key, onclick: () => snoozeItem(id, c.at) },
      el('span', {}, c.label), el('span', { class: 'muted num' }, wakeWords(c.at, now).replace(/^Today, /, '')))),
    el('div', { class: 'pop-custom' }, input, el('button', { type: 'button', class: 'primary small', onclick: custom }, 'Snooze')));
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closePop(); btn.focus(); }
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && e.target.matches('.pop-item')) {
      e.preventDefault();
      e.stopPropagation();
      const all = [...pop.querySelectorAll('.pop-item')];
      all[(all.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length].focus();
    }
  });
  btn.after(pop);
  btn.setAttribute('aria-expanded', 'true');
  pop.querySelector('.pop-item')?.focus();
}

// ---------- A sheet: a small dialog over the page ----------

function openSheet(title, body, actions) {
  closeSheet();
  const back = el('div', { class: 'sheet-back', onclick: (e) => { if (e.target === back) closeSheet(); } },
    el('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el('h2', {}, title), body, el('div', { class: 'sheet-actions' }, actions)));
  back.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeSheet(); } });
  document.body.append(back);
  back.querySelector('input, select, textarea, button')?.focus();
  return back;
}
function closeSheet() {
  document.querySelector('.sheet-back')?.remove();
}

// "Rule for this sender": set what Morrow always does with mail from one person or company.
function personSheet(item) {
  const email = (item.fromEmail || (String(item.from || '').match(/<([^>]+)>/) || [])[1] || '').toLowerCase();
  const domain = email.split('@')[1] || '';
  const name = String(item.from || '').replace(/<[^>]*>/g, '').replace(/"/g, '').trim();
  const existing = (ui.settings.people || []).find((r) => [email, `@${domain}`, name.toLowerCase()].includes(r.match.toLowerCase()));
  const opts = [email && ['email', email, email], domain && ['domain', `@${domain}`, `Anyone at ${domain}`], !email && name && ['name', name, name]].filter(Boolean);
  const radios = opts.map(([k, v, label], n) => el('label', { class: 'radio' },
    el('input', { type: 'radio', name: 'pmatch', value: v, ...((existing ? existing.match.toLowerCase() === v.toLowerCase() : n === 0) ? { checked: '' } : {}) }), label));
  const status = el('select', { id: 'p-status', 'aria-label': 'Always mark as' },
    ...[['', 'Let Morrow decide'], ...STATUS_CHOICES.map((k) => [k, STATUS_NAMES[k]])].map(([v, t]) => el('option', { value: v, ...(existing?.status === v ? { selected: '' } : {}) }, t)));
  const label = el('select', { id: 'p-label', 'aria-label': 'Smart label' },
    ...[['', 'No fixed label'], ...(ui.settings.smartLabels || []).map((l) => [l.name, l.name])].map(([v, t]) => el('option', { value: v, ...(existing?.smartLabel === v ? { selected: '' } : {}) }, t)));
  const urgent = el('input', { type: 'checkbox', id: 'p-urgent', ...(existing?.urgent ? { checked: '' } : {}) });
  const noDraft = el('input', { type: 'checkbox', id: 'p-nodraft', ...(existing?.noDraft ? { checked: '' } : {}) });
  const note = el('textarea', { id: 'p-note', rows: '3', maxlength: '300', placeholder: 'For example: this is my landlord. Keep replies short and polite.' }, existing?.note || '');
  const save = async () => {
    const match = document.querySelector('input[name=pmatch]:checked')?.value || opts[0]?.[1];
    const rule = { match, status: status.value, smartLabel: label.value, urgent: urgent.checked, noDraft: noDraft.checked, note: note.value.trim() };
    const res = await send({ type: 'addPersonRule', rule });
    if (!res?.ok) return toast(res?.error || 'Morrow could not save that rule');
    closeSheet();
    await load();
    toast('Rule saved. It applies to new mail from them.');
  };
  if (!opts.length) return toast('Morrow could not read who sent this');
  openSheet('Rule for this sender', el('div', { class: 'sheet-body' },
    el('fieldset', {}, el('legend', {}, 'Applies to'), radios),
    el('label', { class: 'field' }, el('span', {}, 'Always mark as'), status),
    el('label', { class: 'field' }, el('span', {}, 'Smart label'), label),
    el('label', { class: 'check' }, el('span', {}, 'Mark as urgent'), urgent),
    el('label', { class: 'check' }, el('span', {}, 'Never write a draft'), noDraft),
    el('label', { class: 'field' }, el('span', {}, 'A note for the AI about this sender'), note),
    el('p', { class: 'muted small' }, 'Applies to new mail. Change or remove it any time in Settings, under Rules.')),
  [el('button', { type: 'button', class: 'quiet', onclick: closeSheet }, 'Cancel'), el('button', { type: 'button', class: 'primary', id: 'p-save', onclick: save }, 'Save rule')]);
}

// ---------- The morning brief ----------

const BRIEF_KEY = 'morrow.briefDay';
// Opens by itself the first time Morrow is opened each day after 5am, and stays until hidden.
function briefShowing() {
  if (ui.briefOpen === undefined && ready()) {
    const d = briefDue(localStorage.getItem(BRIEF_KEY) || '');
    ui.briefOpen = d.due;
    if (d.due) localStorage.setItem(BRIEF_KEY, d.day);
  }
  return !!ui.briefOpen;
}
function dismissBrief() {
  ui.briefOpen = false;
  closeBriefPopup();
  if (ui.tab === 'today') ui.tab = 'all';
  renderOverview();
}

// The morning brief greets you once a day as a pop-up, over the inbox. Today in the sidebar
// shows it again any time.
function showBriefPopup(groups, now) {
  if (!ready() || rv.open || tour.node || ui.place === 'settings' || document.body.classList.contains('in-welcome') || document.querySelector('.sheet-back, .brief-back')) return;
  ui.briefShown = true;
  const card = briefCard(groups, now, true, true);
  card.classList.add('brief-pop');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  // Any choice in it (a count, an email, Start review) closes the pop-up as it goes.
  card.addEventListener('click', (e) => { if (e.target.closest('button, a') && !e.target.closest('.close')) setTimeout(closeBriefPopup); });
  const back = el('div', { class: 'brief-back', onclick: (e) => { if (e.target === back) dismissBrief(); } }, card);
  back.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); dismissBrief(); } });
  document.body.append(back);
  (card.querySelector('#brief-review') || card.querySelector('.close'))?.focus({ preventScroll: true });
}
function closeBriefPopup() {
  document.querySelector('.brief-back')?.remove();
}

// One AI sentence for the day, asked once, never waited on.
function briefLine(b) {
  const day = briefDue('', Date.now()).day;
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem('morrow.briefLine') || '{}'); } catch {}
  if (cache.day === day) return cache.text || '';
  if (ui.briefAsking || ui.status.running || ui.sorting || !b.needsYou || ui.settings.briefAI === false) return '';
  // One line isn't worth waking a rented GPU for.
  if (ownGpu(ui.settings)) return '';
  ui.briefAsking = true;
  localStorage.setItem('morrow.briefLine', JSON.stringify({ day, text: '' }));
  const ask = send({ type: 'ask', question: 'In one short sentence, what matters most in my inbox today?' });
  Promise.race([ask, new Promise((r) => setTimeout(() => r(null), 8000))]).then((res) => {
    const text = res?.ok ? String(res.answer || '').split(/(?<=[.!?])\s/)[0].slice(0, 200) : '';
    localStorage.setItem('morrow.briefLine', JSON.stringify({ day, text }));
    if (text && ui.tab !== 'newsletters') renderOverview();
  });
  return '';
}

function briefCard(groups, now, dismissable, popup = false) {
  const all = { ...ui.state, items: items() };
  const b = briefData(all, { now });
  // "L. Joshua Mill" is greeted as Joshua: an initial isn't a name to greet.
  const first = displayName(ui.settings).split(/\s+/).find((w) => w.replace(/[^\p{L}]/gu, '').length > 1) || '';
  const line = briefLine(b);
  const stat = (n, label, key) => el('button', { type: 'button', class: `stat${n ? '' : ' zero'}`, onclick: () => (FULL ? pick(key) : (ui.tab = key, renderOverview())) },
    el('b', { class: 'num' }, String(n)), el('span', {}, label));
  const extras = [];
  if (b.waiting) extras.push(`Waiting on ${plural(b.waiting, 'reply', 'replies')}.`);
  if (b.wakingToday) extras.push(`${plural(b.wakingToday, 'snoozed email')} ${b.wakingToday === 1 ? 'comes' : 'come'} back today.`);
  const go = (key, text) => el('button', { type: 'button', class: 'link', onclick: () => (FULL ? pick(key) : (ui.tab = key, renderOverview())) }, text);
  const recap = [
    (() => {
      if (ui.settings.meetingBriefs === false || !appOn(ui.settings, 'calendar')) return null;
      loadMeetings();
      const next = meetings.briefs.find((m) => m.start > now - 15 * 60e3);
      return next ? go('meetings', `Next meeting: ${next.title} at ${clock(next.start)}`) : null;
    })(),
    b.promisesDue ? go('promises', `${plural(b.promisesDue, 'promise')} due today`) : null,
    b.autoArchived ? go('autoarchived', `Morrow archived ${plural(b.autoArchived, 'email')} for you`) : null,
    b.screening ? go('screener', `${plural(b.screening, 'new sender')} in the Screener`) : null,
  ].filter(Boolean);
  const tops = b.top.map((id) => itemById(id)).filter(Boolean);
  return el('section', { class: 'brief', 'aria-label': 'Your day' },
    el('div', { class: 'brief-head' },
      el('div', {},
        el('p', { class: 'eyebrow' }, new Date(now).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })),
        el('h2', {}, `${greeting(now)}${first ? `, ${first}` : ''}`)),
      dismissable ? el('button', { type: 'button', class: 'icon-btn close', 'aria-label': 'Hide for today', title: 'Hide for today', onclick: dismissBrief }, '×') : null),
    line ? el('p', { class: 'brief-line' }, line) : null,
    el('div', { class: 'stats' }, stat(b.needsYou, 'need you', 'needs_reply'), stat(b.drafts, b.drafts === 1 ? 'draft ready' : 'drafts ready', 'drafts'), stat(b.urgent, 'urgent', 'urgent')),
    rvCount() ? el('button', { type: 'button', class: 'primary brief-review', id: 'brief-review', onclick: startReview }, 'Start review', el('kbd', {}, 'V')) : null,
    // On top of the inbox the list below already shows the mail, so the card stays short there.
    dismissable && !popup ? null : tops.length ? el('ul', { class: 'mail brief-top' }, tops.map(row)) : el('p', { class: 'muted small' }, 'Nothing needs you right now.'),
    extras.length ? el('p', { class: 'muted small brief-more' }, extras.join(' ')) : null,
    recap.length ? el('p', { class: 'small brief-recap' }, ...recap.flatMap((n, i) => (i ? [' · ', n] : [n]))) : null,
    !FULL ? el('div', { class: 'brief-links' },
      el('button', { type: 'button', class: 'link', onclick: () => { ui.tab = 'snoozed'; renderOverview(); } }, 'Snoozed'),
      el('button', { type: 'button', class: 'link', onclick: () => { ui.tab = 'newsletters'; renderOverview(); } }, 'Newsletters'),
      manyAccounts() ? el('button', { type: 'button', class: 'link', onclick: () => { ui.tab = 'everyone'; renderOverview(); } }, 'All inboxes') : null,
      ui.settings.meetingBriefs !== false && appOn(ui.settings, 'calendar') ? el('button', { type: 'button', class: 'link', onclick: () => { ui.tab = 'meetings'; renderOverview(); } }, 'Meetings') : null,
      ui.settings.promises !== false ? el('button', { type: 'button', class: 'link', onclick: () => { ui.tab = 'promises'; renderOverview(); } }, 'Promises') : null,
      ui.settings.screener ? el('button', { type: 'button', class: 'link', onclick: () => { ui.tab = 'screener'; renderOverview(); } }, 'Screener') : null,
      ui.settings.autoArchive?.on ? el('button', { type: 'button', class: 'link', onclick: () => { ui.tab = 'autoarchived'; renderOverview(); } }, 'Archived for you') : null) : null);
}

// A company's logo for its mail, when the setting is on and the sender isn't one person.
// A person's own photo, from Google Contacts, when Contacts is on and they have one.
const photoFor = (item) => (ui.settings.showLogos === false ? '' : ui.photos[String(item.fromEmail || '').toLowerCase()] || '');
async function loadPhotos() {
  if (!ready() || Date.now() - ui.photosAt < 10 * 60e3) return;
  ui.photosAt = Date.now();
  const res = await send({ type: 'photos' });
  if (res?.ok && res.photos && Object.keys(res.photos).length !== Object.keys(ui.photos).length) {
    ui.photos = res.photos;
    rerender();
    if (rv.open) renderReview();
  }
}
// Any sender at a company's own address gets its logo when there's no photo: a person at
// anthropic.com as much as its notifications. Gmail and other mail providers keep initials.
const logoFor = (item) => (ui.settings.showLogos ? senderDomain(item.fromEmail) : '');

// ---------- Setup card and tour ----------

async function patchSettings(change) {
  const { settings } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...(settings || {}), ...change } });
}

// What a new user may have skipped during setup. The card stays small and goes away when it's done.
function setupLeft() {
  const { settings, state } = ui;
  if (!settings.onboarded || settings.setupHidden || !ready()) return [];
  return [
    !settings.tourDone && { id: 'tour', text: 'Take the tour', run: startTour },
    !settings.voice?.sample && { id: 'voice', text: 'Teach Morrow how you write', run: () => openSettings('voice') },
    !state.import && { id: 'sort', text: 'Sort your older mail', run: () => openWelcome('sort') },
    !Object.values(settings.googleApps || {}).some(Boolean) && { id: 'apps', text: 'Bring in Google apps', run: () => openSettings('apps') },
  ].filter(Boolean);
}
const SETUP_TOTAL = 4;
function setupCard() {
  const left = setupLeft();
  if (!left.length) return null;
  const done = SETUP_TOTAL - left.length;
  return el('section', { class: 'setup-card', id: 'setup-card', 'aria-label': 'Finish setting up' },
    el('div', { class: 'sc-head' },
      el('b', {}, 'Finish setting up'),
      el('span', { class: 'muted small num' }, `${left.length} left`),
      el('button', { type: 'button', class: 'sc-x', 'aria-label': 'Hide this card', title: 'Hide', onclick: () => patchSettings({ setupHidden: true }).then(() => toast('Hidden. You can replay the tour from Settings.')) }, '×')),
    el('span', { class: 'sc-bar', 'aria-hidden': 'true' }, el('i', { style: `width:${Math.round((done / SETUP_TOTAL) * 100)}%` })),
    el('div', { class: 'sc-rows' }, left.map((x) => el('button', { type: 'button', class: 'sc-row', 'data-setup': x.id, onclick: x.run }, el('span', { class: 'sc-dot', 'aria-hidden': 'true' }), el('span', {}, x.text)))));
}

// The tour: a spotlight on the real app, one part at a time.
const tour = { i: 0, stops: [], node: null };
function tourStops() {
  const firstRow = document.querySelector('#main [data-row]');
  const stops = [
    { sel: '#main', title: 'Your inbox, sorted', text: 'Mail that needs you comes first, then To do, Waiting and FYI. Press j and k to move through it, and e to archive.' },
    FULL && { sel: '#sidebar', title: 'Mailboxes', text: 'Jump to Needs reply, Drafts ready, Snoozed, Newsletters and your own labels.' },
    firstRow && { node: firstRow, title: 'Open an email', text: 'You’ll see a short summary. Reply opens the draft: edit it, tap Shorter or Warmer, or say what to change. Nothing goes out until you press Send.' },
    { sel: '#review-btn', title: 'Review one by one', text: 'Go through what needs you one email at a time: keep the draft, mark it done, archive or snooze, each with one key. Press v to start, and ? inside for every key.' },
    { sel: '#ask-form', title: 'Ask or tell Morrow', text: 'Ask what needs you today, or say “archive all promotions”. Type @ to tag people, emails and files.' },
    { sel: '#pause', title: 'Pause and Settings', text: `Pause stops sorting until you resume. ${FULL ? 'Settings sits at the bottom of the left column' : 'Your photo opens Settings'}, or press the comma key, to change your AI or replay this tour.${globalThis.chrome?.morrowDesktop ? ' Morrow also waits in your tray by the clock.' : ''}` },
  ].filter(Boolean);
  return stops.map((s) => ({ ...s, node: s.node || document.querySelector(s.sel) })).filter((s) => s.node && s.node.getClientRects().length);
}
function startTour() {
  endTour(false);
  tour.stops = tourStops();
  if (!tour.stops.length) return;
  tour.i = 0;
  tour.node = el('div', { class: 'tour', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tour-title' },
    el('div', { class: 'tour-spot', 'aria-hidden': 'true' }),
    el('div', { class: 'tour-pop' }));
  document.body.append(tour.node);
  addEventListener('resize', placeTour);
  addEventListener('keydown', tourKeys, true);
  showStop();
}
function showStop() {
  const s = tour.stops[tour.i];
  const last = tour.i === tour.stops.length - 1;
  // Bring the part into view only when it's off screen, so the page doesn't jump.
  const r = s.node.getBoundingClientRect();
  if (r.height < innerHeight && (r.top < 0 || r.bottom > innerHeight)) s.node.scrollIntoView({ block: 'nearest' });
  tour.node.querySelector('.tour-pop').replaceChildren(
    el('span', { class: 'tour-count' }, `${tour.i + 1} of ${tour.stops.length}`),
    el('b', { id: 'tour-title' }, s.title),
    el('p', {}, s.text),
    el('div', { class: 'tour-actions' },
      el('button', { type: 'button', class: 'quiet', id: 'tour-skip', onclick: () => endTour(true) }, last ? '' : 'Skip tour'),
      el('span', { class: 'tour-gap' }),
      tour.i > 0 ? el('button', { type: 'button', id: 'tour-back', onclick: () => { tour.i--; showStop(); } }, 'Back') : null,
      el('button', { type: 'button', class: 'primary', id: 'tour-next', onclick: () => { if (last) endTour(true); else { tour.i++; showStop(); } } }, last ? 'Done' : 'Next')));
  placeTour();
  tour.node.querySelector('#tour-next').focus({ preventScroll: true });
}
function placeTour() {
  if (!tour.node) return;
  const s = tour.stops[tour.i];
  const r = s.node.getBoundingClientRect();
  const W = innerWidth, H = innerHeight, pad = 6;
  const spot = { left: Math.max(4, r.left - pad), top: Math.max(4, r.top - pad) };
  spot.width = Math.min(W - 4, r.right + pad) - spot.left;
  spot.height = Math.min(H - 4, r.bottom + pad) - spot.top;
  Object.assign(tour.node.querySelector('.tour-spot').style, { left: `${spot.left}px`, top: `${spot.top}px`, width: `${spot.width}px`, height: `${spot.height}px` });
  const pop = tour.node.querySelector('.tour-pop');
  const pw = Math.min(300, W - 24), ph = pop.offsetHeight || 170, gap = 14;
  const clampX = (x) => Math.max(12, Math.min(W - pw - 12, x));
  const clampY = (y) => Math.max(12, Math.min(H - ph - 12, y));
  let left, top;
  if (W - (spot.left + spot.width) >= pw + gap + 12) { left = spot.left + spot.width + gap; top = clampY(spot.top); }
  else if (spot.left >= pw + gap + 12) { left = spot.left - pw - gap; top = clampY(spot.top); }
  else if (H - (spot.top + spot.height) >= ph + gap + 12) { left = clampX(spot.left); top = spot.top + spot.height + gap; }
  else if (spot.top >= ph + gap + 12) { left = clampX(spot.left); top = spot.top - ph - gap; }
  else { left = clampX((W - pw) / 2); top = H - ph - 16; }
  Object.assign(pop.style, { left: `${left}px`, top: `${top}px`, width: `${pw}px` });
}
function tourKeys(e) {
  if (!tour.node) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); endTour(true); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); tour.node.querySelector('#tour-next').click(); }
  else if (e.key === 'ArrowLeft' && tour.i > 0) { e.preventDefault(); e.stopPropagation(); tour.i--; showStop(); }
  else if (!['Tab', 'Enter', ' '].includes(e.key)) e.stopPropagation();
}
function endTour(done) {
  if (!tour.node) return;
  tour.node.remove();
  tour.node = null;
  removeEventListener('resize', placeTour);
  removeEventListener('keydown', tourKeys, true);
  if (done && !ui.settings.tourDone) patchSettings({ tourDone: true });
}

// ---------- Review: one email at a time ----------

// A pop-up that walks through what needs you, one email at a time, with a key for each step.
// It opens from the Review button, from the day card, with v, or from the Windows tray.
const rv = { open: false, node: null, queue: [], i: 0, handled: new Map(), undo: [], email: null, showEmail: false, loading: false, busy: '', menu: '', help: false, dirty: false };
const rvItem = () => itemById(rv.queue[rv.i]);
const rvCount = () => reviewQueue({ ...ui.state, items: items() }).length;

function startReview() {
  if (!ready()) return;
  if (rv.open) return rv.node?.querySelector('#review')?.focus({ preventScroll: true });
  endTour(false);
  closeSheet();
  closePop();
  if (ui.view) { stashEdit(); back(); }
  Object.assign(rv, { open: true, queue: reviewQueue({ ...ui.state, items: items() }), i: 0, handled: new Map(), undo: [], help: false, menu: '' });
  rv.node = el('div', { class: 'review-back', onclick: (e) => { if (e.target === rv.node) endReview(); } },
    el('div', { class: 'review', id: 'review', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'review-title', tabindex: '-1' }));
  document.body.append(rv.node);
  document.body.classList.add('in-review');
  addEventListener('keydown', reviewKeys, true);
  rvGo(nextIndex(rv.queue, 0, 1, itemById, rv.handled));
}

function endReview() {
  if (!rv.open) return;
  rvStash();
  rv.open = false;
  rv.node?.remove();
  rv.node = null;
  document.body.classList.remove('in-review');
  removeEventListener('keydown', reviewKeys, true);
  rerender();
  $('#review-btn')?.focus();
}

// Keep what you typed in the draft, so moving on doesn't lose it.
function rvStash() {
  const t = $('#rv-draft');
  const id = rv.queue[rv.i];
  if (t && id && rv.dirty) ui.edits.set(id, t.value);
}

async function rvGo(i) {
  rvStash();
  rv.i = Math.max(0, Math.min(i, rv.queue.length));
  Object.assign(rv, { email: null, showEmail: false, loading: false, busy: '', menu: '', dirty: false });
  const id = rv.queue[rv.i];
  if (id) {
    rv.dirty = ui.edits.has(id);
    ui.opened.add(id);
  }
  renderReview();
  rv.node?.querySelector('#review')?.focus({ preventScroll: true });
  // On a wide screen the email shows beside its draft from the start.
  if (id && rvWide()) rvToggleEmail();
}
const rvWide = () => innerWidth >= 980;
const rvNext = () => rvGo(nextIndex(rv.queue, rv.i + 1, 1, itemById, rv.handled));
function rvBack() {
  const i = nextIndex(rv.queue, rv.i - 1, -1, itemById, rv.handled);
  if (i >= 0) rvGo(i);
}

function renderReview() {
  if (!rv.open || !rv.node) return;
  const box = rv.node.querySelector('#review');
  const pos = reviewPosition(rv.queue, rv.i, itemById, new Set(rv.handled.keys()));
  const item = rvItem();
  const head = el('header', { class: 'rv-head' },
    el('div', { class: 'rv-title' },
      el('h2', { id: 'review-title' }, 'Review'),
      el('span', { class: 'rv-pos muted', id: 'rv-pos' }, item ? `${pos.at} of ${pos.of} · ${plural(pos.left, 'left', 'left')}` : '')),
    el('button', { type: 'button', class: 'icon-btn', id: 'rv-help', title: 'All shortcuts (?)', 'aria-label': 'All shortcuts', 'aria-pressed': String(rv.help), onclick: () => { rv.help = !rv.help; renderReview(); } }, '?'),
    el('button', { type: 'button', class: 'icon-btn', id: 'rv-close', title: 'Leave (Esc)', 'aria-label': 'Leave review', onclick: endReview }, '×'));
  const bar = el('div', { class: 'rv-bar', 'aria-hidden': 'true' }, el('i', { style: `width:${rv.queue.length ? Math.round((Math.min(rv.i, rv.queue.length) / rv.queue.length) * 100) : 100}%` }));
  if (rv.help) {
    morph(box, [head, bar, el('div', { class: 'rv-help' },
      el('p', { class: 'muted small' }, 'Keys work anywhere in Review, except while you type in the draft. There, Ctrl and Enter keeps the draft and moves on, and Esc stops typing.'),
      el('dl', {}, REVIEW_KEYS.map(([k, words]) => [el('dt', {}, el('kbd', {}, k)), el('dd', {}, words)])))]);
    return;
  }
  if (!item) {
    const handled = [...rv.handled.values()];
    const n = (what) => handled.filter((h) => h === what).length;
    const parts = [n('sent') && `${n('sent')} answered`, n('done') && `${n('done')} done`, n('archived') && `${n('archived')} archived`, n('snoozed') && `${n('snoozed')} snoozed`, n('moved') && `${n('moved')} moved`].filter(Boolean);
    morph(box, [head, bar, el('div', { class: 'rv-end' },
      el('img', { class: 'app-mark', src: 'icons/icon128.png', width: '56', height: '56', alt: '' }),
      el('h3', {}, rv.queue.length ? 'You’re all caught up' : 'Nothing needs you'),
      el('p', { class: 'muted' }, rv.queue.length ? (parts.length ? `${parts.join(', ')}. Nice work.` : 'You went through everything.') : 'No replies or to-dos are waiting. New ones show up here after the next check.'),
      el('div', { class: 'rv-end-actions' },
        rv.undo.length ? el('button', { type: 'button', id: 'rv-end-undo', onclick: rvUndo }, 'Undo last') : null,
        rv.queue.length ? el('button', { type: 'button', id: 'rv-again', onclick: () => rvGo(nextIndex(rv.queue, 0, 1, itemById, rv.handled)) }, 'Go through again') : null,
        el('button', { type: 'button', class: 'primary', id: 'rv-finish', onclick: endReview }, 'Close')))]);
    if (!box.contains(document.activeElement)) box.querySelector('#rv-finish').focus({ preventScroll: true });
    return;
  }
  const handled = rv.handled.get(item.id);
  const when = item.date || item.at;
  const status = statusOf(item);
  const card = el('article', { class: 'rv-card', 'aria-label': item.subject || 'Email' },
    el('div', { class: 'rv-from' },
      avatarEl(document, { name: item.from || item.fromEmail, email: item.fromEmail, size: 40, photo: photoFor(item), logo: logoFor(item) }),
      el('div', { class: 'who' }, el('b', {}, item.from || item.fromEmail || 'Unknown sender'), el('span', { class: 'muted small' }, item.fromEmail || '')),
      el('span', { class: 'rv-tags' },
        item.priority === 'urgent' ? chip('Urgent', 'var(--red, #ff453a)') : null,
        chip(STATUS_NAMES[status] || status, colorOf(status)),
        el('span', { class: 'muted small', title: when ? new Date(when).toLocaleString() : '' }, relTime(when)))),
    el('h3', { class: 'rv-subject' }, item.subject || '(no subject)'),
    handled ? el('p', { class: 'rv-handled' }, `${{ done: 'Marked done', archived: 'Archived', snoozed: 'Snoozed', moved: 'Moved', sent: 'Reply sent' }[handled]}.${handled === 'sent' ? '' : ' Press Z to undo.'}`) : null,
    item.summary ? el('p', { class: 'rv-summary' }, item.summary) : null,
    el('div', { class: `rv-main${rv.showEmail ? ' with-email' : ''}` }, rvEmailPart(item), rvDraftPart(item)));
  const upNext = rv.queue.slice(rv.i + 1).map(itemById).filter((i) => i && (rv.handled.has(i.id) ? false : stillOpen(i))).slice(0, 3);
  morph(box, [head, bar,
    el('div', { class: 'rv-scroll' }, card,
      upNext.length ? el('section', { class: 'rv-next', 'aria-label': 'Up next' },
        el('p', { class: 'eyebrow' }, 'Up next'),
        el('ul', {}, upNext.map((n) => el('li', {}, el('b', {}, n.from || n.fromEmail || 'Unknown'), el('span', { class: 'muted' }, n.subject || '(no subject)'))))) : null),
    rvFoot(item)]);
}

// The email itself, as text. It loads only when asked for, so moving on stays quick.
function rvEmailPart(item) {
  const toggle = el('button', { type: 'button', class: 'link', id: 'rv-show', 'aria-expanded': String(rv.showEmail), onclick: rvToggleEmail }, rv.showEmail ? 'Hide the email' : 'Show the whole email', el('kbd', {}, 'V'));
  if (!rv.showEmail) return el('div', { class: 'rv-email' }, toggle);
  const body = rv.loading ? el('div', { class: 'skeleton-block' }, el('span', { class: 'sk sk-line' }), el('span', { class: 'sk sk-line' }), el('span', { class: 'sk sk-line short' }))
    : rv.email?.error ? el('p', { class: 'muted small' }, rv.email.error)
      : rv.email?.html ? rvHtml(rv.email)
        : rv.email ? emailView(document, rv.email) : null;
  return el('div', { class: 'rv-email shown' }, rvWide() ? null : toggle, el('div', { class: 'rv-email-box' }, body));
}
// An HTML email keeps its own layout, in the same locked-down frame as the reading pane.
function rvHtml(e) {
  const trusted = (ui.settings.imageSenders || []).includes(String(e.fromEmail || '').toLowerCase());
  const frame = el('iframe', { class: 'email-frame', title: `Email from ${e.fromName || e.fromEmail || 'sender'}`,
    sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox', referrerpolicy: 'no-referrer', loading: 'eager' });
  frame.srcdoc = emailDocument(new DOMParser().parseFromString(e.html, 'text/html'), { images: !!(ui.settings.loadImages || trusted) });
  frame.addEventListener('load', () => fitFrame(frame));
  const people = [e.to && `To ${e.to}`, e.cc && `Cc ${e.cc}`].filter(Boolean).join(' · ');
  return el('div', { class: 'email html' },
    el('div', { class: 'email-meta' },
      el('p', { class: 'email-from' }, el('b', {}, e.fromName || e.fromEmail || 'Unknown sender'),
        e.fromEmail && e.fromName && e.fromName !== e.fromEmail ? el('span', { class: 'muted' }, ` <${e.fromEmail}>`) : null),
      people ? el('p', { class: 'muted small email-people' }, people) : null),
    el('div', { class: 'frame-wrap' }, frame));
}
async function rvToggleEmail() {
  rv.showEmail = !rv.showEmail;
  if (!rv.open) return;
  const id = rv.queue[rv.i];
  if (rv.showEmail && !rv.email) {
    rv.loading = true;
    renderReview();
    const res = await send({ type: 'openEmail', id });
    if (!rv.open || rv.queue[rv.i] !== id) return;
    rv.loading = false;
    rv.email = res?.ok ? res.email : { error: res?.error || 'Morrow could not load this email' };
  }
  renderReview();
}

function rvDraftPart(item) {
  const busy = !!rv.busy;
  const hasDraft = !!(item.draftId || item.draftText);
  const ask = el('input', { id: 'rv-ask', placeholder: hasDraft ? 'Tell Morrow how to change it' : 'Tell Morrow what to say', 'aria-label': 'Tell Morrow how to write the reply', maxlength: '300', autocomplete: 'off', disabled: busy || undefined });
  const form = el('form', { class: 'rv-ask' }, ask, el('button', { type: 'submit', class: 'primary small', disabled: busy || undefined }, hasDraft ? 'Rewrite' : 'Write'));
  form.onsubmit = (e) => {
    e.preventDefault();
    const words = ask.value.trim();
    if (hasDraft) { if (words) rvRewrite(words); } else rvWrite(words);
  };
  const chips = el('div', { class: 'chips' }, hasDraft
    ? QUICK.map(([label, instruction]) => el('button', { type: 'button', class: 'chip', disabled: busy || undefined, onclick: () => rvRewrite(instruction) }, label))
    : el('button', { type: 'button', class: 'chip', disabled: busy || undefined, onclick: () => rvWrite('') }, busy ? 'Writing…' : 'Write a reply'));
  const parts = [el('div', { class: 'rv-draft-head' }, el('p', { class: 'eyebrow' }, 'Draft reply'),
    el('span', { class: 'muted small', id: 'rv-save' }, busy ? 'Writing…' : rv.busy === '' && rv.dirty ? 'Not saved yet' : hasDraft ? 'Goes out only when you press Send' : ''))];
  if (hasDraft) {
    const text = el('textarea', { id: 'rv-draft', rows: '6', 'aria-label': 'Draft reply text', spellcheck: 'true', disabled: busy || undefined });
    text.value = ui.edits.get(item.id) ?? item.draftText ?? '';
    text.addEventListener('input', () => {
      rv.dirty = true;
      ui.edits.set(item.id, text.value);
      const s = $('#rv-save');
      if (s) s.textContent = 'Not saved yet';
    });
    parts.push(text);
  } else if (!busy) parts.push(el('p', { class: 'muted small' }, 'No draft yet. Write one, or tell Morrow what to say.'));
  if (hasDraft) parts.push(el('div', { class: 'rv-send' },
    el('button', { type: 'button', class: 'primary small', id: 'rv-send', onclick: rvSend, disabled: busy || undefined }, 'Send'),
    el('span', { class: 'muted small' }, `To ${nameAnd(item.from, item.fromEmail || rv.email?.fromEmail)}${item.draftCc ? `, cc ${item.draftCc}` : ''}`)));
  parts.push(chips, form);
  return el('section', { class: `rv-draft${busy ? ' busy' : ''}`, 'aria-label': 'Draft reply' }, parts);
}

async function rvCall(msg, okText) {
  const id = rv.queue[rv.i];
  rv.busy = msg.type;
  renderReview();
  const res = await send(msg);
  if (!rv.open) return;
  rv.busy = '';
  if (res?.ok) {
    ui.edits.delete(id);
    rv.dirty = false;
    toast(okText);
    await load();
  } else toast(res?.error || 'Morrow could not do that');
  if (rv.queue[rv.i] === id) renderReview();
}
const rvRewrite = (instruction) => rvCall({ type: 'redraft', id: rv.queue[rv.i], instruction, previous: $('#rv-draft')?.value }, 'New draft saved to Gmail');
const rvWrite = (words) => rvCall(words ? { type: 'redraft', id: rv.queue[rv.i], instruction: words } : { type: 'draftReply', id: rv.queue[rv.i] }, 'Draft saved to Gmail');

// Send this draft and move on. Undo, or a no from Gmail, brings the email back.
async function rvSend() {
  const item = rvItem();
  const text = $('#rv-draft')?.value ?? '';
  if (!item || rv.busy) return;
  if (!text.trim()) return toast('Write your reply first');
  if (!(await okToSend(text)) || !rv.open || rvItem()?.id !== item.id) return;
  const i = rv.i;
  ui.edits.set(item.id, text);
  rv.dirty = false;
  rv.handled.set(item.id, 'sent');
  rvNext();
  const cc = item.draftCc || '';
  const res = await deliver({ type: 'sendReply', id: item.id, text, cc }, whoOf(item, cc));
  if (res?.sent) {
    showReplied(item.id, res.at);
    sentToast(`Sent to ${whoOf(item, cc)}`);
  } else {
    rv.handled.delete(item.id);
    toast(res?.undone ? 'Not sent. Your reply is still here.' : res?.error || 'Morrow could not send that', undefined, { close: true, stay: !res?.undone });
    if (rv.open) return rvGo(i);
  }
  rerender();
}

// Save what was typed in the draft before moving on. Says so if Gmail said no.
async function rvSaveTyped() {
  const t = $('#rv-draft');
  const id = rv.queue[rv.i];
  if (!t || !rv.dirty || !id) return true;
  const res = await send({ type: 'saveDraft', id, text: t.value });
  if (!res?.ok) { toast(res?.error || 'Morrow could not save the draft'); return false; }
  ui.edits.delete(id);
  rv.dirty = false;
  return true;
}

// Each step changes Gmail the same way the buttons elsewhere do, then moves on. Z puts it back.
async function rvAct(kind, run, undo, words) {
  const item = rvItem();
  if (!item || rv.busy) return;
  const i = rv.i;
  rv.handled.set(item.id, kind);
  rv.undo.push({ id: item.id, i, undo });
  rvNext();
  const res = await act(run.type, item.id, run.patch, { toastText: words, undo: rvUndo, extra: run.extra });
  if (!res?.ok) rv.handled.delete(item.id);
  if (rv.open) renderReview();
}
const rvDone = () => rvAct('done', { type: 'markDone', patch: { done: true, archived: true } }, (id) => act('unarchive', id, { done: false, archived: false }), 'Marked done');
const rvArchive = () => rvAct('archived', { type: 'archive', patch: { archived: true } }, (id) => act('unarchive', id, { archived: false }), 'Archived');
function rvSnooze(choice) {
  rvAct('snoozed', { type: 'snooze', patch: { snoozedUntil: choice.at }, extra: { until: choice.at } }, (id) => act('unsnooze', id, { snoozedUntil: 0 }), `Snoozed until ${wakeWords(choice.at).replace(/^Today, /, '')}`);
}
function rvMove(status) {
  const item = rvItem();
  if (!item) return;
  const prev = statusOf(item);
  if (prev === status) { rv.menu = ''; return renderReview(); }
  rvAct('moved', { type: 'setStatus', patch: { status, done: false } }, (id) => act('setStatus', id, { status: prev }), `Moved to ${STATUS_NAMES[status]}`);
}
async function rvKeep() {
  if (rv.busy) return;
  if (await rvSaveTyped()) rvNext();
}
async function rvUndo() {
  const last = rv.undo.pop();
  if (!last) return toast('Nothing to undo');
  hideToast();
  rv.handled.delete(last.id);
  rvGo(last.i);
  await last.undo(last.id);
  if (rv.open) renderReview();
}

function rvFoot(item) {
  const key = (k, words, onclick, id, cls = '') => el('button', { type: 'button', class: `rv-key ${cls}`, id, onclick, disabled: rv.busy ? true : undefined }, el('kbd', {}, k), words);
  if (rv.menu === 'snooze') {
    return el('footer', { class: 'rv-foot rv-menu', role: 'group', 'aria-label': 'Snooze until' },
      el('span', { class: 'muted small' }, 'Snooze until'),
      snoozeChoices().map((c, n) => key(String(n + 1), c.label, () => rvSnooze(c), `rv-snooze-${c.key}`)),
      key('Esc', 'Cancel', () => { rv.menu = ''; renderReview(); }, 'rv-menu-cancel', 'quiet'));
  }
  if (rv.menu === 'move') {
    const now = statusOf(item);
    return el('footer', { class: 'rv-foot rv-menu', role: 'group', 'aria-label': 'Move to' },
      el('span', { class: 'muted small' }, 'Move to'),
      STATUS_CHOICES.map((st, n) => key(String(n + 1), STATUS_NAMES[st], () => rvMove(st), `rv-move-${st}`, now === st ? 'on' : '')),
      key('Esc', 'Cancel', () => { rv.menu = ''; renderReview(); }, 'rv-menu-cancel', 'quiet'));
  }
  return el('footer', { class: 'rv-foot', role: 'toolbar', 'aria-label': 'Review actions' },
    key('K', 'Back', rvBack, 'rv-back', 'quiet'),
    key('J', 'Skip', rvNext, 'rv-skip', 'quiet'),
    el('span', { class: 'rv-gap' }),
    el('a', { class: 'rv-key quiet', id: 'rv-gmail', href: threadLink(item.threadId, ui.settings.account), target: '_blank', rel: 'noopener' }, el('kbd', {}, 'O'), 'Gmail'),
    key('M', 'Move', () => { rv.menu = 'move'; renderReview(); }, 'rv-move'),
    key('S', 'Snooze', () => { rv.menu = 'snooze'; renderReview(); }, 'rv-snooze'),
    key('E', 'Archive', rvArchive, 'rv-archive'),
    key('D', 'Done', rvDone, 'rv-done'),
    key('⏎', item.draftId || item.draftText ? 'Keep draft' : 'Next', rvKeep, 'rv-keep', 'primary'));
}

function reviewKeys(e) {
  if (!rv.open) return;
  // Settings and the welcome sit above Review: leave their keys alone.
  if (ui.place === 'settings' || document.body.classList.contains('in-welcome') || document.querySelector('.sheet-back')) return;
  const t = e.target;
  const typing = t instanceof HTMLElement && (t.matches('input, textarea, select') || t.isContentEditable);
  e.stopPropagation();
  if (typing) {
    if (e.key === 'Escape') { e.preventDefault(); t.blur(); rv.node.querySelector('#review').focus({ preventScroll: true }); }
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && t.id === 'rv-draft') { e.preventDefault(); rvKeep(); }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === 'Escape') {
    e.preventDefault();
    if (rv.menu) { rv.menu = ''; return renderReview(); }
    if (rv.help) { rv.help = false; return renderReview(); }
    return endReview();
  }
  if (k === '?') { e.preventDefault(); rv.help = !rv.help; return renderReview(); }
  if (rv.help || !rvItem()) {
    if (k === 'z') { e.preventDefault(); rvUndo(); }
    return;
  }
  if (rv.menu && /^[1-9]$/.test(k)) {
    e.preventDefault();
    const n = Number(k) - 1;
    if (rv.menu === 'snooze') { const c = snoozeChoices()[n]; if (c) rvSnooze(c); }
    else if (STATUS_CHOICES[n]) rvMove(STATUS_CHOICES[n]);
    return;
  }
  // Enter on a focused button presses that button, as usual.
  if (k === 'Enter' && t instanceof HTMLElement && t.matches('button, a')) return;
  const run = {
    Enter: rvKeep, d: rvDone, e: rvArchive, j: rvNext, ArrowRight: rvNext, k: rvBack, ArrowLeft: rvBack, z: rvUndo, v: rvToggleEmail,
    s: () => { rv.menu = rv.menu === 'snooze' ? '' : 'snooze'; renderReview(); },
    m: () => { rv.menu = rv.menu === 'move' ? '' : 'move'; renderReview(); },
    o: () => $('#rv-gmail')?.click(),
    r: () => $('#rv-ask')?.focus(),
  }[k];
  if (run) { e.preventDefault(); run(); }
}

// The Review button shows how many emails wait, and is quiet when none do.
function renderReviewButton() {
  const b = $('#review-btn');
  if (!b) return;
  const n = ready() ? rvCount() : 0;
  b.hidden = !ready();
  b.querySelector('.count').textContent = n ? String(n) : '';
  b.classList.toggle('empty', !n);
  $('#new-email').hidden = !ready();
  b.title = n ? `Review ${plural(n, 'email')} one by one (v)` : 'Review: nothing needs you (v)';
}

// ---------- Newsletters ----------

function newslettersBlock(now) {
  const senders = newsletterSenders(items(), { now });
  if (!senders.length) return null;
  const card = (g) => el('li', { class: 'nl', 'data-sender': g.key },
    avatarEl(document, { name: g.name, email: g.email, size: 32, logo: ui.settings.showLogos ? senderDomain(g.email) : '' }),
    el('div', { class: 'nl-text' },
      el('span', { class: 'nl-name' }, g.name),
      el('span', { class: 'muted small num' }, `${plural(g.count, 'email')} in 30 days${g.inInbox ? `, ${g.inInbox} in your inbox` : ''}`)),
    el('div', { class: 'nl-actions' },
      g.unsub?.url ? el('a', { class: 'button small', href: g.unsub.url, target: '_blank', rel: 'noopener noreferrer', title: 'Opens the sender’s own unsubscribe page in a new tab' }, 'Unsubscribe')
        : g.unsub?.mailto ? el('a', { class: 'button small', href: unsubscribeCompose(g.unsub), target: '_blank', rel: 'noopener noreferrer', title: 'Opens an unsubscribe email in Gmail for you to send' }, 'Unsubscribe in Gmail') : null,
      g.inInbox ? el('button', { type: 'button', class: 'small quiet', onclick: () => archiveIds(g.ids, g.name) }, 'Archive all') : null));
  return el('section', { class: 'group first newsletters' },
    el('h2', {}, 'Newsletters', el('span', { class: 'num' }, String(senders.length))),
    el('p', { class: 'muted small nl-note' }, 'Unsubscribe opens the sender’s own page, or an email in Gmail for you to send.'),
    el('ul', { class: 'mail nl-list' }, senders.map(card)));
}

// ---------- All inboxes: every Gmail account in one list ----------
const everyone = { at: 0, loading: false, accounts: [] };
const manyAccounts = () => (ui.settings.accounts || []).length > 1;
async function loadEveryone(force = false) {
  if (everyone.loading || (!force && Date.now() - everyone.at < 60e3)) return;
  everyone.loading = true;
  const res = await send({ type: 'allInboxes' });
  Object.assign(everyone, { loading: false, at: Date.now(), accounts: res?.ok ? res.accounts || [] : [] });
  if (ui.tab === 'everyone') rerender();
}
function everyoneCount(now) {
  loadEveryone();
  return everyone.accounts.reduce((n, a) => n + (a.open ? items() : a.items || []).filter((i) => !i.skipped && !i.archived && !i.done && !i.snoozedUntil && ['needs_reply', 'todo'].includes(i.status) && (i.date || i.at) >= now - 14 * DAY).length, 0);
}
const ACCOUNT_COLORS = ['#0a84ff', '#ff9f0a', '#30d158', '#bf5af2', '#ff375f', '#64d2ff'];
const accountColor = (email) => ACCOUNT_COLORS[Math.max(0, (ui.settings.accounts || []).findIndex((a) => a.email.toLowerCase() === String(email).toLowerCase())) % ACCOUNT_COLORS.length];

// Open an email from any account: another account is opened first, then the email.
async function openFromAccount(email, id) {
  if (String(email).toLowerCase() === String(ui.settings.account).toLowerCase()) return openEmail(id);
  toast(`Opening ${email}…`);
  const res = await send({ type: 'useAccount', email });
  if (!res?.ok) return showNotice(res?.error || 'Morrow could not open that account');
  await load();
  everyone.at = 0;
  if (res.needsAuth) return showNotice(`Sign in to ${email} again in Settings, Gmail.`);
  if (itemById(id)) openEmail(id);
}

function everyoneBlock(now) {
  loadEveryone();
  const live = (i) => !i.skipped && !i.archived && !i.done && !i.snoozedUntil && (i.date || i.at) >= now - 14 * DAY;
  const rows = [];
  for (const a of everyone.accounts) {
    const list = a.open ? items() : (a.items || []).map(tidy);
    for (const i of list.filter(live)) rows.push({ ...i, account: a.email });
  }
  const by = (st) => rows.filter((i) => statusOf(i) === st).sort((x, y) => (y.priority === 'urgent') - (x.priority === 'urgent') || (y.date || y.at) - (x.date || x.at));
  const line = (i) => el('li', {},
    el('button', { type: 'button', class: 'open', 'data-row': '', onclick: () => openFromAccount(i.account, i.id), 'aria-label': `${i.account}. ${i.from}: ${i.subject}` },
      el('span', { class: 'who' }, el('i', { class: 'acct-dot', style: `background:${accountColor(i.account)}`, title: i.account, 'aria-hidden': 'true' }), i.from || 'Unknown sender'),
      el('span', { class: 'when num' }, relTime(i.date || i.at)),
      el('span', { class: 'subject' }, i.priority === 'urgent' ? el('span', { class: 'urgent' }, 'Urgent') : null, i.subject || '(no subject)'),
      i.summary ? el('span', { class: 'summary' }, i.summary) : null,
      el('span', { class: 'item-tags' }, el('span', { class: 'muted' }, i.account), i.draftId ? el('span', { class: 'mark-ok' }, 'Draft ready') : null)));
  const legend = el('p', { class: 'muted small box-note acct-legend' }, ...everyone.accounts.flatMap((a, n) => [n ? ' · ' : '', el('i', { class: 'acct-dot', style: `background:${accountColor(a.email)}`, 'aria-hidden': 'true' }), ` ${a.email}${a.needsAuth ? ' (needs a sign-in)' : ''}`]));
  const parts = [['Needs reply', by('needs_reply')], ['To do', by('todo')], ['FYI', by('fyi')], ['Promotions', by('promotion')]].filter(([, l]) => l.length);
  if (!parts.length) return el('section', { class: 'empty' }, el('h2', {}, everyone.loading || !everyone.at ? 'Gathering your inboxes…' : 'All your inboxes are quiet'), legend);
  return el('div', { 'data-view': 'everyone' }, legend, ...parts.map(([title, l], n) => section(title, l.map(line), { cls: n ? '' : 'first', limit: title === 'FYI' || title === 'Promotions' ? 10 : 30, collapsed: title === 'FYI' || title === 'Promotions' })));
}

// ---------- Meeting briefs ----------
// Before each meeting with other people: who is coming, your latest emails with them, and what
// was said last time, from Granola. Loaded from the worker and kept for a few minutes.
const meetings = { at: 0, loading: false, briefs: [], off: '', error: '' };
async function loadMeetings(force = false) {
  if (meetings.loading || (!force && Date.now() - meetings.at < 5 * 60e3)) return;
  meetings.loading = true;
  const res = await send({ type: 'meetingBriefs' });
  Object.assign(meetings, { loading: false, at: Date.now(), briefs: res?.ok ? res.briefs || [] : [], off: res?.off || '', error: res?.ok ? '' : res?.error || '' });
  if (ui.tab === 'meetings' || ui.tab === 'today') rerender();
}

function meetingCard(b, now) {
  const mins = Math.round((b.start - now) / 60e3);
  const when = mins <= 0 ? 'Now' : mins < 60 ? `In ${mins} min` : clock(b.start);
  return el('section', { class: 'meeting' },
    el('div', { class: 'meeting-head' },
      el('p', { class: 'eyebrow' }, `${when} · ${clock(b.start)} to ${clock(b.end)}`),
      el('h3', {}, b.title)),
    el('p', { class: 'muted small' }, `With ${b.people.map((p) => p.name || p.email).slice(0, 5).join(', ')}${b.people.length > 5 ? ` and ${b.people.length - 5} more` : ''}`),
    b.emails.length
      ? el('ul', { class: 'mail meeting-mail' }, b.emails.map((e) => el('li', {},
        e.id && itemById(e.id)
          ? el('button', { type: 'button', class: 'open', 'data-row': '', onclick: () => openEmail(e.id) }, el('span', { class: 'who' }, e.from || ''), el('span', { class: 'when num' }, relTime(e.date)), el('span', { class: 'subject' }, e.subject || '(no subject)'), e.summary ? el('span', { class: 'summary' }, e.summary) : null)
          : el('a', { class: 'open', 'data-row': '', href: threadLink(e.threadId, ui.settings.account), target: '_blank', rel: 'noopener' }, el('span', { class: 'who' }, e.from || ''), el('span', { class: 'when num' }, relTime(e.date)), el('span', { class: 'subject' }, e.subject || '(no subject)'), e.summary ? el('span', { class: 'summary' }, e.summary) : null))))
      : el('p', { class: 'muted small' }, 'No recent emails with them in Morrow.'),
    b.lastNote
      ? el('div', { class: 'meeting-note' }, el('p', { class: 'eyebrow' }, `Last time, from Granola: ${b.lastNote.title}`), el('p', { class: 'note-text' }, b.lastNote.summary))
      : b.granola ? el('p', { class: 'muted small' }, 'No Granola notes from an earlier meeting with them.') : null);
}

function meetingsBlock(now) {
  loadMeetings();
  const head = el('h2', {}, 'Meetings', el('span', { class: 'num' }, String(meetings.briefs.length)));
  if (meetings.off === 'calendar') return el('section', { class: 'empty' }, el('h2', {}, 'Turn on Google Calendar'), el('p', { class: 'muted' }, 'Meeting briefs read your calendar. Turn on Calendar in Settings, Google apps.'), el('button', { type: 'button', onclick: () => openSettings('apps') }, 'Open Google apps'));
  if (meetings.off === 'briefs') return el('section', { class: 'empty' }, el('h2', {}, 'Meeting briefs are off'), el('p', { class: 'muted' }, 'Turn them on in Settings, Google apps.'));
  if (meetings.error) return el('section', { class: 'empty' }, el('h2', {}, 'Morrow could not read your calendar'), el('p', { class: 'muted' }, meetings.error));
  if (!meetings.briefs.length) return el('section', { class: 'empty' }, el('h2', {}, meetings.loading || !meetings.at ? 'Looking at your calendar…' : 'No meetings with others in the next day'), el('p', { class: 'muted' }, 'A brief shows up here for each meeting with other people, with your latest emails with them.'));
  return el('section', { class: 'group first meetings' }, head, ...meetings.briefs.map((b) => meetingCard(b, now)));
}

// What you promised in mail you sent, and what people asked of you by a date, soonest first.
function promisesBlock(now) {
  const list = openPromises({ ...ui.state, items: items() }, now);
  if (!list.length) return null;
  const line = (p) => {
    const due = p.due ? dueWords(p.due, now) : 'No date';
    const late = /^Overdue|today/.test(due);
    const to = (p.to || '').replace(/<[^>]+>/g, '').replace(/"/g, '').split(',')[0].trim();
    return el('li', { class: 'promise' },
      p.kind === 'asked'
        ? el('button', { type: 'button', class: 'open', 'data-row': '', onclick: () => openEmail(p.itemId) },
          el('span', { class: 'who' }, `${p.from || 'Someone'} asked`),
          el('span', { class: `when num${late ? ' late' : ''}` }, due),
          el('span', { class: 'subject' }, p.what || p.subject || ''))
        : el('a', { class: 'open', 'data-row': '', href: threadLink(p.threadId, ui.settings.account), target: '_blank', rel: 'noopener', title: 'Open in Gmail' },
          el('span', { class: 'who' }, to ? `You told ${to}` : 'You promised'),
          el('span', { class: `when num${late ? ' late' : ''}` }, due),
          el('span', { class: 'subject' }, p.what),
          p.subject ? el('span', { class: 'summary' }, p.subject) : null),
      el('button', { type: 'button', class: 'small quiet promise-done', onclick: () => promiseDone(p) }, 'Done'));
  };
  return el('section', { class: 'group first promises' },
    el('h2', {}, 'Promises', el('span', { class: 'num' }, String(list.length))),
    el('p', { class: 'muted small box-note' }, 'What you said you would do in mail you sent, and what people asked of you by a date.'),
    el('ul', { class: 'mail' }, list.map(line)));
}

async function promiseDone(p) {
  if (p.kind === 'asked') return markDone(p.itemId);
  ui.state.promises = (ui.state.promises || []).map((x) => (x.id === p.id ? { ...x, done: true } : x));
  toast('Ticked off', async () => { await send({ type: 'promiseDone', id: p.id, done: false }); await load(); });
  rerender();
  await send({ type: 'promiseDone', id: p.id });
  await load();
}

function renderSummary() {
  const item = itemById(ui.view.id);
  if (ui.view.busy === 'translate' || ui.view.translation) {
    refs.summary.replaceChildren(
      el('p', { class: 'eyebrow' }, 'Translation'),
      ui.view.busy === 'translate' ? el('p', { class: 'muted' }, 'Translating…') : el('p', { class: 'translation' }, ui.view.translation),
      ui.view.translation ? el('button', { type: 'button', class: 'link small', onclick: () => { ui.view.translation = ''; renderSummary(); } }, 'Hide translation') : null);
    return;
  }
  const text = ui.view.summary || item?.summary || '';
  refs.summary.replaceChildren(
    el('p', { class: 'eyebrow' }, ui.view.summary ? 'Summary' : 'In short'),
    ui.view.busy === 'summarize' ? el('p', { class: 'muted' }, 'Summarizing…') : el('p', {}, text || 'No summary yet.'));
}

function renderEmailPart() {
  const v = ui.view;
  if (!v || !refs.email) return;
  refs.email.setAttribute('aria-busy', String(v.loading));
  if (v.loading) refs.email.replaceChildren(el('div', { class: 'skeleton-block' }, el('span', { class: 'sk sk-line' }), el('span', { class: 'sk sk-line' }), el('span', { class: 'sk sk-line short' })));
  else if (v.error) refs.email.replaceChildren(el('p', { class: 'muted' }, v.error));
  else if (v.email.html && !v.plain) refs.email.replaceChildren(htmlView(v));
  else refs.email.replaceChildren(...[emailView(document, v.email), v.email.html ? el('button', { type: 'button', class: 'link view-switch', onclick: () => { v.plain = false; renderEmailPart(); } }, 'Show the original layout') : null].filter(Boolean));
  refs.email.classList.toggle('has-html', !!(v.email?.html && !v.plain && !v.loading && !v.error));
}

// An HTML email in a sandboxed frame: no scripts, and nothing loads from outside until the person
// asks for pictures. The frame grows to fit, and wide layouts shrink to the panel's width.
function htmlView(v) {
  const e = v.email;
  const remote = hasRemoteImages(e.html);
  const trusted = (ui.settings.imageSenders || []).includes(String(e.fromEmail || '').toLowerCase());
  const doc = new DOMParser().parseFromString(e.html, 'text/html');
  const frame = el('iframe', { class: 'email-frame', title: `Email from ${e.fromName || e.fromEmail || 'sender'}`,
    sandbox: 'allow-same-origin allow-popups allow-popups-to-escape-sandbox', referrerpolicy: 'no-referrer', loading: 'eager' });
  frame.srcdoc = emailDocument(doc, { images: !!v.images });
  frame.addEventListener('load', () => fitFrame(frame));
  const people = [e.to && `To ${e.to}`, e.cc && `Cc ${e.cc}`].filter(Boolean).join(' · ');
  return el('div', { class: 'email html' },
    el('div', { class: 'email-meta' },
      el('p', { class: 'email-from' }, el('b', {}, e.fromName || e.fromEmail || e.from || 'Unknown sender'),
        e.fromEmail && e.fromName && e.fromName !== e.fromEmail ? el('span', { class: 'muted' }, ` <${e.fromEmail}>`) : null),
      people ? el('p', { class: 'muted small email-people' }, people) : null),
    el('div', { class: 'image-bar' },
      remote && !v.images
        ? [el('span', { class: 'muted small' }, 'Pictures are off, so the sender can’t tell you opened this.'),
          el('button', { type: 'button', class: 'small', id: 'show-images', onclick: () => { v.images = true; renderEmailPart(); } }, 'Show images')]
        : ui.settings.loadImages ? [el('span', { class: 'spacer' })]
        : [el('span', { class: 'muted small' }, remote ? (trusted ? 'Pictures always load from this sender.' : 'Pictures are on for this email.') : ''),
          remote && e.fromEmail ? el('button', { type: 'button', class: 'link', id: 'always-images', onclick: () => imageSender(e.fromEmail, !trusted) }, trusted ? 'Ask first next time' : 'Always for this sender') : null],
      el('button', { type: 'button', class: 'link', id: 'plain-text', onclick: () => { v.plain = true; renderEmailPart(); } }, 'Plain text')),
    el('div', { class: 'frame-wrap' }, frame));
}

async function imageSender(email, on) {
  const res = await send({ type: 'imageSender', email, on });
  if (!res?.ok) return toast(res?.error || 'Morrow could not save that');
  const key = String(email).toLowerCase();
  const rest = (ui.settings.imageSenders || []).filter((x) => x !== key);
  ui.settings = { ...ui.settings, imageSenders: on ? [...rest, key] : rest };
  if (ui.view) ui.view.images = on;
  renderEmailPart();
  toast(on ? 'Pictures from this sender will load on their own' : 'Morrow will ask first next time');
}

// The colour an email paints behind itself: a wrapper that spans the width (most designed emails
// have one), else its page. A wrapper's colour is given to the page too, so no white edge shows.
function emailBackground(d) {
  const view = d.defaultView;
  const seen = (c) => c && c !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(c);
  const full = (d.body?.clientWidth || 0) * 0.9;
  const kids = [...(d.body?.children || [])].filter((n) => !/^(STYLE|SCRIPT|META|LINK|TITLE)$/.test(n.tagName));
  const wrap = kids.length <= 3 ? kids.find((n) => n.getBoundingClientRect().width >= full) : null;
  const inner = wrap && view.getComputedStyle(wrap).backgroundColor;
  if (seen(inner)) {
    d.body.style.backgroundColor = inner;
    d.documentElement.style.backgroundColor = inner;
    return inner;
  }
  for (const n of [d.body, d.documentElement]) {
    const c = n && view.getComputedStyle(n).backgroundColor;
    if (seen(c)) return c;
  }
  return '';
}

function fitFrame(frame) {
  const d = frame.contentDocument;
  if (!d?.documentElement) return;
  const bg = emailBackground(d);
  if (bg) { frame.style.background = bg; if (frame.parentElement?.classList.contains('frame-wrap')) frame.parentElement.style.background = bg; }
  const fit = () => {
    const root = d.documentElement;
    root.style.zoom = '';
    const wide = root.scrollWidth;
    const room = frame.clientWidth;
    if (wide > room + 2) root.style.zoom = String(Math.max(0.4, room / wide));
    const body = d.body || root;
    const height = `${Math.ceil(Math.max(body.scrollHeight, body.offsetHeight) * (Number(root.style.zoom) || 1)) + 2}px`;
    if (frame.style.height !== height) frame.style.height = height;
  };
  // Fitting changes the frame's size, which can resize what the observer watches. Waiting a frame
  // keeps that from looping, which Chrome reports as a ResizeObserver error.
  let queued = false;
  const later = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; fit(); });
  };
  fit();
  new ResizeObserver(later).observe(d.body || d.documentElement);
  d.querySelectorAll('img').forEach((img) => img.addEventListener('load', later, { once: true }));
}

function saveLabel(s) {
  return { dirty: 'Unsaved changes', saving: 'Saving…', saved: 'Saved', writing: 'Writing…' }[s] || '';
}

function renderUpNext() {
  if (!FULL || !ui.view || !refs.next) return;
  const rows = rowsInList().filter((n) => n.dataset.id && itemById(n.dataset.id));
  const at = rows.findIndex((n) => n.dataset.id === ui.view.id);
  const next = at >= 0 ? itemById(rows[at + 1]?.dataset.id) : null;
  morph(refs.next, [next
    ? el('button', { type: 'button', class: 'up-next', id: 'up-next', onclick: () => { stashEdit(); openEmail(next.id); } },
      el('span', { class: 'eyebrow' }, 'Up next'),
      avatarEl(document, { name: next.from || next.fromEmail, email: next.fromEmail, size: 28, photo: photoFor(next), logo: logoFor(next) }),
      el('span', { class: 'up-next-text' }, el('b', {}, next.from || next.fromEmail || 'Unknown sender'), el('span', { class: 'muted' }, next.subject || '(no subject)')),
      el('kbd', { 'aria-hidden': 'true' }, 'J'))
    : el('p', { class: 'up-next-end muted small' }, at >= 0 ? 'That’s the last email in this list.' : '')]);
}

function renderDraft() {
  const v = ui.view;
  const item = itemById(v.id);
  if (!item) return;
  // Checks redraw the page often while Morrow sorts. When nothing the reply window shows has
  // changed, leave it alone, so its buttons don't flicker and nothing you typed is lost.
  const drawn = JSON.stringify([v.id, item.from, item.draftId, item.draftText, v.busy, ui.edits.get(v.id) ?? null, !!ui.composeOpen, !!ui.composeBig, appOn(ui.settings, 'calendar'), v.email?.fromEmail || item.fromEmail, ccOf(v, item), othersOn(v, item)]);
  if (refs.draft.drawn === drawn && refs.draft.childElementCount) return updateSaveState();
  refs.draft.drawn = drawn;
  const asked = $('#ask-morrow')?.value || '';
  const busy = !!v.busy;
  const hasDraft = !!(item.draftId || item.draftText);
  const saveState = el('span', { class: `save-state ${v.saveState}`, id: 'save-state', 'aria-live': 'polite' }, saveLabel(v.busy === 'redraft' || v.busy === 'draft' ? 'writing' : v.saveState));
  const first = String(item.from || '').trim().split(/\s+/)[0] || 'the sender';
  const kids = [FULL
    ? el('div', { class: 'draft-head compose-head' },
      el('button', { type: 'button', class: 'compose-title', id: 'compose-toggle', 'aria-expanded': String(!!ui.composeOpen), onclick: () => setCompose(!ui.composeOpen) },
        el('h3', {}, `Reply to ${first}`),
        el('span', { class: 'compose-sub muted small' }, v.busy === 'send' ? 'Sending…' : hasDraft ? 'Draft ready' : busy ? 'Writing…' : 'No draft yet')),
      saveState,
      el('button', { type: 'button', class: 'compose-btn', id: 'compose-big', title: ui.composeBig ? 'Make smaller' : 'Make bigger', 'aria-label': ui.composeBig ? 'Make the reply window smaller' : 'Make the reply window bigger', onclick: () => setCompose(true, !ui.composeBig) }, ui.composeBig ? '⤡' : '⤢'),
      el('button', { type: 'button', class: 'compose-btn', id: 'compose-min', title: ui.composeOpen ? 'Minimize' : 'Open', 'aria-label': ui.composeOpen ? 'Minimize the reply window' : 'Open the reply window', onclick: () => setCompose(!ui.composeOpen) }, ui.composeOpen ? '–' : '⌃'))
    : el('div', { class: 'draft-head' }, el('h3', {}, 'Draft reply'), saveState)];
  // The box is there with or without a draft, so you can always write the reply yourself.
  const text = el('textarea', { id: 'draft-text', rows: '7', 'aria-label': 'Draft reply text', placeholder: hasDraft ? undefined : v.busy === 'draft' ? 'Writing a reply…' : `Write your reply to ${first}, or let Morrow write it`, spellcheck: 'true', disabled: busy || undefined });
  text.value = ui.edits.get(v.id) ?? item.draftText ?? '';
  if (ui.edits.has(v.id)) v.saveState = 'dirty';
  text.addEventListener('input', () => {
    v.saveState = 'dirty';
    ui.edits.set(v.id, text.value);
    updateSaveState();
  });
  text.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') {
      e.preventDefault();
      saveDraft();
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      sendReply();
    }
  });
  const field = el('div', { class: 'draft-field' }, text);
  attachMention(text, { host: field, placement: 'below', load: (q, show) => { mentionFiles = false; return mentionSources(q, show); }, pick: (it, at, caret) => insertInDraft(text, draftInsert(it), at, caret) });
  kids.push(toLine(v, item, busy), field, el('div', { class: 'draft-foot' },
    el('button', { type: 'button', class: 'primary', id: 'send-draft', title: 'Send (Ctrl+Enter)', onclick: sendReply, disabled: busy || undefined }, v.busy === 'send' ? 'Sending…' : 'Send'),
    el('button', { type: 'button', id: 'save-draft', title: 'Save as a Gmail draft (Ctrl+S)', onclick: saveDraft, disabled: busy || undefined }, 'Save draft'),
    hasDraft ? null : el('button', { type: 'button', id: 'write-reply', onclick: writeReply, disabled: busy || undefined }, v.busy === 'draft' ? 'Writing…' : 'Write it for me'),
    appOn(ui.settings, 'calendar') ? el('button', { type: 'button', id: 'suggest-times', disabled: busy || undefined, onclick: suggestTimes, title: 'Add your free times from Google Calendar' }, timesIcon(), 'Suggest times') : null,
    el('span', { class: 'muted small' }, 'Nothing goes out until you press Send.')));
  kids.push(askMorrowBox(item, busy));
  // A redraw while you type keeps your place in the box.
  const held = refs.draft.contains(document.activeElement) && document.activeElement.matches('#draft-text, #ask-morrow') ? document.activeElement : null;
  const place = held && { id: held.id, start: held.selectionStart, end: held.selectionEnd, top: held.scrollTop };
  refs.draft.replaceChildren(...kids);
  const again = place && document.getElementById(place.id);
  if (again && !again.disabled) {
    if (place.id === 'ask-morrow') again.value = asked;
    again.focus({ preventScroll: true });
    again.setSelectionRange(place.start, place.end);
    again.scrollTop = place.top;
  }
  if (asked && $('#ask-morrow')) $('#ask-morrow').value = asked;
  updateSaveState();
}

// ---------- Send ----------
// Only these buttons send. Each one waits a few seconds, with Undo, before the email goes out.

const myOwn = () => [ui.settings.account, ...(ui.settings.aliases || [])].filter(Boolean).map((a) => String(a).toLowerCase());
// Everyone else on the email, for Reply all: not you, and not the sender, who gets the reply anyway.
function othersOn(v, item) {
  if (!v?.email) return '';
  const skip = [...myOwn(), String(v.email.fromEmail || item.fromEmail || '').toLowerCase()];
  return [...new Set(splitAddresses([v.email.to, v.email.cc].filter(Boolean).join(', ')))].filter((a) => !skip.includes(a)).join(', ');
}
const ccOf = (v, item) => v.cc ?? item.draftCc ?? '';

const nameAnd = (name, email) => (name && email && name !== email ? `${name} <${email}>` : email || name || '');
// Who the reply goes to, always in view above the words, with Reply all when others are on it.
function toLine(v, item, busy) {
  const cc = ccOf(v, item);
  const others = othersOn(v, item);
  const to = v.email?.fromEmail || item.fromEmail || '';
  return el('div', { class: 'to-line' },
    el('p', { class: 'small' }, el('span', { class: 'muted' }, 'To '), nameAnd(item.from, to),
      cc ? [el('br'), el('span', { class: 'muted' }, 'Cc '), cc] : null),
    others || cc ? el('button', { type: 'button', class: 'link', id: 'reply-all', disabled: busy || undefined, onclick: () => { v.cc = cc ? '' : others; if (v.saveState !== 'dirty' && item.draftId) { v.saveState = 'dirty'; ui.edits.set(v.id, $('#draft-text')?.value ?? item.draftText ?? ''); } renderDraft(); } }, cc ? 'Reply to sender only' : 'Reply all') : null);
}

// A last look before anything goes out: a blank like [date] is easy to miss in a written draft.
function okToSend(text) {
  const blank = String(text).match(/\[[^\]\n]{2,60}\](?!\()/);
  if (!blank) return Promise.resolve(true);
  return new Promise((done) => {
    const answer = (yes) => { closeSheet(); done(yes); };
    const sheet = openSheet('Send it with a blank in it?', el('p', { class: 'muted' }, `Your email still says “${blank[0]}”.`),
      [el('button', { type: 'button', class: 'primary', onclick: () => answer(false) }, 'Keep writing'), el('button', { type: 'button', class: 'quiet', id: 'send-anyway', onclick: () => answer(true) }, 'Send anyway')]);
    // Esc or a click outside closes the sheet: that means keep writing.
    sheet.addEventListener('click', (e) => { if (e.target === sheet) done(false); });
    sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') done(false); }, true);
  });
}

// Hands an email to the background worker and shows Undo while it waits. The answer says whether
// it was sent, undone or refused.
async function deliver(msg, who) {
  const token = crypto.randomUUID();
  ui.sending = token;
  toast(`Sending to ${who}…`, async () => {
    const r = await send({ type: 'cancelSend', token });
    if (!r?.stopped) toast('Too late to undo. It has gone out.');
  }, { stay: true });
  const res = await send({ ...msg, token });
  if (ui.sending === token) { ui.sending = ''; hideToast(); }
  return res;
}

// How a send ended. Good news waits its turn: it never covers Undo for a newer email on its way.
function sentToast(text) {
  if (!ui.sending) toast(text);
}

// What the list shows straight away after a reply went out. load() drops it once Morrow's own
// record says the same.
function showReplied(id, at) {
  const item = itemById(id);
  ui.edits.delete(id);
  ui.patches.set(id, { draftId: '', draftText: '', draftCc: '', repliedAt: at, ...(item?.status === 'needs_reply' ? { status: 'fyi' } : {}) });
}
const whoOf = (item, cc = '') => { const n = cc ? parseRecipients(cc).length : 0; return `${item.from || item.fromEmail || 'the sender'}${n ? ` and ${plural(n, 'other')}` : ''}`; };

async function sendReply() {
  const v = ui.view;
  const item = v && itemById(v.id);
  const text = $('#draft-text')?.value ?? '';
  if (!item || v.busy) return;
  if (!text.trim()) { toast('Write your reply first'); return $('#draft-text')?.focus(); }
  const cc = ccOf(v, item);
  if (!(await okToSend(text)) || ui.view !== v || v.busy) return;
  v.busy = 'send';
  ui.edits.set(v.id, text);
  renderDraft();
  const res = await deliver({ type: 'sendReply', id: v.id, text, cc }, whoOf(item, cc));
  v.busy = '';
  if (res?.sent) {
    showReplied(v.id, res.at);
    v.saveState = '';
    v.cc = undefined;
    sentToast(`Sent to ${whoOf(item, cc)}`);
    if (ui.view === v && FULL) setCompose(false);
  } else if (res?.undone) toast('Not sent. Your reply is still here.');
  else toast(res?.error || 'Morrow could not send that', undefined, { close: true, stay: true });
  rerender();
  // rerender() leaves the reply window alone while you are in it.
  if (ui.view === v) renderDraft();
}

// ---------- A new email ----------
// What you typed stays until it is sent or saved, so closing the window by accident loses nothing.
const blankMail = () => ({ to: '', cc: '', subject: '', text: '', draftId: '', error: '' });
function newMail() {
  if (!ready() || document.querySelector('.sheet-back')) return;
  const m = (ui.newMail ||= blankMail());
  const people = peopleFromItems(ui.state.items || []).slice(0, 200);
  const error = el('p', { class: 'nm-error small', id: 'nm-error', role: 'alert' }, m.error);
  m.error = '';
  const field = (key, label, attrs = {}) => {
    const n = el('input', { id: `nm-${key}`, 'aria-label': label, placeholder: label, autocomplete: 'off', ...attrs });
    n.value = m[key];
    n.addEventListener('input', () => { m[key] = n.value; error.textContent = ''; });
    return n;
  };
  const text = el('textarea', { id: 'nm-text', rows: '10', 'aria-label': 'Your email', placeholder: 'Write your email', spellcheck: 'true' });
  text.value = m.text;
  text.addEventListener('input', () => { m.text = text.value; error.textContent = ''; });
  const cc = field('cc', 'Cc', { list: 'nm-people', spellcheck: 'false' });
  cc.hidden = !m.cc;
  const addCc = el('button', { type: 'button', class: 'link', id: 'nm-add-cc', onclick: () => { cc.hidden = false; addCc.hidden = true; cc.focus(); } }, 'Add Cc');
  addCc.hidden = !!m.cc;
  const go = el('button', { type: 'button', class: 'primary', id: 'nm-send', title: 'Send (Ctrl+Enter)', onclick: () => sendNewMail((t) => { error.textContent = t; }) }, 'Send');
  const save = el('button', { type: 'button', id: 'nm-save', onclick: async () => {
    try { parseRecipients(m.to); parseRecipients(m.cc); } catch (e) { error.textContent = e.message; return; }
    save.disabled = go.disabled = true;
    const res = await send({ type: 'saveNew', draftId: m.draftId, to: m.to, cc: m.cc, subject: m.subject, text: m.text });
    save.disabled = go.disabled = false;
    if (!res?.ok) { error.textContent = res?.error || 'Morrow could not save the draft'; return; }
    ui.newMail = null;
    closeSheet();
    toast('Saved in Gmail Drafts');
  } }, 'Save draft');
  const sheet = openSheet('New email', el('div', { class: 'sheet-body' },
    el('div', { class: 'nm-to' }, field('to', 'To', { list: 'nm-people', spellcheck: 'false' }), addCc), cc, field('subject', 'Subject', { maxlength: '300' }), text, error,
    el('datalist', { id: 'nm-people' }, people.map((p) => el('option', { value: p.name && p.name !== p.email ? `${p.name.replace(/[",<>]/g, '')} <${p.email}>` : p.email })))),
  [save, go]);
  sheet.querySelector('.sheet').classList.add('wide');
  sheet.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); go.click(); } });
}

async function sendNewMail(say) {
  const m = ui.newMail;
  if (!m) return;
  let to;
  try {
    to = parseRecipients(m.to);
    parseRecipients(m.cc);
  } catch (e) { return say(e.message); }
  if (!to.length) return say('Add who this goes to');
  if (!m.text.trim()) return say('Write your email first');
  closeSheet();
  if (!(await okToSend(m.text))) return newMail();
  ui.newMail = null;
  const res = await deliver({ type: 'sendNew', draftId: m.draftId, to: m.to, cc: m.cc, subject: m.subject, text: m.text }, `${to[0].name || to[0].email}${to.length > 1 ? ` and ${plural(to.length - 1, 'other')}` : ''}`);
  if (res?.sent) return sentToast('Sent');
  // Undone or refused: the window comes back as it was, unless another email was started since.
  m.draftId = res?.draftId || m.draftId;
  m.error = res?.undone ? '' : res?.error || 'Morrow could not send that';
  if (ui.newMail) return toast(m.error || 'Not sent. That email is saved in Gmail Drafts.', undefined, { close: true, stay: true });
  ui.newMail = m;
  if (document.querySelector('.sheet-back') || rv.open) return toast('Not sent. Press New email to carry on with it.');
  newMail();
}

// ---------- @ tags and free times ----------

// The reply window in the full view: open or small, and normal or big. It keeps its state as you
// move between emails.
function setCompose(open, big = ui.composeBig) {
  ui.composeOpen = !!open;
  ui.composeBig = !!big && !!open;
  if (!ui.view || !refs.compose) return;
  renderDraft();
  refs.compose.className = `compose${ui.composeOpen ? '' : ' min'}${ui.composeBig ? ' big' : ''}`;
  if (ui.composeOpen) ($('#draft-text') || $('#ask-morrow'))?.focus({ preventScroll: true });
  else $('#compose-toggle')?.focus({ preventScroll: true });
}

// The Reply button and r: the reply window in the full view, the draft under the email in the
// side panel. An email Morrow hasn't sorted yet goes to Needs reply first.
async function openReply() {
  const id = ui.view?.id;
  if (!id || !itemById(id)) return;
  if (itemById(id).unsorted) {
    await adopt(id, 'needs_reply');
    if (ui.view?.id !== id || itemById(id)?.unsorted) return;
  }
  if (FULL) return setCompose(true);
  refs.draft.scrollIntoView({ block: 'center' });
  ($('#draft-text') || $('#ask-morrow'))?.focus({ preventScroll: true });
}

const timesIcon = () => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('ic');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5V12l3 2');
  svg.append(p);
  return svg;
};

// Free times are read once and kept a few minutes.
let timesCache = null;
async function freeTimes() {
  if (!appOn(ui.settings, 'calendar')) return { times: [] };
  if (timesCache && Date.now() - timesCache.at < 5 * 60000) return timesCache;
  const res = await send({ type: 'freeTimes', minutes: 30 });
  if (!res?.ok) return { times: [], error: res };
  timesCache = { at: Date.now(), times: res.times || [] };
  return timesCache;
}

const noteOf = (res) => (res && res.ok === false && res.code !== 'off' && res.code !== 'paced' ? { text: res.error, link: res.link || '' } : null);

// What the @ menu can show: Morrow's own items at once, then Contacts, Drive and Calendar if on.
let mentionTimer;
// Calendar events for the @ menu, read once and kept a few minutes.
let eventsCache = null;
async function upcomingEvents() {
  if (!appOn(ui.settings, 'calendar')) return [];
  if (eventsCache && Date.now() - eventsCache.at < 5 * 60000) return eventsCache.events;
  const res = await send({ type: 'upcomingEvents' });
  eventsCache = { at: Date.now(), events: res?.ok ? res.events || [] : [] };
  return eventsCache.events;
}

// Files picked from the computer in this session, so they can be tagged again.
const pickedDocs = [];
let mentionFiles = false;
function mentionSources(query, show) {
  const items = ui.state.items || [];
  // Files from the computer go to the AI with the question, so they are offered in Ask only.
  const local = { people: peopleFromItems(items), emails: emailsFromItems(items), labels: labelsFrom(ui.settings), files: [], attachments: mentionFiles ? attachmentsFromItems(items) : [], docs: mentionFiles ? pickedDocs : [], canPickFile: mentionFiles, events: eventsCache?.events || [], notes: [], times: appOn(ui.settings, 'calendar') ? timesCache?.times || [] : [] };
  show({ groups: suggest(query, local) });
  const s = ui.settings;
  const wants = { contacts: appOn(s, 'contacts') && query.length > 0, drive: appOn(s, 'drive'), calendar: appOn(s, 'calendar') && !timesCache, events: appOn(s, 'calendar') && !eventsCache, notes: !!s.granolaKey && mentionFiles };
  if (!Object.values(wants).some(Boolean)) return;
  clearTimeout(mentionTimer);
  return new Promise((done) => {
    mentionTimer = setTimeout(async () => {
      const [people, files, times, events, notes] = await Promise.all([
        wants.contacts ? send({ type: 'searchPeople', query }) : null,
        wants.drive ? send({ type: 'searchFiles', query }) : null,
        wants.calendar ? freeTimes() : null,
        wants.events ? upcomingEvents() : null,
        wants.notes ? send({ type: 'searchNotes', query }) : null,
      ]);
      const known = new Set(local.people.map((p) => p.email));
      const more = (people?.people || []).filter((p) => !known.has(p.email));
      const merged = { ...local, people: [...local.people, ...more], files: files?.files || [], times: times?.times || local.times, events: events || local.events, notes: notes?.notes || [] };
      show({ groups: suggest(query, merged), note: noteOf(people) || noteOf(files) || noteOf(times?.error) || noteOf(notes) });
      done();
    }, 180);
  });
}

// Put text where the @query was, as the user's own edit.
function insertInDraft(text, insert, at, caret) {
  if (!insert) return;
  const out = replaceAt(text.value, at, caret, insert);
  text.value = out.text;
  text.setSelectionRange(out.caret, out.caret);
  text.dispatchEvent(new Event('input', { bubbles: true }));
}

async function suggestTimes() {
  const text = $('#draft-text');
  const btn = $('#suggest-times');
  if (!text || !btn) return;
  btn.disabled = true;
  const res = await freeTimes();
  btn.disabled = false;
  if (res.error) return toast(res.error.link ? `${res.error.error}. Open Settings, Google apps.` : res.error.error || 'Morrow could not read your calendar');
  if (!res.times.length) return toast('No open half hours in the next five working days');
  const caret = text.selectionEnd ?? text.value.length;
  const before = text.value.slice(0, caret);
  const lines = res.times.map((t) => `- ${t}`).join('\n');
  const lead = before && !before.endsWith('\n') ? '\n' : '';
  const out = `${before}${lead}${lines}\n`;
  text.value = out + text.value.slice(caret);
  text.setSelectionRange(out.length, out.length);
  text.dispatchEvent(new Event('input', { bubbles: true }));
  text.focus();
}

function renderAskTokens() {
  const box = $('#ask-tags');
  if (!box) return;
  box.replaceChildren(...ui.askTokens.map((t, i) => el('span', { class: `tag-chip k-${t.kind}`, title: t.sub || t.label },
    el('span', { class: 'tag-at', 'aria-hidden': 'true' }, '@'),
    el('span', { class: 'tag-text' }, t.label),
    el('button', { type: 'button', class: 'tag-x', 'aria-label': `Remove ${t.label}`, onclick: () => { ui.askTokens.splice(i, 1); renderAskTokens(); $('#ask-input').focus(); } }, '×'))));
  $('#ask-field')?.classList.toggle('has-tags', ui.askTokens.length > 0);
}

// "Choose a file…" in the @ menu: read a PDF, Word, Excel or text file here, in the app, and tag it.
// Its text goes to the AI with the question and is not kept.
function chooseFile() {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept: '.pdf,.docx,.xlsx,.txt,.csv,.md,application/pdf,text/plain,text/csv', hidden: true });
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      input.remove();
      if (!f) return resolve(null);
      if (f.size > 6_000_000) { toast('That file is too big. Pick one under 6 MB.'); return resolve(null); }
      const text = await fileText(new Uint8Array(await f.arrayBuffer()), f.type, f.name).catch(() => '');
      if (!text) { toast(`Morrow couldn’t read the text in ${f.name}`); return resolve(null); }
      const doc = { name: f.name.slice(0, 120), text: text.slice(0, DOC_CHARS) };
      pickedDocs.unshift(doc);
      if (pickedDocs.length > 5) pickedDocs.pop();
      resolve({ kind: 'doc', key: `d:${doc.name}`, label: doc.name, sub: 'From your computer', value: doc });
    }, { once: true });
    document.body.append(input);
    input.click();
  });
}

async function pickForAsk(it, at, caret) {
  if (it.kind === 'doc' && it.value?.pick) {
    const input = $('#ask-input');
    const v = input.value;
    input.value = `${v.slice(0, at.start).replace(/\s+$/, '')} ${v.slice(caret).replace(/^\s+/, '')}`.trim();
    const doc = await chooseFile();
    if (doc && !ui.askTokens.some((t) => t.key === doc.key)) ui.askTokens = [...ui.askTokens, doc].slice(0, 8);
    renderAskTokens();
    input.focus();
    return;
  }
  const input = $('#ask-input');
  const v = input.value;
  const before = v.slice(0, at.start).replace(/\s+$/, '');
  const after = v.slice(caret).replace(/^\s+/, '');
  input.value = before && after ? `${before} ${after}` : before || after;
  const pos = before.length + (before && after ? 1 : 0);
  input.setSelectionRange(pos, pos);
  if (!ui.askTokens.some((t) => t.key === it.key)) ui.askTokens = [...ui.askTokens, it].slice(0, 8);
  renderAskTokens();
}

const askInput = $('#ask-input');
attachMention(askInput, { host: $('#ask-field'), placement: 'above', load: (q, show) => { mentionFiles = true; return mentionSources(q, show); }, pick: pickForAsk });
askInput.addEventListener('keydown', (e) => {
  if (e.key === 'Backspace' && !askInput.value.slice(0, askInput.selectionStart).length && askInput.selectionStart === askInput.selectionEnd && ui.askTokens.length) {
    e.preventDefault();
    ui.askTokens = ui.askTokens.slice(0, -1);
    renderAskTokens();
  }
});

function updateSaveState() {
  const s = $('#save-state');
  if (!s || !ui.view) return;
  const state = ui.view.busy === 'redraft' || ui.view.busy === 'draft' ? 'writing' : ui.view.saveState;
  s.textContent = saveLabel(state);
  s.className = `save-state ${state}`;
}

function askMorrowBox(item, busy) {
  const input = el('input', { id: 'ask-morrow', placeholder: 'Or say what to change', 'aria-label': 'Ask Morrow to change the draft', maxlength: '300', autocomplete: 'off', disabled: busy || undefined });
  const go = el('button', { class: 'primary small', type: 'submit', disabled: busy || undefined }, 'Rewrite');
  const form = el('form', { class: 'ask-morrow' },
    el('p', { class: 'eyebrow' }, 'Ask Morrow'),
    el('div', { class: 'chips' },
      QUICK.map(([label, instruction]) => el('button', { type: 'button', class: 'chip', disabled: busy || undefined, onclick: () => rewrite(instruction) }, label)),
      el('button', { type: 'button', class: 'chip alt', disabled: busy || undefined, onclick: summarizeOne }, 'Summarize'),
      el('button', { type: 'button', class: 'chip alt', disabled: busy || undefined, onclick: translateOne }, 'Translate')),
    el('div', { class: 'row' }, input, go));
  form.onsubmit = (e) => {
    e.preventDefault();
    if (input.value.trim()) rewrite(input.value.trim());
  };
  return form;
}

async function busyCall(kind, msg, done) {
  const v = ui.view;
  v.busy = kind;
  renderDraft();
  if (kind === 'summarize' || kind === 'translate') renderSummary();
  const res = await send(msg);
  if (ui.view !== v) return;
  v.busy = '';
  if (res?.ok) done(res);
  else toast(res?.error || 'Morrow could not do that');
  renderDraft();
  renderSummary();
}

function rewrite(instruction) {
  const id = ui.view.id;
  const previous = $('#draft-text')?.value;
  busyCall('redraft', { type: 'redraft', id, instruction, previous }, () => {
    ui.edits.delete(id);
    ui.view.saveState = '';
    const box = $('#ask-morrow');
    if (box) box.value = '';
    toast('New draft saved to Gmail');
  });
}

function writeReply() {
  const id = ui.view.id;
  // Words already in the box are notes for the reply, not something to throw away.
  if ($('#draft-text')?.value.trim()) return rewrite('Turn my notes into a finished reply.');
  busyCall('draft', { type: 'draftReply', id }, () => {
    ui.edits.delete(id);
    ui.view.saveState = '';
    toast('Draft saved to Gmail');
  });
}

function summarizeOne() {
  busyCall('summarize', { type: 'summarize', id: ui.view.id }, (res) => { ui.view.summary = res.summary; ui.view.translation = ''; });
}

// The email in the user's own language, shown where the summary is. Nothing is saved or sent.
function translateOne() {
  busyCall('translate', { type: 'translate', id: ui.view.id }, (res) => (ui.view.translation = res.text));
}

async function saveDraft() {
  const v = ui.view;
  const t = $('#draft-text');
  if (!v || !t || v.busy) return;
  const text = t.value;
  v.saveState = 'saving';
  updateSaveState();
  const res = await send({ type: 'saveDraft', id: v.id, text, cc: ccOf(v, itemById(v.id) || {}) });
  if (ui.view !== v) return;
  if (res?.ok) {
    // Read the saved draft first, so the box never falls back to what was there before.
    await load();
    if (ui.view !== v) return;
    const box = $('#draft-text');
    if (!box || box.value === text) {
      ui.edits.delete(v.id);
      v.saveState = 'saved';
      renderDraft();
    } else v.saveState = 'dirty';
  } else {
    v.saveState = 'dirty';
    toast(res?.error || 'Morrow could not save the draft');
  }
  updateSaveState();
}

// ---------- Ask about your inbox ----------

// In the full view Ask sits at the foot of the list, done Linear's way: a card with what you type
// on top and a quiet toolbar under it. Answers show above it in the list column, so nothing floats
// over the reader or the reply window. The side panel keeps its bar.
// Dawn, Morrow's AI mark: a small sun rising over a line, like the logo.
const DAWN_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 17.5h17"/><path d="M7 17.5a5 5 0 0 1 10 0"/><path d="M12 5.5V8M6.2 8.6l1.6 1.6M17.8 8.6l-1.6 1.6"/></svg>';
const SEND_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
const svgIn = (node, markup) => { node.innerHTML = markup; return node; }; // Morrow's own fixed icons.
function buildAskComposer() {
  $('#overview').append($('#chat'));
  // The composer: what you type on top, a quiet toolbar under it, and a round send button.
  const go = $('#ask-go');
  go.setAttribute('aria-label', 'Ask');
  go.title = 'Ask (Enter)';
  svgIn(go, SEND_ICON);
  const at = el('button', { type: 'button', class: 'ask-at', id: 'ask-at', title: 'Tag a person, email, label, file or free times', 'aria-label': 'Tag something with @',
    onclick: () => { const i = $('#ask-input'); i.focus(); i.setRangeText(i.value && !/\s$/.test(i.value.slice(0, i.selectionStart)) ? ' @' : '@', i.selectionStart, i.selectionEnd, 'end'); i.dispatchEvent(new Event('input', { bubbles: true })); } }, '@');
  $('#ask-form').append(el('div', { class: 'ask-tools' }, el('span', { class: 'ask-label' }, svgIn(el('span', { class: 'ask-label-ic', 'aria-hidden': 'true' }), DAWN_ICON), 'Ask Morrow'), at, el('span', { class: 'ask-hint muted small' }, 'Enter to ask'), go));
  $('#ask-input').placeholder = 'Ask or tell Morrow…';
  const typed = () => {
    const has = !!$('#ask-input').value.trim() || ui.askTokens?.length > 0;
    go.classList.toggle('ready', has);
    // Suggestions show only while the box is empty and in use, so the list stays calm.
    $('#chat').classList.toggle('typed', has);
  };
  $('#ask-input').addEventListener('input', typed);
  $('#ask-form').addEventListener('submit', () => setTimeout(typed));
}
// The a key, and the r key on the list, go to the Ask box. On a narrow window the open email
// covers the list, so it steps back to the list first.
function focusAsk() {
  if (FULL && ui.view && !$('#ask-input').offsetParent) { stashEdit(); back(); }
  $('#ask-input').focus();
}

function renderChat() {
  const log = $('#chat-log');
  const all = ui.state.items || [];
  // Redrawing the chat (each step Ask takes, a status check) keeps your place when you've scrolled
  // up to read. It moves to the newest message only when you were already there or asked something new.
  const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  const keepTop = log.scrollTop;
  const grew = ui.chat.length !== ui.chatDrawn;
  ui.chatDrawn = ui.chat.length;
  $('#ask-form').classList.toggle('thinking', ui.chat.some((t) => t.pending || t.action?.state === 'running'));
  // Only a turn that is new slides in; redrawing the chat after an action doesn't replay it.
  log.replaceChildren(...ui.chat.map((t) => el('div', { class: t.shown ? 'turn still' : 'turn' },
    el('p', { class: 'q' }, ...(t.tags || []).map((x) => el('span', { class: `tag-chip in-q k-${x.kind}` }, el('span', { class: 'tag-at', 'aria-hidden': 'true' }, '@'), el('span', { class: 'tag-text' }, x.label))), t.q),
    t.pending ? pendingView(t)
      : t.error ? el('div', { class: 'chat-error' }, el('p', {}, t.error), el('button', { type: 'button', class: 'notice-close', title: 'Dismiss', 'aria-label': 'Dismiss', onclick: () => { ui.chat = ui.chat.filter((x) => x !== t); renderChat(); } }, '×'))
        : answerView(document, t.a, t.ids.map((id) => all.find((i) => i.id === id) || askRef(id)).filter(Boolean), openEmail),
    !t.pending && t.drafts?.length ? draftsCard(t) : null,
    !t.pending && t.steps?.length ? el('p', { class: 'muted ask-steps' }, stepsLine(t.steps)) : null,
    t.action ? actionCard(t, all) : null)));
  for (const t of ui.chat) if (!t.pending) t.shown = true;
  if (ui.chat.length) log.append(el('button', { type: 'button', class: 'link clear', onclick: () => { ui.chat = []; renderChat(); } }, 'Clear'));
  log.hidden = !ui.chat.length;
  $('#chat-suggest').replaceChildren(...(ui.chat.length ? [] : SUGGEST.map((q) => el('button', { type: 'button', class: 'chip', onclick: () => askInbox(q) }, q))));
  log.scrollTop = atEnd || grew ? log.scrollHeight : keepTop;
}

// While Ask works: what it is doing now, and how many steps it has taken.
function pendingView(t) {
  const steps = t.progress || [];
  const now = steps[steps.length - 1];
  return el('p', { class: 'muted thinking' }, el('span', { class: 'spin', 'aria-hidden': 'true' }),
    now ? `${now}…` : 'Looking through your inbox…',
    steps.length > 1 ? el('span', { class: 'ask-count' }, ` Step ${steps.length}`) : null);
}

// The steps Ask took, in a few words: "Searched your mail, read 2 emails, wrote a draft".
const STEP_WORDS = [
  [/^Searching/, 'searched your mail', 'searches of your mail'],
  [/^Reading an email/, 'read an email', 'emails read'],
  [/^Reading the conversation/, 'read a conversation', 'conversations read'],
  [/^Checking your calendar/, 'checked your calendar', 'calendar checks'],
  [/^Finding free times/, 'found free times', 'free time checks'],
  [/^Looking up/, 'looked up a contact', 'contacts looked up'],
  [/Drive$|in Drive/, 'looked in Drive', 'Drive searches'],
  [/^Writing a draft/, 'wrote a draft', 'drafts written'],
  [/^Couldn’t write a draft/, 'couldn’t write a draft', 'drafts that couldn’t be written'],
  [/^Couldn’t (open|search)|^A step didn’t/, 'one step didn’t work', 'steps that didn’t work'],
];
function stepsLine(steps) {
  const parts = [];
  for (const [re, one, many] of STEP_WORDS) {
    const n = steps.filter((x) => re.test(x)).length;
    if (n) parts.push(n === 1 ? one : `${n} ${many}`);
  }
  if (!parts.length) return '';
  const text = parts.join(', ');
  return text[0].toUpperCase() + text.slice(1);
}

// Drafts Ask saved in Gmail. They are only drafts: the user sends them, or not, from Gmail.
function draftsCard(t) {
  const known = (id) => !!itemById(id);
  return el('div', { class: 'act-card act-done still ask-drafts' },
    el('p', { class: 'act-title' }, t.drafts.length === 1 ? 'Draft saved in Gmail' : `${t.drafts.length} drafts saved in Gmail`),
    el('ul', { class: 'act-list' }, ...t.drafts.map((d) => el('li', {},
      known(d.id)
        ? el('button', { type: 'button', class: 'ref', onclick: () => openEmail(d.id) }, el('span', { class: 'ref-who' }, `To ${d.to || 'the sender'}`), el('span', { class: 'ref-subject' }, d.subject || '(no subject)'))
        : el('span', {}, el('span', { class: 'ref-who' }, `To ${d.to || 'the sender'}`), el('span', { class: 'ref-subject' }, d.subject || '(no subject)')),
      d.text ? el('p', { class: 'muted draft-peek' }, d.text.length > 220 ? `${d.text.slice(0, 220)}…` : d.text) : null))),
    el('p', { class: 'muted act-note' }, t.drafts.length === 1 ? 'Not sent. Check it, and send it yourself when it looks right.' : 'Not sent. Check them, and send them yourself when they look right.'));
}

// A command from Ask: Morrow shows what it will do and waits for Confirm. Nothing here sends mail.
const ACTION_WORDS = {
  remove_draft: (n) => [`Remove ${plural(n, 'draft')}`, `Removed ${plural(n, 'draft')}`],
  archive: (n) => [`Archive ${plural(n, 'email')}`, `Archived ${plural(n, 'email')}`],
  mark_done: (n) => [`Mark ${plural(n, 'email')} done`, `Marked ${plural(n, 'email')} done`],
  move: (n, s) => [`Move ${plural(n, 'email')} to ${STATUS_NAMES[s] || s}`, `Moved ${plural(n, 'email')} to ${STATUS_NAMES[s] || s}`],
};

function actionCard(turn, all) {
  const a = turn.action;
  const items = a.ids.map((id) => all.find((i) => i.id === id)).filter(Boolean);
  const [verb] = ACTION_WORDS[a.type](items.length, a.status);
  const shown = items.slice(0, 6);
  const list = el('ul', { class: 'act-list' },
    ...shown.map((i) => el('li', {}, el('span', { class: 'ref-who' }, i.from || 'Unknown sender'), el('span', { class: 'ref-subject' }, i.subject || '(no subject)'))),
    items.length > shown.length ? el('li', { class: 'muted' }, `and ${items.length - shown.length} more`) : null);
  const st = a.state || 'ask';
  let foot;
  if (st === 'ask') {
    foot = el('div', { class: 'act-buttons' },
      el('button', { type: 'button', class: 'primary', onclick: () => runAskAction(turn, false) }, 'Confirm'),
      el('button', { type: 'button', class: 'link', onclick: () => { a.state = 'cancelled'; renderChat(); } }, 'Cancel'));
  } else if (st === 'running') {
    foot = el('p', { class: 'muted thinking' }, el('span', { class: 'spin', 'aria-hidden': 'true' }), 'Working on it…');
  } else if (st === 'done') {
    foot = el('div', { class: 'act-buttons' }, el('p', { class: 'act-result' }, a.result),
      a.type !== 'remove_draft' && a.done ? el('button', { type: 'button', class: 'link', onclick: () => runAskAction(turn, true) }, 'Undo') : null);
  } else {
    foot = el('p', { class: st === 'error' ? 'chat-error' : 'muted' }, a.result || 'Cancelled. Nothing changed.');
  }
  const note = a.type === 'remove_draft' && st === 'ask' ? el('p', { class: 'muted act-note' }, 'Drafts you edited stay. A removed draft can’t be brought back, but Morrow can write a new one.') : null;
  const still = a.drawn;
  a.drawn = true;
  return el('div', { class: `act-card act-${st}${still ? ' still' : ''}` }, el('p', { class: 'act-title' }, verb), st === 'ask' || st === 'running' ? list : null, note, foot);
}

async function runAskAction(turn, undo) {
  const a = turn.action;
  if (a.state === 'running') return;
  a.state = 'running';
  renderChat();
  const res = await send({ type: 'runAction', undo, action: { type: a.type, ids: a.ids, status: a.status, prev: a.prev } });
  if (!res?.ok) {
    a.state = 'error';
    a.result = res?.error || 'Morrow couldn’t do that. Nothing changed.';
  } else if (undo) {
    a.state = 'undone';
    a.result = 'Undone. Everything is back where it was.';
  } else {
    a.state = 'done';
    a.done = res.done;
    a.prev = res.prev;
    const [, past] = ACTION_WORDS[a.type](res.done, a.status);
    a.result = res.kept ? `${past}. Kept ${plural(res.kept, 'draft')} you edited.` : `${past}.`;
  }
  renderChat();
  await load();
}

async function askInbox(question) {
  const tokens = ui.askTokens;
  const q = String(question || '').trim() || (tokens.length ? 'Tell me about these.' : '');
  if (!q || ui.chat.some((t) => t.pending)) return;
  const history = ui.chat.filter((t) => t.a).slice(-4).map((t) => ({ q: t.q, a: t.a }));
  const turn = { q, pending: true, ids: [], tags: tokens.map((t) => ({ kind: t.kind, label: t.label })) };
  ui.chat = [...ui.chat, turn].slice(-12);
  $('#ask-input').value = '';
  ui.askTokens = [];
  renderAskTokens();
  renderChat();
  turn.askId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  ui.asking = turn;
  const res = await send({ type: 'ask', askId: turn.askId, question: q, history, ...(tokens.length ? { tags: serializeTokens(tokens) } : {}) });
  turn.pending = false;
  if (ui.asking === turn) ui.asking = null;
  for (const r of res?.refs || []) if (r?.id) ui.askRefs.set(String(r.id), r);
  if (res?.ok) Object.assign(turn, { a: res.answer, ids: res.itemIds || [], drafts: res.drafts || [], steps: res.steps || [], action: res.action ? { ...res.action, state: 'ask' } : null });
  else turn.error = res?.error || 'Morrow could not answer that';
  renderChat();
}

$('#ask-form').onsubmit = (e) => {
  e.preventDefault();
  askInbox($('#ask-input').value);
};

// ---------- Loading and rendering ----------

const ready = () => aiReady(ui.settings) && !!ui.settings.account;

async function load() {
  const { settings: raw, state = {} } = await chrome.storage.local.get(['settings', 'state']);
  ui.settings = withDefaults(raw);
  ui.state = state;
  for (const [id, p] of ui.patches) if (p.repliedAt && (state.items || []).some((i) => i.id === id && i.repliedAt === p.repliedAt)) ui.patches.delete(id);
  // The account card in Settings' left column follows a sign-in, a switch or a sign-out.
  if (FULL && ui.place === 'settings') renderSettingsRail();
  for (const id of state.opened || []) ui.opened.add(id);
  ui.status = (await send({ type: 'status' })) || {};
  rerender();
  if (ui.place === 'settings' && !FULL) settingsBar();
  if (FULL && !ui.followedHash) { ui.followedHash = true; followHash(); }
  loadPhotos();
  // A reinstall finds its earlier Google connection by itself.
  if (!ui.settings.account && !ui.detected) { ui.detected = true; send({ type: 'detect' }); }
}

function rerender() {
  renderSortButton();
  renderReviewButton();
  if (rv.open) {
    // Leave Review alone while someone types in it.
    const a = document.activeElement;
    if (!rv.dirty && !(a && rv.node?.contains(a) && a.matches('input, textarea'))) {
      const had = rv.node?.contains(a);
      renderReview();
      if (had && !rv.node.contains(document.activeElement)) rv.node.querySelector('#review')?.focus({ preventScroll: true });
    }
  }
  if (ui.view) {
    if (!itemById(ui.view.id)) return back();
    // Keep an open snooze menu where it is.
    if (!document.querySelector('.pop')) renderDetailMeta();
    renderUpNext();
    // Leave the editor alone while someone is typing or has unsaved changes.
    if (ui.view.saveState !== 'dirty' && !document.activeElement?.closest?.('.draft')) renderDraft();
    if (!FULL) return;
  }
  renderPage();
}

function renderPage() {
  const { settings, state } = ui;
  const nextRun = settings.paused ? 0 : ui.status?.nextRun || 0;
  $('#date').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  drawAvatar();
  ui.noticeShown = false;

  if (!ready()) {
    $('#notice').hidden = true;
    $('#line').textContent = 'Not set up yet.';
    $('#tools').hidden = true;
    $('#chat').hidden = true;
    $('#main').replaceChildren($('#setup').content.cloneNode(true));
    $('#main').querySelector('[data-open-settings]').onclick = () => { closeSettings(); openWelcome('welcome'); };
    drawStrip({}, 0);
    return;
  }
  $('#tools').hidden = false;
  $('#chat').hidden = false;

  if (state.needsAuth) showNotice('Gmail needs you to sign in again.', el('button', { onclick: () => openSettings('connect') }, 'Reconnect Gmail'));
  else if (/slow down/i.test(state.lastError || '')) showNotice(state.lastError, null, 'info');
  else if (settings.paused) showNotice('Sorting is paused. New mail waits until you resume.', el('button', { type: 'button', id: 'resume-sorting', onclick: () => setPaused(false) }, 'Resume'), 'info');
  else if (state.lastError) showNotice(`The last check stopped: ${state.lastError}`);
  else if (settings.provider === 'ollama' && isSmallModel(settings.ollamaModel)) {
    showNotice(`${settings.ollamaModel} is a very small model, so labels and drafts will be rough. Pick a bigger one, such as qwen2.5:3b, in Settings.`, el('button', { onclick: () => openSettings('ai') }, 'Open settings'), '');
  }
  if (!ui.noticeShown) $('#notice').hidden = true;
  const drafts = groupItems({ ...state, items: items() }).needs_reply.filter((i) => i.draftId).length;
  $('#line').textContent = FULL && (ui.sorting || ui.status.running) ? `${sortWords()}…` : headline(drafts, state, nextRun);
  drawStrip(state, nextRun);
  renderOverview();
  if (!$('#chat-log').childElementCount && !$('#chat-suggest').childElementCount) renderChat();
}

// ---------- Keyboard ----------

function rowsInList() {
  return [...document.querySelectorAll('#main [data-row]')].filter((n) => n.offsetParent !== null);
}

function moveFocus(step) {
  const rows = rowsInList();
  if (!rows.length) return;
  const i = rows.indexOf(document.activeElement);
  const next = rows[i < 0 ? (step > 0 ? 0 : rows.length - 1) : Math.min(rows.length - 1, Math.max(0, i + step))];
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  const typing = t instanceof HTMLElement && (t.matches('input, textarea, select') || t.isContentEditable);
  if (ui.place === 'settings' || document.body.classList.contains('in-welcome')) {
    if (e.key === 'Escape' && ui.place === 'settings') settingsBack();
    return;
  }
  if (e.key === 'Escape') {
    if (document.querySelector('.sheet-back')) return closeSheet();
    if (document.querySelector('.pop')) {
      closePop();
      return $('#snooze-btn')?.focus();
    }
    // Esc in the Ask box leaves it; the conversation stays above it, and the email stays open.
    if (FULL && t.closest?.('#chat')) {
      e.preventDefault();
      return t.blur();
    }
    // Esc in the reply window makes it small first, and keeps what you typed.
    if (ui.view && ui.composeOpen && t.closest?.('#compose')) {
      e.preventDefault();
      stashEdit();
      return setCompose(false);
    }
    if (ui.view) {
      e.preventDefault();
      stashEdit();
      back();
    } else if (t === $('#search')) {
      if (t.value) {
        t.value = '';
        ui.query = '';
        renderOverview();
      } else t.blur();
    } else if (typing) t.blur();
    return;
  }
  if (typing || document.querySelector('.sheet-back')) return;
  if (e.key === ',') {
    e.preventDefault();
    return openSettings();
  }
  if (ui.view && FULL && ['j', 'k', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
    e.preventDefault();
    const rows = rowsInList().filter((n) => n.dataset.id && itemById(n.dataset.id));
    const i = rows.findIndex((n) => n.dataset.id === ui.view.id);
    const next = rows[i + (e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1)];
    if (next) {
      stashEdit();
      openEmail(next.dataset.id);
      next.scrollIntoView({ block: 'nearest' });
    }
    return;
  }
  if (ui.view) {
    if (e.key === 'e') {
      e.preventDefault();
      archive(ui.view.id);
    } else if (e.key === 's') {
      e.preventDefault();
      toggleSnooze(ui.view.id);
    } else if (e.key === 'm') {
      // The toolbar promises m for Move and d for Done, so the keys do what the tooltips say.
      e.preventDefault();
      toggleMove(ui.view.id);
    } else if (e.key === 'd' && ['needs_reply', 'todo'].includes(statusOf(itemById(ui.view.id)))) {
      e.preventDefault();
      markDone(ui.view.id);
    } else if (e.key === 'r') {
      e.preventDefault();
      openReply();
    } else if (e.key === 'a' && FULL) {
      e.preventDefault();
      focusAsk();
    }
    return;
  }
  if (!ready()) return;
  if (e.key === '/') {
    e.preventDefault();
    $('#search').focus();
  } else if (e.key === 'j' || e.key === 'ArrowDown') {
    e.preventDefault();
    moveFocus(1);
  } else if (e.key === 'k' || e.key === 'ArrowUp') {
    e.preventDefault();
    moveFocus(-1);
  } else if (e.key === 'e') {
    const id = document.activeElement?.dataset?.id;
    if (id) {
      e.preventDefault();
      const rows = rowsInList();
      const next = rows[rows.indexOf(document.activeElement) + 1]?.dataset.id;
      archive(id);
      if (next) document.querySelector(`#main [data-id="${CSS.escape(next)}"]`)?.focus();
    }
  } else if (e.key === 'r' || e.key === 'a') {
    e.preventDefault();
    focusAsk();
  } else if (e.key === 'v') {
    e.preventDefault();
    startReview();
  } else if (e.key === 'c') {
    e.preventDefault();
    newMail();
  }
});

// Arrow keys move between tabs, as tabs do.
$('#tabs').addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  e.stopPropagation();
  const i = TABS.findIndex(([k]) => k === ui.tab);
  ui.tab = TABS[(i + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : TABS.length - 1)) % TABS.length][0];
  renderOverview();
  animateIn($('#main'));
  $(`#tab-${ui.tab}`).focus();
});

$('#search').addEventListener('input', (e) => {
  ui.query = e.target.value.trim();
  renderOverview();
});

$('#settings').onclick = () => (ui.place === 'settings' ? closeSettings() : openSettings());
$('#review-btn').onclick = startReview;
$('#new-email').onclick = newMail;
$('#pause').onclick = () => setPaused(!ui.settings.paused);
$('#today').onclick = () => {
  if (ui.view) back();
  ui.tab = ui.tab === 'today' ? 'all' : 'today';
  if (FULL) { const t = ui.tab; ui.tab = ''; pick(t); } else { renderOverview(); animateIn($('#main')); }
};
$('#expand').onclick = () => openFull(ui.view ? `#open=${encodeURIComponent(ui.view.id)}` : '');
$('#sort').onclick = async () => {
  ui.sorting = true;
  rerender();
  const res = await send({ type: 'sort' });
  ui.sorting = false;
  await load();
  if (res && !res.ok && res.error) showNotice(res.error);
  else if (res?.ok) toast(res.sorted ? `Sorted ${plural(res.sorted, 'email')}${res.drafts ? `, ${plural(res.drafts, 'draft')} ready` : ''}` : 'All caught up. Nothing new to sort.');
};

// ---------- Full view sidebar, laid out like Apple Mail ----------

const ICONS = {
  all: '<path d="M3 13h5l2 3h4l2-3h5"/><path d="M5 5h14l2 8v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5z"/>',
  needs_reply: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v4"/>',
  todo: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="m3 6 1.5 1.5L7 5M3 12l1.5 1.5L7 11M3 18l1.5 1.5L7 17"/>',
  waiting: '<path d="M6 3h12M6 21h12M7 3c0 5 10 5 10 9s-10 4-10 9M17 3c0 5-10 5-10 9"/>',
  fyi: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/>',
  promotion: '<path d="M3 12V5a2 2 0 0 1 2-2h7l9 9-9 9-9-9z"/><circle cx="8" cy="8" r="1.5"/>',
  drafts: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  urgent: '<path d="M12 4v10M12 19v.5"/>',
  done: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
  archived: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9M10 13h4"/>',
  everyone: '<path d="M3 13h5l2 3h4l2-3h5"/><path d="M5 5h14l2 8v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5z"/><path d="M8 2.5h8"/>',
  meetings: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/><circle cx="12" cy="15" r="1.6"/>',
  promises: '<path d="M8 12.5 11 15.5 16.5 9"/><path d="M12 3a9 9 0 1 0 9 9"/><path d="M17 3h4v4"/>',
  screener: '<circle cx="9" cy="8" r="3.5"/><path d="M3 19.5a6 6 0 0 1 12 0"/><path d="M17 8v6M14 11h6"/>',
  autoarchived: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10h14V9"/><path d="M12 3.5l.9 1.9 2 .3-1.5 1.4.4 2-1.8-1-1.8 1 .4-2-1.5-1.4 2-.3z" transform="translate(0 8.5)"/>',
  label: '<path d="M3 12V5a2 2 0 0 1 2-2h7l9 9-9 9-9-9z"/>',
  today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  snoozed: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M5 3 2 6M19 3l3 3"/>',
  newsletters: '<path d="M4 4h13a2 2 0 0 1 2 2v13a1 1 0 0 0 2 0V9"/><path d="M4 4v15a1 1 0 0 0 1 1h15"/><path d="M8 8h7M8 12h7M8 16h4"/>',
};
// Icons with some life, as in Linear: the ones that name a state carry its colour and a shape
// you can read at a glance. --knock is the colour of the small marks cut out of a filled shape.
const LIVE = {
  needs_reply: '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M7 5 4.5 7.5 7 10M4.5 7.5H9a2.5 2.5 0 0 1 2.5 2.5v1" fill="none" stroke="var(--knock,#fff)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  todo: '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-dasharray="3 2.2"/>',
  waiting: '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8 8V1.8A6.2 6.2 0 0 1 14.2 8z" fill="currentColor"/>',
  fyi: '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="8" r="2.6" fill="currentColor"/>',
  promotion: '<path d="M2 8.4V2.5h5.9l6.3 6.3-5.9 5.9z" fill="currentColor"/><circle cx="5.3" cy="5.4" r="1.2" fill="var(--knock,#fff)"/>',
  snoozed: '<path d="M13.5 9.6A6 6 0 1 1 6.4 2.5a4.7 4.7 0 0 0 7.1 7.1z" fill="currentColor"/>',
  urgent: '<rect x="1.5" y="1.5" width="13" height="13" rx="3.5" fill="currentColor"/><path d="M8 4.6v4.2M8 11.2v.2" stroke="var(--knock,#fff)" stroke-width="1.8" stroke-linecap="round"/>',
  done: '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="m5 8.2 2 2 4-4" fill="none" stroke="var(--knock,#fff)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
};
const LIVE_COLORS = { snoozed: '#6366F1', urgent: '#E5484D', done: '#5E6AD2' };
function liveIcon(key, color, cls = 'mb-ic') {
  const span = el('span', { class: `${cls} live`, 'aria-hidden': 'true', style: `--live:${color || LIVE_COLORS[key] || 'var(--text-2)'}` });
  span.innerHTML = `<svg viewBox="0 0 16 16">${LIVE[key]}</svg>`;
  return span;
}
const icon = (key, color) => {
  if (LIVE[key]) return liveIcon(key, color);
  const span = el('span', { class: 'mb-ic', 'aria-hidden': 'true', style: color ? `color:${color}` : '' });
  span.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[key.startsWith('label:') ? 'label' : key] || ICONS.label}</svg>`;
  return span;
};

const closedSections = new Set(JSON.parse(localStorage.getItem('morrow.closedSections') || '[]'));

function pick(key) {
  if (ui.tab === key) return;
  ui.tab = key;
  renderOverview();
  animateIn($('#main'));
  $('#main').scrollTop = 0;
  $('#overview').scrollTop = 0;
}

function renderSidebar(groups, now) {
  const all = { ...ui.state, items: items() };
  const count = (key) => (key === 'today' ? briefData(all, { now }).needsYou : key === 'newsletters' ? newsletterSenders(all.items, { now }).length : key === 'promises' ? openPromises(all, now).length : key === 'meetings' ? meetings.briefs.length : key === 'everyone' ? everyoneCount(now) : groups[key] ? groups[key].length : boxItems(all, key, { now }).length);
  const statusColor = (k) => ui.settings.statusLabels?.[k]?.color;
  const row = (key, color) => {
    const n = key === 'all' ? ['needs_reply', 'todo', 'waiting', 'fyi', 'promotion'].reduce((a, k) => a + groups[k].length, 0) : count(key);
    return el('button', { type: 'button', class: `mb${ui.tab === key ? ' on' : ''}`, 'data-box': key, 'aria-current': ui.tab === key ? 'true' : undefined, onclick: () => pick(key) },
      ...(() => {
        const [emoji, bare] = key.startsWith('label:') ? splitEmoji(boxName(key)) : ['', boxName(key)];
        return [emoji ? el('span', { class: 'mb-ic emoji', 'aria-hidden': 'true' }, emoji) : icon(key, color), el('span', { class: 'mb-name' }, bare)];
      })(),
      n ? el('span', { class: 'mb-count num' }, String(n)) : null);
  };
  const block = (id, title, rows) => {
    if (!rows.length) return null;
    const closed = closedSections.has(id);
    const head = el('button', { type: 'button', class: 'mb-head', 'aria-expanded': String(!closed), onclick: () => {
      closedSections.has(id) ? closedSections.delete(id) : closedSections.add(id);
      localStorage.setItem('morrow.closedSections', JSON.stringify([...closedSections]));
      // Drawn from the newest mail, since this button can outlive the redraw that made it.
      renderOverview();
    } }, title, el('span', { class: 'mb-chev', 'aria-hidden': 'true' }));
    return el('section', { class: `mb-section${closed ? ' closed' : ''}`, 'data-key': id }, head, el('div', { class: 'mb-rows' }, rows));
  };
  const smart = (ui.settings.smartLabels || []).filter((l) => l.name);
  morph($('#sidebar'), [
    block('mailboxes', 'Mailboxes', [...(manyAccounts() ? [row('everyone', 'var(--accent)')] : []), row('all'), row('needs_reply', statusColor('needs_reply')), row('todo', statusColor('todo')), row('waiting', statusColor('waiting')), row('fyi', statusColor('fyi')), row('promotion', statusColor('promotion'))]),
    block('morrow', 'Morrow', [row('today', 'var(--orange)'), row('drafts'), row('urgent', 'var(--red)'), row('snoozed', 'var(--indigo)'), row('newsletters'),
      ui.settings.meetingBriefs !== false && appOn(ui.settings, 'calendar') ? row('meetings', 'var(--indigo)') : null,
      ui.settings.promises !== false ? row('promises') : null,
      ui.settings.screener || count('screener') ? row('screener', 'var(--orange)') : null,
      ui.settings.autoArchive?.on || count('autoarchived') ? row('autoarchived') : null,
      row('done', 'var(--green)'), row('archived')].filter(Boolean)),
    block('labels', 'Smart labels', smart.map((l) => row(`label:${l.name}`, l.color))),
    setupCard(),
  ].filter(Boolean));
  // The list's own header names the mailbox, as Apple Mail does.
  const t = ui.tab;
  const shown = t === 'all' ? ['needs_reply', 'todo', 'waiting', 'fyi', 'promotion'].reduce((a, k) => a + groups[k].length, 0)
    : t === 'today' ? briefData(all, { now }).needsYou
      : t === 'newsletters' ? newsletterSenders(all.items, { now }).length
        : t === 'promises' ? openPromises(all, now).length
          : t === 'meetings' ? meetings.briefs.length
            : t === 'everyone' ? everyoneCount(now)
        : groups[t] ? groups[t].length : boxItems(all, t, { now, query: ui.query }).length;
  const what = t === 'today' ? `${shown} need${shown === 1 ? 's' : ''} you` : t === 'newsletters' ? plural(shown, 'sender') : plural(shown, 'email');
  morph($('#list-head'), [el('h2', {}, boxName(ui.tab)), el('p', { class: 'muted small num' }, ui.query && t !== 'today' ? `${shown} matching “${ui.query}”` : what)]);
}

// Up and down move through the sidebar, as in Mail.
function sidebarKeys(e) {
  if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const rows = [...document.querySelectorAll('#sidebar .mb')];
  const i = rows.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  e.stopPropagation();
  const next = rows[i + (e.key === 'ArrowDown' ? 1 : -1)];
  if (next) {
    next.focus();
    pick(next.dataset.box);
    document.querySelector(`#sidebar .mb[data-box="${CSS.escape(next.dataset.box)}"]`)?.focus();
  }
}

// The account's avatar opens Settings.
const GEAR = document.querySelector('#settings')?.innerHTML || '';
function drawAvatar() {
  const { settings } = ui;
  const name = displayName(settings);
  const b = $('#settings');
  if (settings.account) morph(b, [avatarEl(document, { name, email: settings.account, size: FULL ? 28 : 30, photo: settings.profile?.photo })]);
  else b.innerHTML = GEAR;
  b.classList.toggle('has-avatar', !!settings.account);
  b.title = settings.account ? `${name || settings.account}: Settings` : 'Settings';
}

// Replays a short entrance on a part of the page, for changes the person asked for.
function animateIn(node) {
  if (!node) return;
  node.classList.remove('enter');
  void node.offsetWidth;
  node.classList.add('enter');
  // Take the class off once it has played, so later redraws don't play it again.
  clearTimeout(node.enterTimer);
  node.enterTimer = setTimeout(() => node.classList.remove('enter'), 600);
}


// Pause or resume all sorting, new mail and older mail alike.
async function setPaused(paused) {
  const res = await send({ type: 'pause', paused });
  if (!res?.ok) return toast(res?.error || 'Morrow could not change that');
  toast(paused ? 'Sorting paused' : 'Sorting resumed');
}

// ---------- One app: Settings and the welcome live inside Morrow ----------
// Settings is a place in the app, not a separate tab. In the full view the left column turns into
// the list of settings; in the side panel it opens as its own screen with a back button.
const SETTINGS_SECTIONS = [
  ['connect', 'Gmail', '#0a84ff', '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="m4 7 8 6 8-6"/>'],
  ['apps', 'Google apps', '#34c759', '<rect x="4" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.8"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.8"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.8"/>'],
  ['labels', 'Labels', '#ff9f0a', '<path d="M3 12V5a2 2 0 0 1 2-2h7l9 9-9 9-9-9z"/><circle cx="8" cy="8" r="1.5"/>'],
  ['smart', 'Smart inbox', '#ff9f0a', '<path d="M12 3a6 6 0 0 0-3.5 10.9V17h7v-3.1A6 6 0 0 0 12 3z"/><path d="M9.5 20.5h5"/>'],
  ['rules', 'Rules', '#5e5ce6', '<path d="M4 6h16M4 12h10M4 18h7"/>'],
  ['voice', 'Your voice', '#ff375f', '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>'],
  ['rhythm', 'Rhythm', '#30d158', '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'],
  ['ai', 'AI', '#bf5af2', '<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/>'],
  ['aiapps', 'AI apps', '#5e5ce6', '<rect x="3.5" y="6" width="7" height="12" rx="2"/><rect x="13.5" y="6" width="7" height="12" rx="2"/><path d="M10.5 12h3"/>', 'desktop'],
  ['phonelink', 'iPhone', '#0a84ff', '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/>', 'desktop'],
  ['logs', 'Logs', '#8e8e93', '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>'],
  ['cleanup', 'Clean up drafts', '#ff9500', '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/>'],
  ['updates', 'Updates', '#0a84ff', '<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>', 'desktop'],
  ['chrome', 'Chrome extension', '#34c759', '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3.5"/><path d="M12 8.5h8.5M8.97 13.75 4.7 6.4M15.03 13.75 10.8 21"/>', 'desktop'],
  ['startover', 'Start over', '#ff3b30', '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>'],
].filter(([, , , , only]) => only !== 'desktop' || onDesktop());
// Settings are grouped under small headings, as Linear does.
const SETTINGS_GROUPS = [
  ['Account', ['connect', 'apps']],
  ['Mail', ['labels', 'smart', 'rules', 'voice', 'rhythm', 'cleanup']],
  ['Morrow', ['ai', 'aiapps', 'phonelink', 'updates', 'chrome', 'logs']],
  ['Danger zone', ['startover']],
];
const sectionIcon = (color, paths) => {
  const i = el('span', { class: 'set-ic', style: `--c:${color}`, 'aria-hidden': 'true' });
  i.innerHTML = `<svg viewBox="0 0 24 24">${paths}</svg>`; // Morrow's own fixed icons.
  return i;
};

function openSettings(section = '') {
  closeWelcome();
  if (ui.view) back();
  ui.place = 'settings';
  ui.settingsSection = section || (FULL ? 'connect' : '');
  document.body.classList.add('in-settings');
  let host = $('#settings-host');
  if (!host) {
    host = el('section', { id: 'settings-host', class: 'settings-host', 'aria-label': 'Settings' },
      FULL ? null : el('div', { class: 'settings-bar' },
        el('button', { type: 'button', class: 'back settings-back', id: 'settings-back', onclick: settingsBack }, BACK_ICON(), el('span', { id: 'settings-back-label' }, 'Inbox')),
        el('h2', { id: 'settings-title' }, 'Settings')),
      el('iframe', { id: 'settings-frame', class: 'settings-frame', title: 'Settings', src: `options.html?embed=1&layout=${FULL ? 'wide' : 'narrow'}${ui.settingsSection ? `#${ui.settingsSection}` : ''}` }));
    document.body.append(host);
    animateIn(host);
  } else goSection(ui.settingsSection);
  if (FULL) renderSettingsRail();
  else settingsBar();
  if (FULL) history.replaceState(null, '', `#settings${ui.settingsSection ? `/${ui.settingsSection}` : ''}`);
}

function goSection(id) {
  ui.settingsSection = id;
  const f = $('#settings-frame');
  try { f.contentWindow.location.hash = id ? `#${id}` : '#home'; } catch { /* Not loaded yet: the src carries it. */ }
  if (FULL) { renderSettingsRail(); history.replaceState(null, '', `#settings/${id}`); } else settingsBar();
}

function settingsBar() {
  const s = SETTINGS_SECTIONS.find(([id]) => id === ui.settingsSection);
  $('#settings-title').textContent = s ? s[1] : 'Settings';
  $('#settings-back-label').textContent = s ? 'Settings' : 'Inbox';
}

function settingsBack() {
  if (!FULL && ui.settingsSection) goSection('');
  else closeSettings();
}

function closeSettings() {
  if (ui.place !== 'settings') return;
  ui.place = '';
  $('#settings-host')?.remove();
  document.body.classList.remove('in-settings');
  if (FULL) { history.replaceState(null, '', location.pathname + location.search); rerender(); }
}

// The left column while Settings is open: back to mail, your account, then each part of Settings.
function renderSettingsRail() {
  const { settings } = ui;
  const name = displayName(settings);
  morph($('#sidebar'), [
    el('button', { type: 'button', class: 'mb set-back', onclick: closeSettings }, BACK_ICON(), el('span', { class: 'mb-name' }, 'Back to mail')),
    el('button', { type: 'button', class: `set-account${ui.settingsSection === 'connect' ? ' on' : ''}`, onclick: () => goSection('connect') },
      avatarEl(document, { name, email: settings.account, size: 36, photo: settings.profile?.photo }),
      el('span', { class: 'set-account-text' }, el('b', {}, name || settings.account || 'Not connected'), el('small', {}, settings.account || 'Connect Gmail to start'))),
    SETTINGS_GROUPS.map(([group, ids]) => {
      const rows = ids.map((id) => SETTINGS_SECTIONS.find((x) => x[0] === id)).filter(Boolean);
      return rows.length ? el('section', { class: 'mb-section' }, el('div', { class: 'mb-head static' }, group),
        el('div', { class: 'mb-rows' }, rows.map(([id, label, color, paths]) =>
          el('button', { type: 'button', class: `mb${ui.settingsSection === id ? ' on' : ''}`, 'aria-current': ui.settingsSection === id ? 'true' : undefined, onclick: () => goSection(id) },
            sectionIcon(color, paths), el('span', { class: 'mb-name' }, label))))) : null;
    })]);
  const head = $('#list-head');
  if (head) morph(head, []);
}

const BACK_ICON = () => {
  const i = el('span', { class: 'back-ic', 'aria-hidden': 'true' });
  i.innerHTML = '<svg viewBox="0 0 24 24"><path d="m15 5-7 7 7 7"/></svg>';
  return i;
};

// The welcome: over the app on first run, and from the setup card.
function openWelcome(stepId = '') {
  if ($('#welcome-host')) return;
  const host = el('div', { id: 'welcome-host', class: 'welcome-host' },
    el('iframe', { id: 'welcome-frame', class: 'welcome-frame', title: 'Welcome to Morrow', src: `welcome.html?embed=1&layout=${FULL ? 'wide' : 'narrow'}${stepId ? `#${stepId}` : ''}` }));
  document.body.append(host);
  document.body.classList.add('in-welcome');
  $('#welcome-frame').focus();
}
function closeWelcome() {
  $('#welcome-host')?.remove();
  document.body.classList.remove('in-welcome');
  if (FULL && location.hash === '#welcome') history.replaceState(null, '', location.pathname + location.search);
}

// Messages from Settings and the welcome, which run inside the app. Only Morrow's own pages count.
addEventListener('message', (e) => {
  if (e.origin !== location.origin || !e.data || typeof e.data !== 'object') return;
  const d = e.data;
  if (d.morrow === 'close-welcome') closeWelcome();
  else if (d.morrow === 'tour') { closeWelcome(); closeSettings(); setTimeout(startTour, 350); }
  else if (d.morrow === 'close-settings') closeSettings();
  else if (d.morrow === 'settings') openSettings(typeof d.section === 'string' ? d.section : '');
  else if (d.morrow === 'welcome') { closeSettings(); openWelcome(typeof d.step === 'string' ? d.step : ''); }
  else if (d.morrow === 'full') openFull();
  else if (d.morrow === 'section' && typeof d.id === 'string' && ui.place === 'settings' && d.id !== ui.settingsSection) {
    ui.settingsSection = d.id;
    if (FULL) renderSettingsRail(); else settingsBar();
  }
});

// The full view is one tab: expanding again brings that tab forward, on the email you were reading.
const openFull = (hash = '') => openApp(hash);

// The full view's address says what is open: #settings/ai, #welcome or #open=<email>.
function followHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h === 'welcome') openWelcome();
  else if (h === 'review') {
    // The Windows tray's Start review opens the one-by-one review.
    closeSettings();
    history.replaceState(null, '', location.pathname + location.search);
    if (ready()) startReview();
    else pick('needs_reply');
  }
  else if (h === 'tour') { history.replaceState(null, '', location.pathname + location.search); setTimeout(startTour, 400); }
  else if (h.startsWith('settings')) openSettings(h.split('/')[1] || 'connect');
  else if (h.startsWith('box=')) {
    // The Windows tray's Start review opens one box, such as Needs Reply.
    closeSettings();
    history.replaceState(null, '', location.pathname + location.search);
    const key = h.slice(4);
    if (key) { ui.tab = ''; pick(key); }
  }
  else if (h.startsWith('open=')) {
    const id = h.slice(5);
    closeSettings();
    history.replaceState(null, '', location.pathname + location.search);
    if (itemById(id)) openEmail(id);
  }
}
if (FULL) addEventListener('hashchange', followHash);

// ---------- Updates (Morrow for Windows) ----------
// A found update shows as a small card above Settings: Download, its progress, then Restart.
function renderUpdateCard(u) {
  const card = $('#update-card');
  if (!card) return;
  const t = updateText(u || {});
  let later = '';
  try { later = localStorage.getItem('morrow.updateLater') || ''; } catch { /* Storage off. */ }
  const show = t.found && !(u.status === 'available' && later === u.version);
  card.hidden = !show;
  if (!show) return;
  card.replaceChildren(
    el('span', { class: 'uc-ic', 'aria-hidden': 'true' }),
    el('span', { class: 'uc-text' }, el('b', {}, t.title), el('small', {}, t.detail),
      t.progress != null ? el('span', { class: 'uc-bar', style: `--p:${t.progress}%` }, el('i')) : null),
    el('span', { class: 'uc-actions' },
      t.action ? el('button', { type: 'button', class: 'primary', onclick: () => runUpdateAction(t.action) }, t.label) : null,
      u.status === 'available' ? el('button', { type: 'button', class: 'quiet', onclick: () => { try { localStorage.setItem('morrow.updateLater', u.version); } catch { /* Storage off. */ } renderUpdateCard(u); } }, 'Later') : null,
      t.alt ? el('button', { type: 'button', class: 'quiet', onclick: () => runUpdateAction(t.alt) }, t.altLabel) : null));
  card.querySelector('.uc-ic').innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/></svg>'; // Morrow's own icon.
  card.title = `${t.title}. ${t.detail}`;
  // In a narrow window only the icon shows: it opens Settings, Updates.
  card.onclick = (e) => { if (!e.target.closest('button')) openSettings('updates'); };
}

function bindUpdateCard() {
  const d = globalThis.morrowDesktop;
  if (!d?.onUpdate) return;
  d.onUpdate(renderUpdateCard);
  d.updateInfo?.().then(renderUpdateCard).catch(() => {});
}

// Full view: a column of filters, the list, and the open email side by side.
function layoutFull() {
  document.body.classList.add('full');
  document.title = 'Morrow';
  $('#expand').hidden = true;
  // Title bar: the app's name, then a round sort button and the avatar, as in Apple's own apps.
  $('.top .actions').append($('#today'), $('#pause'), $('#sort'), $('#settings'));
  $('#today').hidden = true;
  $('#sort').className = 'icon-btn sort-btn';
  $('#date').classList.add('eyebrow');
  $('.day').classList.add('day-card');
  const rail = el('aside', { class: 'rail', 'aria-label': 'Mailboxes' });
  const sidebar = el('nav', { id: 'sidebar', class: 'sidebar', 'aria-label': 'Mailboxes' });
  sidebar.addEventListener('keydown', sidebarKeys, true);
  // Review gets a wide button of its own under the day card, where it's easy to find.
  $('#review-btn').querySelector('.label').textContent = 'Start review';
  // Settings stays in reach at the foot of the column, so it never hides behind your photo.
  const railSettings = el('button', { type: 'button', class: 'mb rail-settings', id: 'rail-settings', title: 'Settings (,)', onclick: () => (ui.place === 'settings' ? closeSettings() : openSettings()) },
    el('span', { class: 'mb-ic' }), el('span', { class: 'mb-name' }, 'Settings'), el('kbd', { 'aria-hidden': 'true' }, ','));
  railSettings.querySelector('.mb-ic').innerHTML = GEAR;
  rail.append($('.top'), $('.day'), $('#new-email'), $('#review-btn'), sidebar, el('div', { class: 'rail-foot' }, el('div', { id: 'update-card', class: 'update-card', hidden: true }), railSettings));
  bindUpdateCard();
  $('#tools').before(el('header', { id: 'list-head', class: 'list-head' }));
  $('#tools .search').after(el('div', { class: 'cats', id: 'cats', role: 'tablist', 'aria-label': 'Categories', hidden: true }));
  buildAskComposer();
  const reader = el('section', { class: 'reader', 'aria-label': 'Reading pane' },
    el('div', { class: 'reader-empty', id: 'reader-empty' },
      el('img', { class: 'app-mark', src: 'icons/icon128.png', width: '56', height: '56', alt: '' }),
      el('h2', {}, 'Nothing open'),
      el('p', { class: 'muted' }, 'Pick an email to read it and its draft here. Use j and k to move through the list.')),
    $('#detail'));
  document.body.prepend(rail);
  document.body.append(reader);
}
if (FULL) layoutFull();

// Redraw when settings or mail change, not when the log grows.
chrome.storage.onChanged.addListener((c, area) => area === 'local' && (c.settings || c.state) && load());
// Ask says what it is doing at each step.
chrome.storage.onChanged.addListener((c, area) => {
  const p = area === 'local' && c.askProgress?.newValue;
  const t = ui.asking;
  if (!p || !t || p.id !== t.askId || !t.pending) return;
  t.progress = Array.isArray(p.steps) ? p.steps.slice(-20).map(String) : [];
  renderChat();
});
// A model of your own on Modal sleeps when it is idle. While it wakes up, say so to whoever waits.
const WAKING = 'Waking up your model on Modal. This usually takes about a minute.';
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local' || !c.aiWaking) return;
  const was = ui.waking;
  // An app that closed halfway leaves the note behind; each look at Modal renews it.
  ui.waking = !!c.aiWaking.newValue;
  if (was === ui.waking) return;
  if (ui.waking && (ui.view?.busy || rv.busy)) toast(WAKING, null, { close: true, stay: true });
  else if (!ui.waking && $('#toast').textContent.startsWith(WAKING)) hideToast();
  renderSortButton();
  if (FULL && (ui.sorting || ui.status.running)) $('#line').textContent = `${sortWords()}…`;
});
send({ type: 'seen' });
load();
setInterval(load, 60000);

// ---------- The Morrow menu, from the logo in the full view ----------
// Like Linear's workspace menu: the app's own actions in one place, Quit included on Windows.
const MENU_ICONS = {
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/>',
  sort: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
  pause: '<path d="M9 6v12M15 6v12"/>',
  play: '<path d="M8 5.5v13l10-6.5z"/>',
  review: '<rect x="4" y="7" width="16" height="13" rx="3"/><path d="M7 4h10"/><path d="m10 11.5 4 2-4 2z"/>',
  updates: '<path d="M12 4v11"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>',
  tour: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
  quit: '<path d="M12 3v9"/><path d="M6.3 7.3a8 8 0 1 0 11.4 0"/>',
};
function menuItem(icon, label, run, { key = '', danger = false, disabled = false } = {}) {
  const b = el('button', { type: 'button', role: 'menuitem', class: `pop-item menu-item${danger ? ' danger' : ''}`, disabled: disabled || undefined, onclick: () => { closePop(); run(); } },
    el('span', { class: 'pop-label' }, el('span', { class: 'mi-ic', 'aria-hidden': 'true' }), label),
    key ? el('kbd', { 'aria-hidden': 'true' }, key) : null);
  b.querySelector('.mi-ic').innerHTML = `<svg viewBox="0 0 24 24">${MENU_ICONS[icon]}</svg>`; // Morrow's own fixed icons.
  return b;
}
function toggleAppMenu() {
  if (document.querySelector('.app-menu')) return closePop();
  closePop();
  const desk = onDesktop() && window.morrowDesktop;
  const paused = !!ui.settings.paused;
  const pop = el('div', { class: 'pop app-menu', role: 'menu', 'aria-label': 'Morrow' },
    menuItem('settings', 'Settings', () => openSettings(), { key: ',' }),
    menuItem('review', 'Start review', startReview, { key: 'V', disabled: !ready() }),
    el('hr', {}),
    menuItem('sort', 'Sort new mail now', () => $('#sort').click(), { disabled: !ready() || paused }),
    menuItem(paused ? 'play' : 'pause', paused ? 'Resume sorting' : 'Pause sorting', () => setPaused(!paused), { disabled: !ui.settings.account }),
    el('hr', {}),
    desk ? menuItem('updates', 'Check for updates', () => { openSettings('updates'); window.morrowDesktop.checkUpdates?.(); }) : null,
    menuItem('tour', 'Take the tour', startTour, { disabled: !ready() }),
    desk ? el('hr', {}) : null,
    desk ? menuItem('quit', 'Quit Morrow', () => window.morrowDesktop.quit?.(), { danger: true }) : null);
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); closePop(); $('.brand')?.focus(); }
    if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
      e.preventDefault();
      const all = [...pop.querySelectorAll('.pop-item:not(:disabled)')];
      all[(all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus();
    }
  });
  $('.brand').after(pop);
  pop.querySelector('.pop-item:not(:disabled)')?.focus();
}
if (FULL) {
  const brand = $('.brand');
  brand.setAttribute('role', 'button');
  brand.setAttribute('tabindex', '0');
  brand.setAttribute('aria-haspopup', 'menu');
  brand.title = 'Morrow menu';
  brand.addEventListener('click', (e) => { e.stopPropagation(); toggleAppMenu(); });
  brand.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleAppMenu(); } });
}
