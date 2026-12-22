// Read-only Google Workspace calls: Calendar busy times and events, Contacts search and Drive
// file names. Morrow never creates or accepts events and never reads what is inside a file.
import { GOOGLE_APPS } from './auth.js';
import { makePacer, isRateLimit, gmailMessage } from './gmail.js';

const CAL = 'https://www.googleapis.com/calendar/v3';
const PEOPLE = 'https://people.googleapis.com/v1';
const DRIVE = 'https://www.googleapis.com/drive/v3';

export class WorkspaceError extends Error {
  constructor(app, status, text = '') {
    super(`${GOOGLE_APPS[app]?.name || 'Google'} ${status}: ${gmailMessage(text)}`);
    this.app = app;
    this.status = status;
  }
}

// The API is switched off in the user's Google Cloud project.
export class WorkspaceDisabledError extends WorkspaceError {
  constructor(app, text) {
    super(app, 403, text);
    this.code = 'disabled';
    this.link = GOOGLE_APPS[app].console;
    this.message = `Turn on the ${GOOGLE_APPS[app].api} in your Google Cloud project`;
  }
}

// Google said no to this app's scope: the sign-in never granted it.
export class WorkspaceScopeError extends WorkspaceError {
  constructor(app, text) {
    super(app, 403, text);
    this.code = 'scope';
    this.message = `Turn ${GOOGLE_APPS[app].name} off and on again in Settings to give Morrow access`;
  }
}

export const isDisabled = (status, text = '') =>
  status === 403 && /SERVICE_DISABLED|accessNotConfigured|has not been used in project|is disabled/i.test(text);
export const isScopeDenied = (status, text = '') =>
  status === 403 && /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(text);

// Its own pacer, far under Google's limits, so Workspace never eats into Gmail's.
const sharedPacer = makePacer({ perMinute: 240, perSecond: 8, maxWait: 8000, refuse: () => Object.assign(new Error('Morrow is pacing Google calls. Try again in a moment.'), { code: 'paced' }) });
const BACKOFF = [1500, 4000];

const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')).toString();
const shortPath = (url) => url.replace(/^https:\/\/[^/]+/, '').split('?')[0];

export function makeWorkspace(getToken, fetchImpl = fetch, onAuthFail = async () => {}, { pacer = sharedPacer, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onCall = () => {} } = {}) {
  async function call(app, url, init = {}, retried = false, attempt = 0) {
    await pacer(1);
    const token = await getToken();
    const started = Date.now();
    const res = await fetchImpl(url, { ...init, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) } });
    onCall({ app, method: init.method || 'GET', path: shortPath(url), status: res.status, ms: Date.now() - started });
    if (res.status === 401) {
      await onAuthFail();
      if (!retried) return call(app, url, init, true, attempt);
      throw new WorkspaceError(app, 401, 'Google sign-in expired');
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (isDisabled(res.status, text)) throw new WorkspaceDisabledError(app, text);
      if (isScopeDenied(res.status, text)) throw new WorkspaceScopeError(app, text);
      if (isRateLimit(res.status, text) && attempt < BACKOFF.length) {
        await sleep(BACKOFF[attempt]);
        return call(app, url, init, retried, attempt + 1);
      }
      throw new WorkspaceError(app, res.status, text);
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  // Busy blocks on the primary calendar: [{ start, end }] as epoch ms.
  async function freeBusy(timeMin, timeMax, timeZone = 'UTC') {
    const r = await call('calendar', `${CAL}/freeBusy`, {
      method: 'POST',
      body: JSON.stringify({ timeMin: new Date(timeMin).toISOString(), timeMax: new Date(timeMax).toISOString(), timeZone, items: [{ id: 'primary' }] }),
    });
    const busy = r?.calendars?.primary?.busy || [];
    return busy.map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) })).filter((b) => b.end > b.start);
  }

  // Upcoming events on the primary calendar: title and times only.
  async function events(timeMin, timeMax, max = 20) {
    const r = await call('calendar', `${CAL}/calendars/primary/events?${q({
      timeMin: new Date(timeMin).toISOString(),
      timeMax: new Date(timeMax).toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(max),
      fields: 'items(summary,start,end,status)',
    })}`);
    return (r?.items || [])
      .filter((e) => e.status !== 'cancelled')
      .map((e) => ({ title: String(e.summary || '(no title)').slice(0, 120), start: Date.parse(e.start?.dateTime || e.start?.date), end: Date.parse(e.end?.dateTime || e.end?.date), allDay: !e.start?.dateTime }));
  }

  // Meetings in the next hours with who is invited, for meeting briefs.
  async function meetings(timeMin, timeMax, max = 15) {
    const r = await call('calendar', `${CAL}/calendars/primary/events?${q({
      timeMin: new Date(timeMin).toISOString(),
      timeMax: new Date(timeMax).toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: String(max),
      fields: 'items(id,summary,start,end,status,htmlLink,attendees(email,displayName,self,resource,responseStatus))',
    })}`);
    return (r?.items || [])
      .filter((e) => e.status !== 'cancelled' && !(e.attendees || []).some((a) => a.self && a.responseStatus === 'declined'))
      .map((e) => ({
        id: String(e.id || ''), title: String(e.summary || '(no title)').slice(0, 120), start: Date.parse(e.start?.dateTime || e.start?.date), end: Date.parse(e.end?.dateTime || e.end?.date), allDay: !e.start?.dateTime,
        link: /^https:\/\/www\.google\.com\/calendar\//.test(e.htmlLink || '') ? e.htmlLink : '',
        attendees: (e.attendees || []).slice(0, 30).map((a) => ({ email: String(a.email || '').toLowerCase(), name: String(a.displayName || '').slice(0, 80), self: !!a.self, resource: !!a.resource })),
      }));
  }

  // People in Contacts and "other contacts" (people the user has written to). Google asks for an
  // empty warmup search before the first real one, so its cache is fresh.
  let warmed = false;
  async function searchPeople(query, max = 8) {
    const mask = { readMask: 'names,emailAddresses' };
    if (!warmed) {
      await Promise.allSettled([
        call('contacts', `${PEOPLE}/people:searchContacts?query=&${q(mask)}`),
        call('contacts', `${PEOPLE}/otherContacts:search?query=&${q(mask)}`),
      ]);
      warmed = true;
    }
    const term = String(query || '').trim().slice(0, 60);
    if (!term) return [];
    const [a, b] = await Promise.all([
      call('contacts', `${PEOPLE}/people:searchContacts?${q({ query: term, pageSize: String(max), ...mask })}`),
      call('contacts', `${PEOPLE}/otherContacts:search?${q({ query: term, pageSize: String(max), ...mask })}`),
    ]);
    const seen = new Set();
    const out = [];
    for (const r of [...(a?.results || []), ...(b?.results || [])]) {
      const email = String(r.person?.emailAddresses?.[0]?.value || '').toLowerCase();
      if (!email || seen.has(email)) continue;
      seen.add(email);
      out.push({ name: String(r.person?.names?.[0]?.displayName || '').slice(0, 80), email });
    }
    return out.slice(0, max);
  }

  // Drive files whose name contains the words: name and link only.
  async function searchFiles(query, max = 8) {
    const term = String(query || '').trim().slice(0, 60).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const r = await call('drive', `${DRIVE}/files?${q({
      q: `${term ? `name contains '${term}' and ` : ''}trashed = false`,
      pageSize: String(max),
      orderBy: term ? undefined : 'viewedByMeTime desc',
      fields: 'files(id,name,webViewLink,mimeType)',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    })}`);
    return (r?.files || []).map((f) => ({ id: f.id, name: String(f.name || '').slice(0, 120), link: /^https:\/\//.test(f.webViewLink || '') ? f.webViewLink : `https://drive.google.com/open?id=${encodeURIComponent(f.id)}`, type: String(f.mimeType || '') }));
  }

  // Profile photos of the people in Contacts and other contacts, by email address. Google's
  // generated letter pictures are left out, so Morrow's own initials show instead.
  async function contactPhotos(maxPages = 3) {
    const out = {};
    const add = (people) => {
      for (const p of people || []) {
        const photo = (p.photos || []).find((x) => !x.default && /^https:\/\//.test(x.url || ''));
        if (!photo) continue;
        for (const e of p.emailAddresses || []) {
          const key = String(e.value || '').trim().toLowerCase();
          if (key.includes('@') && !out[key]) out[key] = photo.url;
        }
      }
    };
    const lists = [
      [`${PEOPLE}/people/me/connections`, 'connections', { personFields: 'emailAddresses,photos' }],
      [`${PEOPLE}/otherContacts`, 'otherContacts', { readMask: 'emailAddresses,photos' }],
    ];
    for (const [url, key, mask] of lists) {
      let token = '';
      for (let i = 0; i < maxPages; i++) {
        const r = await call('contacts', `${url}?${q({ ...mask, pageSize: '1000', pageToken: token })}`);
        add(r?.[key]);
        token = r?.nextPageToken || '';
        if (!token) break;
      }
    }
    return out;
  }

  return { freeBusy, events, meetings, searchPeople, searchFiles, contactPhotos };
}
