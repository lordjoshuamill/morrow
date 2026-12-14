import { withDefaults, aiReady } from './lib/settings.js';
import { isSmallModel } from './lib/providers/ollama.js';
import { cleanText } from './lib/mime.js';
import { hasRemoteImages, emailDocument } from './lib/emailhtml.js';
import { avatarEl, displayName } from './lib/avatar.js';
import { makeLogger, catchUncaught } from './lib/log.js';
import { makeEl, relTime, statusOf, groupItems, boxItems, EXTRA_BOXES, emailView, answerView, STATUS_NAMES, DAY } from './lib/view.js';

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
const SUGGEST = ['What needs me today?', 'Summarize today', 'Anything about money?'];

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
  chat: [], // { q, a, ids, error, pending }
};

// Mail sorted by older versions can still hold codes like &#39; in its subject or summary.
const tidy = (i) => ({ ...i, from: cleanText(i.from || ''), subject: cleanText(i.subject || ''), summary: cleanText(i.summary || '') });

function items() {
  return (ui.state.items || []).map((i) => tidy(ui.patches.has(i.id) ? { ...i, ...ui.patches.get(i.id) } : i));
}
const itemById = (id) => items().find((i) => i.id === id);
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
  notice.hidden = false;
  notice.className = `notice ${kind}`;
  const copy = kind === 'error' ? el('button', { type: 'button', class: 'link copy-logs', onclick: copyLogs }, 'Copy logs') : null;
  const actions = [button, copy].filter(Boolean);
  notice.replaceChildren(...[el('p', {}, text), actions.length ? el('div', { class: 'notice-actions' }, ...actions) : null].filter(Boolean));
  if (ui.view) toast(text);
}

let toastTimer = 0;
function toast(text, undo) {
  const t = $('#toast');
  clearTimeout(toastTimer);
  const kids = [el('span', {}, text)];
  if (undo) {
    kids.push(el('button', { type: 'button', class: 'link toast-undo', onclick: () => { hideToast(); undo(); } }, 'Undo'));
  }
  t.replaceChildren(...kids);
  t.hidden = false;
  toastTimer = setTimeout(hideToast, 6000);
}
function hideToast() {
  clearTimeout(toastTimer);
  $('#toast').hidden = true;
}

// ---------- Actions on one email ----------

// Run a Gmail action, showing its result straight away and putting it right if Gmail says no.
async function act(type, id, patch, { toastText, undo } = {}) {
  if (patch) ui.patches.set(id, { ...(ui.patches.get(id) || {}), ...patch });
  if (toastText) toast(toastText, undo);
  rerender();
  const res = await send({ type, id, ...(patch?.status && type === 'setStatus' ? { status: patch.status } : {}) });
  ui.patches.delete(id);
  if (!res?.ok) {
    hideToast();
    showNotice(res?.error || 'Morrow could not do that');
  }
  await load();
  return res;
}

function setStatus(id, status) {
  const before = itemById(id);
  if (!before || statusOf(before) === status) return;
  const prev = statusOf(before);
  act('setStatus', id, { status, done: false }, {
    toastText: `Moved to ${STATUS_NAMES[status]}`,
    undo: () => (prev === 'done' ? markDone(id, { quiet: true }) : setStatus(id, prev)),
  });
}

function archive(id) {
  if (!itemById(id)) return;
  leaveIfOpen(id);
  act('archive', id, { archived: true }, { toastText: 'Archived', undo: () => act('unarchive', id, { archived: false }) });
}

function markDone(id, { quiet = false } = {}) {
  if (!itemById(id)) return;
  leaveIfOpen(id);
  act('markDone', id, { done: true, archived: true }, quiet ? {} : { toastText: 'Marked done', undo: () => act('unarchive', id, { done: false, archived: false }) });
}

function leaveIfOpen(id) {
  if (ui.view?.id === id) back();
}

// ---------- The overview ----------

function drawStrip(state, nextRun) {
  const strip = $('#strip');
  strip.querySelectorAll('.past,.run,.next,.now').forEach((n) => n.remove());
  const now = Date.now();
  strip.append(el('div', { class: 'past', style: `width:${pos(now)}%` }));
  for (const r of state.runs || []) {
    strip.append(el('div', { class: `run${r.drafts ? ' drafted' : ''}`, style: `left:${pos(r.at)}%`, title: `${clock(r.at)}: ${r.sorted} sorted, ${r.drafts} drafts` }));
  }
  if (nextRun && new Date(nextRun).toDateString() === new Date().toDateString()) {
    strip.append(el('div', { class: 'next', style: `left:${pos(nextRun)}%`, title: `Next check at ${clock(nextRun)}` }));
  }
  strip.append(el('div', { class: 'now', style: `left:${pos(now)}%` }));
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
  return el('section', { class: 'import', 'aria-live': 'polite' },
    el('p', {}, el('b', {}, 'Sorting your inbox: '), `${imp.done} of about ${total}`),
    el('div', { class: 'meter', role: 'progressbar', 'aria-label': 'Sorting progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, el('i', { style: `width:${pct}%` })),
    el('p', { class: 'muted small' }, `Going back ${imp.days} days, newest first. Mail older than a week is labeled, not drafted.`));
}

function row(item) {
  const status = statusOf(item);
  const isNew = !ui.opened.has(item.id);
  return el('li', { class: [isNew ? 'new' : '', ui.view?.id === item.id ? 'sel' : ''].join(' ').trim() },
    el('button', { type: 'button', class: 'open', 'data-row': '', 'data-id': item.id, onclick: () => openEmail(item.id),
      'aria-label': `${isNew ? 'New. ' : ''}${item.from || 'Unknown sender'}: ${item.subject || '(no subject)'}. ${STATUS_NAMES[status] || ''}${item.draftId ? ', draft ready' : ''}` },
      el('span', { class: 'who' }, isNew ? el('i', { class: 'unread', 'aria-hidden': 'true' }) : null, item.from || 'Unknown sender'),
      el('span', { class: 'when num' }, relTime(item.date || item.at)),
      el('span', { class: 'subject' }, item.priority === 'urgent' ? el('span', { class: 'urgent' }, 'Urgent') : null, item.subject || '(no subject)'),
      item.summary ? el('span', { class: 'summary' }, item.summary) : null,
      item.draftId || item.smartLabel
        ? el('span', { class: 'item-tags' }, item.draftId ? el('span', { class: 'mark-ok' }, 'Draft ready') : null, item.smartLabel ? el('span', { class: 'tag' }, item.smartLabel) : null)
        : null));
}

function waitingRow(w, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - w.since) / DAY));
  const to = (w.to || '').replace(/<[^>]+>/g, '').replace(/"/g, '').split(',')[0].trim() || 'Someone';
  return el('li', {},
    el('a', { class: 'open', 'data-row': '', href: threadLink(w.threadId, ui.settings.account), target: '_blank', rel: 'noopener', title: 'Open in Gmail' },
      el('span', { class: 'who' }, to),
      el('span', { class: 'when num' }, days ? plural(days, 'day') : 'today'),
      el('span', { class: 'subject' }, w.subject || '(no subject)'),
      el('span', { class: 'item-tags' }, w.followUpDraftId ? el('span', { class: 'mark-ok' }, 'Follow-up drafted') : el('span', { class: 'muted' }, days ? `Waiting ${plural(days, 'day')} for a reply` : 'Waiting for a reply'))));
}

function list(rows, limit) {
  const ul = el('ul', { class: 'mail' }, rows.slice(0, limit));
  if (rows.length <= limit) return [ul];
  const more = el('button', { class: 'quiet more', type: 'button' }, `Show ${rows.length - limit} more`);
  more.onclick = () => {
    ul.replaceChildren(...rows);
    more.remove();
  };
  return [ul, more];
}

function section(title, rows, { cls = '', limit = 6, collapsed = false } = {}) {
  const count = el('span', { class: 'num' }, String(rows.length));
  if (collapsed) return el('details', { class: `group ${cls}` }, el('summary', {}, el('h2', {}, title, count)), list(rows, limit));
  return el('section', { class: `group ${cls}` }, el('h2', {}, title, count), list(rows, limit));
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
  done: ['Nothing done yet', 'Mail you mark done in Morrow lands here for 30 days.'],
  archived: ['Nothing archived', 'Mail you archive from Morrow lands here for 30 days.'],
  label: ['Nothing here yet', 'Mail Morrow gives this label in the last 30 days shows up here.'],
};

// The name of any mailbox key: a status tab, a Morrow box or a smart label.
const boxName = (key) => (key === 'all' && FULL ? 'Inbox' : key.startsWith('label:') ? key.slice(6) : EXTRA_BOXES[key]?.name || TABS.find(([k]) => k === key)?.[1] || key);
// A smart label's leading emoji, if it has one, and its name without it.
const EMOJI_START = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u;
const splitEmoji = (name) => { const m = String(name).match(EMOJI_START); return m ? [m[1], name.slice(m[0].length)] : ['', name]; };

function renderTabs(groups) {
  const counts = { all: groups.needs_reply.length + groups.todo.length + groups.waiting.length + groups.fyi.length + groups.promotion.length, ...Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])) };
  $('#tabs').replaceChildren(...TABS.map(([key, label]) =>
    el('button', { type: 'button', role: 'tab', id: `tab-${key}`, 'aria-selected': String(ui.tab === key), 'aria-controls': 'main', tabindex: ui.tab === key ? '0' : '-1',
      class: ui.tab === key ? 'tab on' : 'tab', onclick: () => { if (ui.tab === key) return; ui.tab = key; renderOverview(); animateIn($('#main')); } },
      label, el('span', { class: 'count num' }, String(counts[key])))));
  if (!FULL) $('#main').setAttribute('aria-labelledby', `tab-${ui.tab}`);
}

function renderOverview() {
  const { state } = ui;
  const now = Date.now();
  const main = $('#main');
  const focusedId = document.activeElement?.closest?.('#main') ? document.activeElement.dataset.id || document.activeElement.getAttribute('href') : null;
  const groups = groupItems({ ...state, items: items() }, { now, query: ui.query });
  renderTabs(groups);
  const running = ui.sorting || ui.status.running;
  $('#loading').hidden = !running;

  const out = [];
  if (state.import?.active) out.push(importBlock(state.import));
  const make = (i) => row(i);
  const t = ui.tab;
  if (t === 'all') {
    if (groups.needs_reply.length) out.push(section('Needs reply', groups.needs_reply.map(make), { cls: 'first' }));
    if (groups.todo.length) out.push(section('To do', groups.todo.map(make)));
    if (groups.waiting.length) out.push(section('Waiting', groups.waiting.map((w) => waitingRow(w, now))));
    if (groups.fyi.length) out.push(section('FYI', groups.fyi.map(make), { collapsed: !ui.query, limit: 10 }));
    if (groups.promotion.length) out.push(section('Promotions', groups.promotion.map(make), { collapsed: !ui.query, limit: 10 }));
  } else if (groups[t]) {
    const rows = t === 'waiting' ? groups.waiting.map((w) => waitingRow(w, now)) : groups[t].map(make);
    if (rows.length) out.push(section(boxName(t), rows, { cls: 'first', limit: 50 }));
  } else {
    const rows = boxItems({ ...state, items: items() }, t, { now, query: ui.query }).map(make);
    if (rows.length) out.push(section(boxName(t), rows, { cls: 'first', limit: 100 }));
  }
  const hasRows = out.some((n) => n.classList?.contains('group'));
  if (!hasRows && running) out.push(skeleton());
  else if (!hasRows && !state.import?.active) {
    const [title, text] = ui.query ? ['No matches', `Nothing in the last two weeks matches “${ui.query}”.`] : EMPTY[t] || EMPTY.label;
    out.push(el('section', { class: 'empty' }, el('h2', {}, title), el('p', { class: 'muted' }, text)));
  }
  main.replaceChildren(...out);
  if (FULL) renderSidebar(groups, now);
  if (focusedId) {
    const back = [...main.querySelectorAll('[data-row]')].find((n) => (n.dataset.id || n.getAttribute('href')) === focusedId);
    back?.focus();
  }
}

function renderSortButton() {
  const b = $('#sort');
  const running = ui.sorting || ui.status.running;
  const p = ui.state.progress;
  b.disabled = running;
  b.classList.toggle('busy', running);
  b.replaceChildren(running ? el('span', { class: 'spin', 'aria-hidden': 'true' }) : '', running ? (p?.total ? `Sorting ${p.done} of ${p.total}` : 'Sorting') : 'Sort now');
}

// ---------- The email view ----------

function back() {
  if (!ui.view) return;
  const id = ui.view.id;
  ui.view = null;
  $('#detail').hidden = true;
  $('#detail').replaceChildren();
  $('#overview').hidden = false;
  $('#chat').hidden = !ready();
  if (FULL) $('#reader-empty').hidden = false;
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
    renderOverview();
  } else {
    $('#overview').hidden = true;
    $('#chat').hidden = true;
  }
  $('#detail').hidden = false;
  hideToast();
  renderDetail();
  animateIn($('#detail'));
  if (FULL) $('.reader').scrollTop = 0;
  else scrollTo(0, 0);
  $('#detail h2')?.focus();
  const res = await send({ type: 'openEmail', id });
  if (ui.view?.id !== id) return;
  ui.view.loading = false;
  if (res?.ok) ui.view.email = res.email;
  else ui.view.error = res?.error || 'Morrow could not load this email';
  renderEmailPart();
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
  d.replaceChildren(
    el('div', { class: 'detail-nav' },
      el('button', { type: 'button', class: 'quiet back', onclick: back, 'aria-label': 'Back to inbox', title: 'Back (Esc)' }, el('span', { 'aria-hidden': 'true' }, '←'), 'Inbox'),
      el('a', { class: 'button small', href: threadLink(item.threadId, ui.settings.account), target: '_blank', rel: 'noopener' }, 'Open in Gmail')),
    el('h2', { class: 'detail-subject', tabindex: '-1' }, item.subject || '(no subject)'),
    refs.meta, refs.actions, refs.summary, refs.email, refs.draft);
  renderDetailMeta();
  renderSummary();
  renderEmailPart();
  renderDraft();
}

function chip(text, color, cls = '') {
  return el('span', { class: `chip-label ${cls}` }, color ? el('i', { class: 'dot', style: `background:${color}`, 'aria-hidden': 'true' }) : null, text);
}

function renderDetailMeta() {
  const item = itemById(ui.view.id);
  if (!item) return;
  const status = statusOf(item);
  const when = item.date || item.at;
  refs.meta.replaceChildren(...[
    chip(STATUS_NAMES[status] || 'Sorted', colorOf(status), 'status'),
    item.smartLabel ? chip(item.smartLabel, '', 'smart') : null,
    item.priority === 'urgent' ? chip('Urgent', '', 'urgent') : null,
    el('span', { class: 'muted small when', title: when ? new Date(when).toLocaleString() : '' }, relTime(when)),
  ].filter(Boolean));
  const statusBtns = STATUS_CHOICES.map((s) =>
    el('button', { type: 'button', class: `seg${status === s ? ' on' : ''}`, 'aria-pressed': String(status === s), onclick: () => setStatus(item.id, s) },
      el('i', { class: 'dot', style: `background:${colorOf(s)}`, 'aria-hidden': 'true' }), STATUS_NAMES[s]));
  refs.actions.replaceChildren(
    el('div', { class: 'segs', role: 'group', 'aria-label': 'Status' }, statusBtns),
    el('div', { class: 'row-btns' },
      el('button', { type: 'button', class: 'small', onclick: () => archive(item.id), title: 'Archive (e)' }, 'Archive'),
      status === 'needs_reply' || status === 'todo' ? el('button', { type: 'button', class: 'small', onclick: () => markDone(item.id) }, 'Mark done') : null));
}

function renderSummary() {
  const item = itemById(ui.view.id);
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
  else refs.email.replaceChildren(emailView(document, v.email), v.email.html ? el('button', { type: 'button', class: 'link view-switch', onclick: () => { v.plain = false; renderEmailPart(); } }, 'Show the original layout') : null);
  refs.email.classList.toggle('has-html', !!(v.email?.html && !v.plain && !v.loading && !v.error));
}

// An HTML email in a sandboxed frame: no scripts, and nothing loads from outside until the person
// asks for pictures. The frame grows to fit, and wide layouts shrink to the panel's width.
function htmlView(v) {
  const e = v.email;
  const remote = hasRemoteImages(e.html);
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
        : [el('span', { class: 'muted small' }, remote ? 'Pictures are on for this email.' : '')],
      el('button', { type: 'button', class: 'link', onclick: () => { v.plain = true; renderEmailPart(); } }, 'Plain text')),
    el('div', { class: 'frame-wrap' }, frame));
}

function fitFrame(frame) {
  const d = frame.contentDocument;
  if (!d?.documentElement) return;
  const fit = () => {
    const root = d.documentElement;
    root.style.zoom = '';
    const wide = root.scrollWidth;
    const room = frame.clientWidth;
    if (wide > room + 2) root.style.zoom = String(Math.max(0.4, room / wide));
    const body = d.body || root;
    frame.style.height = `${Math.ceil(Math.max(body.scrollHeight, body.offsetHeight) * (Number(root.style.zoom) || 1)) + 2}px`;
  };
  fit();
  new ResizeObserver(fit).observe(d.body || d.documentElement);
  d.querySelectorAll('img').forEach((img) => img.addEventListener('load', fit, { once: true }));
}

function saveLabel(s) {
  return { dirty: 'Unsaved changes', saving: 'Saving…', saved: 'Saved', writing: 'Writing…' }[s] || '';
}

function renderDraft() {
  const v = ui.view;
  const item = itemById(v.id);
  if (!item) return;
  const busy = !!v.busy;
  const hasDraft = !!(item.draftId || item.draftText);
  const kids = [el('div', { class: 'draft-head' }, el('h3', {}, 'Draft reply'), el('span', { class: `save-state ${v.saveState}`, id: 'save-state', 'aria-live': 'polite' }, saveLabel(v.busy === 'redraft' || v.busy === 'draft' ? 'writing' : v.saveState)))];
  if (hasDraft) {
    const text = el('textarea', { id: 'draft-text', rows: '7', 'aria-label': 'Draft reply text', spellcheck: 'true', disabled: busy || undefined });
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
      }
    });
    kids.push(text, el('div', { class: 'draft-foot' },
      el('button', { type: 'button', class: 'primary', id: 'save-draft', onclick: saveDraft, disabled: busy || undefined }, 'Save to Gmail'),
      el('span', { class: 'muted small' }, 'Saved in the thread. Morrow never sends.')));
  } else {
    kids.push(el('div', { class: 'no-draft' },
      el('p', { class: 'muted' }, busy ? 'Writing a reply…' : 'No draft yet.'),
      el('button', { type: 'button', class: 'primary', onclick: writeReply, disabled: busy || undefined }, busy ? 'Writing' : 'Write a reply')));
  }
  kids.push(askMorrowBox(item, busy));
  refs.draft.replaceChildren(...kids);
  updateSaveState();
}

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
      el('button', { type: 'button', class: 'chip alt', disabled: busy || undefined, onclick: summarizeOne }, 'Summarize')),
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
  if (kind === 'summarize') renderSummary();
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
  busyCall('draft', { type: 'draftReply', id }, () => toast('Draft saved to Gmail'));
}

function summarizeOne() {
  busyCall('summarize', { type: 'summarize', id: ui.view.id }, (res) => (ui.view.summary = res.summary));
}

async function saveDraft() {
  const v = ui.view;
  const t = $('#draft-text');
  if (!v || !t || v.busy) return;
  const text = t.value;
  v.saveState = 'saving';
  updateSaveState();
  const res = await send({ type: 'saveDraft', id: v.id, text });
  if (ui.view !== v) return;
  if (res?.ok) {
    if (t.value === text) {
      ui.edits.delete(v.id);
      v.saveState = 'saved';
    } else v.saveState = 'dirty';
  } else {
    v.saveState = 'dirty';
    toast(res?.error || 'Morrow could not save the draft');
  }
  updateSaveState();
}

// ---------- Ask about your inbox ----------

function renderChat() {
  const log = $('#chat-log');
  const all = ui.state.items || [];
  log.replaceChildren(...ui.chat.map((t) => el('div', { class: 'turn' },
    el('p', { class: 'q' }, t.q),
    t.pending ? el('p', { class: 'muted thinking' }, el('span', { class: 'spin', 'aria-hidden': 'true' }), 'Looking through your inbox…')
      : t.error ? el('p', { class: 'chat-error' }, t.error)
        : answerView(document, t.a, t.ids.map((id) => all.find((i) => i.id === id)).filter(Boolean), openEmail))));
  if (ui.chat.length) log.append(el('button', { type: 'button', class: 'link clear', onclick: () => { ui.chat = []; renderChat(); } }, 'Clear'));
  log.hidden = !ui.chat.length;
  $('#chat-suggest').replaceChildren(...(ui.chat.length ? [] : SUGGEST.map((q) => el('button', { type: 'button', class: 'chip', onclick: () => askInbox(q) }, q))));
  log.scrollTop = log.scrollHeight;
}

async function askInbox(question) {
  const q = String(question || '').trim();
  if (!q || ui.chat.some((t) => t.pending)) return;
  const history = ui.chat.filter((t) => t.a).slice(-4).map((t) => ({ q: t.q, a: t.a }));
  const turn = { q, pending: true, ids: [] };
  ui.chat = [...ui.chat, turn].slice(-12);
  $('#ask-input').value = '';
  renderChat();
  const res = await send({ type: 'ask', question: q, history });
  turn.pending = false;
  if (res?.ok) Object.assign(turn, { a: res.answer, ids: res.itemIds || [] });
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
  for (const id of state.opened || []) ui.opened.add(id);
  ui.status = (await send({ type: 'status' })) || {};
  rerender();
}

function rerender() {
  renderSortButton();
  if (ui.view) {
    if (!itemById(ui.view.id)) return back();
    renderDetailMeta();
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
  $('#notice').hidden = true;

  if (!ready()) {
    $('#line').textContent = 'Not set up yet.';
    $('#tools').hidden = true;
    $('#chat').hidden = true;
    $('#main').replaceChildren($('#setup').content.cloneNode(true));
    $('#main').querySelector('[data-open-settings]').onclick = () => chrome.runtime.openOptionsPage();
    drawStrip({}, 0);
    return;
  }
  $('#tools').hidden = false;
  $('#chat').hidden = false;

  if (state.needsAuth) showNotice('Gmail needs you to sign in again.', el('button', { onclick: () => chrome.runtime.openOptionsPage() }, 'Reconnect Gmail'));
  else if (/slow down/i.test(state.lastError || '')) showNotice(state.lastError, null, 'info');
  else if (state.lastError) showNotice(`The last check stopped: ${state.lastError}`);
  else if (settings.provider === 'ollama' && isSmallModel(settings.ollamaModel)) {
    showNotice(`${settings.ollamaModel} is a very small model, so labels and drafts will be rough. Pick a bigger one, such as qwen2.5:3b, in Settings.`, el('button', { onclick: () => chrome.runtime.openOptionsPage() }, 'Open settings'), '');
  }
  const drafts = groupItems({ ...state, items: items() }).needs_reply.filter((i) => i.draftId).length;
  $('#line').textContent = headline(drafts, state, nextRun);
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
  if (e.key === 'Escape') {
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
  if (typing) return;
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
    } else if (e.key === 'r') {
      e.preventDefault();
      $('#ask-morrow')?.focus();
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
  } else if (e.key === 'r') {
    e.preventDefault();
    $('#ask-input').focus();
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

$('#settings').onclick = () => chrome.runtime.openOptionsPage();
$('#expand').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('panel.html?view=full') });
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
  label: '<path d="M3 12V5a2 2 0 0 1 2-2h7l9 9-9 9-9-9z"/>',
};
const icon = (key, color) => {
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
  const count = (key) => (groups[key] ? groups[key].length : boxItems(all, key, { now }).length);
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
      renderSidebar(groups, now);
    } }, title, el('span', { class: 'mb-chev', 'aria-hidden': 'true' }));
    return el('section', { class: `mb-section${closed ? ' closed' : ''}` }, head, el('div', { class: 'mb-rows' }, rows));
  };
  const smart = (ui.settings.smartLabels || []).filter((l) => l.name);
  $('#sidebar').replaceChildren(...[
    block('mailboxes', 'Mailboxes', [row('all'), row('needs_reply', statusColor('needs_reply')), row('todo', statusColor('todo')), row('waiting', statusColor('waiting')), row('fyi', statusColor('fyi')), row('promotion', statusColor('promotion'))]),
    block('morrow', 'Morrow', [row('drafts'), row('urgent', 'var(--red)'), row('done', 'var(--green)'), row('archived')]),
    block('labels', 'Smart labels', smart.map((l) => row(`label:${l.name}`, l.color))),
  ].filter(Boolean));
  // The list's own header names the mailbox, as Apple Mail does.
  const t = ui.tab;
  const shown = t === 'all' ? ['needs_reply', 'todo', 'waiting', 'fyi', 'promotion'].reduce((a, k) => a + groups[k].length, 0)
    : groups[t] ? groups[t].length : boxItems(all, t, { now, query: ui.query }).length;
  $('#list-head').replaceChildren(el('h2', {}, boxName(ui.tab)), el('p', { class: 'muted small num' }, ui.query ? `${shown} matching “${ui.query}”` : `${plural(shown, 'email')}`));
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
  if (settings.account) b.replaceChildren(avatarEl(document, { name, email: settings.account, size: 30 }));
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

// Full view: a column of filters, the list, and the open email side by side.
function layoutFull() {
  document.body.classList.add('full');
  document.title = 'Morrow';
  $('#expand').hidden = true;
  const rail = el('aside', { class: 'rail', 'aria-label': 'Mailboxes' });
  const sidebar = el('nav', { id: 'sidebar', class: 'sidebar', 'aria-label': 'Mailboxes' });
  sidebar.addEventListener('keydown', sidebarKeys, true);
  rail.append($('.top'), $('.day'), sidebar);
  $('#tools').before(el('header', { id: 'list-head', class: 'list-head' }));
  $('#overview').append($('#chat'));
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

chrome.storage.onChanged.addListener((_c, area) => area === 'local' && load());
send({ type: 'seen' });
load();
setInterval(load, 60000);
