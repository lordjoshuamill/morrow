# Chrome Web Store listing for Morrow

Upload `store/morrow-<version>.zip` (made with `npm run package`). Everything below goes into the dashboard as written.

## Store listing tab

**Name:** Morrow

**Summary (under 132 characters):**
Sorts your Gmail with labels you describe and leaves reply drafts for you to review. Free, on your computer. Never sends.

**Description:**
Morrow is a calm assistant for Gmail.

Every couple of hours it reads your new mail, gives each email one of your labels, and writes a reply draft in your voice when someone is waiting on you. Drafts sit in the email's thread for you to check and send yourself. Morrow never sends anything.

What you get
- Labels you describe in plain words, like "Client and project work" or "Invoices and payments".
- Reply drafts in your tone, only for mail that needs an answer.
- A side panel that shows what needs you first, the drafts that are ready, and how today's mail was sorted.
- A notification for urgent mail, and a morning note when drafts are waiting.
- Simple rules that label mail from a sender or with a subject straight away.

Free and private by default
- Runs on your own computer with Ollama and an open-source model such as Qwen or Gemma, or with Chrome's built-in AI.
- Your email is never sent to Morrow's makers. Morrow has no server.
- Claude is available as an optional paid model if you want sharper drafts.

Setup takes about ten minutes: connect Gmail with your own free Google Cloud sign-in, and pick your AI.

**Category:** Productivity (Workflow and planning)

**Language:** English

**Graphic assets:**
- Store icon: `store/store-icon-128.png`
- Screenshots (1280x800): `store/screenshot-1-morning.png`, `store/screenshot-2-drafts.png`, `store/screenshot-3-free-ai.png`, `store/screenshot-4-labels.png`
- Small promo tile (440x280): `store/promo-small-440x280.png`

## Privacy practices tab

**Single purpose:**
Morrow organizes the user's Gmail inbox: it labels new email and saves reply drafts for the user to review.

**Permission justifications:**
- `identity`: Signs the user in to Gmail with Google OAuth so Morrow can read, label and draft replies to their mail.
- `storage`: Saves the user's settings, labels and the list of emails already sorted, on this device only.
- `alarms`: Runs sorting on the schedule the user picks, such as every 2 hours, and the morning note.
- `notifications`: Tells the user about urgent mail and when drafts are ready.
- `sidePanel`: Shows Morrow's daily view in Chrome's side panel.
- `offscreen`: Runs Chrome's built-in on-device model from a hidden page when the background worker can't reach it.
- Host `https://gmail.googleapis.com/*`: Reads new inbox mail, applies labels and saves drafts through the Gmail API.
- Host `http://localhost:11434/*` and `http://127.0.0.1:11434/*`: Talks to Ollama, the AI model running on the user's own computer.
- Host `https://api.anthropic.com/*`: Used only if the user chooses Claude as their AI and adds their own API key.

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

The Web Store gives Morrow a new extension ID. In Google Cloud, open your OAuth client and add this redirect URI as well:
`https://<store-extension-id>.chromiumapp.org/`
Morrow's settings page shows the exact address to copy.
