# Morrow for iPhone

The same Morrow on your phone: your Gmail sorted by what needs you, Morrow's summaries, reply drafts you can edit and save, and Ask Morrow. Like the Chrome extension and Morrow for Windows, it never sends mail. Drafts wait in Gmail until you send them there.

<p align="center">
  <img src="store/app-store/1-inbox-light.png" width="200" alt="The inbox, with what needs you first">
  <img src="store/app-store/2-email.png" width="200" alt="An email with its summary and reply draft">
  <img src="store/app-store/3-ask.png" width="200" alt="Ask Morrow">
  <img src="store/app-store/4-inbox-dark.png" width="200" alt="The inbox in dark mode">
</p>

## Where the AI comes from

You don't need a paid Claude API. Pick one, or both, in the app's Settings under AI:

- **Morrow on my computer (free).** Turn on Settings > iPhone in Morrow for Windows and scan the code it shows. The phone then uses your computer's AI (Ollama with Qwen, or whatever Morrow there uses) and shows the list, summaries and drafts your computer made. It works while the computer is on. At home that's your Wi-Fi; anywhere else, put [Tailscale](https://tailscale.com) (free for personal use) on the computer and the iPhone, signed in to the same account. The link only answers private addresses and needs the key in the code.
- **An online AI.** Modal, DeepInfra or OpenRouter runs an open-source model with your own key. Modal can run one of your own, paid by the minute it runs. It works when your computer is off. Your mail goes to that service to be read.

With the computer linked and on, the computer sorts and the phone reads. When it's off, the phone sorts new mail with the online AI if you set one up. A model of your own on Modal is woken for sorting at most once every six hours, and whenever you ask for a draft or an answer. Meta models are never used.

## How it's built

An [Expo](https://expo.dev) (React Native) app in `mobile/`. It shares Morrow's logic with the extension and the Windows app: sorting, drafts, Ask's tools and prompts all come from `../src/lib`, so a fix there reaches all three. The phone keeps its list in the app's storage and the Google sign-in and keys in the iPhone's keychain. Phone link's protocol is `src/lib/phone.js`, and Morrow for Windows serves it from `desktop/src/phone-server.js`.

```bash
cd mobile
npm install
npm test                      # from the repo root: node --test test/mobile.test.mjs test/phone.test.mjs
EXPO_PUBLIC_MORROW_DEMO=1 npx expo start   # the made-up demo inbox, no Google needed
```

The GitHub workflow `iphone.yml` builds the app for the iOS Simulator on every push to a branch, opens it with the demo inbox, and saves the App Store screenshots in `store/`.

## Putting it on your iPhone (TestFlight)

Apple only lets apps onto an iPhone through its developer program. These steps are yours to do, because they're your accounts and Apple's terms:

1. **Join the Apple Developer Program** ($99 a year) at developer.apple.com/programs, with your Apple ID.
2. **Make Morrow's iPhone sign-in for Google.** In Google Cloud (project morrow-517716), open APIs & Services > Credentials > Create credentials > OAuth client ID, pick **iOS**, and enter the bundle ID `com.joshuamill.morrow`. Copy the client ID it gives you (it ends in `.apps.googleusercontent.com`). A client ID isn't secret.
3. **Make a free Expo account** at expo.dev, if you don't have one. Expo builds the app in the cloud, so you don't need a Mac.
4. Put the client ID from step 2 in `eas.json`, in place of `PUT_THE_IOS_CLIENT_ID_HERE` (or send it to Claude to add). Then, on your computer, in this folder, run:

   ```bash
   npm install
   npx eas-cli@latest login
   npx eas-cli@latest init
   npx eas-cli@latest build --platform ios --profile production
   ```

   The build asks you to sign in to your Apple account once and makes the signing certificate for you.
5. When the build is done: `npx eas-cli@latest submit --platform ios --latest`. It uploads to App Store Connect, and the app shows up in TestFlight on your iPhone after Apple's quick check (usually under an hour). App Store Connect asks once about encryption: Morrow only uses the standard encryption built into iOS (HTTPS).

TestFlight builds last 90 days; build again to get a fresh one. To list Morrow on the App Store without it showing in search, ask Apple for an **unlisted** app after your first review: people can only get it with the link.

## Privacy

Morrow has no server. With your computer linked, mail is read on your computer. With an online AI, the email text goes only to the service you picked, with your key. Google access is Gmail (read, label and save drafts, never send), your name and photo, and Calendar read-only only if you turn it on. The full policy is in [`../store/PRIVACY.md`](../store/PRIVACY.md).
