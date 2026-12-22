// Morrow for iPhone. app.json holds the app's settings; this adds what depends on the build.
// The Google sign-in client for iOS comes from EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID (see README.md).
// Its reversed form is the URL scheme Google sends the sign-in back to, so it is set at build time.
module.exports = ({ config }) => {
  const raw = (process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID || '').trim();
  const id = /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(raw) ? raw : '';
  const scheme = id ? `com.googleusercontent.apps.${id.replace(/\.apps\.googleusercontent\.com$/, '')}` : '';
  return {
    ...config,
    scheme: scheme ? ['morrow', scheme] : ['morrow'],
    ios: { ...config.ios, ...(process.env.MORROW_BUNDLE_ID ? { bundleIdentifier: process.env.MORROW_BUNDLE_ID } : {}) },
    extra: { ...config.extra, googleIosClientId: id, demo: process.env.EXPO_PUBLIC_MORROW_DEMO === '1', tour: process.env.EXPO_PUBLIC_MORROW_TOUR === '1' },
  };
};
