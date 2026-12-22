import test from 'node:test';
import assert from 'node:assert/strict';
import { makeLinkServer } from '../src/link-server.js';
import { makeLinkRoutes, MORROW_EXTENSION_IDS } from '../../src/lib/link.js';

const KEY = 'e'.repeat(64);

test('the link listens on this computer only, with the key, and refuses web pages', async () => {
  const seen = [];
  const worker = { handle: makeLinkRoutes({ hello: async () => ({ app: 'morrow-windows' }), pull: async (b) => { seen.push(b); return { cfg: { hashes: {}, entries: {} } }; }, push: async () => ({ ok: true }), sort: async () => ({ ok: true }), pair: async (b) => ({ ok: true, key: 'k', account: b.account }) }) };
  const server = makeLinkServer({ link: () => worker, port: 0 });
  assert.equal(await server.sync({ on: true, key: KEY }), true);
  const base = `http://127.0.0.1:${server.port()}`;
  const call = (path, init = {}) => fetch(base + path, { ...init, headers: { Authorization: `Bearer ${KEY}`, ...(init.headers || {}) } });
  try {
    assert.equal((await (await call('/link/hello')).json()).app, 'morrow-windows');
    const ext = await call('/link/pull', { method: 'POST', body: JSON.stringify({ account: 'a@b.c' }), headers: { Origin: `chrome-extension://${'a'.repeat(32)}`, 'Content-Type': 'application/json' } });
    assert.equal(ext.status, 200);
    assert.equal(seen[0].account, 'a@b.c');
    assert.equal((await call('/link/hello', { headers: { Origin: 'https://evil.example' } })).status, 401);
    assert.equal((await fetch(`${base}/link/hello`)).status, 401);
    assert.equal((await call('/phone/list')).status, 404);
    // Pairing needs no key, only Morrow's own extension.
    const pair = (origin) => fetch(`${base}/link/pair`, { method: 'POST', body: JSON.stringify({ account: 'a@b.c' }), headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) } });
    assert.equal((await (await pair(`chrome-extension://${MORROW_EXTENSION_IDS[1]}`)).json()).key, 'k');
    assert.equal((await pair(`chrome-extension://${'b'.repeat(32)}`)).status, 401);
    assert.equal((await pair('https://evil.example')).status, 401);
    assert.equal((await pair('')).status, 401);
  } finally {
    assert.equal(await server.sync({ on: false }), false);
  }
  assert.equal(server.running(), false);
});

test('without a key the link stays off', async () => {
  const server = makeLinkServer({ port: 0 });
  assert.equal(await server.sync({ on: true, key: 'short' }), false);
});
