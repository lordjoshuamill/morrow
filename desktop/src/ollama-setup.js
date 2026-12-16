// Morrow for Windows: get Ollama for people who don't have it. If it's installed, start it.
// Otherwise download Ollama's own installer, make sure Ollama signed it, and open it, so the
// person sees Ollama's installer and finishes it there.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';

export const OLLAMA_SETUP_URL = 'https://ollama.com/download/OllamaSetup.exe';

export function installedOllama(env = process.env, exists = fs.existsSync) {
  const exe = path.join(env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama app.exe');
  return env.LOCALAPPDATA && exists(exe) ? exe : '';
}

// Reads Windows' verdict on the file's signature: it must be valid and the signer must be Ollama.
export function signedByOllama(out = '') {
  const [status = '', subject = ''] = String(out).trim().split(/\r?\n/);
  return status.trim() === 'Valid' && /O=Ollama\b|CN=Ollama\b/i.test(subject);
}

function checkSignature(file) {
  const cmd = `$s = Get-AuthenticodeSignature -LiteralPath $env:MORROW_FILE; $s.Status; $s.SignerCertificate.Subject`;
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { env: { ...process.env, MORROW_FILE: file }, windowsHide: true, timeout: 60000 },
    (err, stdout) => resolve(!err && signedByOllama(stdout))));
}

export function makeOllamaSetup({ fetchImpl, tempDir, openPath, progress = () => {}, platform = process.platform, env = process.env }) {
  let running = null;
  async function download() {
    const file = path.join(tempDir, 'OllamaSetup.exe');
    const res = await fetchImpl(OLLAMA_SETUP_URL);
    if (!res.ok || !res.body) throw new Error(`Ollama's download answered ${res.status}`);
    const total = Number(res.headers.get('content-length')) || 0;
    const out = fs.createWriteStream(file);
    let got = 0;
    let last = -1;
    try {
      for await (const chunk of res.body) {
        got += chunk.length;
        if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct !== last) { last = pct; progress({ status: 'downloading', percent: pct }); }
      }
    } finally {
      await new Promise((r) => out.end(r));
    }
    return file;
  }
  async function run() {
    if (platform !== 'win32') return { ok: false, error: 'This only works on Windows.' };
    const exe = installedOllama(env);
    if (exe) {
      spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
      progress({ status: 'starting' });
      return { ok: true, started: true };
    }
    progress({ status: 'downloading', percent: 0 });
    const file = await download();
    progress({ status: 'checking' });
    if (!(await checkSignature(file))) {
      fs.rmSync(file, { force: true });
      return { ok: false, error: "The downloaded installer isn't signed by Ollama, so Morrow deleted it. Get Ollama from ollama.com instead." };
    }
    progress({ status: 'installing' });
    const err = await openPath(file);
    if (err) return { ok: false, error: `Windows couldn't open Ollama's installer: ${err}` };
    return { ok: true, installing: true };
  }
  return {
    start: () => {
      running ||= run().catch((e) => ({ ok: false, error: `Morrow couldn't download Ollama: ${e.message}` })).finally(() => { running = null; });
      return running;
    },
  };
}
