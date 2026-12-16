// Builds Morrow for Windows into desktop/build: the extension's pages and worker, the tray flyout,
// the main process and the icons. `npm run dist` then makes the Windows installer from it.
import { build } from 'esbuild';
import { cp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const out = path.join(here, 'build');
execSync('npm run build', { cwd: root, stdio: 'inherit' });
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, 'app'), { recursive: true });
await cp(path.join(root, 'dist'), path.join(out, 'app'), { recursive: true });
await rm(path.join(out, 'app', 'manifest.json'), { force: true });
await rm(path.join(out, 'app', 'offscreen.html'), { force: true });
await rm(path.join(out, 'app', 'offscreen.js'), { force: true });
await rm(path.join(out, 'app', 'background.js'), { force: true });
await cp(path.join(here, 'static'), path.join(out, 'app'), { recursive: true });
await cp(path.join(here, 'icons'), path.join(out, 'icons'), { recursive: true });
await cp(path.join(here, 'src', 'preload.cjs'), path.join(out, 'preload.cjs'));

const common = { bundle: true, format: 'esm', platform: 'node', target: 'node22', legalComments: 'none', logLevel: 'warning', minify: !process.argv.includes('--dev') };
await build({ ...common, entryPoints: [path.join(here, 'src', 'main.js')], outfile: path.join(out, 'main.js'), external: ['electron', 'electron-updater', './worker.js'] });
// electron-updater reads its own files at run time, so it ships as a package rather than bundled in.
await build({ ...common, entryPoints: [path.join(here, 'src', 'worker.js')], outfile: path.join(out, 'worker.js') });
// The tray flyout shares the app's words for updates, so it is bundled too.
await build({ ...common, platform: 'browser', target: 'chrome140', entryPoints: [path.join(here, 'static', 'tray.js')], outfile: path.join(out, 'app', 'tray.js') });

const updaterVersion = JSON.parse(await readFile(path.join(here, 'node_modules', 'electron-updater', 'package.json'), 'utf8')).version;
await writeFile(path.join(out, 'package.json'), JSON.stringify({ name: 'morrow', productName: 'Morrow', version, description: 'Morrow sorts your Gmail and writes drafts for you to review.', author: 'Joshua Mill', main: 'main.js', type: 'module', dependencies: { 'electron-updater': updaterVersion } }, null, 2));
execSync('npm install --omit=dev --no-audit --no-fund --loglevel=error', { cwd: out, stdio: 'inherit' });

// Google's sign-in for installed apps. The ID and its non-secret secret come from the environment
// at build time, so they are never stored in the repo.
const id = process.env.MORROW_DESKTOP_CLIENT_ID;
const secret = process.env.MORROW_DESKTOP_CLIENT_SECRET;
if (id && secret) await writeFile(path.join(out, 'google-client.json'), JSON.stringify({ clientId: id, clientSecret: secret }));
else console.warn('No MORROW_DESKTOP_CLIENT_ID / MORROW_DESKTOP_CLIENT_SECRET: this build cannot sign in to Google.');
console.log(`Built Morrow ${version} for Windows to desktop/build`);
