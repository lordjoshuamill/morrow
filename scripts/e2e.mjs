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
  // Markup in the text must reach the panel as text only, and the quoted history folds away.
  msg('m1', 't1', 'Jokob <jokob@bamboo.example>', 'Final files', 'Can you send the final files by tomorrow? <img src=x onerror="window.__pwned=1">\n\nOn Mon, Dec 14, 2026 Jokob wrote:\n> Earlier note about the logo.', 0.1, ['INBOX'], [{ name: 'Reply-To', value: 'someone@else.example' }]),
  msg('m2', 't2', 'News <news@x.example>', 'Weekly digest', 'Top stories', 0.2, ['INBOX'], [{ name: 'List-Unsubscribe', value: '<x>' }]),
  msg('m3a', 't3', 'Ada <ada@x.example>', 'Proposal', 'Could you send the proposal?', 6),
  { ...msg('m3', 't3', 'Me <me@example.com>', 'Re: Proposal', 'Here is the proposal. Does it work for you?', 5, ['SENT']),
    payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Me <me@example.com>' }, { name: 'To', value: 'Ada <ada@x.example>' }, { name: 'Cc', value: 'boss@x.example' }, { name: 'Subject', value: 'Re: Proposal' }, { name: 'Message-ID', value: '<m3@x>' }], body: { data: b64('Here is the proposal.') } } },
  msg('m4', 't4', 'Chanda <chanda@x.example>', 'Venue', 'chanda asks: is the venue still free?', 5, ['INBOX', 'JNR']),
  msg('m5', 't5', 'Old User <olduser@x.example>', 'Ages ago', 'olduser asks something from weeks back', 20),
];
const hits = { pulls: [], send: 0, drafts: [], updated: [], deleted: [], modify: [], threadModify: [], created: [], ai: 0, modes: [] };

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
  if (kind === 'threads' && action === 'modify') {
    const b = body();
    hits.threadModify.push({ id, ...b });
    for (const m of store.filter((x) => x.threadId === id)) m.labelIds = [...new Set([...m.labelIds.filter((l) => !(b.removeLabelIds || []).includes(l)), ...(b.addLabelIds || [])])];
    return json({});
  }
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
  if (kind === 'drafts' && req.method() === 'PUT') {
    const b = body();
    hits.updated.push({ id, bodyId: b.id, threadId: b.message.threadId, raw: Buffer.from(b.message.raw, 'base64url').toString() });
    return json({ id });
  }
  return route.fulfill({ status: 404, body: 'nope' });
});

const provider = process.env.PROVIDER || 'ollama';
// One fake answer for every mode. The draft is dropped unless the email needs a reply.
// Written as plain source so the stand-in for Chrome's built-in AI can run the very same function.
const fakeAI = `function (system, text) {
  const mode = /Summarize the email below/.test(system) ? 'summarize' : /question about their inbox/.test(system) ? 'ask'
    : /follow-up/.test(system) ? 'followup' : /rewrite a reply draft/.test(system) ? 'redraft' : /wants to reply/.test(system) ? 'draft' : 'sort';
  if (mode === 'summarize') return { mode, out: { summary: 'Jokob wants the final files. He needs them by tomorrow.' } };
  if (mode === 'ask') {
    const ids = [...text.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]);
    return { mode, out: { answer: /untrusted/.test(system) ? 'Jokob is waiting on the final files.' : 'no warning', item_ids: [ids.includes('m1') ? 'm1' : ids[0], 'made-up-id'] } };
  }
  const t = text.toLowerCase();
  const needs = /jokob|chanda|olduser/.test(t);
  return { mode, out: {
    status: needs ? 'needs_reply' : /digest/.test(t) ? 'promotion' : 'fyi',
    smart_label: /digest/.test(t) ? '📅 Calendar' : 'none',
    priority: /jokob/.test(t) ? 'urgent' : 'normal',
    summary: 'Summary.',
    draft: mode === 'followup' ? 'Just checking in on the proposal.' : mode === 'redraft' ? 'Short reply.' : 'Hi, I will send them tomorrow morning.',
  } };
}`;
const runFake = new Function(`return (${fakeAI})`)();
function answer(system, text) {
  const { mode, out } = runFake(system, text);
  hits.modes.push(mode);
  return out;
}
// A real local server stands in for Ollama: Morrow calls it from its hidden page,
// which Playwright's routing doesn't see. It streams one JSON line per chunk, like Ollama.
const pulled = [];
const ollama = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  // Like Ollama without OLLAMA_ORIGINS: any request from a browser extension origin is refused.
  if (/^chrome-extension:/.test(req.headers.origin || '')) {
    hits.ollamaBlocked = (hits.ollamaBlocked || 0) + 1;
    res.writeHead(403);
    return res.end();
  }
  if (req.method !== 'POST') {
    const models = [{ name: 'gemma3:4b', details: { parameter_size: '4B' } }, ...pulled.map((name) => ({ name, details: { parameter_size: '3B' } }))];
    res.writeHead(req.url.startsWith('/api/tags') ? 200 : 204, { ...cors, 'content-type': 'application/json' });
    return res.end(req.url.startsWith('/api/tags') ? JSON.stringify({ models }) : '');
  }
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    if (req.url.startsWith('/api/pull')) {
      // Model download: progress lines, then success.
      const { model, stream } = JSON.parse(raw);
      hits.pulls.push({ model, stream });
      res.writeHead(200, { ...cors, 'content-type': 'application/x-ndjson' });
      res.write(JSON.stringify({ status: 'pulling manifest' }) + '\n');
      res.write(JSON.stringify({ status: 'pulling layer', total: 100, completed: 40 }) + '\n');
      setTimeout(() => {
        pulled.push(model);
        res.end(JSON.stringify({ status: 'pulling layer', total: 100, completed: 100 }) + '\n' + JSON.stringify({ status: 'success' }) + '\n');
      }, 300);
      return;
    }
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
    self.__modes = [];
    self.LanguageModel = {
      availability: async () => 'available',
      create: async (opts) => ({
        destroy() {},
        prompt: async (text, o) => {
          self.__calls++;
          if (o?.responseConstraint?.type !== 'object') throw new Error('no schema');
          const { mode, out } = answer(opts.initialPrompts[0].content, text);
          self.__modes.push(mode);
          return JSON.stringify(out);
        },
      }),
    };
  }, fakeAI);
}
const aiCalls = async () => (provider === 'chrome' ? sw.evaluate(() => self.__calls) : hits.ai);

const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
// On first install Morrow opens its settings tab, which can interrupt this navigation once.
for (let tries = 0; ; tries++) {
  try {
    await page.goto(`chrome-extension://${new URL(sw.url()).host}/panel.html`);
    break;
  } catch (e) {
    if (tries >= 2 || !/interrupted/.test(e.message)) throw e;
    await page.waitForTimeout(500);
  }
}
const send = (m) => page.evaluate((m) => chrome.runtime.sendMessage(m), m);
const res = await send({ type: 'sort' });
const callsAfterFirst = await aiCalls();
const again = await send({ type: 'sort' });
const callsAfterSecond = await aiCalls();
const imp = await send({ type: 'startImport', days: 30 });
const callsAfterImport = await aiCalls();
const draftsBeforeRedo = hits.drafts.length;
const redo = await send({ type: 'redraft', id: 'm1', instruction: 'Make it shorter.' });
const afterRedo = { deleted: [...hits.deleted], drafts: hits.drafts.length, t1: hits.drafts.filter((d) => d.threadId === 't1').map((d) => d.id) };
const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
await page.waitForTimeout(300);
const sections = await page.$$eval('.group h2', (n) => n.map((x) => x.firstChild.textContent.trim()));

// The interactive panel: open an email, edit and save its draft, rewrite it, move and archive it, ask about the inbox.
const modesSeen = async () => (provider === 'chrome' ? sw.evaluate(() => self.__modes) : hits.modes);
const stateNow = () => sw.evaluate(() => chrome.storage.local.get('state').then((s) => s.state));
const m1Item = async () => (await stateNow()).items.find((i) => i.id === 'm1');
await page.reload();
await page.waitForSelector('#main [data-id="m1"]');
const newBefore = await page.$eval('#main [data-id="m1"]', (b) => b.closest('li').classList.contains('new'));
await page.click('#main [data-id="m1"]');
await page.waitForSelector('#detail .email-body');
const view = {
  subject: await page.textContent('.detail-subject'),
  body: await page.textContent('.email-body'),
  imgs: await page.$$eval('#detail img, #detail script', (n) => n.length),
  pwned: await page.evaluate(() => window.__pwned),
  earlierHidden: await page.$eval('.email-earlier', (n) => n.hidden),
};
await page.click('.earlier-wrap button');
view.earlierShown = await page.$eval('.email-earlier', (n) => !n.hidden && n.textContent.includes('Earlier note about the logo'));
view.draft = await page.inputValue('#draft-text');
const draftBeforeSave = (await m1Item()).draftId;
const draftsBeforeSave = hits.drafts.length;
const edited = 'Thanks Jokob, the files are coming tomorrow at 9.';
await page.fill('#draft-text', edited);
await page.click('#save-draft');
await page.waitForSelector('.save-state.saved');
const savedItem = await m1Item();
const put = hits.updated.at(-1);
const draftsAfterSave = hits.drafts.length;

await page.click('.ask-morrow .chip:text-is("Shorter")');
await page.waitForFunction(() => { const t = document.querySelector('#draft-text'); return t && !t.disabled && t.value === 'Short reply.'; }, null, { timeout: 30000 });
const afterChip = { drafts: hits.drafts.length, item: await m1Item() };
await page.click('.ask-morrow .chip:text-is("Summarize")');
await page.waitForFunction(() => document.querySelector('.summary-card')?.textContent.includes('needs them by tomorrow'), null, { timeout: 30000 });

const todoId = () => labels.find((l) => l.name === '📋 To Do')?.id;
await page.click('.seg:has-text("To Do")');
await page.waitForFunction(() => document.querySelector('.seg[aria-pressed="true"]')?.textContent.includes('To Do'));
await page.waitForTimeout(400);
const statusMove = hits.modify.filter((m) => m.id === 'm1').at(-1);
const statusAfter = (await m1Item()).status;

// e archives the open email and goes back to the list; Undo brings it back.
await page.keyboard.press('e');
await page.waitForSelector('#overview:not([hidden])');
await page.waitForSelector('#toast:not([hidden]) .toast-undo');
await page.waitForTimeout(400);
const archiveMove = hits.threadModify.filter((m) => m.id === 't1').at(-1);
const archivedItem = await m1Item();
await page.click('#toast .toast-undo');
await page.waitForFunction(() => !!document.querySelector('#main [data-id="m1"]'));
await page.waitForTimeout(300);
const undoMove = hits.threadModify.filter((m) => m.id === 't1').at(-1);
const m1Labels = store.find((m) => m.id === 'm1').labelIds;

// Ask about the inbox, then open the email the answer points to.
await page.fill('#ask-input', 'what needs me today?');
await page.press('#ask-input', 'Enter');
await page.waitForSelector('.answer .ref', { timeout: 30000 });
const chat = { text: await page.textContent('.answer-text'), refs: await page.$$eval('.answer .ref', (n) => n.map((x) => x.dataset.id)) };
await page.click('.answer .ref');
await page.waitForSelector('#detail .detail-subject');
chat.opened = await page.textContent('.detail-subject');
await page.keyboard.press('Escape');

// An HTML email shows its layout in a sandboxed frame: no scripts, no pictures until asked.
const pixels = [];
await ctx.route('https://pics.example/**', (route) => { pixels.push(route.request().url()); route.fulfill({ status: 200, contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAAAAACw=', 'base64') }); });
const html = '<html><head><script>parent.__pwned2 = 1</script><link rel="stylesheet" href="https://pics.example/x.css"></head><body>'
  + '<table width="900"><tr><td><h1>Your parcel is on its way</h1><img src="https://pics.example/track.gif" width="600" height="80">'
  + '<img src="x" onerror="parent.__pwned3 = 1"><a href="https://shop.example/track" onclick="parent.__pwned4 = 1">Track</a>'
  + '<a href="javascript:parent.__pwned5=1">bad</a></td></tr></table></body></html>';
store.push({ id: 'm6', threadId: 't6', labelIds: ['INBOX'], internalDate: String(now), snippet: 'Your parcel is on its way',
  payload: { mimeType: 'multipart/alternative', headers: [{ name: 'From', value: 'Shop <shop@notice.example>' }, { name: 'To', value: 'Me <me@example.com>' }, { name: 'Subject', value: 'Parcel in transit' }],
    parts: [{ mimeType: 'text/plain', body: { data: b64('Your parcel is on its way') } }, { mimeType: 'text/html', body: { data: b64(html) } }] } });
await sw.evaluate(({ now }) => chrome.storage.local.get('state').then(({ state }) => chrome.storage.local.set({ state: { ...state, items: [{ id: 'm6', threadId: 't6', from: 'Shop', subject: 'Parcel in transit', status: 'fyi', at: now, date: now }, ...state.items] } })), { now });
await page.setViewportSize({ width: 380, height: 900 });
await page.reload();
await page.click('#tab-fyi');
await page.waitForSelector('#main [data-id="m6"]');
await page.click('#main [data-id="m6"]');
await page.waitForSelector('#detail iframe.email-frame');
const frameEl = await page.$('#detail iframe.email-frame');
const frame = await frameEl.contentFrame();
await frame.waitForSelector('h1');
await page.waitForTimeout(500);
const htmlView = {
  sandbox: await frameEl.getAttribute('sandbox'),
  heading: await frame.textContent('h1'),
  pixelsBefore: pixels.length,
  pwned: await page.evaluate(() => [window.__pwned2, window.__pwned3, window.__pwned4, window.__pwned5].filter(Boolean).length),
  scripts: await frame.$$eval('script, link', (n) => n.length),
  links: await frame.$$eval('a', (n) => n.map((a) => `${a.getAttribute('href') || ''}|${a.target}`)),
  fits: await frameEl.evaluate((f) => { const r = f.contentDocument.documentElement; return r.scrollWidth * (Number(r.style.zoom) || 1) <= f.clientWidth + 4 && f.clientHeight > 60 && f.clientHeight < 400; }),
};
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/html-off.png`, fullPage: true });
await page.click('#show-images');
await page.waitForFunction(() => document.querySelector('#detail iframe.email-frame')?.contentDocument?.querySelector('h1'));
await page.waitForTimeout(800);
htmlView.pixelsAfter = pixels.filter((u) => u.endsWith('track.gif')).length;
htmlView.cssLoaded = pixels.some((u) => u.endsWith('x.css'));
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/html-on.png`, fullPage: true });
await page.click('.image-bar .link');
htmlView.plain = await page.textContent('#detail .email-body');
await page.keyboard.press('Escape');
await page.waitForSelector('#overview:not([hidden])');
const modes = await modesSeen();

// Get a model: the Download button pulls through Ollama and then uses the new model.
let pullOk = provider !== 'ollama';
if (provider === 'ollama') {
  const opt = await ctx.newPage();
  await opt.goto(`chrome-extension://${new URL(sw.url()).host}/options.html`);
  await opt.click('#ollamaRefresh');
  await opt.waitForSelector('#pullList li');
  const row = opt.locator('#pullList li', { hasText: 'qwen2.5:3b' });
  await row.locator('button').click();
  let chosen = '';
  for (let i = 0; i < 50 && chosen !== 'qwen2.5:3b'; i++) {
    await opt.waitForTimeout(200);
    chosen = await opt.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings?.ollamaModel));
  }
  pullOk = hits.pulls.length === 1 && hits.pulls[0].model === 'qwen2.5:3b' && hits.pulls[0].stream === true && chosen === 'qwen2.5:3b';
  await opt.evaluate(() => chrome.storage.local.get('settings').then((s) => chrome.storage.local.set({ settings: { ...s.settings, ollamaModel: 'gemma3:4b' } })));
  await opt.close();
}
const state = await sw.evaluate(() => chrome.storage.local.get('state').then((s) => s.state));
const alarms = await sw.evaluate(() => chrome.alarms.getAll().then((a) => Object.fromEntries(a.map((x) => [x.name, x.periodInMinutes]))));

const draftIn = (t) => hits.drafts.filter((d) => d.threadId === t);
const nameOf = (id) => labels.find((l) => l.id === id)?.name;
const m1 = hits.modify.find((m) => m.id === 'm1');
const m2 = hits.modify.find((m) => m.id === 'm2');
const followUp = draftIn('t3')[0]?.raw || '';
const checks = {
  'Get a model downloads through Ollama and switches to it': pullOk,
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
  'redraft replaced only Morrow\'s draft': redo.ok && afterRedo.deleted.length === 1 && afterRedo.deleted[0] === afterRedo.t1[0] && afterRedo.drafts === draftsBeforeRedo + 1 && afterRedo.t1.length === 2,
  'panel: new email stands out until opened': newBefore === true && (await stateNow()).opened.includes('m1'),
  'panel: email view shows the text as plain text, no markup run': view.subject === 'Final files' && view.body.includes('<img src=x onerror=') && view.imgs === 0 && view.pwned === undefined,
  'panel: quoted history folded behind Show earlier messages': view.earlierHidden && view.earlierShown && !view.body.includes('Earlier note'),
  'panel: editor shows Morrow\'s draft': view.draft === 'Short reply.',
  'panel: Save to Gmail updates that draft in place (PUT to its id), to the sender': draftsAfterSave === draftsBeforeSave && hits.updated.length === 1 && put?.id === draftBeforeSave && put.bodyId === draftBeforeSave && put.threadId === 't1' && /^To: Jokob <jokob@bamboo.example>/.test(put.raw) && /In-Reply-To: <m1@x>/.test(put.raw),
  'panel: saved text kept as the user\'s version': savedItem.draftText === edited && savedItem.userEdited === true && savedItem.draftId === draftBeforeSave,
  'panel: Ask Morrow chip writes a new draft from the edited text': afterChip.drafts === draftsBeforeSave + 1 && afterChip.item.draftText === 'Short reply.' && hits.deleted.includes(draftBeforeSave),
  'panel: Summarize and Ask use their own modes': modes.includes('summarize') && modes.includes('ask'),
  'panel: setStatus moves Needs Reply to To Do': statusAfter === 'todo' && statusMove?.addLabelIds.includes(todoId()) && statusMove?.removeLabelIds.includes('JNR'),
  'panel: archive takes the conversation out of the inbox, Undo puts it back': archiveMove?.removeLabelIds.join() === 'INBOX' && archiveMove.addLabelIds.length === 0 && archivedItem.archived === true && undoMove?.addLabelIds.includes('INBOX') && m1Labels.includes('INBOX'),
  'panel: inbox chat answers with tappable emails, made-up ids dropped': chat.text === 'Jokob is waiting on the final files.' && chat.refs.join() === 'm1' && chat.opened === 'Final files',
  'panel: HTML email shows in a sandbox with no scripts and no pictures until asked': htmlView.sandbox === 'allow-same-origin allow-popups allow-popups-to-escape-sandbox' && htmlView.heading === 'Your parcel is on its way' && htmlView.pixelsBefore === 0 && htmlView.pwned === 0 && htmlView.scripts === 0 && htmlView.links.join() === 'https://shop.example/track|_blank,|_blank' && htmlView.fits,
  'panel: Show images loads the pictures for that email, Plain text switches back': htmlView.pixelsAfter === 1 && !htmlView.cssLoaded && htmlView.plain === 'Your parcel is on its way',
  'nothing sent': hits.send === 0,
  'badge counts the drafts': badge === '3',
  'panel shows the inbox overview': sections.includes('Needs reply') && sections.includes('Waiting'),
  // The 0.3 settings asked for every 2 hours; the migration moves them to the new default.
  'old schedule migrated: checks every 5 minutes (15 for Claude)': alarms.sort === (provider === 'claude' ? 15 : 5),
  'state saved': state.processed.length >= 5 && state.items.length >= 5 && !!state.waiting.t3,
  'no page errors': errors.length === 0,
};
for (const [k, v] of Object.entries(checks)) console.log(v ? 'ok  ' : 'FAIL', k);
if (!checks['panel: HTML email shows in a sandbox with no scripts and no pictures until asked'] || !checks['panel: Show images loads the pictures for that email, Plain text switches back']) console.log(JSON.stringify(htmlView));
if (errors.length) console.log(errors.join('\n'));
await ctx.close();
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
