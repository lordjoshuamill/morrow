// End-to-end pass inside real Chromium with Gmail and Claude faked at the network layer.
// Usage: CHROME=/path/to/chrome [PROVIDER=ollama|claude] node scripts/e2e.mjs
import { chromium } from 'playwright';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';
const ext = resolve('dist');
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'morrow-')), {
  executablePath: process.env.CHROME, headless: true,
  args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-sandbox'],
});
const b64 = (s) => Buffer.from(s).toString('base64url');
const msgs = {
  m1: { id: 'm1', threadId: 't1', snippet: 'Can you send the files?', payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Jokob <jokob@bamboo.example>' }, { name: 'Subject', value: 'Final files' }, { name: 'Message-ID', value: '<m1@x>' }], body: { data: b64('Can you send the final files by tomorrow?') } } },
  m2: { id: 'm2', threadId: 't2', snippet: 'Weekly', payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'News <news@x.example>' }, { name: 'Subject', value: 'Weekly digest' }, { name: 'List-Unsubscribe', value: '<x>' }], body: { data: b64('Top stories') } } },
};
const hits = { send: 0, drafts: [], modify: 0, claude: 0 };
await ctx.route('https://gmail.googleapis.com/**', async (route) => {
  const u = new URL(route.request().url());
  const p = u.pathname.replace('/gmail/v1/users/me', '');
  const json = (o) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });
  if (/send/.test(p)) { hits.send++; return json({}); }
  if (p === '/messages') return json({ messages: [{ id: 'm1' }, { id: 'm2' }] });
  if (p.startsWith('/messages/') && p.endsWith('/modify')) { hits.modify++; return json({}); }
  if (p.startsWith('/messages/')) return json(msgs[p.split('/')[2]]);
  if (p === '/labels' && route.request().method() === 'GET') return json({ labels: [] });
  if (p === '/labels') return json({ id: 'L' + Math.random(), name: JSON.parse(route.request().postData()).name });
  if (p === '/drafts') { hits.drafts.push(JSON.parse(route.request().postData())); return json({ id: 'd1' }); }
  return route.fulfill({ status: 404, body: 'nope' });
});
const provider = process.env.PROVIDER || 'ollama';
const decisionFor = (text) => text.includes('jokob')
  ? { label: 'Clients', needs_reply: true, priority: 'urgent', summary: 'Jokob wants the final files by tomorrow.', draft: 'Hi Jokob, I will send them tomorrow morning.' }
  : { label: 'Newsletters', needs_reply: false, priority: 'low', summary: 'Weekly digest.', draft: '' };
await ctx.route('http://localhost:11434/**', async (route) => {
  if (route.request().method() !== 'POST') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
  hits.claude++;
  const body = JSON.parse(route.request().postData());
  const ok = body.stream === false && body.format?.type === 'object' && body.model === 'gemma3:4b';
  route.fulfill({ status: ok ? 200 : 400, contentType: 'application/json', body: JSON.stringify({ message: { role: 'assistant', content: JSON.stringify(decisionFor(body.messages[1].content)) } }) });
});
await ctx.route('https://api.anthropic.com/**', async (route) => {
  hits.claude++;
  const body = JSON.parse(route.request().postData());
  const isJokob = body.messages[0].content.includes('jokob');
  const decision = isJokob
    ? { label: 'Clients', needs_reply: true, priority: 'urgent', summary: 'Jokob wants the final files by tomorrow.', draft: 'Hi Jokob, I will send them tomorrow morning.' }
    : { label: 'Newsletters', needs_reply: false, priority: 'low', summary: 'Weekly digest.', draft: '' };
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(decision) }], usage: { input_tokens: 1500, output_tokens: 300 } }) });
});

let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
await sw.evaluate((provider) => Promise.all([
  chrome.storage.local.set({ settings: { provider, anthropicKey: 'sk-test', googleClientId: 'cid', account: 'me@example.com', model: 'claude-haiku-5-5', ollamaModel: 'gemma3:4b' } }),
  chrome.storage.session.set({ auth: { token: 'tok', expiresAt: Date.now() + 3600e3 } }),
]), provider);
if (provider === 'chrome') {
  // Stand in for Gemini Nano, which test machines can't run.
  await sw.evaluate(() => {
    self.__calls = 0;
    self.LanguageModel = {
      availability: async () => 'available',
      create: async () => ({
        destroy() {},
        prompt: async (text, o) => {
          self.__calls++;
          if (o?.responseConstraint?.type !== 'object') throw new Error('no schema');
          return JSON.stringify(text.includes('jokob')
            ? { label: 'Clients', needs_reply: true, priority: 'urgent', summary: 'Jokob wants the final files.', draft: 'Hi Jokob, I will send them tomorrow morning.' }
            : { label: 'Newsletters', needs_reply: false, priority: 'low', summary: 'Weekly digest.', draft: '' });
        },
      }),
    };
  });
}
const page = await ctx.newPage();
await page.goto(`chrome-extension://${new URL(sw.url()).host}/panel.html`);
const res = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'sort' }));
const again = await page.evaluate(() => chrome.runtime.sendMessage({ type: 'sort' }));
if (provider === 'chrome') hits.claude = await sw.evaluate(() => self.__calls);
const state = await sw.evaluate(() => chrome.storage.local.get('state').then((s) => s.state));
const draft = hits.drafts[0] ? Buffer.from(hits.drafts[0].message.raw, 'base64url').toString() : '';
const checks = {
  'first sort ok': res.ok && res.sorted === 2 && res.drafts === 1,
  'second sort finds nothing new': again.sorted === 0,
  [`two ${provider} calls only`]: hits.claude === 2,
  'both emails labeled': hits.modify === 2,
  'one draft, in the right thread': hits.drafts.length === 1 && hits.drafts[0].message.threadId === 't1',
  'draft addressed to sender': /^To: Jokob <jokob@bamboo.example>/.test(draft),
  'nothing sent': hits.send === 0,
  'badge counts the draft': (await sw.evaluate(() => chrome.action.getBadgeText({}))) === '1',
  'state saved': state.processed.length === 2 && state.items.length === 2,
};
for (const [k, v] of Object.entries(checks)) console.log(v ? 'ok  ' : 'FAIL', k);
await ctx.close();
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
