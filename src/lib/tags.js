// @ tags: what the menu suggests, how picks are sent to the AI, and what they insert in a draft.
// Pure functions. Everything here is text; nothing is ever turned into HTML.
const oneLine = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const lower = (v) => String(v || '').toLowerCase();

export const GROUPS = [
  ['person', 'People'],
  ['email', 'Emails'],
  ['label', 'Labels'],
  ['file', 'Files'],
  ['attachment', 'Attachments'],
  ['doc', 'From your computer'],
  ['event', 'Calendar'],
  ['note', 'Granola notes'],
  ['times', 'Times'],
];

export const DOC_CHARS = 2500;
const isoDay = (ts) => (ts ? new Date(ts).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');

// Files attached to emails in Morrow's list, newest first: { itemId, name, subject }.
export function attachmentsFromItems(items = []) {
  const out = [];
  for (const i of [...items].sort((a, b) => (b.date || b.at || 0) - (a.date || a.at || 0))) {
    for (const name of (i.files || []).slice(0, 5)) out.push({ itemId: String(i.id), name: oneLine(name, 120), subject: oneLine(i.subject, 100), from: nameOf(i.from) });
    if (out.length >= 200) break;
  }
  return out;
}

// The @word just before the caret: { start, query } or null. The @ starts the text or follows a space.
export function atQuery(text = '', caret = text.length) {
  const before = String(text).slice(0, caret);
  const m = before.match(/(^|\s)@([^\s@]{0,30})$/);
  return m ? { start: caret - m[2].length - 1, query: m[2] } : null;
}

// How well a query fits a label: 3 starts the label, 2 starts a word, 1 anywhere, 0 not at all.
export function score(query, ...texts) {
  const q = lower(query).trim();
  if (!q) return 1;
  let best = 0;
  for (const t of texts) {
    const s = lower(t);
    if (!s) continue;
    if (s.startsWith(q)) best = Math.max(best, 3);
    else if (s.split(/[\s.@_<>()-]+/).some((w) => w.startsWith(q))) best = Math.max(best, 2);
    else if (s.includes(q)) best = Math.max(best, 1);
  }
  return best;
}

const nameOf = (raw = '') => oneLine(String(raw).replace(/<[^>]*>/g, '').replace(/^"|"$/g, ''), 80);

// Senders from Morrow's items, most recent first, one per address.
export function peopleFromItems(items = []) {
  const seen = new Map();
  for (const i of [...items].sort((a, b) => (b.date || b.at || 0) - (a.date || a.at || 0))) {
    const email = lower(i.fromEmail).trim();
    if (!email || seen.has(email)) continue;
    seen.set(email, { name: nameOf(i.from) || email, email });
  }
  return [...seen.values()];
}

export function emailsFromItems(items = []) {
  return [...items]
    .filter((i) => i && i.id && !i.skipped && i.subject)
    .sort((a, b) => (b.date || b.at || 0) - (a.date || a.at || 0))
    .map((i) => ({ id: String(i.id), subject: oneLine(i.subject, 140), from: nameOf(i.from) }));
}

export function labelsFrom(settings = {}) {
  const status = Object.values(settings.statusLabels || {}).map((l) => l?.name).filter(Boolean);
  const smart = (settings.smartLabels || []).map((l) => l?.name).filter(Boolean);
  return [...new Set([...status, ...smart])];
}

// The menu: groups of { kind, key, label, sub, value }, best matches first, at most `per` a group.
// sources: { people, emails, labels, files, times } where times is a list of slot strings.
export function suggest(query = '', sources = {}, { per = 4 } = {}) {
  const pick = (list, make, texts) =>
    list
      .map((x) => ({ x, s: score(query, ...texts(x)) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, per)
      .map((r) => make(r.x));
  const groups = {
    person: pick(sources.people || [], (p) => ({ kind: 'person', key: `p:${p.email}`, label: p.name || p.email, sub: p.email, value: { name: p.name || p.email, email: p.email } }), (p) => [p.name, p.email]),
    email: pick(sources.emails || [], (e) => ({ kind: 'email', key: `e:${e.id}`, label: e.subject, sub: e.from, value: { id: e.id, subject: e.subject } }), (e) => [e.subject, e.from]),
    label: pick(sources.labels || [], (l) => ({ kind: 'label', key: `l:${l}`, label: l, sub: '', value: l }), (l) => [l, String(l).replace(/^[^\p{L}\p{N}]+/u, '')]),
    file: pick(sources.files || [], (f) => ({ kind: 'file', key: `f:${f.id || f.link}`, label: f.name, sub: 'Google Drive', value: { name: f.name, link: f.link } }), (f) => [f.name]),
    attachment: pick(sources.attachments || [], (a) => ({ kind: 'attachment', key: `a:${a.itemId}:${a.name}`, label: a.name, sub: a.from ? `From ${a.from}` : a.subject, value: { itemId: a.itemId, name: a.name } }), (a) => [a.name, a.subject, a.from]),
    doc: [
      ...(sources.docs || []).filter((d) => score(query, d.name) > 0).slice(0, per).map((d) => ({ kind: 'doc', key: `d:${d.name}`, label: d.name, sub: 'From your computer', value: { name: d.name, text: d.text } })),
      ...(sources.canPickFile && score(query, 'file', 'upload', 'computer', 'attach', 'document', 'pdf') > 0 ? [{ kind: 'doc', key: 'd:pick', label: 'Choose a file…', sub: 'PDF, Word, Excel or text from your computer', value: { pick: true } }] : []),
    ],
    event: pick(sources.events || [], (e) => ({ kind: 'event', key: `ev:${e.id || e.line}`, label: e.title, sub: e.when, value: oneLine(e.line, 160) }), (e) => [e.title, e.when]),
    note: pick(sources.notes || [], (n) => ({ kind: 'note', key: `n:${n.id}`, label: n.title, sub: n.at ? `Granola, ${isoDay(n.at)}` : 'Granola', value: { id: n.id, title: n.title } }), (n) => [n.title]),
    times: (sources.times || []).length && score(query, 'times', 'free', 'availability', 'slots') > 0
      ? [{ kind: 'times', key: 'times', label: 'Free times', sub: `${sources.times.length} open slots`, value: sources.times.slice(0, 5) }]
      : [],
  };
  return GROUPS.map(([kind, title]) => ({ kind, title, items: groups[kind] })).filter((g) => g.items.length);
}

// Flatten the groups for keyboard moves.
export const flat = (groups = []) => groups.flatMap((g) => g.items);

const isHttps = (u) => /^https:\/\/[^\s"'<>]+$/i.test(String(u || ''));

// The newer kinds are left out when empty, so older readers see the shape they know.
const NEWER = ['docs', 'attachments', 'events', 'notes'];
const dropEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([k, v]) => !NEWER.includes(k) || v.length));

// Picked tags, as the structured context sent with a question. Deduped and capped.
export function serializeTokens(tokens = []) {
  const out = { people: [], items: [], labels: [], files: [], times: [], docs: [], attachments: [], events: [], notes: [] };
  const seen = new Set();
  for (const t of tokens || []) {
    if (!t || seen.has(t.key)) continue;
    seen.add(t.key);
    const v = t.value;
    if (t.kind === 'person' && v?.email) out.people.push({ name: oneLine(v.name, 80), email: oneLine(lower(v.email), 120) });
    else if (t.kind === 'email' && v?.id) out.items.push(oneLine(v.id, 40));
    else if (t.kind === 'label' && v) out.labels.push(oneLine(v, 60));
    else if (t.kind === 'file' && v?.name) out.files.push({ name: oneLine(v.name, 120), link: isHttps(v.link) ? v.link.slice(0, 300) : '' });
    else if (t.kind === 'times' && Array.isArray(v)) out.times = v.slice(0, 5).map((x) => oneLine(x, 80));
    else if (t.kind === 'doc' && v?.name && typeof v.text === 'string') out.docs.push({ name: oneLine(v.name, 120), text: String(v.text).slice(0, DOC_CHARS) });
    else if (t.kind === 'attachment' && v?.itemId && v?.name) out.attachments.push({ itemId: oneLine(v.itemId, 40), name: oneLine(v.name, 120) });
    else if (t.kind === 'event' && typeof v === 'string') out.events.push(oneLine(v, 160));
    else if (t.kind === 'note' && v?.id) out.notes.push({ id: oneLine(v.id, 40), title: oneLine(v.title, 140) });
  }
  return dropEmpty(out);
}

// The background trusts nothing from a page: the same shape again, checked.
export function sanitizeTags(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const arr = (a, n) => (Array.isArray(a) ? a.slice(0, n) : []);
  const tags = {
    people: arr(raw.people, 6).filter((p) => p && typeof p.email === 'string' && /@/.test(p.email)).map((p) => ({ name: oneLine(p.name, 80), email: oneLine(lower(p.email), 120) })),
    items: arr(raw.items, 8).filter((x) => typeof x === 'string' || typeof x === 'number').map((x) => oneLine(x, 40)),
    labels: arr(raw.labels, 6).filter((x) => typeof x === 'string').map((x) => oneLine(x, 60)),
    files: arr(raw.files, 6).filter((f) => f && typeof f.name === 'string').map((f) => ({ name: oneLine(f.name, 120), link: isHttps(f.link) ? String(f.link).slice(0, 300) : '' })),
    times: arr(raw.times, 5).filter((x) => typeof x === 'string').map((x) => oneLine(x, 80)),
    docs: arr(raw.docs, 3).filter((d) => d && typeof d.name === 'string' && typeof d.text === 'string').map((d) => ({ name: oneLine(d.name, 120), text: String(d.text).slice(0, DOC_CHARS) })),
    attachments: arr(raw.attachments, 3).filter((a) => a && typeof a.itemId === 'string' && typeof a.name === 'string').map((a) => ({ itemId: oneLine(a.itemId, 40), name: oneLine(a.name, 120) })),
    events: arr(raw.events, 6).filter((x) => typeof x === 'string').map((x) => oneLine(x, 160)),
    notes: arr(raw.notes, 3).filter((n) => n && /^not_[A-Za-z0-9]{14}$/i.test(String(n.id))).map((n) => ({ id: String(n.id), title: oneLine(n.title, 140) })),
  };
  return Object.values(tags).some((v) => v.length) ? dropEmpty(tags) : null;
}

export function firstName(name = '', email = '') {
  const n = nameOf(name);
  if (n && !/@/.test(n)) {
    // "Smith, Anna" is written surname first.
    const parts = n.includes(',') ? n.split(',').slice(1).join(' ').trim().split(/\s+/) : n.split(/\s+/);
    if (parts[0]) return parts[0];
  }
  const local = String(email || n).split('@')[0].split(/[._-]/)[0];
  return local ? local[0].toUpperCase() + local.slice(1) : '';
}

// The plain text a pick puts in a draft.
export function draftInsert(token) {
  const v = token?.value;
  if (!token) return '';
  if (token.kind === 'person') return firstName(v?.name, v?.email);
  if (token.kind === 'file') return `${oneLine(v?.name, 120)}: ${isHttps(v?.link) ? v.link : ''}`.trim();
  if (token.kind === 'times') return (Array.isArray(v) ? v : []).map((t) => `- ${oneLine(t, 80)}`).join('\n');
  if (token.kind === 'email') return oneLine(v?.subject, 140);
  if (token.kind === 'label') return oneLine(v, 60);
  if (token.kind === 'doc' || token.kind === 'attachment') return oneLine(v?.name, 120);
  if (token.kind === 'event') return oneLine(v, 160);
  if (token.kind === 'note') return oneLine(v?.title, 140);
  return '';
}

// Replace "@query" ending at the caret with text. Returns { text, caret }.
export function replaceAt(text, at, caret, insert) {
  const before = text.slice(0, at.start);
  const after = text.slice(caret);
  const multi = insert.includes('\n');
  const lead = multi && before && !before.endsWith('\n') ? '\n' : '';
  const tail = multi ? (after.startsWith('\n') ? '' : '\n') : after.startsWith(' ') ? '' : ' ';
  const out = `${before}${lead}${insert}${tail}`;
  return { text: out + after, caret: out.length };
}
