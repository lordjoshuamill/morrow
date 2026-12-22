// Morrow for iPhone: the parts that run without a phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { groupFor } from '../mobile/src/engine/groups.js';
import { makePc } from '../mobile/src/engine/pc.js';
import { pairingText } from '../src/lib/phone.js';
import { makeDemo } from '../mobile/src/engine/demo.js';

const KEY = 'c'.repeat(64);

test('the iPhone app has no code that sends mail', () => {
  const dir = new URL('../mobile/src/', import.meta.url);
  for (const f of readdirSync(dir, { recursive: true })) {
    if (!String(f).endsWith('.js')) continue;
    const src = readFileSync(new URL(String(f), dir), 'utf8');
    assert.doesNotMatch(src, /messages\/send|drafts\/send|\/send['"`]|sendDraft|sendMessage/, f);
  }
});

test('the inbox groups mail with what needs you first', () => {
  const groups = groupFor([
    { id: 'a', status: 'fyi' }, { id: 'b', status: 'needs_reply' }, { id: 'c', unsorted: true }, { id: 'd', status: 'promotion' }, { id: 'e', status: 'todo' },
  ]);
  assert.deepEqual(groups.map((g) => g.key), ['needs_reply', 'todo', 'fyi', 'promotion', 'unsorted']);
  assert.deepEqual(groupFor([]), []);
});

test('the phone finds the computer at its second address and sends the key', async () => {
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push([url, init.headers.Authorization]);
    if (url.startsWith('http://100.70.0.1')) throw new Error('unreachable');
    if (url.endsWith('/phone/hello')) return { ok: true, status: 200, json: async () => ({ ok: true, account: 'me@x.com' }) };
    if (url.endsWith('/phone/decide')) return { ok: true, status: 200, json: async () => ({ status: 'todo', summary: JSON.parse(init.body).opts.mode }) };
    return { ok: false, status: 404, json: async () => ({ error: 'Not found' }) };
  };
  let found = '';
  const pc = makePc(pairingText({ hosts: ['100.70.0.1', '192.168.1.9'], key: KEY, name: 'DESK' }), { onBase: (b) => (found = b) });
  assert.equal((await pc.hello()).account, 'me@x.com');
  assert.equal(found, 'http://192.168.1.9:47824');
  assert.deepEqual(await pc.decide({ id: '1' }, { mode: 'summarize' }), { status: 'todo', summary: 'summarize' });
  assert.ok(seen.every(([, auth]) => auth === `Bearer ${KEY}`));
});

test('a rejected key says to scan again', async () => {
  globalThis.fetch = async () => ({ ok: false, status: 401, json: async () => ({ error: 'Not allowed' }) });
  const pc = makePc(pairingText({ hosts: ['192.168.1.9'], key: KEY }));
  await assert.rejects(pc.hello(), /Scan the code/);
  assert.equal(makePc('not a code'), null);
});

test('the made-up inbox for screenshots has no real people in it', () => {
  const demo = makeDemo(Date.UTC(2026, 11, 22, 9, 41));
  const { state } = demo.boot();
  assert.ok(state.items.length >= 8);
  assert.ok(state.items.every((i) => /\.(studio|com|io|org|example)$/.test(i.fromEmail)));
  assert.ok(state.items.some((i) => i.draftText));
});
