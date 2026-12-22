# Morrow for iPhone: App Store Connect

Everything App Store Connect asks for, ready to paste. Pictures are in this folder.

## Images
- **App icon**: `icon-1024.png` (1024 x 1024, no transparency; iOS rounds the corners).
- **iPhone screenshots, 6.9 inch**: `app-store/1-inbox-light.png` to `5-settings.png` (1320 x 2868). Apple scales these down for smaller iPhones, so no other sizes are needed. Upload them in this order.
- `raw/` holds the plain Simulator screenshots, without the blue frame and headline, if you'd rather use those.
- No iPad screenshots: the app is iPhone only.

## Text
- **Name**: Morrow
- **Subtitle** (30 characters): Your Gmail, sorted by morning
- **Category**: Productivity (second: Business)
- **Promotional text** (170): See who's waiting on you first, read Morrow's summaries, and edit replies written in your voice. Drafts wait in Gmail. Morrow never sends.
- **Description**:

  Morrow sorts your Gmail by what needs you and leaves replies, written in your voice, waiting in your drafts. It never sends anything.

  • Needs Reply first, then To Do, FYI and promotions, so you see who's waiting on you at a glance.
  • A short summary on every email.
  • Reply drafts in your voice. Make them shorter, warmer, or say no politely, then save them to Gmail and send them yourself.
  • Ask Morrow: "What needs me today?" or "Find Lena's contract and draft a reply saying I'll sign Friday." Morrow searches your mail, reads the conversation and saves the draft.
  • Free with Morrow on your computer: link Morrow for Windows and your phone uses its AI over your Wi-Fi or Tailscale.
  • Or use open-source Qwen online with your own key, for about a dollar a month.

  Private by design: Morrow has no server. Your mail is read on your own computer, or by the AI service you pick with your own key. Morrow asks Google to read, label and save drafts, never to send.

- **Keywords** (100): gmail,email,inbox,assistant,ai,drafts,reply,sort,triage,productivity,qwen,summary,calm,mail
- **Support URL**: https://github.com/lordjoshuamill/morrow
- **Marketing URL**: https://github.com/lordjoshuamill/morrow
- **Privacy policy URL**: https://github.com/lordjoshuamill/morrow/blob/main/store/PRIVACY.md
- **Copyright**: 2026 Joshua Mill

## App privacy answers (what Apple calls "data collected")
Morrow's maker collects nothing: there is no server, no analytics and no tracking. So the honest answer is **Data Not Collected**. Email text that goes to an AI service you choose goes under your own key and account, not to the app's maker.

## Notes for App Review
Apple's reviewers need a way in, because the app opens with Google sign-in. Two choices:
- Give them a test Gmail account (made for this, with a few emails in it) and an online Qwen key with a little credit, in the review notes.
- Or ask Claude for a review build: the same app with the made-up demo inbox switched on, so no sign-in is needed.

Suggested note: "Morrow is an email assistant for Gmail. It reads, labels and saves reply drafts with the Gmail API, and has no code that sends email. The camera is used only to scan a pairing code shown by the Windows version of Morrow."

## Unlisted
After the first review is approved, you can ask Apple to make the app unlisted (developer.apple.com/contact/request/unlisted-app). It then doesn't show in search, and only people with the link can get it. TestFlight doesn't need any of this.
