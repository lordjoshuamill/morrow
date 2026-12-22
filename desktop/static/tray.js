// The tray flyout: what needs you next, a way into Morrow, and the whole menu, Quit included.
// Left and right click both open it, so there's only ever one pop-up. It reads the same storage as the app.
import { updateText, runUpdateAction } from '../../src/lib/updatetext.js';

const $ = (s) => document.querySelector(s);
const COLORS = ['#ff9f0a', '#34c759', '#5e5ce6', '#0a84ff', '#ff375f', '#bf5af2', '#64d2ff', '#8e8e93'];
const initials = (name = '') => (name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
const colorOf = (s = '') => COLORS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
const timeOf = (t) => (t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (k === 'onclick') n.onclick = v; else n.setAttribute(k, v);
  n.append(...kids.filter((k) => k != null));
  return n;
}

// Urgent first, then mail with a draft ready, then the rest that needs you; newest first within each.
function upNext(items) {
  const open = items.filter((i) => !i.archived && !i.done && !i.snoozedUntil && ['needs_reply', 'todo'].includes(i.status));
  const rank = (i) => (i.priority === 'urgent' ? 0 : i.draftId ? 1 : 2);
  return open.sort((a, b) => rank(a) - rank(b) || (b.date || 0) - (a.date || 0));
}

function tag(i) {
  if (i.priority === 'urgent') return el('span', { class: 'st urgent' }, 'Urgent');
  if (i.draftId) return el('span', { class: 'st draft' }, 'Draft ready');
  return el('span', { class: 'st todo' }, i.status === 'todo' ? 'To do' : 'Needs reply');
}

async function render() {
  const { state = {}, settings = {} } = await chrome.storage.local.get(['state', 'settings']);
  const next = upNext(state.items || []);
  const checked = timeOf(state.lastRun);
  $('#line').textContent = !settings.account ? 'Connect Gmail to start'
    : settings.paused ? 'Sorting is paused'
    : `${next.length} need you${checked ? ` · checked ${checked}` : ''}`;
  const rows = next.slice(0, 4).map((i) => el('button', { type: 'button', class: 'row', 'data-id': i.id, onclick: () => morrowDesktop.open(`#open=${encodeURIComponent(i.id)}`) },
    el('span', { class: 'av', style: `background:${colorOf(i.fromEmail || i.from)}`, 'aria-hidden': 'true' }, initials(i.from)),
    el('span', { class: 'who' }, el('b', {}, i.from || i.fromEmail || 'Unknown'), el('small', {}, i.subject || '(no subject)')),
    tag(i)));
  // Storage changes with every email sorted. Redraw the rows only when they look different, so
  // the one under the pointer doesn't flicker.
  const drawn = rows.map((r) => r.outerHTML).join('');
  if ($('#list').dataset.drawn !== drawn) {
    $('#list').replaceChildren(...rows);
    $('#list').dataset.drawn = drawn;
  }
  $('#listLabel').hidden = !next.length;
  $('#empty').hidden = !!next.length || !settings.account;
  $('#review').disabled = !next.length;
  const p = $('#pause');
  p.setAttribute('aria-pressed', String(!!settings.paused));
  p.title = settings.paused ? 'Resume sorting' : 'Pause sorting';
  p.setAttribute('aria-label', p.title);
  const shape = settings.paused ? 'play' : 'pause';
  if (p.dataset.shape !== shape) { p.innerHTML = settings.paused ? PLAY : PAUSE; p.dataset.shape = shape; }
  $('#sortNow').disabled = !settings.account || !!settings.paused;
}
const PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10-6.5z"/></svg>';

// Shows a found update: Download, its progress, then Restart to Update.
async function showUpdate(u) {
  u ||= await morrowDesktop.updateInfo();
  const t = updateText(u || {});
  $('#update').hidden = !t.found;
  if (!t.found) return;
  $('#updateTitle').textContent = t.title;
  $('#updateDetail').textContent = t.detail;
  $('#updateBar').hidden = t.progress == null;
  $('#updateBar').style.setProperty('--p', `${t.progress || 0}%`);
  $('#updateBtn').hidden = !t.action;
  $('#updateBtn').textContent = t.label || '';
  $('#updateBtn').onclick = () => runUpdateAction(t.action);
}

// The menu: Check for updates says what it found, right in its own row.
async function showCheck(u) {
  u ||= await morrowDesktop.updateInfo();
  const s = u?.status;
  $('#checkText').textContent = s === 'checking' ? 'Checking for updates…' : s === 'latest' ? 'Morrow is up to date' : s === 'error' ? 'Couldn’t check. Try again' : 'Check for updates';
  $('#checkUpdates').disabled = s === 'checking';
}
morrowDesktop.onUpdate((u) => { showUpdate(u); showCheck(u); });
morrowDesktop.onShown(() => { showUpdate(); showCheck(); morrowDesktop.loginItem().then((on) => { $('#loginItem').checked = !!on; }); });
showUpdate();

$('#review').onclick = () => morrowDesktop.open('#review');
$('#open').onclick = () => morrowDesktop.open('');
$('#settings').onclick = () => morrowDesktop.open('#settings');
$('#checkUpdates').onclick = () => morrowDesktop.checkUpdates().then(() => showCheck());
$('#loginItem').onchange = (e) => morrowDesktop.setLoginItem(e.target.checked);
$('#quit').onclick = () => morrowDesktop.quit();
$('#sortNow').onclick = () => morrowDesktop.sortNow();
$('#pause').onclick = () => morrowDesktop.setPaused($('#pause').getAttribute('aria-pressed') !== 'true');
morrowDesktop.loginItem().then((on) => { $('#loginItem').checked = !!on; });
showCheck();
addEventListener('keydown', (e) => { if (e.key === 'Escape') morrowDesktop.hide(); });
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && (changes.state || changes.settings)) render(); });
morrowDesktop.onShown(render);
render();
