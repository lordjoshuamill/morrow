export const SCOPE = 'https://www.googleapis.com/auth/gmail.modify';

export function buildAuthUrl({ clientId, redirectUri, interactive, loginHint }) {
  const p = new URLSearchParams({
    client_id: clientId,
    response_type: 'token',
    redirect_uri: redirectUri,
    scope: SCOPE,
    include_granted_scopes: 'true',
    prompt: interactive ? 'select_account consent' : 'none',
  });
  if (loginHint) p.set('login_hint', loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

export function parseRedirect(url, now = Date.now()) {
  const hash = new URL(url).hash.replace(/^#/, '');
  const p = new URLSearchParams(hash);
  if (p.get('error')) throw new Error(p.get('error'));
  const token = p.get('access_token');
  if (!token) throw new Error('No access token returned');
  if (p.get('scope') && !p.get('scope').includes('gmail.modify')) throw new Error('Gmail access was not granted');
  return { token, expiresAt: now + (Number(p.get('expires_in') || 3600) - 60) * 1000 };
}
