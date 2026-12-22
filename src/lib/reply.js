// Build a reply draft as a raw RFC 2822 message for the Gmail drafts API.
// This module only builds messages. Sending is in send.js, and only for the user's own press of Send.

export const cleanHeader = (v = '') => String(v).replace(/[\r\n]+/g, ' ').trim();

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export const toBase64Url = (str) => utf8ToBase64(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function encodeWord(s) {
  const clean = cleanHeader(s);
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${utf8ToBase64(clean)}?=`;
}

export function replySubject(subject = '') {
  const s = cleanHeader(subject);
  return /^re:/i.test(s) ? s : `Re: ${s}`;
}

// "Ada <ada@x.com>, b@y.com; c@z.com" -> [{ name, email }]. Commas in quoted names stay put.
// Says which part it can't read, so a typo is caught before anything goes out.
export const MAX_RECIPIENTS = 50;
const ADDRESS = /^[^\s@<>()[\]",;:\\]+@[^\s@<>()[\]",;:\\]+\.[^\s@<>()[\]",;:\\.]{2,}$/;
export function parseRecipients(text = '') {
  const parts = [];
  let cur = '';
  let quoted = false;
  for (const ch of String(text || '')) {
    if (ch === '"') quoted = !quoted;
    if (/[,;\n]/.test(ch) && !quoted) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  const out = new Map();
  for (const part of parts.map((p) => p.trim()).filter(Boolean)) {
    const m = part.match(/^(.*?)<([^<>]+)>$/);
    const email = (m ? m[2] : part).trim();
    if (!ADDRESS.test(email)) throw new Error(`“${part.slice(0, 80)}” is not an email address`);
    const name = m ? cleanHeader(m[1]).replace(/["\\]/g, '').trim() : '';
    if (!out.has(email.toLowerCase())) out.set(email.toLowerCase(), { name, email: email.toLowerCase() });
  }
  if (out.size > MAX_RECIPIENTS) throw new Error(`That is more than ${MAX_RECIPIENTS} people. Send it from Gmail.`);
  return [...out.values()];
}
export const formatRecipients = (list = []) => list.map(({ name, email }) => (!name ? email : `${/^[\x20-\x7e]*$/.test(name) ? `"${name}"` : encodeWord(name.slice(0, 40))} <${email}>`)).join(', ');

export const buildReplyRaw = (m) => buildMailRaw({ ...m, subject: replySubject(m.subject) });

export function buildMailRaw({ to, cc, subject = '', inReplyTo, references, body = '' }) {
  const refs = cleanHeader([references, inReplyTo].filter(Boolean).join(' '));
  const head = [
    to && `To: ${cleanHeader(to)}`,
    cc && `Cc: ${cleanHeader(cc)}`,
    `Subject: ${encodeWord(subject)}`,
    inReplyTo && `In-Reply-To: ${cleanHeader(inReplyTo)}`,
    refs && `References: ${refs}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ].filter(Boolean);
  return toBase64Url([...head, '', utf8ToBase64(String(body).replace(/\r?\n/g, '\r\n')).replace(/.{76}/g, '$&\r\n')].join('\r\n'));
}
