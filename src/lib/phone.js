// Phone link: Morrow for iPhone can use Morrow for Windows as its AI and see its sorted list.
// Morrow for Windows answers on PHONE_PORT, only when Phone link is on in Settings, only with the
// key from the pairing code, only from a private address (Tailscale, your own Wi-Fi or this
// computer) and never from a web page. The phone sends an email and how to read it; the computer's
// own AI (Ollama, an online AI or Claude) answers. Nothing here can send, delete or forward mail.
export const PHONE_PORT = 47824;
export const PAIR_PREFIX = 'morrow://pair?';
const KEY = /^[0-9a-f]{64}$/;
const MODES = new Set(['sort', 'summarize', 'translate', 'draft', 'redraft', 'agent', 'ask']);
// The link sends Morrow's list both ways, which can be bigger than one email.
export const MAX_PHONE_BODY = 4 * 1024 * 1024;

// The text in the QR code: every address the computer can be reached at, the port, the key and
// the computer's name. The phone tries the addresses in order.
export function pairingText({ hosts = [], port = PHONE_PORT, key = '', name = '' } = {}) {
  const p = new URLSearchParams({ h: hosts.filter(Boolean).join(','), p: String(port), k: key });
  if (name) p.set('n', String(name).slice(0, 60));
  return `${PAIR_PREFIX}${p}`;
}

const goodHost = (h) => /^(\d{1,3}\.){3}\d{1,3}$/.test(h) ? remoteAllowed(h) : /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(ts\.net|local)$/i.test(h);

export function parsePairing(text = '') {
  const t = String(text).trim();
  if (!t.startsWith(PAIR_PREFIX)) return null;
  const p = new URLSearchParams(t.slice(PAIR_PREFIX.length));
  const key = p.get('k') || '';
  const hosts = (p.get('h') || '').split(',').map((h) => h.trim()).filter(goodHost).slice(0, 6);
  const port = Number(p.get('p') || PHONE_PORT);
  if (!KEY.test(key) || !hosts.length || !(port > 1024 && port < 65536)) return null;
  return { hosts, port, key, name: (p.get('n') || '').slice(0, 60) };
}

// Tailscale (100.64.0.0/10 and fd7a:115c:a1e0::/48), private Wi-Fi ranges and this computer.
export function remoteAllowed(addr = '') {
  let a = String(addr).toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1' || a.startsWith('fd7a:115c:a1e0:')) return true;
  const m = a.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [x, y] = [Number(m[1]), Number(m[2])];
  if ([x, y, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  return x === 127 || x === 10 || (x === 100 && y >= 64 && y <= 127) || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168);
}

// Constant-time compare, so the key can't be guessed a letter at a time.
function same(a = '', b = '') {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function phoneAllowed({ remote, origin, auth } = {}, key = '') {
  if (!KEY.test(key) || origin) return false;
  if (!remoteAllowed(remote)) return false;
  const m = String(auth || '').match(/^Bearer ([0-9a-f]{64})$/);
  return !!m && same(m[1], key);
}

// What the computer's AI may be asked. Lists and steps are cut short so one call stays small.
export function cleanOpts(opts = {}) {
  const o = typeof opts === 'object' && opts ? opts : {};
  const mode = MODES.has(o.mode) ? o.mode : 'sort';
  const out = { mode };
  for (const k of ['question', 'instruction', 'previousDraft']) if (typeof o[k] === 'string') out[k] = o[k].slice(0, 4000);
  for (const k of ['now', 'stepsLeft']) if (Number.isFinite(o[k])) out[k] = o[k];
  for (const k of ['items', 'history', 'steps', 'tools', 'known']) if (Array.isArray(o[k])) out[k] = o[k].slice(0, 80);
  if (o.tags && typeof o.tags === 'object') out.tags = o.tags;
  for (const k of ['plain', 'looseJson', 'retry', 'strong']) if (o[k]) out[k] = true;
  return out;
}

export function cleanEmail(e = {}) {
  const pick = ['id', 'threadId', 'from', 'fromName', 'fromEmail', 'replyTo', 'to', 'cc', 'subject', 'date', 'snippet', 'body', 'listUnsubscribe', 'listId', 'precedence', 'autoSubmitted', 'internalDate'];
  const out = {};
  for (const k of pick) if (e && e[k] != null) out[k] = typeof e[k] === 'string' ? e[k].slice(0, k === 'body' ? 20000 : 2000) : e[k];
  out.labelIds = Array.isArray(e?.labelIds) ? e.labelIds.slice(0, 30).map(String) : [];
  return out;
}

// kit: { hello(), decide(email, opts), list({ limit }), linkPull(body), linkPush(body) }, each async. Returns { status, body }.
export function makePhone(kit) {
  return async function handle(method, path, body) {
    try {
      if (path === '/phone/hello' && method === 'GET') return { status: 200, body: await kit.hello() };
      if (path === '/phone/list' && method === 'GET') return { status: 200, body: await kit.list({ limit: 300 }) };
      // Link: the phone and this computer share what you did in either (see link.js).
      if (path === '/phone/link/pull' && method === 'POST' && kit.linkPull) return { status: 200, body: await kit.linkPull(body || {}, 'iPhone') };
      if (path === '/phone/link/push' && method === 'POST' && kit.linkPush) return { status: 200, body: await kit.linkPush(body || {}, 'iPhone') };
      if (path === '/phone/decide' && method === 'POST') {
        const d = await kit.decide(cleanEmail(body?.email), cleanOpts(body?.opts));
        return { status: 200, body: d };
      }
      return { status: 404, body: { error: 'Not found' } };
    } catch (e) {
      return { status: Number(e?.status) >= 400 && Number(e?.status) < 600 ? Number(e.status) : 500, body: { error: String(e?.message || e).slice(0, 300), code: e?.code || '' } };
    }
  };
}
