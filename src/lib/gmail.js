// Thin Gmail REST client. It can read, label and create drafts.
// There is deliberately no send method anywhere in Morrow.
const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export class GmailAuthError extends Error {}
export class GmailError extends Error {
  constructor(status, text) {
    super(`Gmail ${status}: ${text.slice(0, 200)}`);
    this.status = status;
  }
}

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
    return res.status === 204 ? null : res.json();
  }
  return {
    profile: () => call('/profile'),
    listMessages: (q, max = 100) => call(`/messages?maxResults=${max}&q=${encodeURIComponent(q)}`).then((r) => r.messages || []),
    getMessage: (id) => call(`/messages/${id}?format=full`),
    listLabels: () => call('/labels').then((r) => r.labels || []),
    createLabel: (name) =>
      call('/labels', { method: 'POST', body: JSON.stringify({ name, labelListVisibility: 'labelShow', messageListVisibility: 'show' }) }),
    addLabel: (id, labelId) => call(`/messages/${id}/modify`, { method: 'POST', body: JSON.stringify({ addLabelIds: [labelId] }) }),
    createDraft: (raw, threadId) => call('/drafts', { method: 'POST', body: JSON.stringify({ message: { raw, threadId } }) }),
  };
}
