// Google sign-in on iPhone: the standard installed-app flow with PKCE and an iOS OAuth client.
// Google gives back a refresh token, kept in the keychain, so Morrow stays signed in.
// Scopes: Gmail (read, label, draft; there is no send code anywhere in Morrow), your profile,
// and Google Calendar read-only when you turn it on.
import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import Constants from 'expo-constants';
import { SCOPE, PROFILE_SCOPE, GOOGLE_APPS } from '../../../src/lib/auth.js';
import { readSecret, writeSecret } from './storage';

WebBrowser.maybeCompleteAuthSession();

export const DISCOVERY = {
  authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  tokenEndpoint: 'https://oauth2.googleapis.com/token',
  revocationEndpoint: 'https://oauth2.googleapis.com/revoke',
};

export const iosClientId = () => Constants.expoConfig?.extra?.googleIosClientId || '';
// com.googleusercontent.apps.<id>:/oauthredirect, the redirect Google allows for iOS clients.
export const redirectFor = (clientId) => `com.googleusercontent.apps.${clientId.replace(/\.apps\.googleusercontent\.com$/, '')}:/oauthredirect`;

export const scopesFor = (calendar) => [SCOPE, PROFILE_SCOPE, 'openid', 'email', ...(calendar ? GOOGLE_APPS.calendar.scopes : [])];

const REFRESH = 'morrow.google.refresh';
let cached = { token: '', expiresAt: 0 };

export class SignInNeeded extends Error {}

export async function signIn({ calendar = false, loginHint = '' } = {}) {
  const clientId = iosClientId();
  if (!clientId) throw new Error('Google sign-in is not set up in this build yet.');
  const redirectUri = redirectFor(clientId);
  const req = new AuthSession.AuthRequest({
    clientId,
    redirectUri,
    scopes: scopesFor(calendar),
    usePKCE: true,
    responseType: AuthSession.ResponseType.Code,
    extraParams: { access_type: 'offline', prompt: 'consent select_account', include_granted_scopes: 'true', ...(loginHint ? { login_hint: loginHint } : {}) },
  });
  const res = await req.promptAsync(DISCOVERY);
  if (res.type !== 'success') return null;
  const tokens = await AuthSession.exchangeCodeAsync({ clientId, code: res.params.code, redirectUri, extraParams: { code_verifier: req.codeVerifier || '' } }, DISCOVERY);
  if (!tokens.refreshToken) throw new Error("Google didn't keep you signed in. Try again.");
  const granted = String(tokens.scope || '').split(/\s+/).filter(Boolean);
  if (granted.length && !granted.includes(SCOPE)) throw new Error('Morrow needs Gmail access to sort your mail. Tick the Gmail box when Google asks.');
  await writeSecret(REFRESH, tokens.refreshToken);
  cached = { token: tokens.accessToken, expiresAt: Date.now() + ((tokens.expiresIn || 3600) - 60) * 1000 };
  return { scopes: granted };
}

export async function getToken() {
  if (cached.token && cached.expiresAt > Date.now()) return cached.token;
  const refreshToken = await readSecret(REFRESH);
  if (!refreshToken) throw new SignInNeeded('Sign in with Google');
  try {
    const t = await AuthSession.refreshAsync({ clientId: iosClientId(), refreshToken }, DISCOVERY);
    cached = { token: t.accessToken, expiresAt: Date.now() + ((t.expiresIn || 3600) - 60) * 1000 };
    if (t.refreshToken && t.refreshToken !== refreshToken) await writeSecret(REFRESH, t.refreshToken);
    return cached.token;
  } catch (e) {
    if (/invalid_grant|unauthorized/i.test(String(e?.message || e?.code || ''))) {
      await writeSecret(REFRESH, '');
      throw new SignInNeeded('Google signed Morrow out. Sign in again.');
    }
    throw e;
  }
}

export const forgetToken = () => { cached = { token: '', expiresAt: 0 }; };
export const signedIn = async () => !!(await readSecret(REFRESH));

export async function signOut() {
  const refreshToken = await readSecret(REFRESH);
  forgetToken();
  await writeSecret(REFRESH, '');
  if (refreshToken) await AuthSession.revokeAsync({ token: refreshToken, clientId: iosClientId() }, DISCOVERY).catch(() => {});
}

export async function profileOf(token) {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return {};
  const j = await res.json();
  return { name: j.name || '', photo: j.picture || '', email: j.email || '' };
}
