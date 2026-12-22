// Ask in steps, in the real app: a question that needs several steps (search Gmail, read the
// email, write a draft) runs end to end against a stand-in for Gmail and for Ollama, and the
// panel shows each step and the saved draft. Nothing is sent.
// Run: cd desktop && node build.mjs --dev && xvfb-run -a node test/ask-smoke.mjs [screenshot dir]
import { _electron as electron } from '../../node_modules/playwright/index.mjs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = process.argv[2];
const home = mkdtempSync(path.join(tmpdir(), 'morrow-ask-'));
const errors = [];
const app = await electron.launch({
  executablePath: path.join(here, '..', 'node_modules', 'electron', 'dist', 'electron'),
  args: ['--no-sandbox', path.join(here, '..', 'build')],
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') },
});
app.on('window', (p) => p.on('pageerror', (e) => errors.push(`${p.url()}: ${e.message}`)));
const ok = (name, cond) => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) errors.push(name); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const findWin = async (part, tries = 40) => {
  for (let i = 0; i < tries; i++) { const w = app.windows().find((x) => x.url().includes(part)); if (w) return w; await wait(250); }
  return null;
};

// Stand-ins for Gmail and Ollama, in the app's main process where the worker runs.
await app.evaluate(() => {
  const b64 = (s) => Buffer.from(s).toString('base64url');
  const msg = (id, from, subject, body, date) => ({ id, threadId: `t-${id}`, labelIds: ['INBOX'], internalDate: String(date), snippet: body.slice(0, 80),
    payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: from }, { name: 'To', value: 'you@example.com' }, { name: 'Subject', value: subject }, { name: 'Message-ID', value: `<${id}@x>` }, { name: 'Date', value: new Date(date).toUTCString() }], body: { data: b64(body) } } });
  const store = [
    msg('s1', 'Kayjo Accounts <accounts@kayjo.example>', 'Invoice 42 for November', 'Hi, please pay invoice 42 (K 4,500) by Friday. Thanks, Kayjo', Date.now() - 20 * 864e5),
    msg('a', 'Mwila Banda <mwila@example.com>', 'Final logo files', 'Can you send the final files?', Date.now() - 3600e3),
  ];
  const seen = { gmail: [], ai: [], drafts: [], sent: 0 };
  globalThis.__ask = seen;
  const real = globalThis.fetch;
  const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const step = (o) => JSON.stringify({ thought: '', tool: 'answer', query: '', id: '', from_day: 0, days: 1, minutes: 30, instruction: '', answer: '', item_ids: [], action: 'none', action_status: '', action_ids: [], ...o });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input?.url || input);
    if (url.startsWith('http://127.0.0.1:11999/')) {
      if (url.endsWith('/api/tags')) return json({ models: [{ name: 'qwen2.5:3b', details: { parameter_size: '3B' } }, { name: 'qwen3:4b', details: { parameter_size: '4B' } }] });
      // A little thinking time, so the panel's progress line can be seen.
      await new Promise((r) => setTimeout(r, 400));
      const body = JSON.parse(init.body);
      const system = body.messages[0].content;
      const text = body.messages[1].content;
      seen.ai.push({ model: body.model, think: body.think, system: system.slice(0, 80), steps: (text.match(/^Step \d+:/gm) || []).length });
      let out;
      if (/one step at a time/.test(system)) {
        if (!/^Step 1:/m.test(text)) out = step({ tool: 'search_mail', query: 'from:kayjo invoice' });
        else if (!/^Step 2:/m.test(text)) out = step({ tool: 'read_email', id: (text.match(/"id":"(s\d)"/) || [])[1] || '' });
        else if (!/^Step 3:/m.test(text)) out = step({ tool: 'draft_reply', id: 's1', instruction: 'say I will pay invoice 42 on Friday' });
        else out = step({ answer: 'Kayjo wants invoice 42 (K 4,500) paid by Friday. I saved a draft reply saying you will pay on Friday.', item_ids: ['s1'] });
      } else {
        out = JSON.stringify({ status: 'needs_reply', from_person: true, smart_label: 'none', priority: 'normal', summary: 'Kayjo wants invoice 42 paid.', draft: 'Hi Kayjo,\n\nThanks. I will pay invoice 42 on Friday.\n\nJoshua' });
      }
      return new Response(`${JSON.stringify({ message: { content: out }, done: true })}\n`);
    }
    if (url.startsWith('https://gmail.googleapis.com/')) {
      const u = new URL(url);
      const p = u.pathname.replace('/gmail/v1/users/me', '');
      const method = init.method || 'GET';
      seen.gmail.push(`${method} ${p}${u.search}`);
      if (/send/.test(p)) { seen.sent += 1; return json({}); }
      if (p === '/messages') return json({ messages: store.map((m) => ({ id: m.id, threadId: m.threadId })), resultSizeEstimate: store.length });
      const m = p.match(/^\/messages\/([^/]+)$/);
      if (m) { const x = store.find((s) => s.id === m[1]); return x ? json(x) : json({ error: { message: 'Not Found' } }, 404); }
      const t = p.match(/^\/threads\/([^/]+)$/);
      if (t) return json({ id: t[1], messages: store.filter((s) => s.threadId === t[1]) });
      if (p === '/drafts' && method === 'POST') {
        const b = JSON.parse(init.body);
        const id = `d${seen.drafts.length + 1}`;
        seen.drafts.push({ id, threadId: b.message.threadId, raw: Buffer.from(b.message.raw, 'base64url').toString() });
        return json({ id });
      }
      if (p === '/drafts') return json({ drafts: [] });
      if (p === '/labels') return json({ labels: [] });
      return json({});
    }
    return real(input, init);
  };
});

const main = await findWin('panel.html');
await main.waitForLoadState('domcontentloaded');
await main.evaluate(() => Promise.all([
  chrome.storage.local.set({
    settings: { account: 'you@example.com', onboarded: true, provider: 'ollama', ollamaUrl: 'http://127.0.0.1:11999', ollamaModel: 'qwen2.5:3b', voice: { name: 'Joshua' } },
    state: { lastRun: Date.now(), items: [{ id: 'a', threadId: 't-a', from: 'Mwila Banda', fromEmail: 'mwila@example.com', subject: 'Final logo files', summary: 'Mwila wants the final files.', status: 'needs_reply', date: Date.now() - 3600e3 }] },
  }),
  chrome.storage.session.set({ auth: { token: 'tok', expiresAt: Date.now() + 3600e3 } }),
]));
await main.goto(main.url().split('#')[0]);
await main.waitForSelector('#overview #ask-input', { state: 'visible', timeout: 15000 });
await wait(800);
await main.click('#ask-input');
await main.fill('#ask-input', 'Find the Kayjo invoice and draft a reply saying I will pay on Friday');
await main.press('#ask-input', 'Enter');
const progress = [];
for (let i = 0; i < 240 && !(await main.$('.ask-drafts, .turn .chat-error')); i++) {
  const t = await main.$eval('.turn .thinking', (n) => n.textContent).catch(() => '');
  if (t && progress[progress.length - 1] !== t) progress.push(t);
  await wait(25);
}
if (await main.$('.turn .chat-error')) errors.push(`Ask failed: ${await main.textContent('.turn .chat-error')}`);
await main.waitForSelector('.ask-drafts', { timeout: 5000 });
if (shots) await main.screenshot({ path: `${shots}/ask-steps.png` });

const seen = await app.evaluate(() => globalThis.__ask);
const ui = {
  answer: await main.textContent('div.turn:last-of-type .answer-text'),
  ref: await main.textContent('div.turn:last-of-type .answer .ref-subject').catch(() => ''),
  steps: await main.textContent('div.turn:last-of-type .ask-steps'),
  card: await main.textContent('.ask-drafts .act-title'),
  peek: await main.textContent('.ask-drafts .draft-peek'),
};
ok('the panel said what Ask was doing as it went', progress.some((t) => /Searching your mail/.test(t)));
ok('Ask took four AI calls: search, read, draft, answer', seen.ai.filter((x) => /Morrow/.test(x.system)).length === 4);
ok('Ask used qwen3:4b with thinking off, sorting stayed on qwen2.5:3b', seen.ai.filter((x) => /Morrow/.test(x.system)).every((x) => x.model === 'qwen3:4b' && x.think === false) && seen.ai.some((x) => x.model === 'qwen2.5:3b'));
ok('it searched Gmail with the AI’s words', seen.gmail.some((g) => g.startsWith('GET /messages?') && g.includes('kayjo')));
ok('one draft was saved in the right conversation', seen.drafts.length === 1 && seen.drafts[0].threadId === 't-s1' && /pay invoice 42 on Friday/.test(Buffer.from(seen.drafts[0].raw.split('\r\n\r\n').slice(1).join(''), 'base64').toString()));
ok('nothing was sent', seen.sent === 0 && !seen.gmail.some((g) => /send/.test(g)));
ok('the answer shows, with the email it found', /invoice 42/.test(ui.answer) && /Invoice 42/.test(ui.ref));
ok('the steps show under the answer', ui.steps === 'Searched your mail, read an email, wrote a draft');
ok('the draft card says it was saved, with its text', ui.card === 'Draft saved in Gmail' && /pay invoice 42 on Friday/.test(ui.peek));
// The email Ask found opens like any other, though it isn't in Morrow's list.
await main.click('div.turn:last-of-type .answer .ref');
await main.waitForSelector('#detail .detail-subject', { timeout: 10000 });
ok('the found email opens', /Invoice 42/.test(await main.textContent('.detail-subject')));
if (shots) await main.screenshot({ path: `${shots}/ask-opened.png` });

await app.close();
if (errors.length) { console.log(errors.join('\n')); process.exit(1); }
console.log('no errors');
