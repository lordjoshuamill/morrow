// Updates for Morrow for Windows. Morrow checks the public morrow-releases repo on GitHub, downloads
// a newer version of the app in the background and checks its fingerprint (SHA-256). Then the tray
// offers Restart to Update: Morrow quits, swaps in the new version and opens again.
// Only Morrow's own files change this way; a new Electron runtime still needs the full zip.
import crypto from 'node:crypto';

export const RELEASES = 'https://api.github.com/repos/lordjoshuamill/morrow-releases/releases/latest';

export function newer(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}

// What the latest release offers: its version, the app file and the fingerprint it must match.
export function pickRelease(rel) {
  const version = String(rel?.tag_name || '').replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  const asset = (rel.assets || []).find((a) => a.name === `app-${version}.asar`);
  const sha = String(rel.body || '').match(/sha256:\s*([a-f0-9]{64})/i)?.[1]?.toLowerCase();
  if (!asset || !sha) return null;
  const url = asset.browser_download_url;
  if (!/^https:\/\/github\.com\/lordjoshuamill\/morrow-releases\/releases\/download\//.test(url)) return null;
  return { version, url, sha, notes: String(rel.body || '').split('\n').filter((l) => !/sha256:/i.test(l)).join('\n').trim().slice(0, 600) };
}

export function makeUpdater({ current, fetchImpl = fetch, save, onReady = () => {}, log = () => {} }) {
  let ready = null;
  let busy = false;
  return {
    ready: () => ready,
    async check() {
      if (busy || ready) return ready;
      busy = true;
      try {
        const res = await fetchImpl(RELEASES, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Morrow-desktop' } });
        if (!res.ok) { log(`Update check answered ${res.status}`); return null; }
        const rel = pickRelease(await res.json());
        if (!rel || !newer(rel.version, current)) return null;
        const file = await fetchImpl(rel.url, { headers: { 'User-Agent': 'Morrow-desktop' } });
        if (!file.ok) { log(`Update download answered ${file.status}`); return null; }
        const buf = Buffer.from(await file.arrayBuffer());
        const got = crypto.createHash('sha256').update(buf).digest('hex');
        if (got !== rel.sha) { log('Update download did not match its fingerprint, so it was thrown away'); return null; }
        const path = await save(rel.version, buf);
        ready = { ...rel, path };
        onReady(ready);
        return ready;
      } catch (e) {
        log(`Update check failed: ${e.message}`);
        return null;
      } finally {
        busy = false;
      }
    },
  };
}

// The PowerShell that waits for Morrow to quit, swaps in the new app file and opens Morrow again.
export function swapScript({ pid, from, to, exe }) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  return [
    `$p = ${Number(pid)}`,
    'for ($i = 0; $i -lt 100 -and (Get-Process -Id $p -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 200 }',
    `Copy-Item -LiteralPath ${q(to)} -Destination (${q(to)} + '.old') -Force`,
    `Copy-Item -LiteralPath ${q(from)} -Destination ${q(to)} -Force`,
    `Start-Process -FilePath ${q(exe)}`,
  ].join('; ');
}
