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
  msg('m1', 't1', 'Tomas <tomas@harbor.example>', 'Final files', 'Can you send the final files by tomorrow? <img src=x onerror="window.__pwned=1">\n\nOn Mon, Dec 14, 2026 Tomas wrote:\n> Earlier note about the logo.', 0.1, ['INBOX'], [{ name: 'Reply-To', value: 'someone@else.example' }]),
  msg('m2', 't2', 'News <news@x.example>', 'Weekly digest', 'Top stories', 0.2, ['INBOX'], [{ name: 'List-Unsubscribe', value: '<https://x.example/unsub?u=1>, <mailto:leave@x.example>' }]),
  msg('m3a', 't3', 'Ada <ada@x.example>', 'Proposal', 'Could you send the proposal?', 6),
  { ...msg('m3', 't3', 'Me <me@example.com>', 'Re: Proposal', 'Here is the proposal. Does it work for you?', 5, ['SENT']),
    payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Me <me@example.com>' }, { name: 'To', value: 'Ada <ada@x.example>' }, { name: 'Cc', value: 'boss@x.example' }, { name: 'Subject', value: 'Re: Proposal' }, { name: 'Message-ID', value: '<m3@x>' }], body: { data: b64('Here is the proposal.') } } },
  msg('m4', 't4', 'Chanda <chanda@x.example>', 'Venue', 'chanda asks: is the venue still free?', 5, ['INBOX', 'JNR']),
  msg('m5', 't5', 'Old User <olduser@x.example>', 'Ages ago', 'olduser asks something from weeks back', 20),
];
const hits = { pulls: [], send: 0, drafts: [], updated: [], deleted: [], modify: [], threadModify: [], created: [], ai: 0, modes: [] };
const draftIn = (t) => hits.drafts.filter((d) => d.threadId === t);

const matches = (m, q, labelIds) => {
  if (m.labelIds.includes('DRAFT')) return false;
  if (labelIds.some((l) => !m.labelIds.includes(l))) return false;
  if (/(^|\s)in:sent/.test(q) && !m.labelIds.includes('SENT')) return false;
  if (/in:inbox/.test(q) && !m.labelIds.includes('INBOX')) return false;
  const d = q.match(/newer_than:(\d+)d/);
  return !d || Number(m.internalDate) >= now - Number(d[1]) * DAY;
};

let profileEmail = 'me@example.com';
await ctx.route('https://gmail.googleapis.com/**', async (route) => {
  const req = route.request();
  const u = new URL(req.url());
  const p = u.pathname.replace('/gmail/v1/users/me', '');
  const json = (o) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });
  const body = () => JSON.parse(req.postData() || '{}');
  if (p === '/profile') return json({ emailAddress: profileEmail, messagesTotal: store.length });
  if (p.endsWith('/settings/sendAs')) return json({ sendAs: [{ sendAsEmail: profileEmail }] });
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
  if (kind === 'messages' && action === 'attachments') { hits.attachments = (hits.attachments || 0) + 1; return json({ size: 35, data: 'R0lGODlhAQABAIAAAP___wAAACwAAAAAAQABAAACAkQBADs' }); }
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
  if (p === '/drafts' && req.method() === 'GET') {
    return json({ drafts: store.filter((m) => m.labelIds.includes('DRAFT')).reverse().map((m) => ({ id: m.id.replace(/^dm-/, ''), message: { id: m.id, threadId: m.threadId } })) });
  }
  if (p === '/drafts') {
    const b = body();
    const id = `d${hits.drafts.length + 1}`;
    hits.drafts.push({ id, threadId: b.message.threadId, raw: Buffer.from(b.message.raw, 'base64url').toString() });
    store.push({ id: `dm-${id}`, threadId: b.message.threadId, labelIds: ['DRAFT'], internalDate: String(now), payload: { headers: [] } });
    return json({ id });
  }
  if (kind === 'drafts' && req.method() === 'DELETE') {
    hits.deleted.push(id);
    const i = store.findIndex((m) => m.id === `dm-${id}`);
    if (i >= 0) store.splice(i, 1);
    return route.fulfill({ status: 204, body: '' });
  }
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
  const mode = /Summarize the email below/.test(system) ? 'summarize' : /question about their inbox|one step at a time/.test(system) ? 'ask'
    : /follow-up/.test(system) ? 'followup' : /rewrite a reply draft/.test(system) ? 'redraft' : /wants to reply/.test(system) ? 'draft' : 'sort';
  if (mode === 'summarize') return { mode, out: { summary: 'Tomas wants the final files. He needs them by tomorrow.' } };
  // Ask in steps: every step answers with a tool, and these answers use the answer tool.
  const step = (o) => ({ thought: '', tool: 'answer', query: '', id: '', from_day: 0, days: 1, minutes: 30, instruction: '', answer: '', item_ids: [], action: 'none', action_status: '', action_ids: [], ...o });
  if (mode === 'ask' && /one step at a time/.test(system)) {
    const ids = [...text.split('</emails>')[0].matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]);
    if (/The user's question: archive the digest/.test(text)) {
      return { mode, out: step({ answer: 'I will archive the weekly digest.', item_ids: ['m2'], action: 'archive', action_ids: ['m2', 'made-up-id'] }) };
    }
    // Several steps: search Gmail, then write a draft to what it found, then answer.
    if (/The user's question: find chanda's email and draft a reply/.test(text)) {
      if (!/Step 1:/.test(text)) return { mode, out: step({ tool: 'search_mail', query: 'from:chanda' }) };
      if (!/Step 2:/.test(text)) return { mode, out: step({ tool: 'draft_reply', id: 'm4', instruction: 'say the venue is still free' }) };
      return { mode, out: step({ answer: 'Chanda asked about the venue. I saved a draft saying it is still free.', item_ids: ['m4'] }) };
    }
    return { mode, out: step({ answer: /untrusted/.test(system) ? 'Tomas is waiting on the final files.' : 'no warning', item_ids: [ids.includes('m1') ? 'm1' : ids[0], 'made-up-id'] }) };
  }
  if (mode === 'ask') {
    const ids = [...text.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]);
    // A command: archive the weekly digest, plus a made-up id that must be dropped.
    if (/The user's question: archive the digest/.test(text)) {
      return { mode, out: { answer: 'I will archive the weekly digest.', item_ids: ['m2'], action: 'archive', action_status: '', action_ids: ['m2', 'made-up-id'] } };
    }
    return { mode, out: { answer: /untrusted/.test(system) ? 'Tomas is waiting on the final files.' : 'no warning', item_ids: [ids.includes('m1') ? 'm1' : ids[0], 'made-up-id'] } };
  }
  const t = text.toLowerCase();
  const needs = /tomas|chanda|olduser|lina/.test(t);
  // Offer only the free times the prompt lists.
  const block = system.split('Times you can offer')[1];
  const offered = block ? block.split('\\n').slice(1).filter((l) => l.startsWith('- ')).map((l) => l.slice(2)) : [];
  return { mode, out: {
    status: needs ? 'needs_reply' : /digest/.test(t) ? 'promotion' : 'fyi',
    smart_label: /digest/.test(t) ? '📅 Calendar' : 'none',
    priority: /tomas/.test(t) ? 'urgent' : 'normal',
    summary: /note about this sender\. Follow it: Pat is my landlord/.test(system) ? 'Noted.' : 'Summary.',
    draft: mode === 'followup' ? 'Just checking in on the proposal.' : mode === 'redraft' ? 'Short reply.' : offered.length ? 'Hi Lina, ' + offered[0] + ' works for me.' : 'Hi, I will send them tomorrow morning.',
  } };
}`;
const runFake = new Function(`return (${fakeAI})`)();
function answer(system, text) {
  const { mode, out } = runFake(system, text);
  hits.modes.push(mode);
  if (mode === 'ask') (hits.asks ||= []).push(text);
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
  chrome.storage.local.set({ settings: { provider, anthropicKey: 'sk-test', account: 'me@example.com', model: 'claude-haiku-5-5', ollamaModel: 'gemma3:4b', everyMinutes: 120, briefAI: false } }),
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
          if (mode === 'ask') (self.__asks ||= []).push(text);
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
const sections = await page.$$eval('.group h2', (n) => n.map((x) => (x.querySelector('.group-name') || x.firstChild).textContent.trim()));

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
  imgs: await page.$$eval('#detail img:not(.avatar img), #detail script', (n) => n.length),
  pwned: await page.evaluate(() => window.__pwned),
  earlierHidden: await page.$eval('.email-earlier', (n) => n.hidden),
};
await page.click('.earlier-wrap button');
view.earlierShown = await page.$eval('.email-earlier', (n) => !n.hidden && n.textContent.includes('Earlier note about the logo'));
view.draft = await page.inputValue('#draft-text');
const draftBeforeSave = (await m1Item()).draftId;
const draftsBeforeSave = hits.drafts.length;
const edited = 'Thanks Tomas, the files are coming tomorrow at 9.';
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
await page.click('#move-btn');
await page.click('.move-pop .seg:has-text("To Do")');
await page.waitForFunction(() => document.querySelector('.detail-meta .chip-label.status')?.textContent.includes('To Do'));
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

// Review: the pop-up goes through what needs you one email at a time, with a key for each step.
await page.click('#review-btn');
await page.waitForSelector('#review .rv-card');
const rv = { count: await page.textContent('#review-btn .count'), pos: await page.textContent('#rv-pos'), first: await page.textContent('.rv-subject') };
await page.keyboard.press('?');
rv.help = await page.$$eval('.rv-help dt', (n) => n.length);
await page.keyboard.press('Escape');
await page.waitForSelector('#review .rv-card');
// A wide window shows the email beside its draft at once; V hides it.
await page.waitForSelector('.rv-main.with-email .rv-email .email-body');
rv.email = (await page.textContent('.rv-email .email-body')).length > 0;
await page.keyboard.press('v');
await page.waitForSelector('.rv-email .email-body', { state: 'detached' });
await page.keyboard.press('j');
await page.waitForFunction((f) => document.querySelector('.rv-subject')?.textContent !== f, rv.first);
rv.second = await page.textContent('.rv-subject');
await page.keyboard.press('k');
await page.waitForFunction((f) => document.querySelector('.rv-subject')?.textContent === f, rv.first);
rv.backOk = true;
const rvItemNow = async () => (await stateNow()).items.find((i) => i.subject === rv.first);
await page.keyboard.press('d');
await page.waitForFunction((f) => document.querySelector('.rv-subject')?.textContent !== f, rv.first);
await page.waitForTimeout(500);
rv.done = await rvItemNow();
rv.doneThread = hits.threadModify.filter((m) => m.id === rv.done.threadId).at(-1);
await page.keyboard.press('z');
await page.waitForFunction((f) => document.querySelector('.rv-subject')?.textContent === f && !document.querySelector('.rv-handled'), rv.first, { timeout: 15000 });
await page.waitForTimeout(500);
rv.undone = await rvItemNow();
await page.keyboard.press('s');
rv.snoozeMenu = await page.$$eval('.rv-menu .rv-key', (n) => n.length);
await page.keyboard.press('Escape');
await page.keyboard.press('Escape');
await page.waitForSelector('.review-back', { state: 'detached' });
rv.closed = true;

// Ask about the inbox, then open the email the answer points to.
await page.fill('#ask-input', 'what needs me today?');
await page.press('#ask-input', 'Enter');
await page.waitForSelector('.answer .ref', { timeout: 30000 });
const chat = { text: await page.textContent('.answer-text'), refs: await page.$$eval('.answer .ref', (n) => n.map((x) => x.dataset.id)) };
await page.click('.answer .ref');
await page.waitForSelector('#detail .detail-subject');
chat.opened = await page.textContent('.detail-subject');
await page.keyboard.press('Escape');

// Ask in steps: it searches Gmail, writes a draft, and says so. The draft is saved, never sent.
const draftsBefore = hits.drafts.length + hits.updated.length;
await page.fill('#ask-input', "find chanda's email and draft a reply");
await page.press('#ask-input', 'Enter');
await page.waitForSelector('.ask-drafts', { timeout: 60000 });
chat.steps = await page.textContent('.turn:last-child .ask-steps');
chat.draftCard = await page.textContent('.ask-drafts .act-title');
chat.draftsMade = hits.drafts.length + hits.updated.length - draftsBefore;

// A command in Ask: Morrow shows what it will do, waits for Confirm, and can undo it.
await page.fill('#ask-input', 'archive the digest');
await page.press('#ask-input', 'Enter');
await page.waitForSelector('.act-card.act-ask', { timeout: 30000 });
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ask-action.png` });
const cmd = { title: await page.textContent('.act-title'), rows: await page.$$eval('.act-list li', (n) => n.length), before: hits.threadModify.length };
await page.click('.act-card .primary');
await page.waitForSelector('.act-card.act-done', { timeout: 30000 });
cmd.result = await page.textContent('.act-result');
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ask-action-done.png` });
cmd.archived = hits.threadModify.slice(cmd.before).some((m) => m.id === 't2' && (m.removeLabelIds || []).includes('INBOX'));
await page.click('.act-card .link:text-is("Undo")');
await page.waitForSelector('.act-card.act-undone', { timeout: 30000 });
cmd.restored = hits.threadModify.slice(cmd.before).some((m) => m.id === 't2' && (m.addLabelIds || []).includes('INBOX'));

// An HTML email shows its layout in a sandboxed frame: no scripts, no pictures until asked.
const pixels = [];
await ctx.route('https://pics.example/**', (route) => { pixels.push(route.request().url()); route.fulfill({ status: 200, contentType: 'image/gif', body: Buffer.from('R0lGODlhAQABAAAAACw=', 'base64') }); });
const html = '<html><head><script>parent.__pwned2 = 1</script><link rel="stylesheet" href="https://pics.example/x.css"></head><body>'
  + '<table width="900"><tr><td><h1>Your parcel is on its way</h1><img src="https://pics.example/track.gif" width="600" height="80">'
  + '<img src="x" onerror="parent.__pwned3 = 1"><a href="https://shop.example/track" onclick="parent.__pwned4 = 1">Track</a>'
  + '<a href="javascript:parent.__pwned5=1">bad</a>'
  + '<img id="proto" src="//pics.example/proto.png" width="40" height="40"><img id="lazy" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://pics.example/lazy.png" width="40" height="40">'
  + '<img id="inline" src="cid:logo@morrow.test" width="20" height="20"></td></tr></table></body></html>';
store.push({ id: 'm6', threadId: 't6', labelIds: ['INBOX'], internalDate: String(now), snippet: 'Your parcel is on its way',
  payload: { mimeType: 'multipart/alternative', headers: [{ name: 'From', value: 'Shop <shop@notice.example>' }, { name: 'To', value: 'Me <me@example.com>' }, { name: 'Subject', value: 'Parcel in transit' }],
    parts: [{ mimeType: 'multipart/related', parts: [{ mimeType: 'text/html', body: { data: b64(html) } }, { mimeType: 'image/gif', filename: 'logo.gif', headers: [{ name: 'Content-ID', value: '<logo@morrow.test>' }], body: { attachmentId: 'att1', size: 35 } }] }, { mimeType: 'text/plain', body: { data: b64('Your parcel is on its way') } }] } });
await sw.evaluate(({ now }) => chrome.storage.local.get('state').then(({ state }) => chrome.storage.local.set({ state: { ...state, items: [{ id: 'm6', threadId: 't6', from: 'Shop', subject: 'Parcel in transit', status: 'fyi', at: now, date: now }, ...state.items] } })), { now });
// Pictures load on their own by default; this part checks the ask-first setting.
await sw.evaluate(() => chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, loadImages: false } })));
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
  inline: await frame.$eval('#inline', (n) => n.complete && n.naturalWidth === 1 && n.src.startsWith('data:image/gif;base64,')),
  offStandIns: await frame.$$eval('img.m-off', (n) => n.map((x) => x.id || 'track').sort().join()),
  fits: await frameEl.evaluate((f) => { const r = f.contentDocument.documentElement; return r.scrollWidth * (Number(r.style.zoom) || 1) <= f.clientWidth + 4 && f.clientHeight > 60 && f.clientHeight < 400; }),
};
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/html-off.png`, fullPage: true });
await page.click('#show-images');
await page.waitForFunction(() => document.querySelector('#detail iframe.email-frame')?.contentDocument?.querySelector('h1'));
await page.waitForTimeout(800);
htmlView.pixelsAfter = pixels.filter((u) => u.endsWith('track.gif')).length;
htmlView.protoAndLazy = ['https://pics.example/proto.png', 'https://pics.example/lazy.png'].every((u) => pixels.includes(u));
// Always for this sender: the next email from them opens with pictures on.
await page.click('#always-images');
await page.waitForFunction(() => document.querySelector('#always-images')?.textContent === 'Ask first next time');
htmlView.trusted = await sw.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings.imageSenders));
htmlView.cssLoaded = pixels.some((u) => u.endsWith('x.css'));
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/html-on.png`, fullPage: true });
await page.click('#plain-text');
htmlView.plain = await page.textContent('#detail .email-body');
await page.keyboard.press('Escape');
await page.waitForSelector('#overview:not([hidden])');
const modes = await modesSeen();

// Rule for this sender, from the email view: everything from @harbor.example becomes urgent To Do, never drafted.
await page.click('#tab-all');
await page.click('#main [data-id="m1"]');
await page.waitForSelector('#person-rule');
await page.click('#person-rule');
await page.waitForSelector('.sheet');
await page.check('.sheet input[name=pmatch][value="@harbor.example"]');
await page.selectOption('#p-status', 'todo');
await page.click('.sheet .check:has-text("Mark as urgent")');
await page.click('.sheet .check:has-text("Never write a draft")');
await page.click('#p-save');
await page.waitForSelector('.sheet', { state: 'detached' });
const peopleSaved = await sw.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings.people));
await page.keyboard.press('Escape');
await page.waitForSelector('#overview:not([hidden])');
// A second person, with a note for the AI.
await send({ type: 'addPersonRule', rule: { match: 'pat@note.example', note: 'Pat is my landlord. Keep replies short.' } });
store.push(msg('m7', 't7', 'Tomas <tomas@harbor.example>', 'Invoice for December', 'Please find the invoice attached. tomas', 0.01));
store.push(msg('m8', 't8', 'Pat <pat@note.example>', 'Rent', 'Is the rent coming this week?', 0.01));
const callsBeforePeople = await aiCalls();
const draftsBeforePeople = hits.drafts.length;
const peopleSort = await send({ type: 'sort' });
const callsAfterPeople = await aiCalls();
const items7 = (await stateNow()).items;
const m7 = items7.find((i) => i.id === 'm7');
const m8 = items7.find((i) => i.id === 'm8');
const m6Now = items7.find((i) => i.id === 'm6');
const people = { m6: m6Now?.summary, saved: peopleSaved, ok: peopleSort.ok, m7, m8, calls: callsAfterPeople - callsBeforePeople, t7drafts: draftIn('t7').length, t8drafts: hits.drafts.length - draftsBeforePeople - draftIn('t7').length };

// Snooze from the email view: s, then Tomorrow. The conversation leaves the inbox.
await page.reload();
await page.click('#tab-needs_reply');
await page.waitForSelector('#main [data-id="m4"]');
await page.click('#main [data-id="m4"]');
await page.waitForSelector('#snooze-btn');
await page.keyboard.press('s');
await page.waitForSelector('.pop [data-snooze="tomorrow"]');
await page.click('.pop [data-snooze="tomorrow"]');
await page.waitForSelector('#overview:not([hidden])');
await page.waitForTimeout(500);
const snoozeMove = hits.threadModify.filter((m) => m.id === 't4').at(-1);
const snoozed = { move: snoozeMove, item: (await stateNow()).items.find((i) => i.id === 'm4'), inList: !!(await page.$('#main [data-id="m4"]')), labels: [...store.find((m) => m.id === 'm4').labelIds] };
// Time passes: the wake check brings it back, unread, at the top.
await sw.evaluate(() => chrome.storage.local.get('state').then(({ state }) => chrome.storage.local.set({ state: { ...state, items: state.items.map((i) => (i.id === 'm4' ? { ...i, snoozedUntil: Date.now() - 1000 } : i)) } })));
const wake = await send({ type: 'wake' });
const woke = { res: wake, move: hits.threadModify.filter((m) => m.id === 't4').at(-1), state: await stateNow(), labels: [...store.find((m) => m.id === 'm4').labelIds] };

// Newsletters: the sender's own unsubscribe page in a new tab, and Archive all with Undo.
await page.reload();
await page.click('#today');
await page.waitForSelector('.brief');
await page.click('.brief-links button:has-text("Newsletters")');
await page.waitForSelector('.nl');
const nl = { links: await page.$$eval('.nl a', (n) => n.map((a) => `${a.getAttribute('href')}|${a.target}|${a.rel}`)), names: await page.$$eval('.nl-name', (n) => n.map((x) => x.textContent)) };
await page.click('.nl button:has-text("Archive all")');
await page.waitForSelector('#toast:not([hidden]) .toast-undo');
await page.waitForTimeout(500);
nl.archive = hits.threadModify.filter((m) => m.id === 't2').at(-1);
await page.click('#toast .toast-undo');
await page.waitForTimeout(800);
nl.undo = hits.threadModify.filter((m) => m.id === 't2').at(-1);

// Google apps: Calendar, Contacts and Drive, faked. Turning one on asks Google with its scope added.
const gws = { freeBusy: [], writes: [], people: [], files: [], userinfo: 0, calendarOff: false };
const busyDay = new Date(); // Busy for the next 26 hours, so free times start the day after.
await ctx.route('https://www.googleapis.com/**', async (route) => {
  const req = route.request();
  const u = new URL(req.url());
  const json = (o, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(o) });
  if (u.pathname === '/calendar/v3/freeBusy' && req.method() === 'POST') {
    if (gws.calendarOff) return json({ error: { code: 403, message: 'Google Calendar API has not been used in project 895396099162 before or it is disabled.', status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }] } }, 403);
    gws.freeBusy.push(JSON.parse(req.postData()));
    return json({ calendars: { primary: { busy: [{ start: busyDay.toISOString(), end: new Date(busyDay.getTime() + 26 * 3600e3).toISOString() }] } } });
  }
  if (u.pathname === '/calendar/v3/calendars/primary/events' && req.method() === 'GET') return json({ items: [{ summary: 'Team standup', start: { dateTime: new Date(Date.now() + 864e5).toISOString() }, end: { dateTime: new Date(Date.now() + 864e5 + 18e5).toISOString() } }] });
  if (u.pathname === '/oauth2/v3/userinfo' && req.method() === 'GET') {
    gws.userinfo++;
    return json({ name: 'Alex Banda', picture: 'https://lh3.googleusercontent.com/a/test=s96-c' });
  }
  if (u.pathname === '/drive/v3/files' && req.method() === 'GET') {
    gws.files.push(u.searchParams.get('q'));
    return json({ files: [{ id: 'f1', name: 'Q4 plan', webViewLink: 'https://docs.google.com/document/d/f1/edit', mimeType: 'application/vnd.google-apps.document' }] });
  }
  gws.writes.push(`${req.method()} ${u.pathname}`);
  return route.fulfill({ status: 404, body: 'nope' });
});
await ctx.route('https://people.googleapis.com/**', async (route) => {
  const u = new URL(route.request().url());
  gws.people.push(u.searchParams.get('query'));
  const q = (u.searchParams.get('query') || '').toLowerCase();
  const zed = { person: { names: [{ displayName: 'Zed Mwale' }], emailAddresses: [{ value: 'zed@contacts.example' }] } };
  if (u.pathname.endsWith('/people/me/connections')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ connections: [{ emailAddresses: [{ value: 'tomas@harbor.example' }], photos: [{ url: 'https://lh3.googleusercontent.com/tomas-photo=s100' }] }] }) });
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(q && 'zed mwale'.includes(q) && u.pathname.includes('searchContacts') ? { results: [zed] } : {}) });
});
// Profile photos: a tiny stand-in image, so the test never reaches Google.
await ctx.route('https://*.googleusercontent.com/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') }));
// Stand in for Google's sign-in window: grant whatever was asked.
await sw.evaluate(() => {
  self.__auth = [];
  chrome.identity.launchWebAuthFlow = async ({ url, interactive }) => {
    const scope = new URL(url).searchParams.get('scope');
    self.__auth.push({ scope, interactive: !!interactive });
    return `https://${chrome.runtime.id}.chromiumapp.org/#access_token=tok-${self.__auth.length}&expires_in=3600&scope=${encodeURIComponent(scope)}`;
  };
});
const extId = new URL(sw.url()).host;
const opts = await ctx.newPage();
opts.on('pageerror', (e) => errors.push(`options: ${e.message}`));
await opts.goto(`chrome-extension://${extId}/options.html?standalone=1#apps`);
await opts.waitForSelector('#app-calendar');
const apps = {};
for (const k of ['calendar', 'contacts', 'drive']) {
  await opts.click(`#app-${k}`);
  await opts.waitForFunction((k) => /Working/.test(document.querySelector(`#app-state-${k}`)?.textContent || ''), k, { timeout: 15000 });
}
apps.auth = await sw.evaluate(() => self.__auth);
// Clean up drafts: finding is read-only, and the Windows-only sections stay out of the extension.
const cleanBefore = hits.deleted.length;
await opts.goto(`chrome-extension://${extId}/options.html?standalone=1#cleanup`);
await opts.click('#findDrafts');
await opts.waitForFunction(() => { const t = document.querySelector('#cleanStatus')?.textContent || ''; return t && !/Looking/.test(t); }, null, { timeout: 15000 });
const clean = { status: await opts.textContent('#cleanStatus'), deleted: hits.deleted.length - cleanBefore, winOnly: await opts.evaluate(() => !!document.querySelector('#updates, #chrome, a[href="#updates"], a[href="#chrome"]')) };

apps.settings = await sw.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings));
if (process.env.SHOTS) {
  await opts.setViewportSize({ width: 1100, height: 760 });
  const shot = async (name) => { await opts.evaluate(() => document.querySelector('#apps').scrollIntoView({ block: 'center' })); await opts.waitForTimeout(400); await opts.locator('#apps').screenshot({ path: `${process.env.SHOTS}/${name}` }); };
  await shot('apps-light.png');
  await opts.emulateMedia({ colorScheme: 'dark' });
  await shot('apps-dark.png');
  await opts.emulateMedia({ colorScheme: 'light' });
}
// The quiet refresh asks for exactly the granted set.
await sw.evaluate(() => chrome.storage.session.remove('auth'));
const quietTimes = await send({ type: 'freeTimes' });
apps.quiet = (await sw.evaluate(() => self.__auth)).at(-1);

// A meeting email gets a draft that offers a free time from the calendar.
store.push(msg('m9', 't9', 'Lina <lina@x.example>', 'Coffee next week?', 'Hi! Are you free next week for a quick call about the launch? lina', 0.005));
const meetSort = await send({ type: 'sort' });
const m9 = (await stateNow()).items.find((i) => i.id === 'm9');
const meeting = { ok: meetSort.ok, draft: m9?.draftText || '', times: quietTimes.times || [], freeBusy: gws.freeBusy.at(-1) };

// @ in the chat: Contacts finds Zed, the pick becomes a chip, and the question carries it.
await page.setViewportSize({ width: 420, height: 900 });
await page.reload();
await page.waitForSelector('#ask-input');
await page.click('#ask-input');
await page.keyboard.type('@');
await page.waitForFunction(() => document.querySelectorAll('.mention .mention-head').length >= 4, null, { timeout: 15000 });
const allHeads = await page.$$eval('.mention .mention-head', (n) => n.map((x) => x.textContent));
if (process.env.SHOTS) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${process.env.SHOTS}/at-menu-light.png` });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${process.env.SHOTS}/at-menu-dark.png` });
  await page.emulateMedia({ colorScheme: 'light' });
}
await page.keyboard.type('ze');
await page.waitForFunction(() => [...document.querySelectorAll('.mention .mention-label')].some((n) => n.textContent === 'Zed Mwale'), null, { timeout: 15000 });
const menu = { allHeads, heads: await page.$$eval('.mention .mention-head', (n) => n.map((x) => x.textContent)), expanded: await page.getAttribute('#ask-input', 'aria-expanded') };
await page.keyboard.press('ArrowDown');
await page.keyboard.press('ArrowUp');
if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/at-menu-person.png` });
await page.keyboard.press('Enter');
await page.waitForSelector('#ask-tags .tag-chip');
menu.chip = await page.textContent('#ask-tags .tag-chip .tag-text');
menu.input = await page.inputValue('#ask-input');
menu.closed = await page.$eval('.mention', (n) => n.hidden);
await page.keyboard.type('what does he want?');
if (process.env.SHOTS) await page.locator('#chat').screenshot({ path: `${process.env.SHOTS}/at-chip.png` });
const asksBefore = provider === 'chrome' ? (await sw.evaluate(() => (self.__asks || []).length)) : (hits.asks || []).length;
await page.keyboard.press('Enter');
await page.waitForFunction(() => document.querySelectorAll('.turn .answer, .turn .chat-error').length >= 1 && !document.querySelector('.turn .thinking'), null, { timeout: 30000 });
const askTexts = provider === 'chrome' ? await sw.evaluate(() => self.__asks || []) : hits.asks || [];
menu.sent = askTexts.slice(asksBefore).join('\n');
menu.qChip = await page.textContent('.turn .q .tag-chip');
menu.chipsLeft = await page.$$eval('#ask-tags .tag-chip', (n) => n.length);
// Escape closes the menu without leaving the page.
await page.click('#ask-input');
await page.keyboard.type('@');
await page.waitForSelector('.mention:not([hidden])');
await page.keyboard.press('Escape');
menu.escClosed = await page.$eval('.mention', (n) => n.hidden);
await page.fill('#ask-input', '');

// In the draft editor: @ picks a Drive file as name and link, Suggest times adds the slots.
await page.click('#tab-all');
await page.click('#main [data-id="m1"]');
await page.waitForSelector('#draft-text:not([disabled])');
await page.fill('#draft-text', 'Here it is');
await page.focus('#draft-text');
await page.keyboard.press('End');
await page.keyboard.type(' @pla');
await page.waitForFunction(() => [...document.querySelectorAll('.mention .mention-label')].some((n) => n.textContent === 'Q4 plan'), null, { timeout: 15000 });
await page.keyboard.press('Enter');
const draftAt = await page.inputValue('#draft-text');
const senderPhoto = await page.$eval('#detail .detail-head .avatar img', (i) => i.src).catch(() => '');
await page.click('#suggest-times');
await page.waitForFunction((n) => document.querySelector('#draft-text').value.split('\n').filter((l) => l.startsWith('- ')).length >= n, 1, { timeout: 15000 });
const draftTimes = await page.inputValue('#draft-text');
await page.keyboard.press('Escape');

// An API switched off in Google Cloud: Settings says so in plain words, with the link.
gws.calendarOff = true;
await opts.reload();
await opts.waitForFunction(() => /Turn on the Google Calendar API/.test(document.querySelector('#app-state-calendar')?.textContent || ''), null, { timeout: 15000 });
const disabled = { text: await opts.textContent('#app-state-calendar'), link: await opts.getAttribute('#app-state-calendar a', 'href') };
if (process.env.SHOTS) await opts.locator('#apps').screenshot({ path: `${process.env.SHOTS}/apps-disabled.png` });
disabled.freeTimes = await send({ type: 'freeTimes' });
disabled.logged = await send({ type: 'logs' });
// Turning Calendar off just stops using it: no new sign-in.
const authBeforeOff = (await sw.evaluate(() => self.__auth)).length;
await opts.click('#app-calendar');
await opts.waitForFunction(() => !document.querySelector('#app-calendar').checked && !document.querySelector('#app-calendar').disabled);
await opts.waitForTimeout(300);
apps.off = { auth: (await sw.evaluate(() => self.__auth)).length - authBeforeOff, settings: await sw.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings)) };
await opts.close();
gws.calendarOff = false;

// Get a model: the Download button pulls through Ollama and then uses the new model.
let pullOk = provider !== 'ollama';
if (provider === 'ollama') {
  const opt = await ctx.newPage();
  await opt.goto(`chrome-extension://${new URL(sw.url()).host}/options.html?standalone=1`);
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


const nameOf = (id) => labels.find((l) => l.id === id)?.name;
const m1 = hits.modify.find((m) => m.id === 'm1');
const m2 = hits.modify.find((m) => m.id === 'm2');
const followUp = draftIn('t3')[0]?.raw || '';
const G = { gmail: 'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/userinfo.profile', cal: 'https://www.googleapis.com/auth/calendar.readonly', con: 'https://www.googleapis.com/auth/contacts.readonly', other: 'https://www.googleapis.com/auth/contacts.other.readonly', drive: 'https://www.googleapis.com/auth/drive.metadata.readonly' };
const interactive = apps.auth.filter((a) => a.interactive).map((a) => a.scope);
const checks = {
  'google apps: each toggle signs in with Gmail plus the scopes turned on so far': interactive.length === 3 && interactive[0] === `${G.gmail} ${G.cal}` && interactive[1] === `${G.gmail} ${G.cal} ${G.con} ${G.other}` && interactive[2] === `${G.gmail} ${G.cal} ${G.con} ${G.other} ${G.drive}`,
  'profile: name and photo fetched at sign-in and kept for the avatar': gws.userinfo > 0 && apps.settings.profile?.name === 'Alex Banda' && apps.settings.profile?.photo === 'https://lh3.googleusercontent.com/a/test=s96-c',
  'google apps: granted scopes saved, all three on': [...G.gmail.split(' '), G.cal, G.con, G.other, G.drive].every((x) => apps.settings.googleScopes.includes(x)) && apps.settings.googleApps.calendar && apps.settings.googleApps.contacts && apps.settings.googleApps.drive,
  'google apps: the quiet refresh asks for exactly the granted set': apps.quiet && !apps.quiet.interactive && apps.quiet.scope.split(' ').sort().join() === apps.settings.googleScopes.slice().sort().join(),
  'google apps: turning one off asks Google nothing and keeps the grant': apps.off.auth === 0 && apps.off.settings.googleApps.calendar === false && apps.off.settings.googleScopes.includes(G.cal),
  'free times: a meeting email gets a draft offering a slot from freeBusy': meeting.ok && meeting.times.length === 3 && meeting.draft === `Hi Lina, ${meeting.times[0]} works for me.` && meeting.freeBusy?.items?.[0]?.id === 'primary' && !!meeting.freeBusy.timeZone,
  'free times: no calendar writes, no Drive contents': gws.writes.length === 0,
  'clean up drafts: finding reads Gmail and deletes nothing': /^(Found|Nothing to clean up)/.test(clean.status) && clean.deleted === 0,
  'updates and the Chrome extension section are Windows-only': clean.winOnly === false,
  '@ menu in chat: Contacts person picked with the keyboard, shown as a chip': menu.allHeads.join() === 'People,Emails,Labels,Files,Times' && menu.heads.includes('People') && menu.expanded === 'true' && menu.chip === 'Zed Mwale' && menu.input === '' && menu.closed,
  '@ menu in chat: the ask carries the tagged person, the bubble shows it': /- Person: Zed Mwale <zed@contacts\.example>/.test(menu.sent) && /Calendar event: .*Team standup/.test(menu.sent) === false && menu.qChip.includes('Zed Mwale') && menu.chipsLeft === 0 && menu.escClosed,
  'photos: a sender in Google Contacts shows their own photo in the email view': /lh3\.googleusercontent\.com\/tomas-photo=s80-c$/.test(senderPhoto),
  '@ in the draft: a Drive file goes in as name and link; Suggest times adds the slots': draftAt === 'Here it is Q4 plan: https://docs.google.com/document/d/f1/edit ' && draftTimes.split('\n').filter((l) => l.startsWith('- ')).length === 3 && draftTimes.includes(meeting.times[0]),
  'SERVICE_DISABLED: plain words with the Google Cloud link, in Settings, the panel answer and the log': /Turn on the Google Calendar API in your Google Cloud project/.test(disabled.text) && disabled.link === 'https://console.cloud.google.com/apis/library/calendar-json.googleapis.com?project=morrow-517716' && disabled.freeTimes.ok === false && disabled.freeTimes.code === 'disabled' && /Google Calendar: Turn on the Google Calendar API/.test(disabled.logged.text),
  'Get a model downloads through Ollama and switches to it': pullOk,
  'first sort ok': res.ok && res.sorted === 2 && res.drafts === 3 && res.followUps === 1,
  'second sort finds nothing new': again.ok && again.sorted === 0 && again.drafts === 0 && callsAfterSecond === callsAfterFirst,
  [`three ${provider} calls on the first pass (1 sort, 1 hand-marked draft, 1 follow-up; the newsletter needs no AI)`]: callsAfterFirst === 3,
  'existing Needs Reply label reused by name': m1?.addLabelIds[0] === 'JNR' && !hits.created.some((n) => /needs reply/i.test(n)),
  'newsletter labeled without the AI, status and smart label in one modify': nameOf(m2?.addLabelIds[0]) === '📌 FYI' && nameOf(m2?.addLabelIds[1]) === '🔔 App Notifications',
  'new labels are top-level': hits.created.length > 0 && hits.created.every((n) => !n.includes('/')),
  'reply draft in its thread, to the sender (not Reply-To)': draftsBeforeRedo === 3 && /^To: Tomas <tomas@harbor.example>/.test(draftIn('t1')[0].raw),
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
  'panel: Save to Gmail updates that draft in place (PUT to its id), to the sender': draftsAfterSave === draftsBeforeSave && hits.updated.length === 1 && put?.id === draftBeforeSave && put.bodyId === draftBeforeSave && put.threadId === 't1' && /^To: Tomas <tomas@harbor.example>/.test(put.raw) && /In-Reply-To: <m1@x>/.test(put.raw),
  'panel: saved text kept as the user\'s version': savedItem.draftText === edited && savedItem.userEdited === true && savedItem.draftId === draftBeforeSave,
  'panel: Ask Morrow chip writes a new draft from the edited text': afterChip.drafts === draftsBeforeSave + 1 && afterChip.item.draftText === 'Short reply.' && hits.deleted.includes(draftBeforeSave),
  'panel: Summarize and Ask use their own modes': modes.includes('summarize') && modes.includes('ask'),
  'panel: setStatus moves Needs Reply to To Do': statusAfter === 'todo' && statusMove?.addLabelIds.includes(todoId()) && statusMove?.removeLabelIds.includes('JNR'),
  'panel: archive takes the conversation out of the inbox, Undo puts it back': archiveMove?.removeLabelIds.join() === 'INBOX' && archiveMove.addLabelIds.length === 0 && archivedItem.archived === true && undoMove?.addLabelIds.includes('INBOX') && m1Labels.includes('INBOX'),
  'review: the button counts what needs you and opens the pop-up at 1 of N': Number(rv.count) > 1 && new RegExp(`^1 of ${rv.count} · ${rv.count} left$`).test(rv.pos),
  'review: ? lists every key, V shows the email, J and K move': rv.help === 13 && rv.email && rv.second !== rv.first && rv.backOk,
  'review: D marks done in Gmail and moves on; Z puts it back': rv.done?.done === true && (rv.doneThread?.removeLabelIds || []).includes('INBOX') && rv.undone?.done === false && rv.undone?.archived === false,
  'review: S offers the snooze times, Esc steps back and leaves': rv.snoozeMenu >= 4 && rv.closed,
  'panel: a command in Ask waits for Confirm, runs, and undoes': cmd.title === 'Archive 1 email' && cmd.rows === 1 && cmd.result === 'Archived 1 email.' && cmd.archived && cmd.restored,
  'panel: Ask works in steps, searches Gmail and saves a draft without sending': /Searched your mail, wrote a draft/.test(chat.steps || '') && chat.draftCard === 'Draft saved in Gmail' && chat.draftsMade === 1 && hits.send === 0,
  'panel: inbox chat answers with tappable emails, made-up ids dropped': chat.text === 'Tomas is waiting on the final files.' && chat.refs.join() === 'm1' && chat.opened === 'Final files',
  'panel: HTML email shows in a sandbox with no scripts and no pictures until asked': htmlView.sandbox === 'allow-same-origin allow-popups allow-popups-to-escape-sandbox' && htmlView.heading === 'Your parcel is on its way' && htmlView.pixelsBefore === 0 && htmlView.pwned === 0 && htmlView.scripts === 0 && htmlView.links.join() === 'https://shop.example/track|_blank,|_blank' && htmlView.fits,
  'panel: pictures inside the email (cid) show at once; outside ones wait as blank stand-ins': htmlView.inline && htmlView.offStandIns === 'lazy,proto,track',
  'panel: scheme-less and lazy-loaded pictures load after Show images; Always for this sender is saved': htmlView.protoAndLazy && htmlView.trusted?.join() === 'shop@notice.example',
  'panel: Show images loads the pictures for that email, Plain text switches back': htmlView.pixelsAfter === 1 && !htmlView.cssLoaded && htmlView.plain === 'Your parcel is on its way',
  'rule for this sender: saved from the email view for the whole domain': people.saved?.some((r) => r.match === '@harbor.example' && r.status === 'todo' && r.urgent && r.noDraft),
  'people rule applies without the AI: urgent To Do, no draft': people.ok && people.m7?.status === 'todo' && people.m7.priority === 'urgent' && !people.m7.draftId && people.t7drafts === 0,
  // Two AI calls: Pat's email, and the parcel email added to the inbox earlier. Tomas's skips the AI.
  'people note reaches the AI for that sender only': people.m8?.summary === 'Noted.' && people.m6 === 'Summary.' && people.calls === 2 && people.m7?.summary !== 'Summary.',
  'snooze takes the conversation out of the inbox until a set time': snoozed.move?.removeLabelIds?.join() === 'INBOX' && snoozed.item?.snoozedUntil > Date.now() && !snoozed.inList && !snoozed.labels.includes('INBOX'),
  'wake puts it back in the inbox, unread, at the top': woke.res?.woke === 1 && woke.move?.addLabelIds?.join() === 'INBOX,UNREAD' && woke.state.items[0].id === 'm4' && !woke.state.items[0].snoozedUntil && woke.state.items[0].wokeAt > 0 && woke.labels.includes('INBOX') && woke.labels.includes('UNREAD'),
  'snooze wake alarm runs every 5 minutes': alarms.wake === 5,
  'newsletters: unsubscribe opens the sender page in a new tab': nl.names.includes('News') && nl.links.some((l) => l === 'https://x.example/unsub?u=1|_blank|noopener noreferrer'),
  'newsletters: Archive all archives, Undo puts it back': nl.archive?.removeLabelIds?.join() === 'INBOX' && nl.undo?.addLabelIds?.includes('INBOX'),
  'nothing sent': hits.send === 0,
  'badge counts the drafts': badge === '3',
  'panel shows the inbox overview': sections.includes('Needs reply') && sections.includes('Waiting'),
  // The 0.3 settings asked for every 2 hours; the migration moves them to the new default.
  'old schedule migrated: checks every 5 minutes (15 for Claude)': alarms.sort === (provider === 'claude' ? 15 : 5),
  'state saved': state.processed.length >= 5 && state.items.length >= 5 && !!state.waiting.t3,
  'no page errors': errors.length === 0,
};
// All mail: the newest inbox mail in time order, with mail Morrow hasn't sorted, which can be given a status.
store.push({ id: 'mz1', threadId: 'tz1', labelIds: ['INBOX', 'UNREAD'], internalDate: String(Date.now() + 60_000), snippet: 'Fresh off the press',
  payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: 'Rita <rita@friends.example>' }, { name: 'To', value: 'Me <me@example.com>' }, { name: 'Subject', value: 'Brand new and unsorted' }], body: { data: b64('Fresh off the press') } } });
const fullPage = await ctx.newPage();
await fullPage.setViewportSize({ width: 1280, height: 860 });
await fullPage.goto(`chrome-extension://${new URL(sw.url()).host}/panel.html?view=full`);
await fullPage.waitForSelector('#cat-everything');
await fullPage.click('#cat-everything');
await fullPage.waitForSelector('#main [data-id="mz1"]', { timeout: 10000 }).catch(() => {});
const allMail = await fullPage.evaluate(() => {
  const rows = [...document.querySelectorAll('#main .group li')];
  return { first: rows[0]?.querySelector('[data-id]')?.dataset.id, unsortedTag: rows[0]?.querySelector('.tag.unsorted')?.textContent || '', statusTags: document.querySelectorAll('#main .tag.st').length, title: document.querySelector('#main .group-name')?.textContent };
});
await fullPage.click('#main [data-id="mz1"]');
await fullPage.waitForSelector('#move-btn');
const unsortedReader = await fullPage.evaluate(() => ({ chip: document.querySelector('.detail-meta .chip-label')?.textContent || '', compose: !!document.querySelector('#compose') }));
await fullPage.click('#move-btn');
await fullPage.keyboard.press('2');
await fullPage.waitForFunction(() => document.querySelector('.detail-meta .chip-label')?.textContent === 'To do', null, { timeout: 10000 }).catch(() => {});
const adopted = { item: await sw.evaluate(() => chrome.storage.local.get('state').then((s) => s.state.items.find((i) => i.id === 'mz1'))), labels: [...store.find((m) => m.id === 'mz1').labelIds] };
await fullPage.keyboard.press('Escape');
await fullPage.keyboard.press('a');
const askOpen = await fullPage.evaluate(() => ({ shown: !document.querySelector('#ask-win').hidden, focus: document.activeElement?.id, inWin: !!document.querySelector('#ask-win #ask-form') }));
// With an email open and its reply window open too, the two never sit on top of each other.
await fullPage.click('#main [data-id="m4"]').catch(() => {});
await fullPage.waitForSelector('#compose', { timeout: 5000 }).catch(() => {});
await fullPage.evaluate(() => document.querySelector('#compose-toggle')?.click());
await fullPage.waitForTimeout(400);
const clash = await fullPage.evaluate(() => {
  const c = document.querySelector('#compose');
  const w = document.querySelector('#ask-win');
  if (!c || !c.offsetParent || w.hidden) return { ok: true, compose: !!c, askHidden: w.hidden };
  const a = c.getBoundingClientRect();
  const b = w.getBoundingClientRect();
  return { ok: a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, a: [a.left, a.right, a.top, a.bottom], b: [b.left, b.right, b.top, b.bottom] };
});
await fullPage.click('#ask-launch');
await fullPage.waitForTimeout(200);
const askAgain = await fullPage.evaluate(() => !document.querySelector('#ask-win').hidden);
await fullPage.keyboard.press('Escape');
const askClosed = await fullPage.evaluate(() => document.querySelector('#ask-win').hidden);
checks['full view: Ask Morrow opens in a floating window, keeps clear of the reply window, and Esc closes it'] = askOpen.shown && askOpen.focus === 'ask-input' && askOpen.inWin && clash.ok && askClosed;
if (!checks['full view: Ask Morrow opens in a floating window, keeps clear of the reply window, and Esc closes it']) console.log('ASKWIN', JSON.stringify({ askOpen, clash, askAgain, askClosed }));
await fullPage.close();
checks['all mail: newest first, unsorted mail shows and can be given a status'] = allMail.title === 'Newest' && allMail.first === 'mz1' && allMail.unsortedTag === 'Not sorted yet' && allMail.statusTags > 0
  && unsortedReader.chip === 'Not sorted yet' && !unsortedReader.compose && adopted.item?.status === 'todo' && adopted.labels.length > 2;
if (!checks['all mail: newest first, unsorted mail shows and can be given a status']) console.log('ALLMAIL', JSON.stringify({ allMail, unsortedReader, adopted }));

// Several accounts: adding a second keeps the first one's mail aside, and switching brings it back.
const itemsBefore = (await sw.evaluate(() => chrome.storage.local.get('state').then((s) => s.state?.items?.length || 0)));
profileEmail = 'work@example.com';
const added = await send({ type: 'connect', add: true });
const afterAdd = await sw.evaluate(() => chrome.storage.local.get(null).then((all) => ({ account: all.settings.account, list: all.settings.accounts.map((a) => a.email), items: all.state?.items?.length || 0, parked: all['state:me@example.com']?.items?.length || 0 })));
profileEmail = 'me@example.com';
const switched = await send({ type: 'useAccount', email: 'me@example.com' });
const afterSwitch = await sw.evaluate(() => chrome.storage.local.get(null).then((all) => ({ account: all.settings.account, items: all.state?.items?.length || 0, parked: all['state:work@example.com'] ? 1 : 0 })));
const accounts = { added, afterAdd, switched, afterSwitch, itemsBefore };

// Sign out: Settings' Sign Out gives up Google's access and forgets the inbox here, and Morrow
// doesn't quietly sign back in afterwards.
const revoked = [];
await ctx.route('https://oauth2.googleapis.com/**', (route) => { revoked.push(route.request().url()); return route.fulfill({ status: 200, body: '' }); });
const so = await ctx.newPage();
so.on('dialog', (d) => d.accept());
await so.goto(`chrome-extension://${new URL(sw.url()).host}/options.html?standalone=1#connect`);
await so.waitForSelector('#signOutBtn:not([hidden])');
await so.click('#signOutBtn');
// The first sign-out opens the other account; the second leaves Morrow signed out.
await so.waitForFunction(() => /work@example\.com/.test(document.querySelector('#accountSub')?.textContent || ''), null, { timeout: 10000 });
await so.waitForSelector('#signOutBtn:not([disabled])');
const afterFirstOut = await sw.evaluate(() => chrome.storage.local.get('settings').then((s) => ({ account: s.settings.account, list: s.settings.accounts.map((a) => a.email) })));
await so.click('#signOutBtn');
await so.waitForFunction(() => document.querySelector('#connectBtn')?.textContent === 'Connect Gmail', null, { timeout: 10000 });
const signedOut = {
  settings: await sw.evaluate(() => chrome.storage.local.get('settings').then((s) => s.settings)),
  state: await sw.evaluate(() => chrome.storage.local.get('state').then((s) => s.state || null)),
  auth: await sw.evaluate(() => chrome.storage.session.get('auth').then((s) => s.auth || null)),
  detect: await send({ type: 'detect' }),
  revoked: revoked.length,
};
await so.close();
checks['accounts: adding a second keeps the first one\'s mail aside, switching brings it back'] = accounts.itemsBefore > 0 && accounts.added.ok && accounts.added.added === true && accounts.afterAdd.account === 'work@example.com' && accounts.afterAdd.list.sort().join() === 'me@example.com,work@example.com' && accounts.afterAdd.items === 0 && accounts.afterAdd.parked === accounts.itemsBefore && accounts.switched.ok && accounts.afterSwitch.account === 'me@example.com' && accounts.afterSwitch.items === accounts.itemsBefore && accounts.afterSwitch.parked === 1;
checks['sign out: one account opens the other; the last leaves Morrow signed out'] = afterFirstOut.account === 'work@example.com' && afterFirstOut.list.join() === 'work@example.com' && signedOut.settings.account === '' && signedOut.settings.signedOut === true && !signedOut.state && !signedOut.auth && signedOut.detect.connected === false && signedOut.revoked <= 2 && signedOut.settings.voice.sample === '' && signedOut.settings.accounts.length === 0;

for (const [k, v] of Object.entries(checks)) console.log(v ? 'ok  ' : 'FAIL', k);
if (!checks['panel: HTML email shows in a sandbox with no scripts and no pictures until asked'] || !checks['panel: Show images loads the pictures for that email, Plain text switches back']) console.log(JSON.stringify(htmlView));
if (errors.length) console.log(errors.join('\n'));
if (!checks['SERVICE_DISABLED: plain words with the Google Cloud link, in Settings, the panel answer and the log']) console.log('DISABLED', JSON.stringify({ text: disabled.text, link: disabled.link, ft: disabled.freeTimes, log: (disabled.logged?.text || '').split('\n').filter((l) => /Calendar|Google/.test(l)).slice(-6) }));
if (!Object.values(checks).every(Boolean)) console.log(JSON.stringify({ apps: { auth: apps.auth, quiet: apps.quiet, off: apps.off?.auth, scopes: apps.settings?.googleScopes }, meeting, menu, draftAt, draftTimes, disabled: { ...disabled, logged: undefined }, gws: { writes: gws.writes, people: gws.people, files: gws.files } }, null, 1).slice(0, 4000));
if (!Object.values(checks).every(Boolean)) console.log(JSON.stringify({ people, snoozed, woke: { res: woke.res, move: woke.move, first: woke.state.items[0], labels: woke.labels }, nl }, null, 1).slice(0, 4000));
await ctx.close();
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
