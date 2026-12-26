// The whole worker of Morrow for Windows, with Gmail and a sleeping model on Modal both faked at the
// network: it connects, wakes the model once, sorts everything that waits, and lets it rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeChrome, deliver } from '../desktop/src/chrome-main.js';
import { fakeGmail, mail } from './fake-gmail.mjs';
import { withDefaults } from '../src/lib/settings.js';

const KEY = 'wk-abc.ws-def';
const HOME = 'https://me--morrow-model.eu-west.modal.direct';
const QWEN = 'Qwen/Qwen3.6-35B-A3B-FP8';

test('Morrow for Windows sorts a day’s mail with one wake-up of your model on Modal', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  const now = Date.now();
  const box = Array.from({ length: 22 }, (_, i) => mail(`m${i}`, { from: `Person ${i} <p${i}@x.example>`, subject: `Question ${i}`, body: 'Can you help on Thursday?', date: now - (i + 1) * 60e3 }));
  const gmail = fakeGmail(box, { now });
  let asleep = 2;
  const ai = [];
  let atOnce = 0;
  let most = 0;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.origin === HOME) {
      assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
      if (asleep > 0) { asleep -= 1; return json({ error: 'no upstreams available' }, 503); }
      if (u.pathname === '/v1/models') return json({ data: [{ id: QWEN, root: QWEN }] });
      const body = JSON.parse(init.body);
      ai.push(body);
      atOnce += 1;
      most = Math.max(most, atOnce);
      await new Promise((r) => setImmediate(r));
      atOnce -= 1;
      const out = body.max_tokens === 5 ? 'OK' : JSON.stringify({ status: 'fyi', from_person: true, smart_label: 'none', priority: 'normal', summary: 'A question about Thursday.', due: '', draft: '', tool: 'answer', answer: 'Nothing urgent today.' });
      return json({ choices: [{ message: { content: out } }], usage: { prompt_tokens: 900, completion_tokens: 60 } });
    }
    assert.equal(u.host, 'gmail.googleapis.com', `no other address is called: ${url}`);
    const path = u.pathname.replace('/gmail/v1/users/me', '');
    const m = path.match(/^\/(messages|threads|drafts|labels|settings)(?:\/([^/]+))?(?:\/(modify))?$/);
    const body = init.body ? JSON.parse(init.body) : {};
    const p = u.searchParams;
    if (path === '/messages') return json(await gmail.listMessages(p.get('q') || '', { max: Number(p.get('maxResults') || 100), pageToken: p.get('pageToken') || '', labelIds: p.getAll('labelIds') }));
    if (m?.[3]) return json((await (m[1] === 'messages' ? gmail.modifyMessage : gmail.modifyThread)(m[2], body.addLabelIds || [], body.removeLabelIds || [])) || {});
    if (m?.[1] === 'messages') return json(await gmail.getMessage(m[2]));
    if (m?.[1] === 'threads') return json(await gmail.getThread(m[2]));
    if (path === '/labels') return json(init.method === 'POST' ? await gmail.createLabel(body.name) : { labels: await gmail.listLabels() });
    if (path === '/drafts') return json({ drafts: [] });
    if (m?.[1] === 'settings') return json({ sendAs: [] });
    throw new Error(`Gmail call not expected: ${init.method || 'GET'} ${path}`);
  };

  const notes = [];
  const settings = withDefaults({ version: 4, provider: 'online', onlineService: 'modal', onlineKey: '', account: 'me@x.com', aliases: [], onboarded: true });
  globalThis.self = globalThis;
  globalThis.chrome = makeChrome({
    version: '0.40.0',
    readFile: () => ({ settings }),
    writeFile: () => {},
    appUrl: (x) => `app://morrow/${x}`,
    desktop: { setBadge() {}, notify() {}, openUrl() {}, openApp() {}, showMain() {}, broadcast: async () => {}, storageChanged: (c) => { if (c.aiWaking) notes.push(!!c.aiWaking.newValue); }, offscreen: () => assert.fail('nothing runs on this computer') },
  });
  await chrome.storage.session.set({ auth: { token: 'g', expiresAt: now + 3600e3 * 24, scopes: ['https://www.googleapis.com/auth/gmail.modify'] } });
  if (!globalThis.addEventListener) globalThis.addEventListener = () => {};
  await import('../src/background.js');
  // Lets waits inside the worker pass quickly: the clock moves whenever everything else is still.
  const settle = async (job) => {
    let done = false;
    const out = job.finally(() => { done = true; });
    for (let n = 0; !done && n < 40000; n++) {
      await new Promise((r) => setImmediate(r));
      if (n % 5 === 4) t.mock.timers.tick(250);
    }
    return out;
  };
  const send = (msg) => settle(deliver(chrome.runtime.onMessage, msg));

  // Connect, as Settings does it: asleep first, then it answers.
  const ask = { type: 'onlineCheck', service: 'modal', key: 'wk-abc ws-def', address: HOME, model: '', test: true };
  assert.equal((await send(ask)).code, 'starting');
  let r = await send(ask);
  assert.equal(r.code, 'starting');
  r = await send(ask);
  assert.equal(r.ok, true, r.text);
  await chrome.storage.local.set({ settings: { ...settings, onlineKey: r.key, onlineAddress: HOME, onlineServed: r.served } });
  await send({ type: 'reschedule' });

  // Sort now: the model has gone back to sleep, so Morrow says it is waking it, waits and carries on.
  asleep = 3;
  ai.length = 0;
  const out = await send({ type: 'sort' });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.sorted, 22, 'more than one round of 15, in one batch');
  assert.equal(out.waiting, 0);
  assert.equal(ai.length, 22);
  assert.ok(most > 1 && most <= 6, `${most} at once`);
  assert.deepEqual(notes.filter((x, i) => x !== notes[i - 1]), [true, false], 'one wake-up');
  const stored = await chrome.storage.local.get(['state', 'gpuTime', 'aiWaking']);
  assert.equal(stored.aiWaking, undefined);
  assert.equal(stored.state.items.length, 22);
  assert.equal(stored.state.spentToday, 0);
  assert.ok(stored.gpuTime.ms >= 60e3 && stored.gpuTime.ms < 10 * 60e3, `${stored.gpuTime.ms} ms`);
  assert.equal(gmail.calls.sent.length, 0);

  // The next batch is hours away, however often the app starts or a setting changes.
  await send({ type: 'reschedule' });
  const next = (await chrome.alarms.get('sort')).scheduledTime - Date.now();
  assert.ok(next > 5.5 * 3600e3 && next <= 6 * 3600e3, `${next / 3600e3} h`);

  // A question later on wakes it, says so in its steps, and sorts what came in meanwhile.
  t.mock.timers.tick(60 * 60e3);
  await chrome.storage.session.set({ auth: { token: 'g', expiresAt: Date.now() + 3600e3 * 24, scopes: ['https://www.googleapis.com/auth/gmail.modify'] } });
  gmail.store.push(mail('late', { from: 'Late <late@x.example>', subject: 'One more', date: Date.now() - 60e3 }));
  asleep = 1;
  const steps = [];
  chrome.storage.onChanged.addListener((c) => { if (c.askProgress?.newValue) steps.push(...c.askProgress.newValue.steps); });
  const a = await send({ type: 'ask', question: 'What needs me today?', askId: 'q1' });
  assert.equal(a.ok, true, a.error);
  assert.equal(a.answer, 'Nothing urgent today.');
  assert.ok(steps.some((s) => /Waking up your model/.test(s)));
  await settle(new Promise((res) => { const look = async () => { const s = (await chrome.storage.local.get('state')).state; if (Date.now() - s.lastRun < 5 * 60e3) res(); else setImmediate(look); }; look(); }));
  const all = (await chrome.storage.local.get('state')).state.items;
  assert.ok(all.some((i) => i.id === 'late'), 'mail that came in is sorted while the model is awake');
  await chrome.alarms.clearAll();
});
