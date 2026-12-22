import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nodeBundle } from '../build-options.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// The Phone link's QR code package calls require('fs'). Bundled the way the main process is, it
// must still load and run, or Morrow for Windows can't start.
test('packages that call require still load inside the bundled main process', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'morrow-bundle-'));
  const entry = path.join(dir, 'entry.mjs');
  await writeFile(entry, "import QRCode from 'qrcode';\nexport const url = await QRCode.toDataURL('morrow://pair?x=1');\n");
  const out = path.join(dir, 'out.mjs');
  await build({ ...nodeBundle(), entryPoints: [entry], outfile: out, nodePaths: [path.join(here, '..', 'node_modules')] });
  const mod = await import(pathToFileURL(out).href);
  assert.match(mod.url, /^data:image\/png;base64,/);
});
