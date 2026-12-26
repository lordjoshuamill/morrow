# Chrome Web Store listing for Morrow

Upload `store/morrow-<version>.zip` (made with `npm run package`). Everything below goes into the dashboard as written.

## Store listing tab

**Name:** Morrow

**Summary (under 132 characters):**
Sorts Gmail by what needs you and drafts replies for you to check. Free, on your computer. Sends only when you press Send.

**Description:**
Morrow is a calm assistant for Gmail.

Every few minutes it reads your new mail and gives each email one status: Needs Reply, To Do, FYI or Promotion. When someone is waiting on you, it writes a reply draft in your voice and leaves it for you to check. Press Send in Morrow when it's right, or keep it as a Gmail draft. Morrow never sends anything by itself.

What you get
- One clear status for every email, as Gmail labels. Threads where you wrote last are marked Waiting until someone answers.
- Smart labels you describe in plain English, like "Payments, invoices and receipts" or "Meeting invites and schedule changes".
- Reply drafts in your tone. Morrow can learn it from a few of your sent emails.
- Follow-up drafts when nobody has answered you after a few days, addressed to the people you wrote to.
- Mark any thread Needs Reply in Gmail and Morrow drafts a reply for it.
- A side panel you can work in: search, tabs for what needs a reply, your to-dos and what you're waiting on, and each email's text, summary and draft in one place.
- Edit a draft and save it straight back to Gmail, or ask Morrow to change it: shorter, more formal, warmer, say no politely, ask for more time, or your own words.
- Reply, reply all and write new emails without opening Gmail. Every send waits a few seconds with Undo.
- Move an email to another status, archive it or mark it done, with Undo.
- Ask your inbox questions like "what needs me today?" and get an answer with the emails one tap away.
- Rules in plain English for the AI, and free filters by sender or subject.
- Sorts the mail already in your inbox when you set it up, going back 7, 30 or 90 days.
- A notification for urgent mail, and a morning note when drafts are waiting.

Free and private by default
- Runs on your own computer with Ollama and an open-source model such as Qwen or Gemma, or with Chrome's built-in AI.
- Your email is never sent to Morrow's makers. Morrow has no server.
- Claude is available as an optional paid model if you want sharper drafts.

Setup takes a few minutes: connect Gmail with one click, check your AI, and pick how much older mail to sort.

**Category:** Productivity (Workflow and planning)

**Language:** English

**Graphic assets:**
- Store icon: `store/store-icon-128.png`
- Screenshots (1280x800): `store/screenshot-1-morning.png`, `store/screenshot-2-email.png`, `store/screenshot-3-ask.png`, `store/screenshot-4-free-ai.png`, `store/screenshot-5-labels.png`
- Small promo tile (440x280): `store/promo-small-440x280.png`

## Privacy practices tab

**Single purpose:**
Morrow organizes the user's Gmail inbox: it labels email by what needs the user and helps the user answer it, with reply and follow-up drafts to review and a Send button for emails the user writes or approves.

**Permission justifications:**
- `identity`: Signs the user in to Gmail with Google OAuth so Morrow can read, label and draft replies to their mail, and send the emails they press Send on.
- `storage`: Saves the user's settings, labels and the list of emails already sorted, on this device only.
- `alarms`: Checks for new mail on the schedule the user picks (every 5 minutes by default), sorts older mail in small batches during setup, and sends the morning note.
- `notifications`: Tells the user about urgent mail and when drafts are ready.
- `sidePanel`: Shows Morrow's daily view in Chrome's side panel.
- `offscreen`: Runs the AI that sorts email (Ollama or Chrome's built-in model) from a hidden page, so a slow local model doesn't get the background worker stopped.
- `declarativeNetRequestWithHostAccess`: Removes the Origin header from Morrow's own requests to Ollama on this computer (localhost:11434), so Ollama accepts them without extra setup. It applies only to requests Morrow makes, not to websites.
- Host `https://gmail.googleapis.com/*`: Reads inbox and sent mail, applies labels, and saves drafts (and replaces drafts Morrow made) through the Gmail API. Sends an email only when the user presses Send on it, with a few seconds to undo; nothing is sent automatically.
- Host `https://www.googleapis.com/*`: Reads the user's own name and profile photo address once at sign-in (userinfo.profile scope) to show their avatar. Used only if the user turns on Google Calendar or Google Drive in Settings. Calendar: reads busy times and upcoming event titles from the primary calendar (read-only scope) so drafts can offer free times; Morrow never creates or accepts events. Drive: lists file names and links that match what the user types after @ (metadata read-only scope); Morrow never opens file contents.
- Host `https://people.googleapis.com/*`: Used only if the user turns on Google Contacts in Settings. Searches contact names and email addresses (read-only scopes) so the user can @ mention people.
- Host `http://localhost:11434/*` and `http://127.0.0.1:11434/*`: Talks to Ollama, the AI model running on the user's own computer.
- Host `http://127.0.0.1:47825/*`: Talks to Morrow for Windows on the same computer, if it is installed, so both show the same list and don't sort the same mail twice.
- Host `https://api.anthropic.com/*`: Used only if the user chooses Claude as their AI and adds their own API key.
- Optional hosts `https://*.modal.direct/*`, `https://api.deepinfra.com/*` and `https://openrouter.ai/*`: Asked for only when the user picks that service as their online AI and presses Connect. The email text to sort or answer goes there with the user's own key. Modal gives each customer's model its own address under modal.direct, so the exact name isn't known ahead.
- Optional host `https://public-api.granola.ai/*`: Asked for only when the user connects Granola, to read their own meeting notes.

**Remote code:** No, I am not using remote code. All code is bundled in the package.

**Data usage (tick):**
- Personally identifiable information: yes (email addresses in the mail Morrow reads).
- Personal communications: yes (email content, to label it and write drafts).
- Authentication information: yes (the user's Google sign-in token and, if they choose Claude, their API key, stored on the device).
- Everything else: no.

**Certify:**
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL:** host `store/PRIVACY.md` at a public address (see below) and paste that link.

## Distribution tab

**Visibility:** Private is best while it's just for you. Add your own Gmail address as a tester. Unlisted also works if you want to share it by link.

## After the first upload

The Web Store gives Morrow a new extension ID. In Google Cloud, open Morrow's OAuth client (the one in `src/config.js`) and add this redirect URI as well:
`https://<store-extension-id>.chromiumapp.org/`
Morrow's settings page shows the exact address to copy, under Gmail, Advanced.
