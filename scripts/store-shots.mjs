// Renders Chrome Web Store screenshots (1280x800) from the real extension pages.
// Usage: CHROME=/path/to/chrome node scripts/store-shots.mjs
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Let Playwright see the service worker's Gmail and Claude calls, which are faked below.
process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';

const ext = resolve('dist');
writeFileSync('dist/store-frame.html', `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="morrow.css">
<style>
body{margin:0;width:1280px;height:800px;display:grid;grid-template-columns:1fr 420px;align-items:center;gap:72px;padding:0 96px;box-sizing:border-box;overflow:hidden}
h1{font-size:56px;line-height:1.04;font-weight:700;letter-spacing:-.04em;max-width:12ch}
p{font-size:20px;color:var(--muted);max-width:32ch;margin-top:18px;line-height:1.45}
.frame{height:720px;border-radius:22px;overflow:hidden;background:var(--paper);box-shadow:var(--shadow)}
iframe{border:0;width:100%;height:100%}
.app-mark{width:72px;height:72px;border-radius:16px;margin-bottom:30px}
</style>
<div><img class="app-mark" src="icons/icon128.png" alt="">
<h1 id="h"></h1><p id="p"></p></div><div class="frame"><iframe src="panel.html"></iframe></div>
<script src="store-frame.js"></script>`);
writeFileSync('dist/store-frame.js', `const q=new URLSearchParams(location.search);document.getElementById('h').textContent=q.get('h');document.getElementById('p').textContent=q.get('p');`);

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'morrow-')), {
  executablePath: process.env.CHROME, headless: true,
  args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-sandbox'],
  viewport: { width: 1280, height: 800 },
});
// The emails the panel opens, fresh "from Gmail". Only what the screenshots need.
const b64 = (x) => Buffer.from(x).toString('base64url');
const sends = [];
const mails = {
  4: { from: 'Hosting <billing@example.com>', subject: 'Renewal invoice due Friday', body: 'Your yearly renewal is due on Friday.' },
  2: { from: 'Thandiwe Banda <thandiwe@example.com>', subject: 'Gallery walk-through on Thursday?', body: 'Could you come by the gallery on Thursday at 10 for a quick walk-through? I\'d love your eye on the lighting in the back room. Friday morning works too.\n\nThanks,\nThandiwe\n\nOn Mon, Dec 7, 2026 you wrote:\n> Happy to help with the layout.' },
};
await ctx.route('https://gmail.googleapis.com/**', (route) => {
  const path = new URL(route.request().url()).pathname;
  if (route.request().method() === 'POST' && path.endsWith('/drafts/send')) {
    sends.push(JSON.parse(route.request().postData()).id);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'sent1', threadId: 'd' }) });
  }
  if (route.request().method() === 'POST' && path.endsWith('/drafts')) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'own', message: { id: 'own-m', threadId: 'd' } }) });
  const id = new URL(route.request().url()).pathname.split('/').pop();
  const m = mails[id];
  if (!m) return route.fulfill({ status: 404, body: 'nope' });
  return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id, threadId: `t${id}`, labelIds: ['INBOX'], internalDate: String(Date.now() - 2 * 3600e3), snippet: '',
    payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: m.from }, { name: 'To', value: 'You <you@example.com>' }, { name: 'Subject', value: m.subject }, { name: 'Date', value: new Date().toUTCString() }], body: { data: b64(m.body) } } }) });
});
await ctx.route('https://api.anthropic.com/**', (route) => {
  const body = JSON.parse(route.request().postData());
  const out = /question about their inbox|one step at a time/.test(body.system[0].text)
    ? { tool: 'answer', thought: '', action: 'none', answer: 'Three people are waiting on you. Studio Nyika needs the logo files before Wednesday noon, Thandiwe wants to confirm Thursday\'s walk-through, and Copperline asked which start date suits you. The hosting renewal is due Friday.', item_ids: ['1', '2', '3', '4'] }
    : { summary: 'Thandiwe asks you to a one-hour walk-through on Thursday at 10. Friday morning works too.' };
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'msg', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(out) }], usage: { input_tokens: 1, output_tokens: 1 } }) });
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const id = new URL(sw.url()).host;
const now = Date.now();
await sw.evaluate(({ now }) => {
  const h = (x) => new Date().setHours(x, 0, 0, 0);
  return Promise.all([chrome.storage.session.set({ auth: { token: 'shot', expiresAt: Date.now() + 3600e3 } }), chrome.storage.local.set({
    settings: { version: 4, onboarded: true, account: 'you@example.com', provider: 'claude', anthropicKey: 'shot', model: 'claude-haiku-5-5', ollamaModel: 'qwen3:4b', setupHidden: true, tourDone: true },
    state: {
      opened: ['3', '4', '6'],
      lastRun: h(11), runs: [{ at: h(7), sorted: 9, drafts: 2 }, { at: h(9), sorted: 4, drafts: 1 }, { at: h(11), sorted: 5, drafts: 1 }],
      waiting: {
        w1: { threadId: 'w1', to: 'Mwila Phiri <mwila@example.com>', subject: 'Signed contract for the pilot', since: now - 4 * 864e5, followUpDraftId: 'f1' },
        w2: { threadId: 'w2', to: 'Print House <hello@example.com>', subject: 'Poster proofs', since: now - 864e5, followUpDraftId: '' },
      },
      items: [
        { id: '1', threadId: 'a', from: 'Studio Nyika', subject: 'Final logo files before Wednesday', status: 'needs_reply', priority: 'urgent', summary: 'Wants the final logo files before Wednesday at noon.', draftId: 'd', draftText: 'Hi, the final files will be with you by Tuesday evening.', at: now, date: now - 40 * 60000 },
        { id: '2', threadId: 'b', from: 'Thandiwe Banda', subject: 'Gallery walk-through on Thursday?', status: 'needs_reply', smartLabel: '📅 Calendar', priority: 'normal', summary: 'Asks if Thursday at 10 works for the venue visit.', draftId: 'd2', draftText: 'Hi Thandiwe,\n\nThursday at 10 works for me. I\'ll bring the lighting notes so we can look at the back room together.\n\nSee you then,\nAlex', at: now, date: now - 2 * 3600000 },
        { id: '3', threadId: 'c', from: 'Copperline Logistics', subject: 'Quote for the January routes', status: 'needs_reply', smartLabel: '💰 Finance & Invoices', priority: 'normal', summary: 'Sent a quote and asks which start date suits you.', draftId: 'd', draftText: 'Thanks for the quote.', at: now, date: now - 3 * 3600000 },
        { id: '4', threadId: 'd', from: 'Hosting', subject: 'Renewal invoice due Friday', status: 'todo', smartLabel: '💰 Finance & Invoices', priority: 'normal', summary: 'Pay the yearly renewal by Friday.', draftId: '', at: now, date: now - 4 * 3600000 },
        { id: '5', threadId: 'e', from: 'Design Weekly', subject: 'Issue 318', status: 'promotion', priority: 'low', summary: '', draftId: '', at: now, date: now - 5 * 3600000 },
        { id: '6', threadId: 'f', from: 'Calendar', subject: 'Reminder', status: 'fyi', smartLabel: '📅 Calendar', priority: 'low', summary: '', draftId: '', at: now, date: now - 6 * 3600000 },
      ],
    },
  })]);
}, { now });

const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('page error:', e.message));
// The screenshots show the sorted list, so the morning brief counts as already seen today.
await ctx.addInitScript(() => { const d = new Date(); localStorage.setItem('morrow.briefDay', `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`); });
const frameAt = async (h, p) => {
  await page.goto(`chrome-extension://${id}/store-frame.html?h=${encodeURIComponent(h)}&p=${encodeURIComponent(p)}`);
  await page.waitForTimeout(900);
  return page.frameLocator('iframe');
};

await frameAt('Your inbox, sorted as it arrives.', 'Every email gets one status: Needs Reply, To Do, FYI or Promotion. Smart labels you describe in plain English do the rest.');
await page.screenshot({ path: 'store/screenshot-1-morning.png' });

// The email view: the text, a summary, the draft to edit, and Ask Morrow to rewrite it.
let f = await frameAt('Read, edit and redo replies without leaving the panel.', 'Drafts are written in your voice and saved in the thread. Tap Shorter or Warmer, or just say what to change. Nothing goes out until you press Send.');
await f.locator('#main [data-id="2"]').click();
await f.locator('.email-body').waitFor();
await f.locator('.ask-morrow .chip').first().waitFor();
// Scroll to the end of the draft card, so the editor and Ask Morrow's chips are in view.
await f.locator('.draft').evaluate((n) => scrollTo(0, n.getBoundingClientRect().bottom + scrollY - innerHeight + 18));
await page.waitForTimeout(300);
await page.screenshot({ path: 'store/screenshot-2-email.png' });

// Ask about the inbox.
f = await frameAt('Ask your inbox anything.', '“What needs me today?” Morrow answers from what it has already sorted, with the emails one tap away.');
await f.locator('#ask-input').fill('What needs me today?');
await f.locator('#ask-input').press('Enter');
await f.locator('.answer .ref').first().waitFor();
await page.waitForTimeout(300);
await page.screenshot({ path: 'store/screenshot-3-ask.png' });

// The settings shots show the free, local AI.
await sw.evaluate(() => chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, provider: 'ollama', anthropicKey: '' } })));
await page.goto(`chrome-extension://${id}/options.html?standalone=1#ai`);
await page.waitForTimeout(900);
await page.evaluate(() => {
  const box = document.querySelector('#ollamaCheck');
  box.innerHTML = '<p class="ok">Ollama is running. Morrow uses qwen3:4b.</p>';
  const sel = document.querySelector('#ollamaModel');
  sel.innerHTML = '<option>qwen3:4b (4B)</option>';
  scrollTo(0, document.querySelector('#ai').getBoundingClientRect().top + scrollY - 40);
});
await page.screenshot({ path: 'store/screenshot-4-free-ai.png' });
await page.goto(`chrome-extension://${id}/options.html?standalone=1#labels`);
await page.waitForTimeout(600);
await page.evaluate(() => scrollTo(0, document.querySelector('#labels').getBoundingClientRect().top + scrollY - 40));
await page.screenshot({ path: 'store/screenshot-5-labels.png' });
// README pictures, in docs/: the full view with an email open (light and dark) and the side panel.
mkdirSync('docs', { recursive: true });
await sw.evaluate(() => chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, provider: 'claude', anthropicKey: 'shot', voice: { ...(settings.voice || {}), name: 'Alex Banda' } } })));
await page.setViewportSize({ width: 1440, height: 900 });
for (const scheme of ['light', 'dark']) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(`chrome-extension://${id}/panel.html?view=full`);
  await page.waitForTimeout(900);
  await page.locator('#main [data-id="2"]').click();
  await page.locator('.email-body').waitFor();
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important}' });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `/tmp/full-short-${scheme}.png` });
  // Open the reply window, so the pictures show the draft too.
  await page.click('#reply-btn');
  await page.locator('#compose:not(.min) #draft-text').waitFor();
  await page.waitForTimeout(700);
  const wide = await page.evaluate(() => Math.round(document.querySelector('#compose').getBoundingClientRect().width));
  if (wide < 500) throw new Error(`The open reply window is only ${wide}px wide`);
  // Let any fade that a late re-render restarted finish, so nothing is caught half drawn.
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important}' });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `docs/full-view-${scheme}.png` });
}
// The morning brief, as the pop-up that greets you once a day.
await page.emulateMedia({ colorScheme: 'light' });
await page.evaluate(() => localStorage.removeItem('morrow.briefDay'));
await page.goto(`chrome-extension://${id}/panel.html?view=full`);
await page.evaluate(() => localStorage.removeItem('morrow.briefDay'));
await page.reload();
await page.locator('.brief-pop').waitFor({ timeout: 8000 }).catch(() => {});
await page.waitForTimeout(700);
await page.screenshot({ path: '/tmp/brief-pop.png' });
await page.keyboard.press('Escape');
await page.click('#cat-updates').catch(() => {});
await page.waitForTimeout(500);
await page.screenshot({ path: '/tmp/cats-updates.png' });
await page.click('#cat-primary').catch(() => {});
// Review: the pop-up that goes through what needs you one email at a time.
for (const scheme of ['light', 'dark']) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(`chrome-extension://${id}/panel.html?view=full#review`);
  await page.locator('#review .rv-card').waitFor();
  // The second email has its text here, so the picture shows the email beside its draft.
  await page.keyboard.press('j');
  await page.locator('.rv-email .email-body').waitFor();
  await page.waitForTimeout(700);
  await page.addStyleTag({ content: '*,*::before,*::after{animation:none!important}' });
  await page.waitForTimeout(200);
  await page.screenshot({ path: `docs/review-${scheme}.png` });
  if (process.env.PROBE) console.log('PROBE', JSON.stringify(await page.evaluate(() => ['.rv-main', '.rv-email', '.rv-email-box', '.rv-email .email', '.rv-summary'].map((q) => { const n = document.querySelector(q); const r = n?.getBoundingClientRect(); return [q, r && Math.round(r.left), r && Math.round(r.width), n && getComputedStyle(n).padding]; }))));
  if (scheme === 'light') await page.keyboard.press('Escape');
}
await page.keyboard.press('?');
await page.waitForTimeout(300);
await page.screenshot({ path: '/tmp/review-help.png' });
await page.emulateMedia({ colorScheme: 'light' });
await page.setViewportSize({ width: 400, height: 820 });
await page.goto(`chrome-extension://${id}/panel.html`);
await page.waitForTimeout(900);
await page.screenshot({ path: 'docs/side-panel.png' });
await page.click('#review-btn');
await page.locator('#review .rv-card').waitFor();
await page.waitForTimeout(700);
await page.screenshot({ path: 'docs/review-panel.png' });
await page.keyboard.press('s');
await page.waitForTimeout(300);
await page.screenshot({ path: '/tmp/review-panel-snooze.png' });
await page.keyboard.press('Escape');
await page.keyboard.press('Escape');
await page.locator('#main [data-id="3"]').hover();
await page.waitForTimeout(300);
await page.screenshot({ path: '/tmp/side-hover.png' });
await page.mouse.wheel(0, 420);
await page.waitForTimeout(600);
await page.screenshot({ path: '/tmp/side-scrolled.png' });
await page.locator('#main [data-id="2"]').click();
await page.locator('.email-body').waitFor();
await page.waitForTimeout(600);
await page.screenshot({ path: 'docs/side-panel-email.png' });
await page.emulateMedia({ colorScheme: 'dark' });
await page.waitForTimeout(300);
await page.screenshot({ path: '/tmp/side-email-dark.png' });
await page.emulateMedia({ colorScheme: 'light' });
await page.goto(`chrome-extension://${id}/panel.html`);
await page.waitForTimeout(900);
await page.locator('#ask-input').fill('What needs me today?');
await page.locator('#ask-input').press('Enter');
await page.locator('.answer .ref').first().waitFor();
await page.waitForTimeout(400);
await page.screenshot({ path: 'docs/ask.png' });
await page.setViewportSize({ width: 1440, height: 900 });
await page.goto(`chrome-extension://${id}/panel.html?view=full#settings/connect`);
await page.waitForSelector('.set-account');
await page.waitForTimeout(1200);
await page.screenshot({ path: 'docs/settings.png' });
await page.setViewportSize({ width: 400, height: 820 });
await page.goto(`chrome-extension://${id}/panel.html`);
await page.waitForTimeout(900);
await page.click('#settings');
await page.frameLocator('#settings-frame').locator('.home-row').first().waitFor();
await page.waitForTimeout(500);
await page.screenshot({ path: 'docs/settings-panel.png' });

writeFileSync('dist/store-tile.html', `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="morrow.css">
<style>body{margin:0;width:440px;height:280px;display:grid;place-items:center;overflow:hidden}
div{display:flex;align-items:center;gap:16px;font:700 42px/1 var(--display);letter-spacing:-.035em}
img{width:64px;height:64px;border-radius:14px}
p{position:absolute;bottom:44px;width:100%;text-align:center;color:var(--muted);font-size:16px}</style>
<div><img src="icons/icon128.png" alt="">Morrow</div><p>Your inbox, sorted by morning.</p>`);
await page.setViewportSize({ width: 440, height: 280 });
await page.goto(`chrome-extension://${id}/store-tile.html`);
await page.waitForTimeout(400);
await page.screenshot({ path: 'store/promo-small-440x280.png' });
// Not pictures but checks: an email with no draft has a Reply button and a box to write in, Undo
// stops a send, Send sends once, and so does a new email. Nothing goes out any other way.
for (const [w, h, view] of [[1440, 900, '?view=full'], [400, 820, '']]) {
  const reset = await sw.evaluate(() => chrome.storage.local.get('state'));
  const before = sends.length;
  // Undo is 10 seconds unless Settings says otherwise.
  const undo = view ? 10 : 5;
  if (!view) await sw.evaluate(() => chrome.storage.local.get('settings').then(({ settings }) => chrome.storage.local.set({ settings: { ...settings, undoSeconds: 5 } })));
  await page.setViewportSize({ width: w, height: h });
  await page.goto(`chrome-extension://${id}/panel.html${view}`);
  await page.waitForTimeout(900);
  await page.locator('#main [data-id="4"]').click();
  await page.click('#reply-btn');
  await page.waitForFunction(() => document.activeElement?.id === 'draft-text', null, { timeout: 8000 });
  await page.locator('#draft-text').fill('Thanks, I will pay it today.');
  await page.click('#send-draft');
  await page.click('.toast-undo');
  await page.waitForFunction(() => { const t = document.querySelector('#draft-text'); return t && !t.disabled && t.value === 'Thanks, I will pay it today.'; }, null, { timeout: 15000 });
  await page.waitForTimeout(undo * 1000 + 1000);
  if (sends.length !== before) throw new Error('Undo did not stop the send');
  const pressed = Date.now();
  await page.click('#send-draft');
  await page.waitForFunction(() => /^Sent to/.test(document.querySelector('#toast')?.textContent || ''), null, { timeout: 20000 });
  if (sends.length !== before + 1) throw new Error(`Send sent ${sends.length - before} times`);
  const took = (Date.now() - pressed) / 1000;
  if (took < undo - 0.2 || took > undo + 4) throw new Error(`Undo lasted ${took}s, not ${undo}s`);
  if (await page.inputValue('#draft-text')) throw new Error('The sent reply is still in the box');
  if (!view) await page.click('.detail-nav .back');
  await page.click('#new-email');
  await page.locator('#nm-to').fill('not an address');
  await page.locator('#nm-text').fill('Hello there');
  await page.click('#nm-send');
  if (!/not an email address/.test(await page.textContent('#nm-error'))) throw new Error('A bad address was not caught');
  await page.locator('#nm-to').fill('Ada <ada@example.com>');
  await page.waitForTimeout(400);
  if (view) await page.screenshot({ path: 'docs/new-email.png' });
  await page.click('#nm-send');
  await page.waitForFunction(() => document.querySelector('#toast')?.textContent === 'Sent', null, { timeout: 20000 });
  if (sends.length !== before + 2) throw new Error('The new email was not sent once');
  await page.waitForTimeout(500);
  await sw.evaluate((s) => chrome.storage.local.set(s), reset);
}
await ctx.close();
console.log('Saved store screenshots');
