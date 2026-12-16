# Security

Morrow reads your mail, so its safety matters more than its features.

- **Report a problem privately.** Use GitHub's "Report a vulnerability" button on this repository's Security tab. Please don't open a public issue for a security problem.
- **What Morrow keeps.** Your settings and Google sign-in stay on your own computer. Morrow has no server. API keys you paste are kept only in your settings, never in this repository.
- **What is public by design.** The Google OAuth client ID in `src/config.js` and the extension's public key in `static/manifest.json` identify the app and are not secrets.
- **Emails are untrusted.** HTML emails show in a sandboxed frame with no scripts, and email text is never followed as an instruction.
