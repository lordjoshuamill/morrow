import test from 'node:test';
import assert from 'node:assert/strict';
import { makeArea, makeAlarms, makeEvent, deliver, makeChrome } from '../src/chrome-main.js';
import { readRequest, asRedirect, codeUrl, pkce, makeAuth, readClientFile } from '../src/oauth.js';
import { parseRedirect, buildAuthUrl, SCOPE, PROFILE_SCOPE } from '../../src/lib/auth.js';

test('storage keeps copies, answers every get shape, and reports changes', async () => {
  const seen = [];
  let saved = null;
  const a = makeArea('local', { load: () => ({ x: 1 }), save: (d) => (saved = d), onChanged: (c, area) => seen.push([c, area]) });
  const obj = { n: 1 };
  await a.set({ obj });
  obj.n = 2;
  assert.deepEqual(await a.get('obj'), { obj: { n: 1 } });
  assert.deepEqual(await a.get(['x', 'missing']), { x: 1 });
  assert.deepEqual(await a.get({ missing: 5 }), { missing: 5 });
  assert.deepEqual(Object.keys(await a.get(null)).sort(), ['obj', 'x']);
  await a.remove('x');
  assert.equal(saved.x, undefined);
  assert.deepEqual(seen.map(([c, area]) => [Object.keys(c), area]), [[['obj'], 'local'], [['x'], 'local']]);
});

test('alarms fire once, or keep firing when periodic, until cleared', async () => {
  let t = 0;
  const timers = [];
  const al = makeAlarms({ now: () => t, setTimer: (f, ms) => { timers.push({ f, at: t + ms }); return timers.length - 1; }, clearTimer: (i) => { timers[i] = null; } });
  const fired = [];
  al.onAlarm.addListener((a) => fired.push(a.name));
  await al.create('once', { delayInMinutes: 1 });
  await al.create('sort', { periodInMinutes: 5 });
  const run = (to) => { t = to; for (let i = 0; i < timers.length; i++) { const x = timers[i]; if (x && x.at <= to) { timers[i] = null; x.f(); } } };
  run(60000); run(300000); run(600000);
  assert.deepEqual(fired, ['once', 'sort', 'sort']);
  assert.equal(await al.get('once'), undefined);
  assert.ok(await al.clear('sort'));
  run(900000);
  assert.equal(fired.length, 3);
});

test('messages reach the worker like Chrome: sync answers, later answers and promises', async () => {
  const e = makeEvent();
  e.addListener((m) => { if (m.type === 'none') return false; });
  e.addListener((m, _s, reply) => { if (m.type === 'later') { setTimeout(() => reply({ ok: 'later' }), 5); return true; } });
  e.addListener((m) => (m.type === 'promise' ? Promise.resolve({ ok: 'promise' }) : undefined));
  assert.deepEqual(await deliver(e, { type: 'later' }), { ok: 'later' });
  assert.deepEqual(await deliver(e, { type: 'promise' }), { ok: 'promise' });
  assert.equal(await deliver(e, { type: 'none' }), undefined);
});

test('the worker\'s hidden-page calls go to the desktop AI, everything else to the windows', async () => {
  const sent = [];
  const c = makeChrome({ version: '1', readFile: () => ({}), writeFile: () => {}, appUrl: (p) => `app://morrow/${p}`,
    desktop: { offscreen: async (m) => ({ ok: true, d: m.type }), broadcast: async (m) => { sent.push(m); }, setBadge: () => {}, storageChanged: () => {} } });
  assert.deepEqual(await c.runtime.sendMessage({ target: 'offscreen', type: 'ollama-classify' }), { ok: true, d: 'ollama-classify' });
  await c.runtime.sendMessage({ type: 'hello' });
  assert.deepEqual(sent, [{ type: 'hello' }]);
  assert.equal(c.runtime.getURL('panel.html'), 'app://morrow/panel.html');
  assert.equal(c.morrowDesktop, true);
});

test('Google sign-in: the extension\'s request is read, and the token comes back in the shape it expects', () => {
  const url = buildAuthUrl({ clientId: 'x', redirectUri: 'http://127.0.0.1/', interactive: false, loginHint: 'me@example.com', scopes: [SCOPE, PROFILE_SCOPE] });
  assert.deepEqual(readRequest(url), { scopes: [SCOPE, PROFILE_SCOPE], loginHint: 'me@example.com' });
  const back = parseRedirect(asRedirect({ access_token: 'tok', expires_in: 3599, scope: `${SCOPE} ${PROFILE_SCOPE}` }), 0);
  assert.equal(back.token, 'tok');
  assert.deepEqual(back.scopes, [SCOPE, PROFILE_SCOPE]);
  const { verifier, challenge } = pkce();
  assert.ok(verifier.length >= 43 && challenge.length === 43);
  const u = new URL(codeUrl({ clientId: 'id', redirectUri: 'http://127.0.0.1:5/oauth', scopes: [SCOPE], challenge, state: 's' }));
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
});

test('quiet refresh uses the saved token, and asks for a click when a new Google app needs access', async () => {
  let saved = { refreshToken: 'r1', scopes: [SCOPE] };
  const calls = [];
  const fetchImpl = async (u, o) => { calls.push(String(o.body)); return { ok: true, json: async () => ({ access_token: 'fresh', expires_in: 3600, scope: SCOPE }) }; };
  const a = makeAuth({ client: { clientId: 'id', clientSecret: 's' }, store: { get: async () => saved, set: async (v) => (saved = v) }, openExternal: async () => {}, fetchImpl });
  const quiet = (scopes) => a.launchWebAuthFlow({ url: buildAuthUrl({ clientId: 'id', redirectUri: 'x', interactive: false, scopes }), interactive: false });
  assert.equal(parseRedirect(await quiet([SCOPE]), 0).token, 'fresh');
  assert.match(calls[0], /grant_type=refresh_token/);
  await assert.rejects(quiet([SCOPE, PROFILE_SCOPE]), /interaction_required/);
  saved = null;
  await assert.rejects(quiet([SCOPE]), /interaction_required/);
});

test('with no sign-in file, connecting says so and quiet sign-in just waits for a click', async () => {
  const a = makeAuth({ client: async () => null, store: { get: async () => null, set: async () => {} }, openExternal: async () => {} });
  await assert.rejects(a.launchWebAuthFlow({ url: 'https://accounts.google.com/?scope=x', interactive: true }), /sign-in file/);
  await assert.rejects(a.launchWebAuthFlow({ url: 'https://accounts.google.com/?scope=x', interactive: false }), /interaction_required/);
});

test('reads the Desktop app file Google Cloud gives, and refuses anything else', () => {
  const ok = readClientFile(JSON.stringify({ installed: { client_id: '1-abc.apps.googleusercontent.com', client_secret: 'shh', redirect_uris: ['http://localhost'] } }));
  assert.deepEqual(ok, { clientId: '1-abc.apps.googleusercontent.com', clientSecret: 'shh' });
  assert.throws(() => readClientFile(JSON.stringify({ web: { client_id: 'x' } })), /Desktop app/);
});

test('each Google account keeps its own sign-in, and signing one out leaves the others', async () => {
  const { SCOPE: S, buildAuthUrl: build } = await import('../../src/lib/auth.js');
  const { readSaved } = await import('../src/oauth.js');
  let saved = { accounts: { 'me@x.com': { refreshToken: 'r-me', scopes: [S] }, 'work@y.com': { refreshToken: 'r-work', scopes: [S] } }, last: 'me@x.com' };
  const used = [];
  const revoked = [];
  const fetchImpl = async (u, o) => {
    if (String(u).includes('/revoke')) { revoked.push(String(u)); return { ok: true }; }
    used.push(new URLSearchParams(String(o.body)).get('refresh_token'));
    return { ok: true, json: async () => ({ access_token: 'a', expires_in: 3600, scope: S }) };
  };
  const a = makeAuth({ client: { clientId: 'id', clientSecret: 's' }, store: { get: async () => saved, set: async (v) => (saved = v) }, openExternal: async () => {}, fetchImpl });
  const quiet = (hint) => a.launchWebAuthFlow({ url: build({ clientId: 'id', redirectUri: 'x', interactive: false, loginHint: hint, scopes: [S] }), interactive: false });
  await quiet('work@y.com');
  await quiet('me@x.com');
  assert.deepEqual(used, ['r-work', 'r-me']);
  await assert.rejects(quiet('nobody@z.com'), /interaction_required/);
  await a.signOut('work@y.com');
  assert.deepEqual(Object.keys(readSaved(saved).accounts), ['me@x.com']);
  assert.match(revoked[0], /r-work/);
  // An older single sign-in still works and moves under its account.
  saved = { refreshToken: 'r-old', scopes: [S] };
  await quiet('old@x.com');
  assert.deepEqual(Object.keys(saved.accounts), ['old@x.com']);
});
