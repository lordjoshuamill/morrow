// Morrow on your computer, through Phone link: a pairing code from Morrow for Windows gives the
// addresses, the port and the key. The phone tries each address and keeps the one that answers.
import { parsePairing } from '../../../src/lib/phone.js';

export class PcError extends Error {
  constructor(message, code = 'pc', status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function call(base, key, path, { method = 'GET', body, timeout = 6000 } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    const j = await res.json().catch(() => ({}));
    if (res.status === 401) throw new PcError('Your computer didn’t accept this phone. Scan the code in Morrow for Windows again.', 'bad_key', 401);
    if (!res.ok) throw new PcError(j?.error || `Your computer answered ${res.status}`, j?.code || 'http', res.status);
    return j;
  } catch (e) {
    if (e instanceof PcError) throw e;
    throw new PcError('Couldn’t reach Morrow on your computer. Check that it is on, with Tailscale or the same Wi-Fi.', 'offline');
  } finally {
    clearTimeout(t);
  }
}

export function makePc(pairing, { onBase = () => {} } = {}) {
  const p = typeof pairing === 'string' ? parsePairing(pairing) : pairing;
  if (!p) return null;
  let base = p.base || '';
  const bases = () => [...new Set([base, ...p.hosts.map((h) => `http://${h}:${p.port}`)].filter(Boolean))];
  async function find() {
    let last;
    for (const b of bases()) {
      try {
        const hello = await call(b, p.key, '/phone/hello', { timeout: 4000 });
        if (b !== base) { base = b; onBase(b); }
        return hello;
      } catch (e) {
        last = e;
        if (e.code === 'bad_key') throw e;
      }
    }
    throw last || new PcError('Couldn’t reach Morrow on your computer.', 'offline');
  }
  async function withBase(fn) {
    if (!base) await find();
    try {
      return await fn(base);
    } catch (e) {
      if (e.code !== 'offline') throw e;
      await find();
      return fn(base);
    }
  }
  return {
    name: p.name,
    hello: find,
    list: () => withBase((b) => call(b, p.key, '/phone/list', { timeout: 10000 })),
    // A computer with Ollama and no graphics card can take a minute or two for Ask, and a model on Modal
    // that was asleep takes a minute or more to wake up.
    decide: (email, opts) => withBase((b) => call(b, p.key, '/phone/decide', { method: 'POST', body: { email, opts }, timeout: 420000 })),
    // Link: share what you did on the phone and on the computer (see src/lib/link.js).
    linkPull: (body) => withBase((b) => call(b, p.key, '/phone/link/pull', { method: 'POST', body, timeout: 30000 })),
    linkPush: (body) => withBase((b) => call(b, p.key, '/phone/link/push', { method: 'POST', body, timeout: 30000 })),
  };
}
