import test from 'node:test';
import assert from 'node:assert/strict';
import {
  linkAllowed, parseLinkCode, linkCode, mergeEntries, hashOf, hashesOf, stable, syncWithHub, hubPull, hubPush,
  cleanChanges, stateEntries, settingsEntries, makeLinkRoutes, LINK_PORT, pairAllowed, pairFor, MORROW_EXTENSION_IDS,
} from '../src/lib/link.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { withDefaults } from '../src/lib/settings.js';
import { normalizeState, freshState } from '../src/lib/run.js';
import { makePhone } from '../src/lib/phone.js';

const KEY = 'c'.repeat(64);
const ACCT = 'me@example.com';
const copy = (v) => JSON.parse(JSON.stringify(v));

const item = (id, extra = {}) => ({ id, threadId: `t${id}`, from: 'Ann', fromEmail: 'ann@example.com', subject: `Hello ${id}`, status: 'todo', summary: '', draftId: '', draftText: '', date: 1000 + Number(String(id).replace(/\D/g, '') || 0), at: 5000, ...extra });

// Morrow for Windows, in memory.
function makeWindows({ settings = {}, items = [] } = {}) {
  const w = { settings: withDefaults({ account: ACCT, ...settings }), state: normalizeState({ ...freshState(), items }) };
  const store = {
    settings: async () => copy(w.settings),
    saveSettings: async (s) => { w.settings = copy(s); },
    where: async (account) => (String(account).toLowerCase() === ACCT ? { read: async () => normalizeState(copy(w.state)), write: async (st) => { w.state = copy(st); } } : null),
  };
  // Over the wire: everything goes through JSON, as it does between the apps.
  w.hub = {
    pull: async (b) => copy({ ...(await hubPull(store, copy(b))), info: { sorts: true, account: ACCT } }),
    push: async (b) => copy(await hubPush(store, copy(b))),
  };
  return w;
}

// The Chrome extension or the iPhone, in memory.
function makePeer({ settings = {}, items = [], skip = [] } = {}) {
  const p = { settings: withDefaults({ account: ACCT, ...settings }), state: normalizeState({ ...freshState(), items }), base: {}, skip };
  p.sync = async (hub) => {
    const out = await syncWithHub(hub, { account: ACCT, settings: p.settings, state: p.state, base: p.base, skip: p.skip });
    const { applySettings, applyState, addLists } = await import('../src/lib/link.js');
    p.settings = applySettings(p.settings, out.cfg);
    applyState(p.state, out.state || {});
    addLists(p.state, out.lists);
    p.base = out.base;
    return out;
  };
  return p;
}

const find = (who, id) => who.state.items.find((i) => i.id === id);

test('the link code goes there and back, and only a real key passes', () => {
  assert.equal(parseLinkCode(linkCode(KEY)), KEY);
  assert.equal(parseLinkCode(`  "${linkCode(KEY)}" `), KEY);
  assert.equal(parseLinkCode(KEY), KEY);
  assert.equal(parseLinkCode('morrow-link:abc'), '');
  assert.equal(linkCode('nope'), '');
  assert.equal(LINK_PORT, 47825);
});

test('only Chrome extensions on this computer, with the key, get in', () => {
  const ok = { remote: '127.0.0.1', auth: `Bearer ${KEY}`, origin: `chrome-extension://${'a'.repeat(32)}` };
  assert.ok(linkAllowed(ok, KEY));
  assert.ok(linkAllowed({ ...ok, origin: undefined }, KEY));
  assert.ok(linkAllowed({ ...ok, remote: '::ffff:127.0.0.1' }, KEY));
  assert.ok(!linkAllowed({ ...ok, origin: 'https://evil.example' }, KEY), 'a web page');
  assert.ok(!linkAllowed({ ...ok, origin: 'null' }, KEY));
  assert.ok(!linkAllowed({ ...ok, remote: '192.168.1.4' }, KEY), 'another computer');
  assert.ok(!linkAllowed({ ...ok, auth: `Bearer ${'d'.repeat(64)}` }, KEY));
  assert.ok(!linkAllowed(ok, ''));
});

test('the same value gives the same fingerprint whatever the key order', () => {
  assert.equal(stable({ b: 1, a: [1, { d: 2, c: 3 }] }), stable({ a: [1, { c: 3, d: 2 }], b: 1 }));
  assert.equal(hashOf({ b: 1, a: 2 }), hashOf({ a: 2, b: 1 }));
  assert.notEqual(hashOf({ a: 1 }), hashOf({ a: 2 }));
  assert.equal(hashOf(undefined), '');
});

test('three-way merge: a change on one side wins, a change on both goes to the newer one', () => {
  const base = hashesOf({ a: 1, b: { at: 1 }, c: 3, d: 4 });
  const ours = { a: 2, b: { at: 5 }, c: 3 }; // a changed here, b changed on both, d deleted here
  const theirs = { a: 1, b: { at: 9 }, c: 30, d: 4 };
  const out = mergeEntries(ours, hashesOf(theirs), theirs, base);
  assert.deepEqual(out.toUs, { set: { b: { at: 9 }, c: 30 }, del: [] });
  assert.deepEqual(Object.keys(out.toThem.set), ['a']);
  assert.deepEqual(out.toThem.del, ['d']);
  assert.equal(out.toThem.seen.d, hashOf(4));
  assert.equal(out.base.c, hashOf(30));
  assert.equal(out.base.d, undefined);
});

test('marking done in Chrome shows up in Windows, and then on the iPhone', async () => {
  const win = makeWindows({ items: [item('1'), item('2')] });
  const ext = makePeer({ items: [item('1'), item('2')] });
  const phone = makePeer({ skip: ['followUps', 'promises', 'meetingBriefs', 'readAttachments', 'screener', 'autoArchive'] });
  await ext.sync(win.hub);
  await phone.sync(win.hub);
  Object.assign(find(ext, '1'), { status: '', done: true, archived: true, prevStatus: 'todo', touched: 9000 });
  await ext.sync(win.hub);
  assert.equal(win.state.items.find((i) => i.id === '1').done, true);
  await phone.sync(win.hub);
  assert.equal(find(phone, '1').done, true);
  assert.equal(phone.state.items.length, 2);
});

test('a change made in Windows comes to Chrome, and nothing bounces back', async () => {
  const win = makeWindows({ items: [item('1')] });
  const ext = makePeer({ items: [item('1')] });
  await ext.sync(win.hub);
  win.state.items[0] = { ...win.state.items[0], status: 'fyi', touched: 8000 };
  await ext.sync(win.hub);
  assert.equal(find(ext, '1').status, 'fyi');
  const quiet = await ext.sync(win.hub);
  assert.equal(quiet.sent.state, 0);
  assert.equal(quiet.sent.cfg, 0);
  assert.deepEqual(quiet.state, { set: {}, del: [] });
});

test('both apps change the same email: the newer change wins in both, and it stays settled', async () => {
  const win = makeWindows({ items: [item('1')] });
  const ext = makePeer({ items: [item('1')] });
  await ext.sync(win.hub);
  Object.assign(find(ext, '1'), { status: 'fyi', touched: 7000 });
  win.state.items[0] = { ...win.state.items[0], status: 'promotion', touched: 7500 };
  for (let n = 0; n < 4; n++) await ext.sync(win.hub);
  assert.equal(find(ext, '1').status, 'promotion');
  assert.equal(win.state.items[0].status, 'promotion');
});

test('Windows changed something while Chrome was merging: Windows keeps it and Chrome catches up', async () => {
  const win = makeWindows({ items: [item('1')] });
  const ext = makePeer({ items: [item('1')] });
  await ext.sync(win.hub);
  Object.assign(find(ext, '1'), { status: 'fyi', touched: 7000 });
  // Between the pull and the push, Windows marks it done.
  const hub = {
    pull: win.hub.pull,
    push: async (b) => {
      win.state.items[0] = { ...win.state.items[0], done: true, touched: 7200 };
      return win.hub.push(b);
    },
  };
  const out = await ext.sync(hub);
  assert.ok(out.pushed);
  assert.equal(win.state.items[0].done, true);
  assert.equal(win.state.items[0].status, 'todo', 'the older change from Chrome did not write over it');
  await ext.sync(win.hub);
  assert.equal(find(ext, '1').done, true);
});

test('when sending fails, nothing done in Chrome is lost', async () => {
  const win = makeWindows({ items: [item('1')] });
  const ext = makePeer({ items: [item('1')] });
  await ext.sync(win.hub);
  Object.assign(find(ext, '1'), { status: 'fyi', touched: 7000 });
  const out = await ext.sync({ pull: win.hub.pull, push: async () => { throw new Error('gone'); } });
  assert.equal(out.pushed, false);
  await ext.sync(win.hub);
  assert.equal(win.state.items[0].status, 'fyi');
});

test('an email Windows let go of goes from Chrome too; one only Chrome has goes to Windows', async () => {
  const win = makeWindows({ items: [item('1'), item('2')] });
  const ext = makePeer({ items: [item('1'), item('2'), item('3')] });
  await ext.sync(win.hub);
  assert.ok(win.state.items.some((i) => i.id === '3'));
  win.state.items = win.state.items.filter((i) => i.id !== '2');
  await ext.sync(win.hub);
  assert.ok(!find(ext, '2'));
  assert.deepEqual(ext.state.items.map((i) => i.id).sort(), ['1', '3']);
});

test('sorted mail, drafts and Screener choices are shared, so nothing is sorted twice', async () => {
  const win = makeWindows({ items: [item('1')] });
  win.state.processed = ['m1', 'm2'];
  win.state.drafted = { t1: 'd1' };
  const ext = makePeer({ items: [item('1')] });
  ext.state.processed = ['m3'];
  ext.state.senders = { 'spam@x.com': 'blocked' };
  await ext.sync(win.hub);
  assert.deepEqual([...ext.state.processed].sort(), ['m1', 'm2', 'm3']);
  assert.ok(win.state.processed.includes('m3'));
  assert.equal(ext.state.drafted.t1, 'd1');
  assert.equal(win.state.senders['spam@x.com'], 'blocked');
});

test('first link: rules from both are kept, and settings left as they came never wipe the others', async () => {
  const win = makeWindows({ settings: { rules: [{ field: 'from', contains: 'bank', target: 'status:todo' }], instructions: ['Be brief'], voice: { preset: 'friendly', name: 'Josh', signOff: 'J', notes: '', sample: 'hi' }, followUpDays: 5 } });
  const ext = makePeer({ settings: { rules: [{ field: 'subject', contains: 'invoice', target: 'status:todo' }] } });
  const phone = makePeer({ settings: { followUps: false, screener: false }, skip: ['followUps', 'promises', 'meetingBriefs', 'readAttachments', 'screener', 'autoArchive'] });
  await ext.sync(win.hub);
  assert.equal(ext.settings.rules.length, 2);
  assert.equal(win.settings.rules.length, 2);
  assert.deepEqual(ext.settings.instructions, ['Be brief']);
  assert.equal(ext.settings.voice.name, 'Josh');
  assert.equal(ext.settings.followUpDays, 5);
  await phone.sync(win.hub);
  assert.equal(phone.settings.rules.length, 2);
  assert.equal(win.settings.followUps, true, "the phone's own follow-up setting stays on the phone");
  // A later change in Chrome reaches Windows.
  ext.settings = withDefaults({ ...ext.settings, instructions: ['Be brief', 'No emoji'] });
  await ext.sync(win.hub);
  assert.deepEqual(win.settings.instructions, ['Be brief', 'No emoji']);
});

test("each app's AI, keys, account and schedule stay its own", async () => {
  const win = makeWindows({ settings: { provider: 'ollama', anthropicKey: 'w', paused: true, everyMinutes: 30 } });
  const ext = makePeer({ settings: { provider: 'chrome', anthropicKey: 'e', paused: false } });
  await ext.sync(win.hub);
  assert.equal(ext.settings.provider, 'chrome');
  assert.equal(ext.settings.anthropicKey, 'e');
  assert.equal(ext.settings.paused, false);
  assert.equal(win.settings.provider, 'ollama');
  assert.ok(!('provider' in settingsEntries(ext.settings)));
});

test('another account: settings are shared, the list is not', async () => {
  const win = makeWindows({ items: [item('1')] });
  const ext = makePeer({ settings: { account: 'other@example.com' }, items: [item('9')] });
  const out = await syncWithHub(win.hub, { account: 'other@example.com', settings: ext.settings, state: ext.state, base: {} });
  assert.equal(out.state, null);
  assert.deepEqual(win.state.items.map((i) => i.id), ['1']);
});

test("what arrives is checked: only Morrow's own keys, and no settings that aren't shared", () => {
  const st = cleanChanges({ set: { 'i:1': item('1'), 'i:2': { id: 'x' }, 'x:1': 1, 's:a@b.c': 'blocked', 's:a@b.d': 'evil' }, del: ['i:3', 'zz', 5] }, 'state');
  assert.deepEqual(Object.keys(st.set), ['i:1', 's:a@b.c']);
  assert.deepEqual(st.del, ['i:3']);
  const cfg = cleanChanges({ set: { rules: [], anthropicKey: 'x', paused: true, followUps: false }, del: ['provider', 'rules'] }, 'cfg', ['followUps']);
  assert.deepEqual(Object.keys(cfg.set), ['rules']);
  assert.deepEqual(cfg.del, ['rules']);
});

test('local notes on an email stay with the app that made them', () => {
  const e = stateEntries({ items: [item('1', { seen: true, fromPc: true }), item('2', { unsorted: true })] });
  assert.deepEqual(Object.keys(e), ['i:1']);
  assert.equal(e['i:1'].seen, undefined);
});

test('the routes answer only what they know', async () => {
  const handle = makeLinkRoutes({ hello: async () => ({ ok: 1 }), pull: async (b, who) => ({ who }), push: async () => ({ ok: true }), sort: async () => ({ sorted: 1 }) });
  assert.deepEqual(await handle('GET', '/link/hello'), { status: 200, body: { ok: 1 } });
  assert.deepEqual((await handle('POST', '/link/pull', {})).body, { who: 'Chrome' });
  assert.equal((await handle('GET', '/link/push')).status, 404);
  assert.equal((await handle('POST', '/phone/list')).status, 404);
  const phone = makePhone({ hello: async () => ({}), decide: async () => ({}), list: async () => ({}), linkPull: async (b, who) => ({ who }), linkPush: async () => ({ ok: true }) });
  assert.deepEqual((await phone('POST', '/phone/link/pull', {})).body, { who: 'iPhone' });
  assert.equal((await makePhone({})('POST', '/phone/link/pull', {})).status, 404);
});

test("Morrow's own extension links with no code; nothing else can ask", () => {
  // The unpacked zip's ID comes from the key in manifest.json.
  const key = JSON.parse(readFileSync(new URL('../static/manifest.json', import.meta.url))).key;
  const id = [...createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map((x) => String.fromCharCode(97 + parseInt(x, 16))).join('');
  assert.ok(MORROW_EXTENSION_IDS.includes(id));
  for (const m of MORROW_EXTENSION_IDS) assert.ok(pairAllowed({ remote: '127.0.0.1', origin: `chrome-extension://${m}` }));
  assert.ok(!pairAllowed({ remote: '127.0.0.1', origin: `chrome-extension://${'a'.repeat(32)}` }), 'another extension');
  assert.ok(!pairAllowed({ remote: '127.0.0.1', origin: 'https://evil.example' }), 'a web page');
  assert.ok(!pairAllowed({ remote: '127.0.0.1' }), 'no origin');
  assert.ok(!pairAllowed({ remote: '192.168.1.3', origin: `chrome-extension://${id}` }), 'another computer');
});

test('Windows hands over the key only for a Gmail account it has, and only while the link is on', () => {
  const s = withDefaults({ account: 'Me@Example.com', accounts: [{ email: 'work@example.com' }], chromeLink: { key: KEY } });
  assert.equal(s.chromeLink.on, true, 'on by itself');
  assert.deepEqual(pairFor(s, 'me@example.com'), { ok: true, key: KEY });
  assert.equal(pairFor(s, 'work@example.com').ok, true);
  assert.equal(pairFor(s, 'other@example.com').code, 'account');
  assert.equal(pairFor(s, '').ok, false);
  assert.equal(pairFor(withDefaults({ ...s, chromeLink: { on: false, key: KEY } }), 'me@example.com').code, 'off');
  assert.equal(pairFor(withDefaults({ ...s, chromeLink: { on: true, key: '' } }), 'me@example.com').code, 'off');
  assert.equal(withDefaults({}).windowsLink.on, false);
  assert.equal(withDefaults({ windowsLink: { off: true } }).windowsLink.off, true);
});
