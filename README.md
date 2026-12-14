# Morrow

Morrow is a Chrome extension that sorts your Gmail by what needs you (Needs Reply, To Do, FYI, Promotion, Waiting), adds smart labels you describe in your own words, and leaves reply and follow-up drafts, written in your voice, for you to review. It never sends anything, and it can run completely free on your own computer.

## Install

You need Node 20 or later and Chrome 116 or later.

```bash
npm install
npm run build
```

Then in Chrome open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `dist` folder. Pin Morrow and click it to open the side panel.

## Setup (one click, then a few minutes)

Morrow opens its settings page the first time it runs and walks you through four steps:

1. **Connect Gmail.** One button. Sign in with Google and allow Morrow to read, label and draft. It can't send.
2. **Check your AI.** Morrow checks the AI you picked and tells you exactly what to fix:
   - **Ollama (free, open source, default).** Install Ollama from its website, then run `ollama pull qwen3:4b` (Alibaba's Qwen) or `ollama pull gemma3:4b` (Google's Gemma) once. Morrow picks the largest suitable model you have installed. Meta's Llama models and embedding models are left out on purpose. If Morrow says Ollama is blocking it, set the user environment variable `OLLAMA_ORIGINS` to `chrome-extension://*` and restart Ollama (the settings page has copy buttons for this).
   - **Chrome's built-in AI (free).** Google's Gemini Nano runs inside Chrome with nothing to install. It needs Chrome 148 or later, about 16 GB of memory and 22 GB of free disk.
   - **Claude (paid).** The best drafts. Paste an API key from the Claude Console.
3. **Learn your writing style.** Morrow reads your latest sent mail and keeps three or four of your own replies as samples. You can edit them, or skip this.
4. **Sort your inbox.** Pick how far back to go (7, 30 or 90 days) and Morrow sorts the mail already in your inbox, newest first, about 20 emails a minute. The side panel shows the progress.

Morrow signs in with its own Google OAuth client, so there is no Google Cloud setup. If you'd rather use your own client, open **Advanced** under Gmail in settings: it shows the redirect URI to add to a Web application OAuth client (`https://fnjgbdkicgcibojcohcoolcnlgjmfkmb.chromiumapp.org/` for an unpacked install; the extension ID is fixed by the `key` in `static/manifest.json`). On a Google Workspace account, your admin may need to allow the app.

## What it does

- **One status for every email**: `↩️ Needs Reply`, `📋 To Do`, `📌 FYI` or `🏷️ Promotion`. Threads where you sent the last message get `⏳ Waiting`, which comes off when someone replies. These are top-level Gmail labels. If labels with these names already exist (for example from another assistant), Morrow reuses them instead of making duplicates. You can rename them and change their descriptions.
- **Smart labels** you describe in plain English. The AI adds at most one per email. The defaults are `💰 Finance & Invoices`, `📅 Calendar` and `🔔 App Notifications`; add, edit or delete your own.
- **Drafts for Needs Reply mail**, written in your voice and saved in the thread, addressed to the sender (never to a Reply-To address). If you add the Needs Reply label to a thread yourself, Morrow drafts a reply on its next check.
- **Follow-ups.** When nobody has answered your email after 3 days (you can change this, or turn it off), Morrow drafts one short, polite follow-up in that thread to the people you wrote to.
- **Redo a draft** from the side panel: Shorter, More formal, Warmer, or your own instruction. Morrow replaces only drafts it made itself. To Do and FYI items have a Draft reply button.
- **Rules in plain English** for the AI, such as "Say no politely to sales pitches" or "Anything from my bank is To Do", and free **filters** that sort mail by sender or subject without the AI.
- **Near-real-time.** Morrow checks for new mail every 5 minutes with the free AIs and every 15 with Claude (you can pick 5, 15, 30, 60 or 120). Each check only reads mail it hasn't seen.
- **Importing older mail** at setup, or later from **Sort older mail** under Rhythm. Mail older than a week is labeled but not drafted.
- Urgent mail sends a notification straight away. A morning note tells you how many drafts are waiting.
- With Claude, a daily cap limits how many emails go to the AI each day. The free options have no cap.

Morrow never sends anything. Every reply and follow-up waits in Gmail's drafts for you.

## Cost

With Chrome's built-in AI or Ollama, Morrow costs nothing: the Gmail API and the Google Cloud project are free, and the model runs on your computer. Only the Claude option is paid. At about 40 new emails a day, Claude Haiku 5.5 costs under $1 a month, Sonnet 5.5 about $13 and Opus 5.5 about $25.

## Privacy

- Your keys stay in `chrome.storage.local` in this browser.
- With the free options, email text never leaves your computer. With Claude, it goes only to Anthropic's API. Morrow has no server.
- Morrow asks Google only for the `gmail.modify` scope. It reads, labels, and saves or replaces its own drafts. There is no send code.
- The Google OAuth client ID in `src/config.js` is public by design (it appears in every sign-in URL). It is not a secret.

## Chrome Web Store

`npm run package` builds the upload file in `store/`. The listing text, permission notes and privacy policy are in `store/LISTING.md` and `store/PRIVACY.md`. `CHROME=/path/to/chrome npm run store-shots` remakes the screenshots.

## Develop

```bash
npm test                       # build, then unit tests
CHROME=/path/to/chrome npm run smoke   # loads dist/ unpacked in Chromium and renders both pages
CHROME=/path/to/chrome PROVIDER=chrome npm run e2e   # sort, hand-marked draft, follow-up, import and redraft in Chromium with Gmail and the AI faked (chrome, ollama or claude)
```

Code layout: `src/lib` holds the logic (MIME parsing, prompts for every mode, filters, labels, reply drafts, the sort pass in `run.js`, Waiting and follow-ups in `threads.js`, importing in `importer.js`, panel drafts and style learning in `drafts.js`), `src/background.js` wires it to Chrome, `src/panel.js` and `src/options.js` are the two pages, and `static/` holds the HTML, CSS, manifest and icons.
