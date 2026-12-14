import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

const out = 'dist';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp('static', out, { recursive: true });
await build({
  entryPoints: { background: 'src/background.js', panel: 'src/panel.js', options: 'src/options.js', welcome: 'src/welcome.js', offscreen: 'src/offscreen.js' },
  outdir: out,
  bundle: true,
  format: 'esm',
  target: 'chrome116',
  minify: !process.argv.includes('--dev'),
  legalComments: 'none',
  logLevel: 'warning',
});
console.log('Built to dist/');
