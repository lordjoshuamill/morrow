import { withDefaults, aiReady } from './lib/settings.js';
import { isSmallModel } from './lib/providers/ollama.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k);
  return n;
};

const DAY = 24 * 3600 * 1000;
const DAY_START = 6;
const DAY_END = 24;
const pos = (ts) => {
  const d = new Date(ts);
  const h = d.getHours() + d.getMinutes() / 60;
  return Math.min(100, Math.max(0, ((h - DAY_START) / (DAY_END - DAY_START)) * 100));
};

export function relTime(ts, now = Date.now()) {
  const mins = Math.round((now - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return new Date(ts).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

const clock = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function threadLink(threadId, account) {
  const u = account ? `?authuser=${encodeURIComponent(account)}` : '';
  return `https://mail.google.com/mail/${u}#all/${threadId}`;
}

// Items saved by Morrow 0.3 have a label instead of a status.
const statusOf = (i) => i.status || (i.draftId ? 'needs_reply' : 'fyi');

const QUICK = [
  ['Shorter', 'Make it shorter.'],
  ['More formal', 'Make it more formal.'],
  ['Warmer', 'Make it warmer and friendlier.'],
];

let openRedo = '';
let pending = '';

async function act(type, payload, button) {
  pending = payload.id;
  if (button) {
    button.disabled = true;
    button.textContent = 'Writing';
  }
  const res = await chrome.runtime.sendMessage({ type, ...payload }).catch((e) => ({ ok: false, error: e.message }));
  pending = '';
  if (res?.ok) openRedo = '';
  else showNotice(res?.error || 'Morrow could not write that draft');
  render();
}

function redoBox(item) {
  const input = el('input', { placeholder: 'Or say what to change', 'aria-label': 'What to change in the draft', maxlength: '300' });
  const go = el('button', { class: 'primary small', type: 'submit' }, 'Redo');
  const form = el('form', { class: 'redo' },
    el('div', { class: 'chips' }, QUICK.map(([label, instruction]) =>
      el('button', { type: 'button', class: 'chip', onclick: (e) => act('redraft', { id: item.id, instruction }, e.currentTarget) }, label))),
    el('div', { class: 'row' }, input, go));
  form.onsubmit = (e) => {
    e.preventDefault();
    if (input.value.trim()) act('redraft', { id: item.id, instruction: input.value.trim() }, go);
  };
  return form;
}

function row(item, settings) {
  const status = statusOf(item);
  const color = settings.statusLabels[status]?.color || 'var(--muted)';
  const busy = pending === item.id;
  const actions = [];
  if (item.draftId) actions.push(el('span', { class: 'mark-ok' }, 'Draft ready'));
  if (status === 'needs_reply' && item.draftId) {
    actions.push(el('button', { class: 'link', type: 'button', disabled: busy, 'aria-expanded': String(openRedo === item.id),
      onclick: () => { openRedo = openRedo === item.id ? '' : item.id; render(); } }, busy ? 'Writing' : 'Redo draft'));
  } else if (!item.draftId && status !== 'promotion') {
    actions.push(el('button', { class: 'link', type: 'button', disabled: busy, onclick: (e) => act('draftReply', { id: item.id }, e.currentTarget) }, busy ? 'Writing' : 'Draft reply'));
  }
  return el('li', {},
    el('a', { href: threadLink(item.threadId, settings.account), target: '_blank', rel: 'noopener', title: 'Open in Gmail' },
      el('span', { class: 'bar', style: `background:${color}` }),
      el('span', { class: 'who' }, item.from || 'Unknown sender'),
      el('span', { class: 'when num' }, relTime(item.date || item.at)),
      el('span', { class: 'subject' }, item.subject),
      item.summary ? el('span', { class: 'summary' }, item.summary) : null),
    el('div', { class: 'item-actions' }, item.smartLabel ? el('span', { class: 'tag' }, item.smartLabel) : null, actions),
    openRedo === item.id && !busy ? redoBox(item) : null);
}

function waitingRow(w, settings, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - w.since) / DAY));
  const to = (w.to || '').replace(/<[^>]+>/g, '').replace(/"/g, '').split(',')[0].trim() || 'Someone';
  return el('li', {},
    el('a', { href: threadLink(w.threadId, settings.account), target: '_blank', rel: 'noopener', title: 'Open in Gmail' },
      el('span', { class: 'bar', style: `background:${settings.statusLabels.waiting.color}` }),
      el('span', { class: 'who' }, to),
      el('span', { class: 'when num' }, days ? `${plural(days, 'day')}` : 'today'),
      el('span', { class: 'subject' }, w.subject || '(no subject)')),
    el('div', { class: 'item-actions' }, w.followUpDraftId ? el('span', { class: 'mark-ok' }, 'Follow-up drafted') : el('span', { class: 'muted small' }, days ? `Waiting ${plural(days, 'day')} for a reply` : 'Waiting for a reply')));
}

function list(items, make, limit) {
  const ul = el('ul', { class: 'mail' }, items.slice(0, limit).map(make));
  if (items.length <= limit) return [ul];
  const more = el('button', { class: 'quiet more', type: 'button' }, `Show ${items.length - limit} more`);
  more.onclick = () => {
    ul.replaceChildren(...items.map(make));
    more.remove();
  };
  return [ul, more];
}

function section(title, items, make, { cls = '', limit = 6, collapsed = false } = {}) {
  const count = el('span', { class: 'num' }, String(items.length));
  if (collapsed) {
    return el('details', { class: `group ${cls}` }, el('summary', {}, el('h2', {}, title, count)), list(items, make, limit));
  }
  return el('section', { class: `group ${cls}` }, el('h2', {}, title, count), list(items, make, limit));
}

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

function showNotice(text, button) {
  const notice = $('#notice');
  notice.hidden = false;
  notice.className = 'notice error';
  notice.replaceChildren(...[el('p', {}, text), button].filter(Boolean));
}

function importBlock(imp) {
  const total = Math.max(imp.total || 0, imp.done || 0);
  const pct = total ? Math.round((imp.done / total) * 100) : 0;
  return el('section', { class: 'import', 'aria-live': 'polite' },
    el('p', {}, el('b', {}, 'Sorting your inbox: '), `${imp.done} of about ${total}`),
    el('div', { class: 'meter', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, el('i', { style: `width:${pct}%` })),
    el('p', { class: 'muted small' }, `Going back ${imp.days} days, newest first. Mail older than a week is labeled, not drafted.`));
}

async function render() {
  // Don't pull the redo box out from under someone typing in it.
  if (document.activeElement?.closest?.('.redo')) return;
  const { settings: raw, state = {} } = await chrome.storage.local.get(['settings', 'state']);
  const settings = withDefaults(raw);
  const status = await chrome.runtime.sendMessage({ type: 'status' }).catch(() => ({}));
  const nextRun = settings.paused ? 0 : status?.nextRun || 0;

  $('#date').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const main = $('#main');
  main.replaceChildren();
  $('#notice').hidden = true;

  if (!aiReady(settings) || !settings.account) {
    $('#line').textContent = 'Not set up yet.';
    main.append($('#setup').content.cloneNode(true));
    main.querySelector('[data-open-settings]').onclick = () => chrome.runtime.openOptionsPage();
    drawStrip({}, 0);
    return;
  }

  if (state.needsAuth) showNotice('Gmail needs you to sign in again.', el('button', { onclick: () => chrome.runtime.openOptionsPage() }, 'Reconnect Gmail'));
  else if (state.lastError) showNotice(`The last check stopped: ${state.lastError}`);
  else if (settings.provider === 'ollama' && isSmallModel(settings.ollamaModel)) {
    showNotice(`${settings.ollamaModel} is a very small model, so labels and drafts will be rough. Pick a bigger one, such as qwen2.5:3b, in Settings.`, el('button', { onclick: () => chrome.runtime.openOptionsPage() }, 'Open settings'));
    $('#notice').className = 'notice';
  }

  const now = Date.now();
  const waiting = Object.values(state.waiting || {}).sort((a, b) => a.since - b.since);
  const waitingThreads = new Set(waiting.map((w) => w.threadId));
  const recent = (state.items || [])
    .filter((i) => !i.skipped && (i.date || i.at) >= now - 14 * DAY)
    .sort((a, b) => (b.date || b.at) - (a.date || a.at));
  const by = (s) => recent.filter((i) => statusOf(i) === s);
  const urgentFirst = (a, b) => (b.priority === 'urgent') - (a.priority === 'urgent');
  const needsReply = by('needs_reply').filter((i) => !waitingThreads.has(i.threadId)).sort(urgentFirst);
  const todo = by('todo').sort(urgentFirst);
  const fyi = by('fyi');

  $('#line').textContent = headline(needsReply.filter((i) => i.draftId).length, state, nextRun);
  drawStrip(state, nextRun);
  if (state.import?.active) main.append(importBlock(state.import));

  const make = (i) => row(i, settings);
  if (needsReply.length) main.append(section('Needs reply', needsReply, make, { cls: 'first' }));
  if (todo.length) main.append(section('To do', todo, make));
  if (waiting.length) main.append(section('Waiting', waiting, (w) => waitingRow(w, settings, now)));
  if (fyi.length) main.append(section('FYI', fyi, make, { collapsed: true, limit: 10 }));
  if (!needsReply.length && !todo.length && !waiting.length && !fyi.length && !state.import?.active) {
    main.append(el('section', { class: 'empty' }, el('h2', {}, 'A quiet inbox'), el('p', { class: 'muted' }, 'New mail is sorted every few minutes. Tap Sort now to check straight away.')));
  }
}

$('#settings').onclick = () => chrome.runtime.openOptionsPage();
$('#sort').onclick = async () => {
  const b = $('#sort');
  b.disabled = true;
  b.textContent = 'Sorting';
  const res = await chrome.runtime.sendMessage({ type: 'sort' }).catch((e) => ({ ok: false, error: e.message }));
  b.disabled = false;
  b.textContent = 'Sort now';
  await render();
  if (res && !res.ok && res.error) showNotice(res.error);
};

chrome.storage.onChanged.addListener((_c, area) => area === 'local' && render());
chrome.runtime.sendMessage({ type: 'seen' }).catch(() => {});
render();
setInterval(render, 60000);
