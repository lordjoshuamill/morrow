import test from 'node:test';
import assert from 'node:assert/strict';
import { pairingText, parsePairing, remoteAllowed, phoneAllowed, cleanOpts, cleanEmail, makePhone, PHONE_PORT } from '../src/lib/phone.js';
import { localAddresses } from '../desktop/src/phone-server.js';
import { withDefaults } from '../src/lib/settings.js';

const KEY = 'a'.repeat(64);

test('a pairing code goes there and back', () => {
  const t = pairingText({ hosts: ['100.101.102.103', '192.168.1.20'], key: KEY, name: 'DESK' });
  assert.ok(t.startsWith('morrow://pair?'));
  assert.deepEqual(parsePairing(t), { hosts: ['100.101.102.103', '192.168.1.20'], port: PHONE_PORT, key: KEY, name: 'DESK' });
});

test('a pairing code with a public address, a short key or no host is refused', () => {
  assert.equal(parsePairing(pairingText({ hosts: ['8.8.8.8'], key: KEY })), null);
  assert.equal(parsePairing(pairingText({ hosts: ['100.64.0.1'], key: 'abc' })), null);
  assert.equal(parsePairing('https://example.com'), null);
  assert.deepEqual(parsePairing(pairingText({ hosts: ['8.8.8.8', 'desk.tail1234.ts.net'], key: KEY })).hosts, ['desk.tail1234.ts.net']);
});

test('only Tailscale, private Wi-Fi and this computer may connect', () => {
  for (const ok of ['100.64.0.1', '100.127.255.255', '192.168.0.4', '10.1.2.3', '172.20.0.1', '127.0.0.1', '::1', '::ffff:192.168.1.9', 'fd7a:115c:a1e0::1']) assert.ok(remoteAllowed(ok), ok);
  for (const no of ['100.63.0.1', '100.128.0.1', '8.8.8.8', '172.32.0.1', '::ffff:1.1.1.1', '2001:db8::1', '', '999.1.1.1']) assert.ok(!remoteAllowed(no), no);
});

test('a request needs the key, a private address and no Origin', () => {
  const ok = { remote: '100.70.1.2', auth: `Bearer ${KEY}` };
  assert.ok(phoneAllowed(ok, KEY));
  assert.ok(!phoneAllowed({ ...ok, auth: `Bearer ${'b'.repeat(64)}` }, KEY));
  assert.ok(!phoneAllowed({ ...ok, origin: 'https://evil.example' }, KEY));
  assert.ok(!phoneAllowed({ ...ok, remote: '8.8.8.8' }, KEY));
  assert.ok(!phoneAllowed(ok, ''));
});

test('the phone can only ask the AI to read, never anything else', () => {
  assert.equal(cleanOpts({ mode: 'send' }).mode, 'sort');
  assert.equal(cleanOpts({ mode: 'agent', items: Array(200).fill({}) }).items.length, 80);
  const e = cleanEmail({ id: '1', body: 'x'.repeat(30000), labelIds: ['INBOX'], payload: { secret: 1 } });
  assert.equal(e.body.length, 20000);
  assert.equal(e.payload, undefined);
});

test('the handler answers hello, list and decide, and nothing else', async () => {
  const seen = [];
  const handle = makePhone({ hello: async () => ({ ok: true }), list: async ({ limit }) => ({ limit }), decide: async (email, opts) => { seen.push([email, opts]); return { status: 'fyi' }; } });
  assert.deepEqual(await handle('GET', '/phone/hello'), { status: 200, body: { ok: true } });
  assert.deepEqual((await handle('GET', '/phone/list')).body, { limit: 300 });
  assert.deepEqual((await handle('POST', '/phone/decide', { email: { id: '9', subject: 'Hi' }, opts: { mode: 'summarize' } })).body, { status: 'fyi' });
  assert.equal(seen[0][1].mode, 'summarize');
  assert.equal((await handle('POST', '/phone/send', {})).status, 404);
  const failing = makePhone({ decide: async () => { throw Object.assign(new Error('No AI'), { status: 409 }); } });
  assert.equal((await failing('POST', '/phone/decide', {})).status, 409);
});

test("the computer's addresses list Tailscale first and skip public ones", () => {
  const hosts = localAddresses({ eth: [{ family: 'IPv4', address: '192.168.1.5', internal: false }], ts: [{ family: 'IPv4', address: '100.88.1.2', internal: false }], lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true }], pub: [{ family: 'IPv4', address: '41.1.2.3', internal: false }] });
  assert.deepEqual(hosts, ['100.88.1.2', '192.168.1.5']);
});

test('phone link is off by default and keeps only a real key', () => {
  assert.deepEqual(withDefaults({}).phone, { on: false, key: '' });
  assert.deepEqual(withDefaults({ phone: { on: true, key: 'nope' } }).phone, { on: true, key: '' });
});

test('the phone server answers with the key and refuses without it or from a web page', async () => {
  const { makePhoneServer } = await import('../desktop/src/phone-server.js');
  const handle = makePhone({ hello: async () => ({ ok: true, app: 'morrow' }), list: async () => ({}), decide: async () => ({}) });
  const server = makePhoneServer({ phone: () => ({ handle }), port: 47899 });
  assert.equal(await server.sync({ on: true, key: KEY }), true);
  try {
    const url = 'http://127.0.0.1:47899/phone/hello';
    const ok = await fetch(url, { headers: { Authorization: `Bearer ${KEY}` } });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).app, 'morrow');
    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${KEY}`, Origin: 'https://evil.example' } })).status, 401);
  } finally {
    assert.equal(await server.sync({ on: false }), false);
  }
});
