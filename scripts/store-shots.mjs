// Renders Chrome Web Store screenshots (1280x800) from the real extension pages.
// Usage: CHROME=/path/to/chrome node scripts/store-shots.mjs
import { chromium } from 'playwright';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ext = resolve('dist');
writeFileSync('dist/store-frame.html', `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="morrow.css">
<style>
body{margin:0;width:1280px;height:800px;display:grid;grid-template-columns:1fr 420px;align-items:center;gap:72px;padding:0 96px;box-sizing:border-box;overflow:hidden}
h1{font-size:54px;line-height:1.05;font-weight:500;letter-spacing:-.03em;max-width:12ch}
p{font-size:19px;color:var(--muted);max-width:34ch;margin-top:20px;line-height:1.5}
.frame{height:720px;border:1px solid var(--line);border-radius:14px;overflow:hidden;background:var(--paper);box-shadow:0 30px 60px -30px rgba(24,33,28,.35)}
iframe{border:0;width:100%;height:100%}
.mark{width:44px;height:44px;fill:none;stroke:var(--accent);stroke-width:1.8;stroke-linecap:round;margin-bottom:28px}
</style>
<div><svg class="mark" viewBox="0 0 24 24"><path d="M6.75 14.6a5.25 5.25 0 0 1 10.5 0"/><path d="M3 17.75h18"/></svg>
<h1 id="h"></h1><p id="p"></p></div><div class="frame"><iframe src="panel.html"></iframe></div>
<script src="store-frame.js"></script>`);
writeFileSync('dist/store-frame.js', `const q=new URLSearchParams(location.search);document.getElementById('h').textContent=q.get('h');document.getElementById('p').textContent=q.get('p');`);

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'morrow-')), {
  executablePath: process.env.CHROME, headless: true,
  args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--no-sandbox'],
  viewport: { width: 1280, height: 800 },
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker');
const id = new URL(sw.url()).host;
const now = Date.now();
await sw.evaluate(({ now }) => {
  const h = (x) => new Date().setHours(x, 0, 0, 0);
  return chrome.storage.local.set({
    settings: { version: 4, onboarded: true, account: 'you@example.com', ollamaModel: 'qwen3:4b' },
    state: {
      lastRun: h(11), runs: [{ at: h(7), sorted: 9, drafts: 2 }, { at: h(9), sorted: 4, drafts: 1 }, { at: h(11), sorted: 5, drafts: 1 }],
      waiting: {
        w1: { threadId: 'w1', to: 'Mwila Phiri <mwila@example.com>', subject: 'Signed contract for the pilot', since: now - 4 * 864e5, followUpDraftId: 'f1' },
        w2: { threadId: 'w2', to: 'Print House <hello@example.com>', subject: 'Poster proofs', since: now - 864e5, followUpDraftId: '' },
      },
      items: [
        { id: '1', threadId: 'a', from: 'Studio Nyika', subject: 'Final logo files before Wednesday', status: 'needs_reply', priority: 'urgent', summary: 'Wants the final logo files before Wednesday at noon.', draftId: 'd', at: now, date: now - 40 * 60000 },
        { id: '2', threadId: 'b', from: 'Thandiwe Banda', subject: 'Gallery walk-through on Thursday?', status: 'needs_reply', smartLabel: '📅 Calendar', priority: 'normal', summary: 'Asks if Thursday at 10 works for the venue visit.', draftId: 'd', at: now, date: now - 2 * 3600000 },
        { id: '3', threadId: 'c', from: 'Copperline Logistics', subject: 'Quote for the January routes', status: 'needs_reply', smartLabel: '💰 Finance & Invoices', priority: 'normal', summary: 'Sent a quote and asks which start date suits you.', draftId: 'd', at: now, date: now - 3 * 3600000 },
        { id: '4', threadId: 'd', from: 'Hosting', subject: 'Renewal invoice due Friday', status: 'todo', smartLabel: '💰 Finance & Invoices', priority: 'normal', summary: 'Pay the yearly renewal by Friday.', draftId: '', at: now, date: now - 4 * 3600000 },
        { id: '5', threadId: 'e', from: 'Design Weekly', subject: 'Issue 318', status: 'promotion', priority: 'low', summary: '', draftId: '', at: now, date: now - 5 * 3600000 },
        { id: '6', threadId: 'f', from: 'Calendar', subject: 'Reminder', status: 'fyi', smartLabel: '📅 Calendar', priority: 'low', summary: '', draftId: '', at: now, date: now - 6 * 3600000 },
      ],
    },
  });
}, { now });

const page = await ctx.newPage();
const shots = [
  ['1-morning', 'Your inbox, sorted as it arrives.', 'Every email gets one status: Needs Reply, To Do, FYI or Promotion. Smart labels you describe in plain English do the rest.'],
  ['2-drafts', 'Replies and follow-ups, drafted in your voice.', 'Drafts wait in the thread for you to check. Morrow follows up when nobody answers. It never sends anything.'],
];
for (const [name, h, p] of shots) {
  await page.goto(`chrome-extension://${id}/store-frame.html?h=${encodeURIComponent(h)}&p=${encodeURIComponent(p)}`);
  await page.waitForTimeout(900);
  await page.screenshot({ path: `store/screenshot-${name}.png` });
}
await page.goto(`chrome-extension://${id}/options.html#ai`);
await page.waitForTimeout(900);
await page.evaluate(() => {
  const box = document.querySelector('#ollamaCheck');
  box.innerHTML = '<p class="ok">Ollama is running. Morrow uses qwen3:4b.</p>';
  const sel = document.querySelector('#ollamaModel');
  sel.innerHTML = '<option>qwen3:4b (4B)</option>';
  scrollTo(0, document.querySelector('#ai').getBoundingClientRect().top + scrollY - 40);
});
await page.screenshot({ path: 'store/screenshot-3-free-ai.png' });
await page.goto(`chrome-extension://${id}/options.html#labels`);
await page.waitForTimeout(600);
await page.evaluate(() => scrollTo(0, document.querySelector('#labels').getBoundingClientRect().top + scrollY - 40));
await page.screenshot({ path: 'store/screenshot-4-labels.png' });
writeFileSync('dist/store-tile.html', `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="morrow.css">
<style>body{margin:0;width:440px;height:280px;display:grid;place-items:center;overflow:hidden}
div{display:flex;align-items:center;gap:14px;font:600 40px/1 var(--display);letter-spacing:-.02em}
svg{width:56px;height:56px;fill:none;stroke:var(--accent);stroke-width:1.8;stroke-linecap:round}
p{position:absolute;bottom:44px;width:100%;text-align:center;color:var(--muted);font-size:15px}</style>
<div><svg viewBox="0 0 24 24"><path d="M6.75 14.6a5.25 5.25 0 0 1 10.5 0"/><path d="M3 17.75h18"/></svg>morrow</div><p>Your inbox, sorted by morning.</p>`);
await page.setViewportSize({ width: 440, height: 280 });
await page.goto(`chrome-extension://${id}/store-tile.html`);
await page.waitForTimeout(400);
await page.screenshot({ path: 'store/promo-small-440x280.png' });
await ctx.close();
console.log('Saved store screenshots');
