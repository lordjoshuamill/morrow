// Thin Gmail REST client. It can read, label, and create, update or delete drafts.
// There is deliberately no send method anywhere in Morrow.
const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export class GmailAuthError extends Error {}
export class GmailError extends Error {
  constructor(status, text) {
    super(`Gmail ${status}: ${text.slice(0, 200)}`);
    this.status = status;
  }
}

const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });

// onAuthFail clears a rejected token so the next getToken() fetches a fresh one.
export function makeGmail(getToken, fetchImpl = fetch, onAuthFail = async () => {}) {
  async function call(path, init = {}, retried = false) {
    const token = await getToken();
    const res = await fetchImpl(BASE + path, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
    });
    if (res.status === 401) {
      await onAuthFail();
      if (!retried) return call(path, init, true);
      throw new GmailAuthError('Gmail sign-in expired');
    }
    if (!res.ok) throw new GmailError(res.status, await res.text());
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
    getThread: (id, format = 'full') => call(`/threads/${id}?format=${format}`),
    listLabels: () => call('/labels').then((r) => r?.labels || []),
    createLabel: (name) => call('/labels', post({ name, labelListVisibility: 'labelShow', messageListVisibility: 'show' })),
    modifyMessage: (id, add, remove) => modify('messages', id, add, remove),
    modifyThread: (id, add, remove) => modify('threads', id, add, remove),
    createDraft: (raw, threadId) => call('/drafts', post({ message: { raw, threadId } })),
    // Replace a draft's message in place. Callers use this only for drafts Morrow made.
    updateDraft: (id, raw, threadId) => call(`/drafts/${id}`, { method: 'PUT', body: JSON.stringify({ id, message: { raw, threadId } }) }),
    getDraft: (id) => call(`/drafts/${id}?format=full`),
    deleteDraft: (id) => call(`/drafts/${id}`, { method: 'DELETE' }),
    // The addresses this account sends as, so Morrow never sorts or answers the user's own mail.
    listOwnAddresses: () => call('/settings/sendAs').then((r) => (r?.sendAs || []).map((a) => String(a.sendAsEmail || '').toLowerCase()).filter(Boolean)),
  };
}
