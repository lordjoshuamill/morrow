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
MORROW_DESKTOP_CLIENT_ID=... MORROW_DESKTOP_CLIENT_SECRET=... npm run dist
```

The client is a Google OAuth client of type Desktop app in the Morrow Google Cloud project. Its ID and secret come from the environment at build time and are never stored in the repo. Without them the app runs but can't connect Gmail.

`npm run dist` writes `release/Morrow-Windows-<version>.zip`: unzip it anywhere and run `Morrow.exe`.

## Test

`npm test` runs the unit tests, then starts the built app under a virtual screen and checks the worker, storage, messages and the tray flyout.

Only one Morrow should sort a Gmail account at a time. While the Windows app sorts, pause sorting in the Chrome extension.
