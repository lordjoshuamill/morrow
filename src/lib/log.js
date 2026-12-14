// Morrow's own log, kept on this computer so the person can copy or download it when something
// goes wrong. It records what Morrow did and what failed, never what emails say: no subjects,
// bodies or drafts. Addresses, tokens and keys are masked before anything is written.

export const LOG_KEY = 'logs';
export const LOG_MAX = 400;
const DETAIL_MAX = 600;

// Masks anything private that could ride along in an error message.
export function redact(text = '') {
  return String(text)
    .replace(/Bearer\s+[\w.~+/-]+=*/gi, 'Bearer [token]')
    .replace(/\bya29\.[\w.-]+/g, '[token]')
    .replace(/\bsk-ant-[\w-]+/g, '[api key]')
    .replace(/([?&#](?:access_token|code|key|token)=)[^&#\s]+/gi, '$1[hidden]')
    .replace(/\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, '$1…@$2');
}

const clip = (v) => {
  const s = typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })();
  return redact(s).slice(0, DETAIL_MAX);
};

// One entry: { t, level, where, msg, detail }.
export function entry(level, where, msg, detail, t = Date.now()) {
  const e = { t, level, where: String(where || '').slice(0, 24), msg: redact(String(msg || '')).slice(0, 300) };
  if (detail !== undefined && detail !== null && detail !== '') e.detail = clip(detail);
  return e;
}

export const addEntries = (logs = [], entries = []) => [...(Array.isArray(logs) ? logs : []), ...entries].slice(-LOG_MAX);

// The log as plain text, newest last, with a short header about this copy of Morrow.
export function formatLogs(logs = [], info = {}) {
  const head = [
    `Morrow ${info.version || ''} logs, copied ${new Date(info.now || Date.now()).toISOString()}`,
    info.browser ? `Browser: ${info.browser}` : '',
    info.ai ? `AI: ${info.ai}` : '',
    info.extra || '',
    'Email subjects, text and drafts are never logged. Addresses are shortened.',
    '',
  ].filter((l, i, a) => l || i === a.length - 1);
  const lines = (logs || []).map((e) => {
    const time = new Date(e.t).toISOString().replace('T', ' ').slice(0, 19);
    return `${time} ${String(e.level).toUpperCase().padEnd(5)} [${e.where}] ${e.msg}${e.detail ? ` | ${e.detail}` : ''}`;
  });
  return [...head, ...(lines.length ? lines : ['(no entries yet)'])].join('\n');
}

// A writer for one part of the extension. Writes are batched so a busy sort doesn't hammer storage.
export function makeLogger(where, storage = globalThis.chrome?.storage?.local) {
  let queue = [];
  let timer = null;
  const flush = async () => {
    timer = null;
    if (!queue.length || !storage) return;
    const batch = queue;
    queue = [];
    try {
      const { [LOG_KEY]: logs = [] } = await storage.get(LOG_KEY);
      await storage.set({ [LOG_KEY]: addEntries(logs, batch) });
    } catch { /* logging must never break Morrow */ }
  };
  const write = (level) => (msg, detail) => {
    queue.push(entry(level, where, msg, detail));
    if (level === 'error') {
      clearTimeout(timer);
      return flush();
    }
    timer ||= setTimeout(flush, 800);
  };
  return { info: write('info'), warn: write('warn'), error: write('error'), flush };
}

// Errors nobody caught, in a page or the service worker.
export function catchUncaught(target, log) {
  target.addEventListener?.('error', (e) => {
    const text = String(e.message || e.error?.message || e);
    // Browsers report this harmless layout notice as an error; logging it would only add noise.
    if (/ResizeObserver loop/.test(text)) return;
    log.error('Uncaught error', `${text} @ ${e.filename || ''}:${e.lineno || ''}`);
  });
  target.addEventListener?.('unhandledrejection', (e) => log.error('Unhandled rejection', e.reason?.stack || e.reason?.message || String(e.reason)));
}
