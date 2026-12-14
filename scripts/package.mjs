// Builds dist/ and zips it for the Chrome Web Store.
// The store assigns its own extension ID, so the fixed "key" used for unpacked installs is left out.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync } from 'node:fs';

execFileSync('node', ['scripts/build.mjs'], { stdio: 'inherit' });
const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
delete manifest.key;
const out = 'store/build';
rmSync(out, { recursive: true, force: true });
cpSync('dist', out, { recursive: true });
writeFileSync(`${out}/manifest.json`, JSON.stringify(manifest, null, 2));
mkdirSync('store', { recursive: true });
const zip = `store/morrow-${manifest.version}.zip`;
rmSync(zip, { force: true });
execFileSync('python3', ['-I', '-m', 'zipfile', '-c', `../${zip.split('/').pop()}`, '.'], { cwd: out });
rmSync(out, { recursive: true, force: true });
console.log(`Packed ${zip}`);
