# Morrow plan

## Goal
A personal replacement for a paid AI email assistant: sort Gmail with your own labels and leave reply drafts in your voice, for a few dollars a month or less.

## MVP scope (v0.1)
- Gmail only, one account.
- Every couple of hours (you choose), Morrow reads new inbox mail from the last 3 days.
- Simple rules label matching mail for free. Everything else goes to Claude once.
- Claude picks one of your labels, judges urgency, writes a one-line summary, and drafts a reply only when a person is waiting on you.
- Labels go under `Morrow/` in Gmail. Drafts are saved in the email's thread.
- Nothing is sent unless the user presses Send. The one send call is in `src/lib/gmail.js`, only a client made with `canSend` has it, only the Send messages in `src/background.js` make one, and a test checks for that.
- Side panel: today's runs on a day strip, urgent mail first, drafts ready, a tally by label.
- Notifications: right away for urgent mail, and a morning note when drafts are waiting.

## How it works
- Chrome MV3 extension. Background service worker on `chrome.alarms`.
- Gmail REST API with an OAuth token from `chrome.identity.launchWebAuthFlow` (scope `gmail.modify`: read, label, draft).
- Claude Messages API through `@anthropic-ai/sdk`, structured JSON output, low effort, one call per email, system prompt cached.
- Keys live in `chrome.storage.local` in your browser only.

## Free by default (v0.2)
- Chrome's built-in AI (Gemini Nano) is the default: free, on-device, no install.
- Ollama runs an open-source model you choose, such as Qwen 3 or Gemma 3, also free and on-device. Meta models are excluded.
- Claude stays as a paid option.

## Claude cost (estimates at 40 new emails a day)
| Model | Per email | Per month |
| --- | --- | --- |
| Claude Haiku 5.5 | about $0.0005 | under $1 |
| Claude Sonnet 5.5 | about $0.01 | about $13 |
| Claude Opus 5.5 | about $0.02 | about $25 |
Rules and the daily cap keep this lower. Settings shows what you spent today.

## Later
- Learn your voice from your Sent folder.
- "Archive" and "mark read" actions per label.
- Show and edit drafts inside the panel.
- Multiple Gmail accounts.
- Optional Chrome Web Store listing (private).
