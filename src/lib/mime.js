// Turn a Gmail API message (format=full) into a small, plain object.

export function b64urlToBytes(data = '') {
  const b64 = data.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64urlToString(data) {
  return new TextDecoder('utf-8').decode(b64urlToBytes(data));
}

export function header(payload, name) {
  const h = (payload?.headers || []).find((x) => x.name.toLowerCase() === name.toLowerCase());
  return h ? h.value : '';
}

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
  zwnj: '', zwj: '', shy: '', lrm: '', rlm: '',
  ndash: '–', mdash: '—', hellip: '…', bull: '•', middot: '·',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»',
  copy: '©', reg: '®', trade: '™', deg: '°', times: '×', divide: '÷',
  euro: '€', pound: '£', yen: '¥', cent: '¢',
};

// Gmail's snippets and some plain-text emails carry HTML codes like &#39; and &zwnj;.
export function decodeEntities(text = '') {
  return String(text).replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

// Characters that show nothing. Marketing mail pads its preview text with hundreds of them.
// The joiner used inside emoji (U+200D) is kept.
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u2064\u206a-\u206f\u3164\ufeff\uffa0]/g;

// Readable text: codes decoded, invisible padding gone, runs of spaces and blank lines tidied.
export function cleanText(text = '') {
  return decodeEntities(text)
    .replace(INVISIBLE, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function htmlToText(html = '') {
  return cleanText(html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ''));
}

function findPart(part, mime) {
  if (!part) return null;
  if (part.mimeType === mime && part.body?.data) return part;
  for (const p of part.parts || []) {
    const hit = findPart(p, mime);
    if (hit) return hit;
  }
  return null;
}

export function extractBody(payload) {
  const plain = findPart(payload, 'text/plain');
  if (plain) return cleanText(b64urlToString(plain.body.data));
  const html = findPart(payload, 'text/html');
  if (html) return htmlToText(b64urlToString(html.body.data));
  return '';
}

// The email's own HTML, when it has one, for the panel's sandboxed view.
export function extractHtml(payload) {
  const html = findPart(payload, 'text/html');
  return html ? b64urlToString(html.body.data) : '';
}

// Split a reply from the quoted history under it: { main, earlier }.
export function splitQuoted(text = '') {
  const lines = String(text).split(/\r?\n/);
  const cut = lines.findIndex(
    (l, i) =>
      /^On .+wrote:\s*$/.test(l.trim()) ||
      /^-{2,}\s*Original Message\s*-{2,}/i.test(l.trim()) ||
      (/^>/.test(l) && lines.slice(i, i + 3).every((x) => /^>/.test(x) || !x.trim()))
  );
  if (cut <= 0) return { main: lines.join('\n').trim(), earlier: '' };
  return { main: lines.slice(0, cut).join('\n').trim(), earlier: lines.slice(cut).join('\n').trim() };
}

// Drop the quoted history under a reply so we don't pay to read it again.
export const trimQuoted = (text = '') => splitQuoted(text).main;

export function parseAddress(value = '') {
  const m = value.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
  return { name: '', email: value.trim().toLowerCase() };
}

export function parseMessage(msg) {
  const p = msg.payload || {};
  const from = header(p, 'From');
  return {
    id: msg.id,
    threadId: msg.threadId,
    labelIds: msg.labelIds || [],
    from,
    fromName: parseAddress(from).name || parseAddress(from).email,
    fromEmail: parseAddress(from).email,
    replyTo: header(p, 'Reply-To'),
    to: header(p, 'To'),
    cc: header(p, 'Cc'),
    subject: cleanText(header(p, 'Subject')) || '(no subject)',
    date: header(p, 'Date'),
    messageId: header(p, 'Message-ID') || header(p, 'Message-Id'),
    references: header(p, 'References'),
    listUnsubscribe: header(p, 'List-Unsubscribe'),
    precedence: header(p, 'Precedence'),
    autoSubmitted: header(p, 'Auto-Submitted'),
    listId: header(p, 'List-Id'),
    feedbackId: header(p, 'Feedback-ID'),
    githubReason: header(p, 'X-GitHub-Reason'),
    snippet: cleanText(msg.snippet || ''),
    body: trimQuoted(extractBody(p)),
    internalDate: Number(msg.internalDate || 0),
  };
}

// "A <a@x.com>, b@y.com" -> ['a@x.com', 'b@y.com']. Commas inside quoted names are kept together.
export function splitAddresses(value = '') {
  const out = [];
  let cur = '';
  let quoted = false;
  for (const ch of String(value)) {
    if (ch === '"') quoted = !quoted;
    if (ch === ',' && !quoted) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((a) => parseAddress(a).email).filter((e) => e.includes('@'));
}
