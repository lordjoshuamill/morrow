<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo/morrow-lockup-paper.png">
    <img src="brand/logo/morrow-lockup-ink.png" alt="Morrow" width="260">
  </picture>
</p>

<p align="center"><b>Your Gmail, sorted by morning.</b><br>
A free Chrome extension that sorts your inbox by what needs you and leaves replies, written in your voice, waiting in your drafts. It never sends anything.</p>

<p align="center">
  <img src="docs/full-view-light.png" alt="Morrow's full view: mailboxes on the left, the sorted inbox in the middle, an email and its draft reply on the right" width="880">
</p>

<table>
  <tr>
    <td width="33%"><img src="docs/side-panel.png" alt="The side panel with today's mail sorted by status"></td>
    <td width="33%"><img src="docs/side-panel-email.png" alt="An email open in the side panel with its summary and draft"></td>
    <td width="33%"><img src="docs/ask.png" alt="Asking Morrow what needs you today"></td>
  </tr>
  <tr>
    <td align="center"><sub>The side panel, sorted as mail arrives</sub></td>
    <td align="center"><sub>Read, edit and redo the draft in place</sub></td>
    <td align="center"><sub>Ask your inbox anything</sub></td>
  </tr>
</table>

## Highlights

- **A friendly welcome**: a short, step-by-step setup for Gmail, your AI, your writing style, Google apps and your inbox, then a quick tour.

- **One status for every email**: Needs Reply, To Do, FYI or Promotion, plus Waiting when you wrote last. Smart labels you describe in plain words do the rest.
- **Drafts in your voice**, saved in the thread for you to review. Tap Shorter, Warmer or Say no politely, or say what to change.
- **A full mail view** with Apple Mail style mailboxes (Today, Drafts ready, Urgent, Snoozed, Newsletters, Done) next to the side panel.
- **HTML emails** in a locked-down frame. Pictures stay off until you ask, or always load for senders you trust. Pictures attached inside an email show right away.
- **Snooze, newsletters and quick actions**: snooze to later, clear newsletters in one go, and archive or mark done straight from the list.
- **Google Calendar, Contacts and Drive** (optional, read-only): free times in drafts, and **@ tags** for people, emails, labels, files and times in chat and in drafts.
- **One app**: Settings and the welcome open inside Morrow, the full view stays one tab, and an earlier Google connection is found by itself.
- **Pause anything**: pause sorting (new and older mail) and model downloads, then pick up where you left off.
- **Your Google photo** on your avatar, light and dark looks, and a log you can copy instead of taking screenshots.
- **Free AI on your own computer** with Ollama (Qwen or Gemma) or Chrome's built-in Gemini Nano. Claude is optional and paid.

<p align="center">
  <img src="docs/full-view-dark.png" alt="The full view in dark mode" width="880">
</p>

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

<p align="center"><img src="docs/welcome.png" alt="Morrow's welcome screen for new users" width="640"></p>

Morrow opens a short welcome the first time it runs. It walks you through these steps one at a time:

<table>
  <tr>
    <td width="70%"><img src="docs/settings.png" alt="Settings inside the full view, with the sections in the left column"></td>
    <td width="30%"><img src="docs/settings-panel.png" alt="Settings in the side panel, as a list of sections"></td>
  </tr>
  <tr>
    <td align="center"><sub>Settings lives inside Morrow, in the full view</sub></td>
    <td align="center"><sub>and in the side panel</sub></td>
  </tr>
</table>

## Cost

With Chrome's built-in AI or Ollama, Morrow costs nothing: the Gmail API and the Google Cloud project are free, and the model runs on your computer. Only the Claude option is paid. At about 40 new emails a day, Claude Haiku 5.5 costs under $1 a month, Sonnet 5.5 about $13 and Opus 5.5 about $25.

## Privacy

- Your settings and keys stay in `chrome.storage.local` in this browser. Morrow has no server.
- With the free AIs, email text never leaves your computer. With Claude, it goes only to Anthropic's API.
- Morrow asks Google for `gmail.modify` (read, label, archive when you ask, and save its own drafts) and your basic profile (name and photo for the avatar). Calendar, Contacts and Drive are off until you turn them on, and each is read-only. There is no send code.
- HTML emails show in a sandboxed frame with no scripts, and nothing loads from outside until you ask for pictures.
- The Google OAuth client ID in `src/config.js` is public by design. It is not a secret.

The full policy is in [`store/PRIVACY.md`](store/PRIVACY.md).

## Chrome Web Store

`npm run package` builds the upload file in `store/`. The listing text, permission notes and privacy policy are in `store/LISTING.md` and `store/PRIVACY.md`. `CHROME=/path/to/chrome npm run store-shots` remakes the store screenshots and the pictures in `docs/`.

## Develop

```bash
npm test                       # build, then unit tests
CHROME=/path/to/chrome npm run smoke   # loads dist/ unpacked in Chromium and renders both pages
CHROME=/path/to/chrome PROVIDER=chrome npm run e2e   # sort, hand-marked draft, follow-up, import, redraft and the panel (open, edit and save, Ask Morrow, status, archive, inbox chat) in Chromium with Gmail and the AI faked (chrome, ollama or claude)
```

Code layout: `src/lib` holds the logic (MIME parsing, prompts for every mode, filters, labels, reply drafts, the sort pass in `run.js`, Waiting and follow-ups in `threads.js`, importing in `importer.js`, panel drafts, saving edits and style learning in `drafts.js`, the panel's email actions, summaries and inbox questions in `inbox.js`, and the panel's testable views in `view.js`), `src/background.js` wires it to Chrome, `src/panel.js` and `src/options.js` are the two pages, and `static/` holds the HTML, CSS, manifest and icons.
