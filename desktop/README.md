# Morrow for Windows

Morrow's worker and pages in a desktop app that lives in the Windows tray, so sorting keeps going with Chrome closed.

- **Tray:** click the Dawn icon for Up next (the next emails that need you); right-click for the menu with Pause, Start with Windows, Settings and Quit.
- **Window:** the same full view as the extension. Closing it hides it to the tray.
- **AI:** Ollama or Claude. Chrome's built-in AI only exists inside Chrome, so it isn't offered here.
- **Google sign-in:** Google's flow for installed apps. The browser opens once, then a refresh token, encrypted with Windows' own protection, keeps sorting going without clicks.

## Build

```
cd desktop
npm install
npm run dist
```

Google sign-in uses the OAuth client "Morrow for Windows" (type Desktop app) in the Morrow Google Cloud project. The first time you connect Gmail, Morrow asks for the JSON file Google Cloud gives for that client, then keeps it encrypted for your Windows user. A build can carry it instead: set MORROW_DESKTOP_CLIENT_ID and MORROW_DESKTOP_CLIENT_SECRET when you run `npm run dist`. It is never stored in the repo.

`npm run dist` writes `release/Morrow-Setup-<version>.exe`. The Windows installer workflow in GitHub Actions builds it on Windows and publishes it as release v<version> here; installed copies update themselves from that release.

## Test

`npm test` runs the unit tests, then starts the built app under a virtual screen and checks the worker, storage, messages and the tray flyout.

Only one Morrow should sort a Gmail account at a time. While the Windows app sorts, pause sorting in the Chrome extension.
