// End-to-end pass inside real Chromium with Gmail and the AI faked at the network layer.
// Usage: CHROME=/path/to/chrome [PROVIDER=ollama|chrome|claude] node scripts/e2e.mjs
import { chromium } from 'playwright';
import { createServer } from 'node:http';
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
const DAY = 864e5;
const now = Date.now();

// A small mailbox. The user's own Needs Reply label already exists (from Jace), in different case.
const labels = [{ id: 'INBOX', name: 'INBOX' }, { id: 'SENT', name: 'SENT' }, { id: 'JNR', name: '↩️ needs reply' }, { id: 'JFYI', name: '📌 FYI' }];
const msg = (id, threadId, from, subject, body, ageDays, labelIds = ['INBOX'], extra = []) => ({
  id, threadId, labelIds, internalDate: String(now - ageDays * DAY), snippet: body.slice(0, 40),
  payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: from }, { name: 'To', value: 'Me <me@example.com>' }, { name: 'Subject', value: subject }, { name: 'Message-ID', value: `<${id}@x>` }, ...extra], body: { data: b64(body) } },
});
const store = [
  msg('m1', 't1', 'Jokob <jokob@bamboo.example>', 'Final files', 'Can you send the final files by tomorrow?', 0.1, ['INBOX'], [{ name: 'Reply-To', value: 'someone@else.example' }]),
  msg('m2', 't2', 'News <news@x.example>', 'Weekly digest', 'Top stories', 0.2, ['INBOX'], [{ name: 'List-Unsubscribe', value: '<x>' }]),
  msg('m3a', 't3', 'Ada <ada@x.example>', 'Proposal', 'Could you send the proposal?', 6),
  { ...msg('m3', 't3', 'Me <me@example.com>', 'Re: Proposal', 'Here is the proposal. Does it work for you?', 5, ['SENT']),
    payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Me <me@example.com>' }, { name: 'To', value: 'Ada <ada@x.example>' }, { name: 'Cc', value: 'boss@x.example' }, { name: 'Subject', value: 'Re: Proposal' }, { name: 'Message-ID', value: '<m3@x>' }], body: { data: b64('Here is the proposal.') } } },
  msg('m4', 't4', 'Chanda <chanda@x.example>', 'Venue', 'chanda asks: is the venue still free?', 5, ['INBOX', 'JNR']),
  msg('m5', 't5', 'Old User <olduser@x.example>', 'Ages ago', 'olduser asks something from weeks back', 20),
];
const hits = { send: 0, drafts: [], deleted: [], modify: [], threadModify: [], created: [], ai: 0, modes: [] };

const matches = (m, q, labelIds) => {
  if (m.labelIds.includes('DRAFT')) return false;
  if (labelIds.some((l) => !m.labelIds.includes(l))) return false;
  if (/(^|\s)in:sent/.test(q) && !m.labelIds.includes('SENT')) return false;
  if (/in:inbox/.test(q) && !m.labelIds.includes('INBOX')) return false;
  const d = q.match(/newer_than:(\d+)d/);
  return !d || Number(m.internalDate) >= now - Number(d[1]) * DAY;
};

await ctx.route('https://gmail.googleapis.com/**', async (route) => {
  const req = route.request();
  const u = new URL(req.url());
  const p = u.pathname.replace('/gmail/v1/users/me', '');
  const json = (o) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });
  const body = () => JSON.parse(req.postData() || '{}');
  if (p.endsWith('/settings/sendAs')) return json({ sendAs: [{ sendAsEmail: 'me@example.com' }] });
  if (/send/.test(p)) { hits.send++; return json({}); }
  if (p === '/messages') {
    const all = store.filter((m) => matches(m, u.searchParams.get('q') || '', u.searchParams.getAll('labelIds'))).sort((a, b) => b.internalDate - a.internalDate);
    const start = Number(u.searchParams.get('pageToken') || 0);
    const max = Number(u.searchParams.get('maxResults') || 100);
    return json({ messages: all.slice(start, start + max).map((m) => ({ id: m.id, threadId: m.threadId })), nextPageToken: start + max < all.length ? String(start + max) : undefined, resultSizeEstimate: all.length });
  }
  const [, kind, id, action] = p.split('/');
  if (kind === 'messages' && action === 'modify') {
    const b = body();
    hits.modify.push({ id, ...b });
    const m = store.find((x) => x.id === id);
    m.labelIds = [...new Set([...m.labelIds.filter((l) => !b.removeLabelIds.includes(l)), ...b.addLabelIds])];
    return json({});
  }
  if (kind === 'messages') return json(store.find((m) => m.id === id));
  if (kind === 'threads' && action === 'modify') { hits.threadModify.push({ id, ...body() }); return json({}); }
  if (kind === 'threads') return json({ id, messages: store.filter((m) => m.threadId === id) });
  if (p === '/labels' && req.method() === 'GET') return json({ labels });
  if (p === '/labels') {
    const l = { id: `L${labels.length}`, name: body().name };
    hits.created.push(l.name);
    labels.push(l);
    return json(l);
  }
  if (p === '/drafts') {
    const b = body();
    const id = `d${hits.drafts.length + 1}`;
    hits.drafts.push({ id, threadId: b.message.threadId, raw: Buffer.from(b.message.raw, 'base64url').toString() });
    store.push({ id: `dm-${id}`, threadId: b.message.threadId, labelIds: ['DRAFT'], internalDate: String(now), payload: { headers: [] } });
    return json({ id });
  }
  if (kind === 'drafts' && req.method() === 'DELETE') { hits.deleted.push(id); return route.fulfill({ status: 204, body: '' }); }
  return route.fulfill({ status: 404, body: 'nope' });
});

const provider = process.env.PROVIDER || 'ollama';
// One fake answer for every mode. The draft is dropped unless the email needs a reply.
function answer(system, text) {
  const mode = /follow-up/.test(system) ? 'followup' : /rewrite a reply draft/.test(system) ? 'redraft' : /wants to reply/.test(system) ? 'draft' : 'sort';
  hits.modes.push(mode);
  const t = text.toLowerCase();
  const needs = /jokob|chanda|olduser/.test(t);
  return {
    status: needs ? 'needs_reply' : /digest/.test(t) ? 'promotion' : 'fyi',
    smart_label: /digest/.test(t) ? '📅 Calendar' : 'none',
    priority: /jokob/.test(t) ? 'urgent' : 'normal',
    summary: 'Summary.',
    draft: mode === 'followup' ? 'Just checking in on the proposal.' : mode === 'redraft' ? 'Short reply.' : 'Hi, I will send them tomorrow morning.',
  };
}
// A real local server stands in for Ollama: Morrow calls it from its hidden page,
// which Playwright's routing doesn't see. It streams one JSON line per chunk, like Ollama.
const ollama = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  // Like Ollama without OLLAMA_ORIGINS: any request from a browser extension origin is refused.
  if (/^chrome-extension:/.test(req.headers.origin || '')) {
    hits.ollamaBlocked = (hits.ollamaBlocked || 0) + 1;
    res.writeHead(403);
    return res.end();
  }
  if (req.method !== 'POST') {
    res.writeHead(req.url.startsWith('/api/tags') ? 200 : 204, { ...cors, 'content-type': 'application/json' });
    return res.end(req.url.startsWith('/api/tags') ? JSON.stringify({ models: [{ name: 'gemma3:4b', details: { parameter_size: '4B' } }] }) : '');
  }
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    hits.ai++;
    const body = JSON.parse(raw);
    const ok = body.stream === true && body.format?.type === 'object' && body.model === 'gemma3:4b';
    if (!ok) {
      res.writeHead(400, cors);
      return res.end('bad request');
    }
    const text = JSON.stringify(answer(body.messages[0].content, body.messages[1].content));
    const half = Math.floor(text.length / 2);
    res.writeHead(200, { ...cors, 'content-type': 'application/x-ndjson' });
    res.write(JSON.stringify({ message: { role: 'assistant', content: text.slice(0, half) }, done: false }) + '\n');
    res.end(JSON.stringify({ message: { role: 'assistant', content: text.slice(half) }, done: false }) + '\n' + JSON.stringify({ done: true }) + '\n');
  });
});
await new Promise((r) => ollama.listen(11434, r));
await ctx.route('https://api.anthropic.com/**', async (route) => {
  hits.ai++;
  const body = JSON.parse(route.request().postData());
  const decision = answer(body.system[0].text, body.messages[0].content);
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(decision) }], usage: { input_tokens: 1500, output_tokens: 300 } }) });
});

let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
// Settings in the 0.3 shape, so the migration runs too.
await sw.evaluate((provider) => Promise.all([
  chrome.storage.local.set({ settings: { provider, anthropicKey: 'sk-test', account: 'me@example.com', model: 'claude-haiku-5-5', ollamaModel: 'gemma3:4b', everyMinutes: 120 } }),
  chrome.storage.session.set({ auth: { token: 'tok', expiresAt: Date.now() + 3600e3 } }),
]), provider);
if (provider === 'chrome') {
  // Stand in for Gemini Nano, which test machines can't run.
  await sw.evaluate((src) => {
    const answer = new Function(`return (${src})`)();
    self.__calls = 0;
    self.LanguageModel = {
      availability: async () => 'available',
      create: async (opts) => ({
        destroy() {},
        prompt: async (text, o) => {
          self.__calls++;
          if (o?.responseConstraint?.type !== 'object') throw new Error('no schema');
          return JSON.stringify(answer(opts.initialPrompts[0].content, text));
        },
      }),
    };
  }, `function (system, text) {
    const mode = /follow-up/.test(system) ? 'followup' : /rewrite a reply draft/.test(system) ? 'redraft' : /wants to reply/.test(system) ? 'draft' : 'sort';
    const t = text.toLowerCase();
    const needs = /jokob|chanda|olduser/.test(t);
    return { status: needs ? 'needs_reply' : /digest/.test(t) ? 'promotion' : 'fyi', smart_label: /digest/.test(t) ? '📅 Calendar' : 'none', priority: 'normal', summary: 'Summary.',
      draft: mode === 'followup' ? 'Just checking in on the proposal.' : mode === 'redraft' ? 'Short reply.' : 'Hi, I will send them tomorrow morning.' };
  }`);
}
const aiCalls = async () => (provider === 'chrome' ? sw.evaluate(() => self.__calls) : hits.ai);

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(`chrome-extension://${new URL(sw.url()).host}/panel.html`);
const send = (m) => page.evaluate((m) => chrome.runtime.sendMessage(m), m);
const res = await send({ type: 'sort' });
const callsAfterFirst = await aiCalls();
const again = await send({ type: 'sort' });
const callsAfterSecond = await aiCalls();
const imp = await send({ type: 'startImport', days: 30 });
const callsAfterImport = await aiCalls();
const draftsBeforeRedo = hits.drafts.length;
const redo = await send({ type: 'redraft', id: 'm1', instruction: 'Make it shorter.' });
await page.waitForTimeout(300);
const sections = await page.$$eval('.group h2', (n) => n.map((x) => x.firstChild.textContent.trim()));
const state = await sw.evaluate(() => chrome.storage.local.get('state').then((s) => s.state));
const alarms = await sw.evaluate(() => chrome.alarms.getAll().then((a) => Object.fromEntries(a.map((x) => [x.name, x.periodInMinutes]))));

const draftIn = (t) => hits.drafts.filter((d) => d.threadId === t);
const nameOf = (id) => labels.find((l) => l.id === id)?.name;
const m1 = hits.modify.find((m) => m.id === 'm1');
const m2 = hits.modify.find((m) => m.id === 'm2');
const followUp = draftIn('t3')[0]?.raw || '';
const checks = {
  'first sort ok': res.ok && res.sorted === 2 && res.drafts === 3 && res.followUps === 1,
  'second sort finds nothing new': again.ok && again.sorted === 0 && again.drafts === 0 && callsAfterSecond === callsAfterFirst,
  [`three ${provider} calls on the first pass (1 sort, 1 hand-marked draft, 1 follow-up; the newsletter needs no AI)`]: callsAfterFirst === 3,
  'existing Needs Reply label reused by name': m1?.addLabelIds[0] === 'JNR' && !hits.created.some((n) => /needs reply/i.test(n)),
  'newsletter labeled without the AI, status and smart label in one modify': nameOf(m2?.addLabelIds[0]) === '📌 FYI' && nameOf(m2?.addLabelIds[1]) === '🔔 App Notifications',
  'new labels are top-level': hits.created.length > 0 && hits.created.every((n) => !n.includes('/')),
  'reply draft in its thread, to the sender (not Reply-To)': draftsBeforeRedo === 3 && /^To: Jokob <jokob@bamboo.example>/.test(draftIn('t1')[0].raw),
  'hand-marked Needs Reply thread drafted once': draftIn('t4').length === 1 && /^To: Chanda <chanda@x.example>/.test(draftIn('t4')[0].raw),
  'Waiting added to the sent thread': hits.threadModify.some((m) => m.id === 't3' && nameOf(m.addLabelIds[0]) === '⏳ Waiting'),
  'one follow-up, only to the To of the last message': draftIn('t3').length === 1 && /^To: Ada <ada@x.example>\r\n/.test(followUp) && !/boss@/.test(followUp),
  'import sorted older mail': imp.ok && imp.import.active === false && imp.import.done === imp.import.total && imp.import.done === 5 && callsAfterImport === callsAfterFirst + 3,
  'old mail labeled, not drafted': hits.modify.some((m) => m.id === 'm5') && draftIn('t5').length === 0,
  'redraft replaced only Morrow\'s draft': redo.ok && hits.deleted.length === 1 && hits.deleted[0] === draftIn('t1')[0].id && hits.drafts.length === draftsBeforeRedo + 1 && draftIn('t1').length === 2,
  'nothing sent': hits.send === 0,
  'badge counts the drafts': (await sw.evaluate(() => chrome.action.getBadgeText({}))) === '3',
  'panel shows the inbox overview': sections.includes('Needs reply') && sections.includes('Waiting'),
  // The 0.3 settings asked for every 2 hours; the migration moves them to the new default.
  'old schedule migrated: checks every 5 minutes (15 for Claude)': alarms.sort === (provider === 'claude' ? 15 : 5),
  'state saved': state.processed.length >= 5 && state.items.length >= 5 && !!state.waiting.t3,
  'no page errors': errors.length === 0,
};
for (const [k, v] of Object.entries(checks)) console.log(v ? 'ok  ' : 'FAIL', k);
if (errors.length) console.log(errors.join('\n'));
await ctx.close();
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
