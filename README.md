<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo/morrow-lockup-paper.png">
    <img src="brand/logo/morrow-lockup-ink.png" alt="Morrow" width="260">
  </picture>
</p>

<p align="center"><b>Your Gmail, sorted by morning.</b><br>
A free Chrome extension, Windows app and iPhone app that sorts your inbox by what needs you and leaves replies, written in your voice, waiting in your drafts. It sends only when you press Send.</p>

<p align="center">
  <a href="https://github.com/lordjoshuamill/morrow/releases/latest/download/Morrow-Setup.exe"><img src="https://img.shields.io/badge/Download_for_Windows-0071e3?style=for-the-badge&logo=windows11&logoColor=white" alt="Download Morrow for Windows" height="40"></a>
  &nbsp;
  <a href="https://chromewebstore.google.com/detail/morrow/emidhhjdgginefeklmlklcpamdihkaio"><img src="https://img.shields.io/badge/Add_to_Chrome-1d1d1f?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Add Morrow to Chrome" height="40"></a>
</p>

<p align="center"><sub>Always the latest version. The Windows app updates itself after you install it. <a href="https://github.com/lordjoshuamill/morrow/releases/latest/download/Morrow-extension.zip">Extension zip</a> for Load unpacked · <a href="https://github.com/lordjoshuamill/morrow/releases">All releases</a></sub></p>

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
    <td align="center"><sub>Ask your inbox anything, or tell it what to do</sub></td>
  </tr>
</table>

## Highlights

- **A friendly welcome**: a short, step-by-step setup for Gmail, your AI, your writing style, Google apps and your inbox, then a quick tour.
- **Review, one email at a time**: press **Start review** (or `v`) and go through what needs you in a pop-up. `Enter` keeps the draft, `D` marks done, `E` archives, `S` snoozes, `Z` undoes and `?` shows every key.
- **One status for every email**: Needs Reply, To Do, FYI or Promotion, plus Waiting when you wrote last. Smart labels you describe in plain words do the rest.
- **Drafts in your voice**, saved in the thread for you to review. Only mail from people gets one: receipts, newsletters and notices from services don't. Tap Shorter, Warmer or Say no politely, or say what to change.
- **The right model for each job**: Morrow picks the model that fits the job by itself. Sorting and drafts stay on your main model, translating goes to the model that knows the most languages, and Ask, which plans one step at a time, gets the model that is best with tools and moves up to a stronger one when a question gets hard. With DeepInfra, Ask uses Qwen3 235B. A model you host on Modal does every job. With Claude, summaries and quick checks go to Haiku. Never a Meta model.
- **Ask or tell, in steps**: ask what needs you today, or hand Ask a job with several parts, like "find the Kayjo invoice and draft a reply saying I pay Friday". Ask works one step at a time: it searches all of Gmail, reads whole emails and conversations, checks your calendar, contacts and Drive, and saves reply drafts, then tells you what it found and did. Archive, mark done and move wait for your Confirm, and nothing is ever sent.
- **An email view like Apple Mail**: a Reply button first, then Archive, Done, Snooze and Move in one toolbar, the sender's photo, and a short summary above the email.
- **Reply your way**: Reply opens Morrow's draft, or an empty box to write in yourself or have Morrow fill. Reply all when others are on the email.
- **Send without opening Gmail** (Chrome extension and Windows app): Send on a reply, in Review, or in **New email** (`c`). Each send waits 10 seconds with Undo (5 to 30 in Settings, Rhythm), and the words are saved as a Gmail draft first, so nothing is lost. Only your own press of Send sends: sorting, Ask, rules, other AI apps and the phone can't.
- **A full mail view** with Apple Mail style mailboxes (Today, Drafts ready, Urgent, Snoozed, Newsletters, Done) next to the side panel.
- **HTML emails** in a locked-down frame. Pictures stay off until you ask, or always load for senders you trust. Pictures attached inside an email show right away.
- **Snooze, newsletters and quick actions**: snooze to later, clear newsletters in one go, and archive or mark done straight from the list.
- **Google Calendar, Contacts and Drive** (optional, read-only): free times in drafts, and **@ tags** for people, emails, labels, files and times in chat and in drafts.
- **One draft per thread**: Morrow looks in Gmail before it writes, so the extension and the Windows app on the same Gmail never both draft, and a newer email in a thread updates Morrow's draft instead of adding another.
- **One app**: Settings and the welcome open inside Morrow, the full view stays one tab, and an earlier Google connection is found by itself.
- **Pause anything**: pause sorting (new and older mail) and model downloads, then pick up where you left off.
- **Your Google photo** on your avatar, light and dark looks, and a log you can copy instead of taking screenshots.
- **Learns from your changes**: each status you change and each draft you rewrite becomes an example for the AI. Move the same sender's mail twice and Morrow sorts it that way from then on.
- **Smart inbox, all opt-in** (Settings > Smart inbox): auto-archive promotions and company FYI with a recap and Undo, a **Screener** that holds mail from first-time senders until you allow them, and **newsletters on a schedule** that arrive together at the times you pick.
- **Reads attachments**: the text of attached PDF, Word, Excel and text files goes to your AI with the email, so summaries and drafts get amounts and dates right.
- **Standing rules in plain words**: "When an email is an invoice from a client, move it to To Do." The AI checks each new email; Morrow only sorts, labels, archives, skips the draft or notifies you.
- **Promises**: what you said you'd do in mail you sent ("I'll send it Friday") and what people asked of you by a date, in one list with due dates and in the morning brief.
- **Meeting briefs**: before each meeting with other people, a card with your latest emails with them, and a notification half an hour before (needs Google Calendar).
- **Granola** (optional, read only): with your Granola API key, briefs show what was said the last time you met, and you can @ tag Granola notes in Ask.
- **Tag anything with @** in Ask: people, emails, labels, Drive files, files attached to emails, a file from your computer (PDF, Word, Excel, text), calendar events and Granola notes.
- **Let other AI apps use Morrow** (Morrow for Windows, opt-in): Claude Desktop, Claude Code, Cursor and other MCP apps can read your mail, Morrow's list, promises and meeting briefs, and save reply drafts. They can never send, delete or forward. Settings > AI apps has the lines to paste.
- **One inbox across accounts**: add your other Gmail accounts and Morrow sorts them all in the background. "All inboxes" shows every account in one list, with a colored dot for each. Open a message and Morrow switches to that account for you.
- **Online AI**: an open-source model reads your mail online, so nothing heavy runs on your computer. Host your own on [Modal](https://modal.com), paid by the minute it runs and never per email (see [Your own model on Modal](#your-own-model-on-modal)), or pay per use with Modal's shared models, DeepInfra or OpenRouter, about a dollar a month. Meta models are never offered.
- **Any language**: drafts are written in the sender's language (or always yours), summaries come in your language, and **Translate** shows any email in your language.
- **Free AI on your own computer** with Ollama (Qwen or Gemma) or Chrome's built-in Gemini Nano. Claude is optional and paid.
- **Morrow for Windows**: the same app in your tray, so sorting keeps going with Chrome closed. It updates itself.
- **Morrow for iPhone**: your sorted inbox, summaries, drafts and Ask on your phone. It uses Morrow on your computer for free (over Tailscale or Wi-Fi), or an online AI when your computer is off. See [Morrow for iPhone](#morrow-for-iphone).

<p align="center">
  <img src="docs/full-view-dark.png" alt="The full view in dark mode" width="880">
</p>

<p align="center">
  <img src="docs/review-light.png" alt="Review: one email at a time, with its draft and a key for each step" width="880">
</p>

## Morrow for Windows

<p align="center"><img src="docs/windows-tray.png" alt="Morrow's tray flyout on Windows, showing the next three emails that need you" width="360"></p>

Morrow for Windows puts the same app in the system tray, so your mail keeps getting sorted with Chrome closed.

- **Click the tray icon** for Up next: the emails that need you, urgent first, with Start review and Open Morrow.
- **Right-click it** for Pause, Start with Windows, Settings and Quit.
- **Updates install themselves.** When a new version is ready, the tray shows Restart to Update.
- **One installer.** [Download Morrow-Setup.exe](https://github.com/lordjoshuamill/morrow/releases/latest/download/Morrow-Setup.exe) and open it. That link always gets the latest version. The app isn't signed yet, so Windows may show "Windows protected your PC": click More info, then Run anyway.

**Link all three.** Using the Chrome extension, the Windows app and the iPhone app together? Link them, and what you do in one shows up in the others, so nothing is done twice: statuses, Done, archived and snoozed mail, Screener choices, what Morrow learned from your fixes, promises, which mail is already sorted, and your rules, people, labels and voice. Each app keeps its own AI, keys and schedule.

- **Chrome extension:** nothing to set up. With Morrow for Windows running and the same Gmail open in both, they link by themselves within a few minutes (or press **Link now** in the extension's **Settings > Morrow for Windows**). While the Windows app sorts, the extension shows its work instead of sorting the same mail again, and its Sort now asks the Windows app to sort. Turn it off in either app's Settings.
- **iPhone:** pair it as below. The phone shares what you do there through the same Phone link.

The Windows app holds the shared record, so it has to be running for the others to catch up (they carry on by themselves meanwhile). The Chrome extension reaches it on the same computer only. Nothing in the link can send, delete or forward mail. Build and test notes are in [`desktop/README.md`](desktop/README.md).

## Morrow for iPhone

<p align="center">
  <img src="mobile/store/app-store/1-inbox-light.png" width="190" alt="Morrow for iPhone: the inbox, with what needs you first">
  <img src="mobile/store/app-store/2-email.png" width="190" alt="An email with its summary and a reply draft">
  <img src="mobile/store/app-store/3-ask.png" width="190" alt="Ask Morrow on iPhone">
  <img src="mobile/store/app-store/4-inbox-dark.png" width="190" alt="The inbox in dark mode">
</p>

The same Morrow on your phone: the inbox sorted by what needs you, Morrow's summaries, reply drafts to edit and save to Gmail, and Ask Morrow with all its steps. It never sends.

- **Free with your computer.** Turn on **Settings > iPhone** in Morrow for Windows and scan the code with the phone. The phone uses your computer's AI, shows the list, summaries and drafts it made, and shares back what you do on the phone. At home that's your Wi-Fi; anywhere else, add [Tailscale](https://tailscale.com) (free) to both.
- **An online AI when the computer is off.** Modal, DeepInfra or OpenRouter, with your own key.
- **Install** through TestFlight for now. The steps, and how it's built, are in [`mobile/README.md`](mobile/README.md).

## Install from source

You need Node 20 or later and Chrome 116 or later.

```bash
npm install
npm run build
```

Then in Chrome open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `dist` folder. Pin Morrow and click it to open the side panel.

To skip building, download the [extension zip](https://github.com/lordjoshuamill/morrow/releases/latest/download/Morrow-extension.zip), unzip it, and choose that folder instead.

## Setup (one click, then a few minutes)

<p align="center"><img src="docs/welcome.png" alt="Morrow's welcome screen for new users" width="640"></p>

Morrow opens a short welcome the first time it runs and walks you through these steps one at a time:

1. **Connect Gmail.** One button. Sign in with Google and allow Morrow to read, label, draft and send. It sends only when you press Send.
2. **Check your AI.** Morrow checks the AI you picked and tells you exactly what to fix:
   - **Ollama (free, open source, default).** Install Ollama from its website, then run `ollama pull qwen3:4b` (Alibaba's Qwen) or `ollama pull gemma3:4b` (Google's Gemma) once. Morrow picks the largest suitable model you have installed. It also picks the model that fits each job: your main model sorts and writes drafts, so your computer doesn't swap models for every email; translating goes to your biggest Qwen or Gemma; Ask, which works in steps with tools, uses your main model when it is already good with tools (Qwen3 or OpenAI's open `gpt-oss`, which Ask runs at low reasoning effort), otherwise the biggest Qwen3 up to 8B you have (else Qwen2.5), and moves up to a bigger Qwen by itself if it gets stuck, such as `qwen3:14b`. `qwen3:4b` works without a graphics card, `qwen3:8b` is sharper with one. Settings shows which model does which job, and you can turn this off or pick the model for Ask yourself. Qwen3's thinking is turned off so it answers quickly. Meta's Llama models and embedding models are left out on purpose. If Morrow says Ollama is blocking it, set the user environment variable `OLLAMA_ORIGINS` to `chrome-extension://*` and restart Ollama (the settings page has copy buttons for this).
   - **Chrome's built-in AI (free).** Google's Gemini Nano runs inside Chrome with nothing to install. It needs Chrome 148 or later, about 16 GB of memory and 22 GB of free disk.
   - **Claude (paid).** The best drafts. Paste an API key from the Claude Console.
3. **Learn your writing style.** Morrow reads your latest sent mail and keeps three or four of your own replies as samples. You can edit them, or skip this.
4. **Sort your inbox.** Pick how far back to go (7, 30 or 90 days) and Morrow sorts the mail already in your inbox, newest first, about 20 emails a minute. The side panel shows the progress.

Morrow signs in with its own Google OAuth client, so there is no Google Cloud setup. If you'd rather use your own client, open **Advanced** under Gmail in settings: it shows the redirect URI to add to a Web application OAuth client (`https://fnjgbdkicgcibojcohcoolcnlgjmfkmb.chromiumapp.org/` for an unpacked install; the extension ID is fixed by the `key` in `static/manifest.json`). On a Google Workspace account, your admin may need to allow the app.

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

With Chrome's built-in AI or Ollama, Morrow costs nothing: the Gmail API and the Google Cloud project are free, and the model runs on your computer. DeepInfra and OpenRouter are paid per use, about $1 a month at 100 emails a day with Qwen3 32B. A model you host on Modal is paid by the minute it runs, which Modal's monthly free credit can cover (see below). Claude is the other paid option. At about 40 new emails a day, Claude Haiku 5.5 costs under $1 a month, Sonnet 5.5 about $13 and Opus 5.5 about $25.

## Your own model on Modal

[`hosting/`](hosting/) has everything to run Qwen3.6 35B on a rented GPU in your own Modal account, with one command to put it online. It does every job in Morrow, wakes up in 30 to 45 seconds, and sleeps when nobody needs it. Modal bills the time it runs, not the emails: its $30 monthly free credit covers about 22 minutes a day.

So Morrow is careful with it. New mail is sorted in four batches a day (change that in **Settings > Rhythm**), several emails at once, and mail that waits is also sorted whenever a draft or a question has just woken the model. Settings shows about how long it ran this month.

## Privacy

- Your settings and keys stay in `chrome.storage.local` in this browser (or, on Windows, in your user folder, with the Google sign-in encrypted by Windows). Morrow has no server.
- With the free AIs, email text never leaves your computer. With Claude, it goes only to Anthropic's API. With an online AI, it goes only to the service you picked (Modal, DeepInfra or OpenRouter), using your own key.
- Morrow asks Google for `gmail.modify` (read, label, archive when you ask, and save its own drafts) and your basic profile (name and photo for the avatar). Calendar, Contacts and Drive are off until you turn them on, and each is read-only. It sends an email only when you press Send.
- HTML emails show in a sandboxed frame with no scripts, and nothing loads from outside until you ask for pictures.
- The Google OAuth client ID in `src/config.js` is public by design. It is not a secret.

The full policy is in [`store/PRIVACY.md`](store/PRIVACY.md).

## Chrome Web Store

`npm run package` builds the upload file in `store/`. The listing text, permission notes and privacy policy are in `store/LISTING.md` and `store/PRIVACY.md`. `CHROME=/path/to/chrome npm run store-shots` remakes the store screenshots and the pictures in `docs/`.

## Develop

```bash
npm test                       # build, then unit tests
CHROME=/path/to/chrome npm run smoke   # loads dist/ unpacked in Chromium and renders both pages
cd desktop && npm test        # Windows app: unit tests, then the built app under a virtual screen
CHROME=/path/to/chrome PROVIDER=chrome npm run e2e   # sort, hand-marked draft, follow-up, import, redraft and the panel (open, edit and save, Ask Morrow, status, archive, inbox chat) in Chromium with Gmail and the AI faked (chrome, ollama or claude)
```

Code layout: `src/lib` holds the logic (MIME parsing, prompts for every mode, filters, labels, reply drafts, the sort pass in `run.js`, Waiting and follow-ups in `threads.js`, importing in `importer.js`, panel drafts, saving edits and style learning in `drafts.js`, the panel's email actions, summaries and inbox questions in `inbox.js`, and the panel's testable views in `view.js`), `src/background.js` wires it to Chrome, `src/panel.js` and `src/options.js` are the two pages, and `static/` holds the HTML, CSS, manifest and icons. `desktop/` wraps the same worker and pages in an Electron tray app for Windows.
