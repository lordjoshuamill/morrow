// Several Gmail accounts, one open at a time. Each keeps its own sorted mail, drafts and Google
// apps; switching puts the open account's away and brings the other's back.
export const stateKey = (email) => `state:${String(email || '').toLowerCase()}`;
const lower = (e) => String(e || '').toLowerCase();

// What belongs to one account in Settings.
export function snapshot(s, now = Date.now()) {
  return {
    email: s.account,
    profile: s.profile || { name: '', photo: '' },
    aliases: s.aliases || [],
    googleScopes: s.googleScopes || [],
    googleApps: s.googleApps || { calendar: false, contacts: false, drive: false },
    at: now,
  };
}

// Settings with the open account written into the list of accounts.
export function remember(s, now = Date.now()) {
  if (!s.account) return s;
  const list = (s.accounts || []).filter((a) => lower(a.email) !== lower(s.account));
  return { ...s, accounts: [...list, snapshot(s, now)] };
}

// Settings with another account opened, from its saved entry (or a bare address).
export function open(s, entry) {
  const e = typeof entry === 'string' ? { email: entry } : entry || {};
  return {
    ...s,
    account: e.email || '',
    profile: e.profile || { name: '', photo: '' },
    aliases: e.aliases || [],
    googleScopes: e.googleScopes || [],
    googleApps: e.googleApps || { calendar: false, contacts: false, drive: false },
  };
}

export function forget(s, email) {
  return { ...s, accounts: (s.accounts || []).filter((a) => lower(a.email) !== lower(email)) };
}

// The account to open when this one signs out: the one used most recently.
export function nextAccount(s, email) {
  return (s.accounts || []).filter((a) => lower(a.email) !== lower(email)).sort((a, b) => (b.at || 0) - (a.at || 0))[0] || null;
}

export const findAccount = (s, email) => (s.accounts || []).find((a) => lower(a.email) === lower(email)) || null;
