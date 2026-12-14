import { withDefaults, aiReady } from './lib/settings.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) n.append(k);
  return n;
};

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
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'short' });
}

const clock = (ts) => new Date(ts).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

function threadLink(item, account) {
  const u = account ? `?authuser=${encodeURIComponent(account)}` : '';
  return `https://mail.google.com/mail/${u}#all/${item.threadId}`;
}

function row(item, settings) {
  const color = settings.labels.find((l) => l.name === item.label)?.color || 'var(--muted)';
  return el(
    'li',
    {},
    el(
      'a',
      { href: threadLink(item, settings.account), target: '_blank', rel: 'noopener', title: `Open in Gmail (${item.label})` },
      el('span', { class: 'bar', style: `background:${color}` }),
      el('span', { class: 'who' }, item.from || 'Unknown sender'),
      el('span', { class: 'when num' }, relTime(item.at)),
      el('span', { class: 'subject' }, item.subject),
      item.summary ? el('span', { class: 'summary' }, item.summary) : null
    )
  );
}

function group(title, items, settings, cls = '', limit = 6) {
  const list = el('ul', { class: 'mail' }, items.slice(0, limit).map((i) => row(i, settings)));
  const g = el('section', { class: `group ${cls}` }, el('h2', {}, title, el('span', { class: 'num' }, String(items.length))), list);
  if (items.length > limit) {
    const more = el('button', { class: 'quiet more' }, `Show ${items.length - limit} more`);
    more.onclick = () => {
      list.replaceChildren(...items.map((i) => row(i, settings)));
      more.remove();
    };
    g.append(more);
  }
  return g;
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
    strip.append(el('div', { class: 'next', style: `left:${pos(nextRun)}%`, title: `Next sort at ${clock(nextRun)}` }));
  }
  strip.append(el('div', { class: 'now', style: `left:${pos(now)}%` }));
}

function headline(today, state, nextRun) {
  const drafts = today.filter((i) => i.draftId).length;
  const parts = [];
  parts.push(drafts ? `${drafts} ${drafts === 1 ? 'draft' : 'drafts'} waiting in Gmail` : today.length ? 'No replies needed so far' : 'Nothing sorted yet today');
  if (state.lastRun) parts.push(`Last sorted ${clock(state.lastRun)}`);
  if (nextRun) parts.push(`next at ${clock(nextRun)}`);
  return parts.join('. ').replace('. next', ', next') + '.';
}

async function render() {
  const { settings: raw, state = {} } = await chrome.storage.local.get(['settings', 'state']);
  const settings = withDefaults(raw);
  const status = await chrome.runtime.sendMessage({ type: 'status' }).catch(() => ({}));
  const nextRun = status?.nextRun || 0;

  $('#date').textContent = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  const main = $('#main');
  main.replaceChildren();
  const notice = $('#notice');
  notice.hidden = true;

  if (!aiReady(settings) || !settings.googleClientId || !settings.account) {
    $('#line').textContent = 'Not set up yet.';
    main.append($('#setup').content.cloneNode(true));
    main.querySelector('[data-open-settings]').onclick = () => chrome.runtime.openOptionsPage();
    drawStrip({}, 0);
    return;
  }

  if (state.needsAuth || state.lastError) {
    notice.hidden = false;
    notice.className = 'notice error';
    notice.replaceChildren(el('p', {}, state.needsAuth ? 'Gmail needs you to sign in again.' : `The last sort stopped: ${state.lastError}`));
    if (state.needsAuth) {
      const b = el('button', {}, 'Reconnect Gmail');
      b.onclick = () => chrome.runtime.openOptionsPage();
      notice.append(b);
    }
  }

  const startOfDay = new Date().setHours(0, 0, 0, 0);
  const items = state.items || [];
  const today = items.filter((i) => i.at >= startOfDay);
  $('#line').textContent = headline(today, state, settings.paused ? 0 : nextRun);
  drawStrip(state, settings.paused ? 0 : nextRun);

  const recent = items.filter((i) => i.at >= Date.now() - 36 * 3600 * 1000);
  const urgent = recent.filter((i) => i.priority === 'urgent');
  const drafts = recent.filter((i) => i.draftId && i.priority !== 'urgent');
  if (urgent.length) main.append(group('Needs you first', urgent, settings, 'first'));
  if (drafts.length) main.append(group('Drafts ready', drafts, settings));

  const counts = {};
  for (const i of today) counts[i.label] = (counts[i.label] || 0) + 1;
  const tally = settings.labels.filter((l) => counts[l.name]);
  if (tally.length) {
    main.append(
      el(
        'section',
        { class: 'group' },
        el('h2', {}, 'Sorted today', el('span', { class: 'num' }, String(today.length))),
        el('div', { class: 'tally' }, tally.map((l) => el('span', {}, el('i', { class: 'dot', style: `background:${l.color}` }), l.name, el('b', {}, String(counts[l.name])))))
      )
    );
  }
  if (!urgent.length && !drafts.length && !tally.length) {
    main.append(el('section', { class: 'empty' }, el('h2', {}, 'A quiet inbox'), el('p', { class: 'muted' }, 'New mail is sorted on its own. Tap Sort now to check straight away.')));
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
  if (res && !res.ok && res.error) {
    const n = $('#notice');
    n.hidden = false;
    n.className = 'notice error';
    n.textContent = res.error;
  }
  render();
};

chrome.storage.onChanged.addListener((_c, area) => area === 'local' && render());
chrome.runtime.sendMessage({ type: 'seen' }).catch(() => {});
render();
setInterval(render, 60000);
