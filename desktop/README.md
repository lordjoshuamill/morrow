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

Google sign-in uses the OAuth client "Morrow for Windows" (type Desktop app) in the Morrow Google Cloud project. The Windows installer workflow builds it into the app from two repository secrets, `MORROW_DESKTOP_CLIENT_ID` and `MORROW_DESKTOP_CLIENT_SECRET`, so Connect Gmail opens the browser straight away. Google treats a desktop app's client secret as public, but it is still kept out of the repo. A copy built without those secrets asks once for the JSON file Google Cloud gives for that client, then keeps it encrypted for your Windows user.

`npm run dist` writes `release/Morrow-Setup-<version>.exe`. The Windows installer workflow in GitHub Actions builds it on Windows and publishes it as release v<version> here; installed copies update themselves from that release.

## Test

`npm test` runs the unit tests, then starts the built app under a virtual screen and checks the worker, storage, messages and the tray flyout.

The link with the Chrome extension (Settings > Chrome extension, on by default) listens on 127.0.0.1:47825 only and refuses web pages. Every request needs its key, which this app hands only to Morrow's own extension (by its extension ID, which Chrome sets) when it has the same Gmail open; a code is there for any other copy. With it on, the extension leaves sorting to this app. Without it, only one Morrow should sort a Gmail account at a time: pause sorting in the Chrome extension while this app sorts. The merge itself is in `src/lib/link.js` and tested in `test/link.test.mjs`.
