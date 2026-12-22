// esbuild options shared by the desktop build and its tests.
// The bundles are ES modules, but some packages inside them (qrcode, for the Phone link) still call
// require('fs') and the like. ES modules have no require, so each bundle makes one first. Without
// this, Morrow for Windows stops at launch with "Dynamic require of fs is not supported".
export const REQUIRE_BANNER = "import { createRequire as __morrowCreateRequire } from 'node:module'; const require = __morrowCreateRequire(import.meta.url);";

export const nodeBundle = (dev = false) => ({
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  legalComments: 'none',
  logLevel: 'warning',
  minify: !dev,
  banner: { js: REQUIRE_BANNER },
});
