// Google sign-in for Morrow for Windows. Chrome's quiet sign-in doesn't exist outside Chrome, so the
// desktop app uses Google's flow for installed apps: the browser opens once, Google sends a code
// back to a one-time address on this computer, and Morrow keeps a refresh token so sorting never
// needs another click. The token is encrypted with Windows' own protection before it is saved.
import http from 'node:http';
import crypto from 'node:crypto';

export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function pkce() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

// What the extension's sign-in asked for, read from the address it built.
export function readRequest(url) {
  const u = new URL(url);
  return {
    scopes: (u.searchParams.get('scope') || '').split(/\s+/).filter(Boolean),
    loginHint: u.searchParams.get('login_hint') || '',
  };
}

// The extension reads tokens from a redirect address. Answer in the same shape.
export const asRedirect = ({ access_token, expires_in, scope }) =>
  `http://127.0.0.1/#${new URLSearchParams({ access_token, expires_in: String(expires_in || 3600), scope: scope || '', token_type: 'Bearer' })}`;

export function codeUrl({ clientId, redirectUri, scopes, loginHint, challenge, state }) {
  const p = new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: scopes.join(' '),
    code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline',
    include_granted_scopes: 'true', prompt: 'select_account consent', state,
  });
  if (loginHint) p.set('login_hint', loginHint);
  return `${AUTH_URL}?${p}`;
}

const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#f5f5f7;font:15px -apple-system,'Segoe UI Variable Text','Segoe UI',sans-serif;color:#1d1d1f">
<div style="text-align:center;max-width:420px;padding:24px"><h1 style="font-size:24px;letter-spacing:-.02em;margin:0 0 8px">${title}</h1><p style="margin:0;color:#6e6e73;line-height:1.5">${text}</p></div>`;

// Wait for Google to send the browser back to this computer with a code. Only this one address,
// with the state Morrow made, is accepted, and the server closes as soon as it has an answer.
export function waitForCode({ state, timeoutMs = 5 * 60 * 1000 }) {
  let server;
  const ready = new Promise((resolve, reject) => {
    server = http.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}/oauth`));
  });
  const code = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { server.close(); reject(new Error('Sign-in timed out. Try again from Morrow.')); }, timeoutMs);
    server.on('request', (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/oauth') { res.writeHead(404).end(); return; }
      const err = u.searchParams.get('error');
      const ok = !err && u.searchParams.get('state') === state && u.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(ok ? page('You’re signed in', 'You can close this tab and go back to Morrow.') : page('Sign-in didn’t finish', 'Close this tab and try again from Morrow.'));
      clearTimeout(timer);
      server.close();
      if (ok) resolve(u.searchParams.get('code'));
      else reject(new Error(err === 'access_denied' ? 'access_denied' : err || 'Sign-in was not completed'));
    });
  });
  return { ready, code, close: () => server?.close() };
}

async function tokenCall(fetchImpl, body) {
  const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error === 'invalid_grant' ? 'Google signed Morrow out' : data.error_description || data.error || `Google answered ${res.status}`), { status: res.status, code: data.error });
  return data;
}

// Saved sign-ins, one per Google account: { accounts: { email: { refreshToken, scopes, at } }, last }.
// An older single sign-in ({ refreshToken, scopes }) is read as the account it belongs to.
export function readSaved(saved) {
  if (!saved) return { accounts: {}, last: '' };
  if (saved.accounts) return { accounts: { ...saved.accounts }, last: saved.last || '' };
  return saved.refreshToken ? { accounts: { '': saved }, last: '' } : { accounts: {}, last: '' };
}

// The whole thing, with every outside piece passed in so it can be tested.
export function makeAuth({ client, store, openExternal, fetchImpl = fetch, now = () => Date.now() }) {
  const hasAll = (granted, wanted) => wanted.every((s) => granted.includes(s));
  const key = (email) => String(email || '').toLowerCase();
  const revoke = (token) => (token ? fetchImpl(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => {}) : null);
  // Which Google account a new sign-in belongs to, from Gmail itself.
  const whoIs = async (accessToken) => {
    try {
      const res = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { Authorization: `Bearer ${accessToken}` } });
      return res.ok ? key((await res.json()).emailAddress) : '';
    } catch { return ''; }
  };
  return {
    // chrome.identity.launchWebAuthFlow, for the desktop.
    async launchWebAuthFlow({ url, interactive }) {
      // client can be a function, so the app can ask for its Google sign-in file the first time.
      const c = typeof client === 'function' ? await client(interactive) : client;
      if (!c?.clientId) throw new Error(interactive ? 'Morrow needs its Google sign-in file to connect Gmail' : 'interaction_required');
      const { scopes, loginHint } = readRequest(url);
      const all = readSaved(await store.get());
      if (!interactive) {
        // The account asked for, else the one used last; an older single sign-in counts for either.
        const who = key(loginHint) || all.last;
        const mine = all.accounts[who] || (all.accounts[''] && (!loginHint || Object.keys(all.accounts).length === 1) ? all.accounts[''] : null);
        if (!mine?.refreshToken || !hasAll(mine.scopes || [], scopes)) throw new Error('interaction_required');
        const t = await tokenCall(fetchImpl, { client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'refresh_token', refresh_token: mine.refreshToken });
        if (who && !all.accounts[who]) {
          // Move an older single sign-in under its account.
          all.accounts[who] = mine;
          delete all.accounts[''];
          await store.set({ accounts: all.accounts, last: who });
        }
        return asRedirect({ ...t, scope: t.scope || mine.scopes.join(' ') });
      }
      const { verifier, challenge } = pkce();
      const state = crypto.randomBytes(16).toString('hex');
      const wait = waitForCode({ state });
      const redirectUri = await wait.ready;
      await openExternal(codeUrl({ clientId: c.clientId, redirectUri, scopes, loginHint, challenge, state }));
      const code = await wait.code;
      const t = await tokenCall(fetchImpl, { client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri });
      const granted = (t.scope || scopes.join(' ')).split(/\s+/).filter(Boolean);
      const who = (await whoIs(t.access_token)) || key(loginHint);
      const before = all.accounts[who] || (who ? null : all.accounts['']);
      if (who) delete all.accounts[''];
      all.accounts[who] = { refreshToken: t.refresh_token || before?.refreshToken || '', scopes: granted, at: now() };
      await store.set({ accounts: all.accounts, last: who });
      return asRedirect({ ...t, scope: granted.join(' ') });
    },
    // Signs one account out, or every account when none is named.
    async signOut(email) {
      const all = readSaved(await store.get());
      const names = email ? [key(email), ...(Object.keys(all.accounts).length === 1 ? [''] : [])] : Object.keys(all.accounts);
      for (const n of names) {
        await revoke(all.accounts[n]?.refreshToken);
        delete all.accounts[n];
      }
      const left = Object.keys(all.accounts);
      await store.set(left.length ? { accounts: all.accounts, last: left.includes(all.last) ? all.last : left[0] } : null);
    },
  };
}

// Reads the file Google Cloud gives for a Desktop app client (client_secret_….json).
export function readClientFile(text) {
  const j = JSON.parse(text);
  const c = j.installed || j;
  const clientId = c.client_id || c.clientId;
  const clientSecret = c.client_secret || c.clientSecret;
  if (!/\.apps\.googleusercontent\.com$/.test(clientId || '') || !clientSecret) throw new Error("That isn't a Google sign-in file for a Desktop app");
  return { clientId, clientSecret };
}
