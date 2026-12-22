// Thin Gmail REST client. It can read, label, and create, update or delete drafts.
// Only a client made with canSend can send, and only the user's own press of Send makes one.
const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export class GmailAuthError extends Error {}
export class GmailError extends Error {
  constructor(status, text, path = '') {
    super(`Gmail ${status}: ${gmailMessage(text)}`);
    this.status = status;
    this.detail = String(text || '').slice(0, 600);
    this.path = path;
  }
}
// Gmail asked Morrow to slow down. The pass stops quietly and the next check carries on.
export class GmailRateError extends GmailError {
  constructor(text, path) {
    super(429, text, path);
    this.message = 'Gmail asked Morrow to slow down for a minute. Sorting carries on at the next check.';
  }
}

// Gmail's own words from its JSON error, without the JSON.
export function gmailMessage(text = '') {
  try {
    const m = JSON.parse(text)?.error?.message;
    if (m) return String(m).replace(/\s+/g, ' ').slice(0, 160);
  } catch { /* not JSON */ }
  return String(text).replace(/\s+/g, ' ').slice(0, 160);
}

export const isRateLimit = (status, text = '') =>
  status === 429 || (status === 403 && /rateLimitExceeded|userRateLimitExceeded|quota exceeded|RATE_LIMIT/i.test(text));

// What each call costs against Gmail's per-user limit (15,000 units a minute, 250 a second).
export function unitsFor(path, method = 'GET') {
  if (path === '/drafts/send') return 100;
  if (path.startsWith('/drafts')) return method === 'PUT' ? 15 : method === 'POST' || method === 'DELETE' ? 10 : 5;
  if (path.startsWith('/threads')) return 10;
  if (path.startsWith('/labels') && method === 'GET') return 1;
  if (path.startsWith('/profile') || path.startsWith('/settings')) return 1;
  return 5;
}

// Keeps Morrow well under Gmail's limits: at most perMinute units in any minute and perSecond in
// any second. A call that would have to wait too long is refused, so the pass stops and resumes later.
export function makePacer({ perMinute = 8000, perSecond = 120, maxWait = 20000, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), refuse = () => new GmailRateError("Morrow paused itself to stay under Gmail's limit", "pacer") } = {}) {
  const spent = [];
  return async function take(units) {
    let waited = 0;
    for (;;) {
      const t = now();
      while (spent.length && t - spent[0][0] >= 60000) spent.shift();
      const minute = spent.reduce((n, [, u]) => n + u, 0);
      const recent = spent.filter(([x]) => t - x < 1000);
      const second = recent.reduce((n, [, u]) => n + u, 0);
      if (minute + units <= perMinute && second + units <= perSecond) {
        spent.push([t, units]);
        return waited;
      }
      const wait = second + units > perSecond && recent.length ? 1000 - (t - recent[0][0]) : 60000 - (t - spent[0][0]);
      if (waited + wait > maxWait) throw refuse();
      await sleep(Math.max(25, wait));
      waited += Math.max(25, wait);
    }
  };
}

// One pacer for the whole extension, shared by every Gmail client it makes.
const sharedPacer = makePacer();
const BACKOFF = [2000, 5000, 12000];

const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });

// onAuthFail clears a rejected token so the next getToken() fetches a fresh one.
export function makeGmail(getToken, fetchImpl = fetch, onAuthFail = async () => {}, { pacer = sharedPacer, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onCall = () => {}, canSend = false } = {}) {
  async function call(path, init = {}, retried = false, attempt = 0) {
    const method = init.method || 'GET';
    await pacer(unitsFor(path, method));
    const token = await getToken();
    const started = Date.now();
    const res = await fetchImpl(BASE + path, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    });
    onCall({ method, path: path.replace(/\/[A-Za-z0-9_-]{10,}/g, '/…').split('?')[0], status: res.status, ms: Date.now() - started });
    if (res.status === 401) {
      await onAuthFail();
      if (!retried) return call(path, init, true, attempt);
      throw new GmailAuthError('Gmail sign-in expired');
    }
    if (!res.ok) {
      const text = await res.text();
      if (isRateLimit(res.status, text)) {
        // Wait a little longer each time, then let the pass stop and the next check carry on.
        if (attempt < BACKOFF.length) {
          await sleep(BACKOFF[attempt]);
          return call(path, init, retried, attempt + 1);
        }
        throw new GmailRateError(text, path);
      }
      throw new GmailError(res.status, text, path);
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  // One page of message ids, newest first: { messages, nextPageToken, resultSizeEstimate }.
  async function listMessages(q = '', { max = 100, pageToken = '', labelIds = [] } = {}) {
    const p = new URLSearchParams({ maxResults: String(max) });
    if (q) p.set('q', q);
    if (pageToken) p.set('pageToken', pageToken);
    for (const id of labelIds) p.append('labelIds', id);
    const r = (await call(`/messages?${p}`)) || {};
    return { messages: r.messages || [], nextPageToken: r.nextPageToken || '', resultSizeEstimate: r.resultSizeEstimate || 0 };
  }

  const modify = (kind, id, add = [], remove = []) =>
    call(`/${kind}/${id}/modify`, post({ addLabelIds: add.filter(Boolean), removeLabelIds: remove.filter(Boolean) }));

  return {
    profile: () => call('/profile'),
    listMessages,
    // Just the ids of the first page, for simple callers.
    listMessageIds: (q, max = 100, opts = {}) => listMessages(q, { ...opts, max }).then((r) => r.messages),
    getMessage: (id, format = 'full') => call(`/messages/${id}?format=${format}`),
    // One attachment's bytes, for pictures inside an email (cid: images). Read-only.
    getAttachment: (messageId, attachmentId) => call(`/messages/${messageId}/attachments/${attachmentId}`),
    getThread: (id, format = 'full') => call(`/threads/${id}?format=${format}`),
    listLabels: () => call('/labels').then((r) => r?.labels || []),
    createLabel: (name) => call('/labels', post({ name, labelListVisibility: 'labelShow', messageListVisibility: 'show' })),
    modifyMessage: (id, add, remove) => modify('messages', id, add, remove),
    modifyThread: (id, add, remove) => modify('threads', id, add, remove),
    createDraft: (raw, threadId) => call('/drafts', post({ message: { raw, threadId } })),
    // Replace a draft's message in place. Callers use this only for drafts Morrow made.
    updateDraft: (id, raw, threadId) => call(`/drafts/${id}`, { method: 'PUT', body: JSON.stringify({ id, message: { raw, threadId } }) }),
    getDraft: (id) => call(`/drafts/${id}?format=full`),
    // The drafts in the account, newest first: [{ id, message: { id, threadId } }]. Used to find one in a thread.
    listDrafts: (max = 100) => call(`/drafts?maxResults=${max}`).then((r) => r?.drafts || []),
    deleteDraft: (id) => call(`/drafts/${id}`, { method: 'DELETE' }),
    ...(canSend ? { // With raw, Gmail puts those words in the draft and sends it in one step.
    sendDraft: (id, raw = '', threadId) => call('/drafts/send', post({ id, ...(raw ? { message: { raw, ...(threadId ? { threadId } : {}) } } : {}) })) } : {}),
    // The addresses this account sends as, so Morrow never sorts or answers the user's own mail.
    listOwnAddresses: () => call('/settings/sendAs').then((r) => (r?.sendAs || []).map((a) => String(a.sendAsEmail || '').toLowerCase()).filter(Boolean)),
  };
}
