// Building blocks for the side panel that don't need Chrome, so they can be tested.
// Email text is untrusted: it only ever reaches the page as text nodes, never as HTML.

import { markListens } from './morph.js';

// el('div', { class: 'x', onclick }, 'text', child) with any document. Strings become text nodes.
export function makeEl(doc) {
  return function el(tag, attrs = {}, ...kids) {
    const n = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'style') n.style.cssText = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) { n.addEventListener(k.slice(2), v); markListens(n); }
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat(Infinity)) if (k != null && k !== false) n.append(typeof k === 'string' || typeof k === 'number' ? String(k) : k);
    return n;
  };
}

export const DAY = 24 * 3600 * 1000;

export function relTime(ts, now = Date.now()) {
  if (!ts) return '';
  const mins = Math.round((now - ts) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return new Date(ts).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

// Items saved by Morrow 0.3 have a label instead of a status.
export const statusOf = (i) => (i.done ? 'done' : i.status || (i.draftId ? 'needs_reply' : 'fyi'));

export const STATUS_NAMES = { needs_reply: 'Needs Reply', todo: 'To Do', fyi: 'FYI', promotion: 'Promotion', waiting: 'Waiting', done: 'Done' };

// Case-insensitive match on sender, subject and summary. Every word must appear.
export function matchesQuery(item, query = '') {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [item.from, item.to, item.subject, item.summary, item.smartLabel].filter(Boolean).join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

// The overview's lists. Archived and done mail leaves the inbox, so it leaves these too.
export function groupItems(state = {}, { now = Date.now(), query = '', days = 14 } = {}) {
  const waiting = Object.values(state.waiting || {}).sort((a, b) => a.since - b.since);
  const waitingThreads = new Set(waiting.map((w) => w.threadId));
  const recent = (state.items || [])
    .filter((i) => !i.skipped && !i.archived && !i.done && !i.snoozedUntil && (i.wokeAt || i.date || i.at) >= now - days * DAY)
    .filter((i) => matchesQuery(i, query))
    .sort((a, b) => (b.wokeAt || b.date || b.at) - (a.wokeAt || a.date || a.at));
  const by = (s) => recent.filter((i) => statusOf(i) === s);
  const urgentFirst = (a, b) => (b.priority === 'urgent') - (a.priority === 'urgent');
  return {
    needs_reply: by('needs_reply').filter((i) => !waitingThreads.has(i.threadId)).sort(urgentFirst),
    todo: by('todo').sort(urgentFirst),
    waiting: waiting.filter((w) => matchesQuery({ to: w.to, subject: w.subject }, query)),
    fyi: by('fyi'),
    promotion: by('promotion'),
  };
}

// The email view's header and text. Everything from the email goes in as text.
export function emailView(doc, email, { onToggleEarlier } = {}) {
  const el = makeEl(doc);
  const people = [email.to && `To ${email.to}`, email.cc && `Cc ${email.cc}`].filter(Boolean).join(' · ');
  const body = el('div', { class: 'email-body', 'aria-label': 'Email text' });
  body.textContent = email.body || '(This email has no text.)';
  const parts = [
    el('div', { class: 'email-meta' },
      el('p', { class: 'email-from' }, el('b', {}, email.fromName || email.fromEmail || email.from || 'Unknown sender'),
        email.fromEmail && email.fromName && email.fromName !== email.fromEmail ? el('span', { class: 'muted' }, ` <${email.fromEmail}>`) : null),
      people ? el('p', { class: 'muted small email-people' }, people) : null),
    body,
  ];
  if (email.earlier) {
    const earlier = el('div', { class: 'email-earlier', hidden: true });
    earlier.textContent = email.earlier;
    const toggle = el('button', { type: 'button', class: 'link', 'aria-expanded': 'false' }, 'Show earlier messages');
    toggle.addEventListener('click', () => {
      const open = earlier.hidden;
      earlier.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? 'Hide earlier messages' : 'Show earlier messages';
      onToggleEarlier?.(open);
    });
    parts.push(el('div', { class: 'earlier-wrap' }, toggle, earlier));
  }
  return el('div', { class: 'email' }, parts);
}

// What the inbox chat shows for one answer: the text, then the emails it points to.
export function answerView(doc, answer, items = [], onOpen = () => {}) {
  const el = makeEl(doc);
  const text = el('p', { class: 'answer-text' });
  text.textContent = answer;
  const rows = items.map((i) =>
    el('li', {}, el('button', { type: 'button', class: 'ref', 'data-id': i.id, onclick: () => onOpen(i.id) },
      el('span', { class: 'ref-who' }, i.from || 'Unknown sender'),
      el('span', { class: 'ref-subject' }, i.subject || '(no subject)'))));
  return el('div', { class: 'answer' }, text, rows.length ? el('ul', { class: 'refs', 'aria-label': 'Emails in this answer' }, rows) : null);
}

// Morrow's extra mailboxes for the full view's sidebar, beyond the status groups:
// drafts ready, urgent, done, archived, and one per smart label.
const live = (i) => !i.done && !i.archived && !i.snoozedUntil;
export const EXTRA_BOXES = {
  drafts: { name: 'Drafts ready', test: (i) => !!i.draftId && live(i) },
  urgent: { name: 'Urgent', test: (i) => i.priority === 'urgent' && live(i) },
  snoozed: { name: 'Snoozed', test: (i) => !!i.snoozedUntil, all: true, order: (a, b) => a.snoozedUntil - b.snoozedUntil },
  done: { name: 'Done', test: (i) => !!i.done },
  archived: { name: 'Archived', test: (i) => !!i.archived && !i.done && !i.snoozedUntil },
  screener: { name: 'Screener', test: (i) => !!i.screening && !i.done, all: true },
  autoarchived: { name: 'Archived for you', test: (i) => !!i.autoArchived && !!i.archived && !i.done && !i.snoozedUntil },
};

export function boxItems(state = {}, key = '', { now = Date.now(), query = '', days = 30 } = {}) {
  const label = key.startsWith('label:') ? key.slice(6) : '';
  const box = EXTRA_BOXES[key];
  const test = label ? (i) => i.smartLabel === label && live(i) : box?.test;
  if (!test) return [];
  return (state.items || [])
    .filter((i) => !i.skipped && (box?.all || (i.wokeAt || i.date || i.at) >= now - days * DAY) && test(i) && matchesQuery(i, query))
    .sort(box?.order || ((a, b) => (b.wokeAt || b.date || b.at) - (a.wokeAt || a.date || a.at)));
}

// Categories at the top of the inbox, as in Apple Mail. Primary holds people and anything that
// needs you; Transactions holds receipts, orders, bills and bookings; Updates holds the rest of
// what companies and apps send; Promotions holds offers and newsletters.
export const CATEGORIES = [
  ['primary', 'Primary'],
  ['transactions', 'Transactions'],
  ['updates', 'Updates'],
  ['promotions', 'Promotions'],
  ['everything', 'All mail'],
];
const MONEY = /finance|invoice|receipt|order|shipping|deliver|travel|booking|bank|payment|bill/i;
const MONEY_SUBJECT = /\b(receipt|order|invoice|payment|paid|refund|shipped|shipping|delivered|delivery|booking|reservation|ticket|statement|bill|subscription|renewal)\b/i;

export function categoryOf(item = {}) {
  const status = statusOf(item);
  if (status === 'promotion') return 'promotions';
  if (status === 'needs_reply' || status === 'todo') return 'primary';
  const company = !!item.org || item.fromPerson === false;
  if (MONEY.test(item.smartLabel || '') || (company && MONEY_SUBJECT.test(item.subject || ''))) return 'transactions';
  return company ? 'updates' : 'primary';
}

// The inbox's groups, kept to one category. Waiting threads are the user's own, so they're Primary.
export function inCategory(groups, category) {
  if (!category || category === 'everything') return groups;
  const keep = (list) => list.filter((i) => categoryOf(i) === category);
  return {
    needs_reply: keep(groups.needs_reply),
    todo: keep(groups.todo),
    waiting: category === 'primary' ? groups.waiting : [],
    fyi: keep(groups.fyi),
    promotion: keep(groups.promotion),
  };
}

// An error in plain words: a short title, and Ollama's or Gmail's own words under it, without the JSON.
export function noticeWords(text = '') {
  const t = String(text);
  const inner = (t.match(/"(?:error|message)"\s*:\s*"((?:[^"\\]|\\.)*)/) || [])[1];
  const raw = (inner ? inner.replace(/\\\\/g, '\\').replace(/\\"/g, '"') : t).trim();
  if (/llama-server binary not found|error starting llama-server/i.test(t)) return { title: 'Ollama couldn’t start its model', detail: 'Quit Ollama and open it again. If this keeps happening, install Ollama again from ollama.com.' };
  if (/Ollama is not running/i.test(t)) return { title: 'Ollama isn’t running', detail: 'Open Ollama on this computer. Morrow carries on by itself once it answers.' };
  const m = t.match(/^(The last check stopped|[^:]{4,60}):\s*([\s\S]+)$/);
  if (m) return { title: m[1], detail: (inner ? raw : m[2]).replace(/\s+/g, ' ').slice(0, 220) };
  return { title: t.slice(0, 200), detail: '' };
}
