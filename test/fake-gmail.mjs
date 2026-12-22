// An in-memory Gmail for tests. Like the real client, it can send only when made with canSend.
import { toBase64Url } from '../src/lib/reply.js';

export const NOW = new Date('2026-12-14T10:00:00').getTime();
export const DAY = 24 * 3600 * 1000;

export function mail(id, { from = 'Ada <ada@x.com>', to = 'Me <me@x.com>', cc = '', subject = 'Hello', body = 'Hello', threadId = `t-${id}`, labels = ['INBOX'], date = NOW - 3600e3, replyTo = '' } = {}) {
  const headers = [
    { name: 'From', value: from }, { name: 'To', value: to }, { name: 'Subject', value: subject }, { name: 'Message-ID', value: `<${id}@x>` },
  ];
  if (cc) headers.push({ name: 'Cc', value: cc });
  if (replyTo) headers.push({ name: 'Reply-To', value: replyTo });
  return { id, threadId, labelIds: [...labels], internalDate: String(date), snippet: body, payload: { mimeType: 'text/plain', headers, body: { data: toBase64Url(body) } } };
}

// The headers of a raw message Morrow built, as Gmail gives them back.
const headersOf = (raw) => Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8').split('\r\n\r\n')[0].split('\r\n').map((l) => ({ name: l.slice(0, l.indexOf(':')), value: l.slice(l.indexOf(':') + 1).trim() }));
// The text of a raw reply Morrow built.
const bodyOf = (raw) => {
  const text = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8').split('\r\n\r\n').slice(1).join('');
  return Buffer.from(text.replace(/\r\n/g, ''), 'base64').toString('utf8').replace(/\r\n/g, '\n');
};

export function fakeGmail(messages = [], { labels = [{ id: 'INBOX', name: 'INBOX' }], now = NOW, canSend = false } = {}) {
  const store = [...messages];
  const allLabels = [...labels];
  const calls = { modify: [], threadModify: [], drafts: [], updated: [], created: [], deleted: [], lists: [], sent: [] };
  let n = 0;
  const byDateDesc = (a, b) => Number(b.internalDate) - Number(a.internalDate);
  const matches = (m, q, labelIds) => {
    if (labelIds.some((l) => !m.labelIds.includes(l))) return false;
    if (/(^|\s)in:sent/.test(q) && !m.labelIds.includes('SENT')) return false;
    if (/in:inbox/.test(q) && !m.labelIds.includes('INBOX')) return false;
    if (/-in:sent/.test(q) && m.labelIds.includes('SENT')) return false;
    if (m.labelIds.includes('DRAFT')) return false;
    const days = q.match(/newer_than:(\d+)d/);
    if (days && Number(m.internalDate) < now - Number(days[1]) * DAY) return false;
    return true;
  };
  const listMessages = async (q = '', { max = 100, pageToken = '', labelIds = [] } = {}) => {
    calls.lists.push({ q, labelIds, pageToken });
    const all = store.filter((m) => matches(m, q, labelIds)).sort(byDateDesc);
    const start = Number(pageToken || 0);
    const page = all.slice(start, start + max);
    return {
      messages: page.map((m) => ({ id: m.id, threadId: m.threadId })),
      nextPageToken: start + max < all.length ? String(start + max) : '',
      resultSizeEstimate: all.length,
    };
  };
  const find = (id) => {
    const m = store.find((x) => x.id === id);
    if (!m) throw Object.assign(new Error('not found'), { status: 404 });
    return m;
  };
  const apply = (m, add, remove) => {
    m.labelIds = [...new Set([...m.labelIds.filter((l) => !remove.includes(l)), ...add])];
  };
  const gmail = {
    calls,
    store,
    labels: allLabels,
    listMessages,
    listMessageIds: (q, max = 100, o = {}) => listMessages(q, { ...o, max }).then((r) => r.messages),
    getMessage: async (id) => structuredClone(find(id)),
    getThread: async (id) => ({ id, messages: structuredClone(store.filter((m) => m.threadId === id)) }),
    listLabels: async () => structuredClone(allLabels),
    createLabel: async (name) => {
      calls.created.push(name);
      const l = { id: `L${++n}`, name };
      allLabels.push(l);
      return l;
    },
    modifyMessage: async (id, add, remove) => {
      calls.modify.push({ id, add, remove });
      apply(find(id), add, remove);
    },
    modifyThread: async (id, add, remove) => {
      calls.threadModify.push({ id, add, remove });
      for (const m of store.filter((x) => x.threadId === id)) apply(m, add, remove);
    },
    // The draft's text, decoded from the raw message Morrow built (or changed by a test, to stand for an edit).
    draftText: {},
    draftHeaders: {},
    getDraft: async (id) => {
      if (!(id in gmail.draftText)) throw Object.assign(new Error('Gmail 404'), { status: 404 });
      return { id, message: { id: `dm-${id}`, labelIds: ['DRAFT'], payload: { mimeType: 'text/plain', headers: gmail.draftHeaders[id] || [], body: { data: toBase64Url(gmail.draftText[id]) } } } };
    },
    updateDraft: async (id, raw, threadId) => {
      calls.updated.push({ id, raw, threadId });
      if (!(id in gmail.draftText)) throw Object.assign(new Error('Gmail 404'), { status: 404 });
      gmail.draftText[id] = bodyOf(raw);
      gmail.draftHeaders[id] = headersOf(raw);
      return { id };
    },
    createDraft: async (raw, threadId) => {
      const id = `d${calls.drafts.length + 1}-${threadId}`;
      calls.drafts.push({ id, raw, threadId });
      gmail.draftText[id] = bodyOf(raw);
      gmail.draftHeaders[id] = headersOf(raw);
      store.push({ id: `dm-${id}`, threadId, labelIds: ['DRAFT'], internalDate: String(now), payload: { headers: [] } });
      return { id };
    },
    listDrafts: async () => store.filter((m) => m.labelIds.includes('DRAFT')).sort(byDateDesc).map((m) => ({ id: m.id.replace(/^dm-/, ''), message: { id: m.id, threadId: m.threadId } })),
    deleteDraft: async (id) => {
      calls.deleted.push(id);
      delete gmail.draftText[id];
      const i = store.findIndex((m) => m.id === `dm-${id}`);
      if (i >= 0) store.splice(i, 1);
      return null;
    },
  };
  if (canSend) gmail.sendDraft = async (id, raw = '') => {
    if (!(id in gmail.draftText)) throw Object.assign(new Error('Gmail 404: Requested entity was not found.'), { status: 404 });
    if (raw) { gmail.draftText[id] = bodyOf(raw); gmail.draftHeaders[id] = headersOf(raw); }
    calls.sent.push({ id, text: gmail.draftText[id], headers: Object.fromEntries((gmail.draftHeaders[id] || []).map((h) => [h.name, h.value])) });
    delete gmail.draftText[id];
    return { id: `s-${id}`, threadId: calls.drafts.find((d) => d.id === id)?.threadId || 't-new' };
  };
  return gmail;
}

export const labelName = (gmail, id) => gmail.labels.find((l) => l.id === id)?.name;
