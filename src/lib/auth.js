// Google sign-in for Morrow. Gmail is always asked for; Calendar, Contacts and Drive only when
// the user turns them on in Settings. Each extra is read-only.
export const SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
// Your name and profile photo, for the avatar. Google treats this as basic, non-sensitive access.
export const PROFILE_SCOPE = 'https://www.googleapis.com/auth/userinfo.profile';

export const GOOGLE_APPS = {
  calendar: {
    name: 'Google Calendar',
    note: 'Morrow reads when you are busy to offer free times in drafts. It never adds or accepts events.',
    scopes: ['https://www.googleapis.com/auth/calendar.readonly'],
    api: 'Google Calendar API',
    console: 'https://console.cloud.google.com/apis/library/calendar-json.googleapis.com?project=morrow-517716',
  },
  contacts: {
    name: 'Google Contacts',
    note: 'Lets you @ mention people from your contacts. Names and addresses only.',
    scopes: ['https://www.googleapis.com/auth/contacts.readonly', 'https://www.googleapis.com/auth/contacts.other.readonly'],
    api: 'People API',
    console: 'https://console.cloud.google.com/apis/library/people.googleapis.com?project=morrow-517716',
  },
  drive: {
    name: 'Google Drive',
    note: 'Lets you @ mention files by name and link. Morrow never opens what is inside them.',
    scopes: ['https://www.googleapis.com/auth/drive.metadata.readonly'],
    api: 'Google Drive API',
    console: 'https://console.cloud.google.com/apis/library/drive.googleapis.com?project=morrow-517716',
  },
};

export const APP_KEYS = Object.keys(GOOGLE_APPS);

// Gmail and your profile first, then each enabled app's scopes, without repeats.
export function scopesFor(apps = {}) {
  const out = [SCOPE, PROFILE_SCOPE];
  for (const k of APP_KEYS) if (apps[k]) for (const s of GOOGLE_APPS[k].scopes) if (!out.includes(s)) out.push(s);
  return out;
}

// Which apps a set of granted scopes covers in full.
export function appsGranted(scopes = []) {
  const set = new Set(scopes);
  const out = {};
  for (const k of APP_KEYS) out[k] = GOOGLE_APPS[k].scopes.every((s) => set.has(s));
  return out;
}

// An app is usable only when the user turned it on and Google granted every scope it needs.
export const appOn = (settings, key) => !!settings?.googleApps?.[key] && !!appsGranted(settings?.googleScopes || [])[key];

export function buildAuthUrl({ clientId, redirectUri, interactive, loginHint, scopes = [SCOPE] }) {
  const list = scopes.includes(SCOPE) ? scopes : [SCOPE, ...scopes];
  const p = new URLSearchParams({
    client_id: clientId,
    response_type: 'token',
    redirect_uri: redirectUri,
    scope: list.join(' '),
    include_granted_scopes: 'true',
    prompt: interactive ? 'select_account consent' : 'none',
  });
  if (loginHint) p.set('login_hint', loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

// Reads the token and the scopes Google granted. Without a scope param, Google granted what was asked.
export function parseRedirect(url, now = Date.now(), requested = [SCOPE]) {
  const hash = new URL(url).hash.replace(/^#/, '');
  const p = new URLSearchParams(hash);
  if (p.get('error')) throw new Error(p.get('error'));
  const token = p.get('access_token');
  if (!token) throw new Error('No access token returned');
  const raw = p.get('scope');
  const scopes = raw ? raw.split(/[\s+]+/).filter(Boolean) : [...requested];
  if (!scopes.includes(SCOPE)) throw new Error('Gmail access was not granted');
  return { token, scopes, expiresAt: now + (Number(p.get('expires_in') || 3600) - 60) * 1000 };
}

// The scopes to ask for when refreshing quietly: exactly what was granted before, Gmail included.
export function silentScopes(settings) {
  const g = (settings?.googleScopes || []).filter(Boolean);
  return g.length ? (g.includes(SCOPE) ? g : [SCOPE, ...g]) : [SCOPE];
}

// Google sometimes reports the profile scope by its short name.
export const hasProfile = (scopes = []) => scopes.some((x) => x === PROFILE_SCOPE || x === 'profile');
