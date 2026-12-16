// Packs Morrow for Windows as a folder with Morrow.exe, then sets the Dawn icon and version on the
// exe with resedit (pure JavaScript, so no Windows tools are needed to build), and zips it.
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ResEdit from 'resedit';
import { createHash } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const { version } = JSON.parse(readFileSync(path.join(here, 'build', 'package.json'), 'utf8'));
rmSync(path.join(here, 'release'), { recursive: true, force: true });
execSync('npx electron-builder --win dir --x64 --config builder.json', { cwd: here, stdio: 'inherit' });

const dir = path.join(here, 'release', 'win-unpacked');
const exePath = path.join(dir, 'Morrow.exe');
const exe = ResEdit.NtExecutable.from(readFileSync(exePath), { ignoreCert: true });
const res = ResEdit.NtExecutableResource.from(exe);
const ico = ResEdit.Data.IconFile.from(readFileSync(path.join(here, 'icons', 'icon.ico')));
ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, ico.icons.map((i) => i.data));
const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0];
const [a, b, c] = version.split('.').map(Number);
vi.setFileVersion(a, b, c, 0, 1033);
vi.setProductVersion(a, b, c, 0, 1033);
vi.setStringValues({ lang: 1033, codepage: 1200 }, { ProductName: 'Morrow', FileDescription: 'Morrow', CompanyName: 'Joshua Mill', OriginalFilename: 'Morrow.exe', InternalName: 'Morrow', LegalCopyright: '' });
vi.outputToResourceEntries(res.entries);
res.outputResource(exe);
writeFileSync(exePath, Buffer.from(exe.generate()));

// The update file: just Morrow's own code, with its fingerprint for the release notes.
const asar = path.join(dir, 'resources', 'app.asar');
const updateFile = path.join(here, 'release', `app-${version}.asar`);
writeFileSync(updateFile, readFileSync(asar));
const sha = createHash('sha256').update(readFileSync(updateFile)).digest('hex');
writeFileSync(path.join(here, 'release', `app-${version}.sha256`), sha + '\n');

const zip = path.join(here, 'release', `Morrow-Windows-${version}.zip`);
execSync(`cd "${path.join(here, 'release')}" && rm -rf Morrow && mv win-unpacked Morrow && zip -qr -9 "${zip}" Morrow`);
console.log(`Packed ${path.relative(here, zip)}`);
