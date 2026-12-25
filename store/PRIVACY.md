# Morrow privacy policy

Last updated: 25 December 2026

Morrow is a Chrome extension, a Windows app and an iPhone app that label new Gmail messages, save reply drafts for you to review, and (in the Chrome extension and the Windows app) send an email when you press Send. This policy covers all three.

## What Morrow reads
With your permission, Morrow reads recent messages in your Gmail inbox: the sender, recipients, subject, date and text. It needs these to choose a label and, when someone is waiting on you, to write a draft reply.

## Your Google profile
When you connect, Morrow asks Google for your name and profile photo, so your avatar shows your own picture. It keeps only your name and the photo's web address on your computer. It doesn't send them anywhere else.

## Google Calendar, Contacts and Drive (optional)
These are off until you turn them on in Settings, Google apps. Each asks Google for read-only access and you can turn it off at any time.
- Calendar: Morrow reads when you are busy over the next few working days, to offer free times in drafts, and the titles and times of upcoming events when you ask about your calendar. It never creates, changes or accepts events.
- Contacts: Morrow searches the names and email addresses of your contacts when you type @, so you can tag a person.
- Drive: Morrow searches file names and links when you type @. It never opens or reads what is inside a file.
These details stay on your device, except that a tagged item, your free times or event titles go to the AI you chose with your question or draft, in the same way as email text below.

## Where your data goes
- Your settings, labels and a list of messages already sorted are stored in Chrome on your device.
- If you use Ollama or Chrome's built-in AI, email text is processed on your own computer and does not leave it.
- If you choose an online AI, the same email text is sent to the service you picked (Modal, DeepInfra or OpenRouter), using your own key. With Modal, it is read by a model running in your own Modal account, or by one of Modal's shared models if you pick those. That service's terms and privacy policy apply to that processing.
- If you choose Claude, the text of each email Morrow sorts is sent to Anthropic's API, using your own API key, to get a label and a draft. Anthropic's own terms and privacy policy apply to that processing. The same goes for an email you ask Morrow to summarize or rewrite a draft for, and, when you ask a question about your inbox, for the sender, subject, one-line summary, status, label and date of up to 80 recent emails (not their full text).
- Morrow sends labels and drafts back to your Gmail through Google's Gmail API, and archives an email only when you ask it to or a rule you turned on says so.
- When you press Send on a reply or a new email, Morrow sends it from your own Gmail account through the Gmail API, to the people shown in To and Cc. It keeps no copy of new emails outside Gmail.
- Morrow has no server. Its makers never receive your email, your sign-in, your API key or any usage data.

## Morrow for iPhone
- The iPhone app keeps its settings and its list of sorted messages in the app's own storage on your phone, and your Google sign-in and any API key in the iPhone's keychain.
- If you link the phone to Morrow for Windows (Settings > iPhone on your computer), the phone sends the email it needs read to your own computer, over Tailscale or your own Wi-Fi, and gets Morrow's list from it. Nothing goes through a server of ours.
- If you choose an online AI on the phone, email text goes to the service you picked, as above.
- The camera is used only to scan the pairing code your computer shows. No picture is kept.

## What Morrow does not do
- It never sends email by itself. An email goes out only when you press Send, and you can undo that for a few seconds. The iPhone app doesn't send at all.
- It does not sell, share or use your data for advertising or any purpose other than sorting your mail and writing drafts.
- It does not use your data to train AI models.

## Google API data
Morrow's use of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements.

## Removing your data
Remove Morrow from Chrome to delete everything it stored. Labels and drafts it created stay in Gmail until you delete them. You can revoke Morrow's Gmail, Calendar, Contacts and Drive access at any time in your Google Account under Security, Third-party connections.

## Contact
Questions about this policy: [your contact email]
