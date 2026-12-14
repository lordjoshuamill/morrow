# Morrow

Morrow is a Chrome extension that sorts your Gmail with labels you describe in your own words and leaves reply drafts, written in your voice, for you to review. It never sends anything.

## Install

You need Node 20 or later and Chrome 116 or later.

```bash
npm install
npm run build
```

Then in Chrome open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the `dist` folder. Pin Morrow and click it to open the side panel.

## Setup (about 10 minutes, once)

1. **Claude API key.** Create one in the Claude Console under API keys and paste it into Morrow's settings.
2. **Google OAuth client.** In Google Cloud Console:
   1. Create a project, for example "Morrow".
   2. Under APIs and Services, open Library and enable the **Gmail API**.
   3. Set up the OAuth consent screen. Choose External (or Internal on a Workspace account), and add your own address as a test user.
   4. Under Credentials, create an **OAuth client ID** of type **Web application**. Add this authorized redirect URI:
      `https://fnjgbdkicgcibojcohcoolcnlgjmfkmb.chromiumapp.org/`
   5. Copy the client ID into Morrow's settings.
3. Click **Connect Gmail** and pick your account.

The extension ID (and so the redirect URI) is fixed by the `key` in `static/manifest.json`, so it stays the same wherever you load it.

On a Google Workspace account, your admin may need to allow the app.

## What it does

- Sorts new inbox mail every 1, 2, 4 or 8 hours while Chrome is open.
- Rules (sender or subject contains some text) label mail for free, without the AI.
- Everything else gets one Claude call: one label, urgency, a one-line summary, and a draft only when someone is waiting on you.
- Labels appear under **Morrow/** in Gmail. Drafts sit in the email's thread, addressed to the sender.
- Urgent mail sends a notification straight away. A morning note tells you how many drafts are waiting.
- A daily cap limits how many emails go to the AI each day.

## Cost

You pay Anthropic directly. At about 40 new emails a day: Claude Haiku 5.5 costs under $1 a month, Sonnet 5.5 about $13 and Opus 5.5 about $25. Change the model in Settings. See PLAN.md.

## Privacy

- Your keys stay in `chrome.storage.local` in this browser.
- Email text goes only to Anthropic's API for sorting. Morrow has no server.
- Morrow asks Google only for the `gmail.modify` scope. It reads, labels and saves drafts. There is no send code.

## Develop

```bash
npm test                       # build, then unit tests
CHROME=/path/to/chrome npm run smoke   # loads dist/ unpacked in Chromium and renders both pages
CHROME=/path/to/chrome npm run e2e     # full sort pass in Chromium with Gmail and Claude faked
```

Code layout: `src/lib` holds the logic (MIME parsing, prompt, rules, reply drafts, the sort pass), `src/background.js` wires it to Chrome, `src/panel.js` and `src/options.js` are the two pages, and `static/` holds the HTML, CSS, manifest and icons.
