// Build a reply draft as a raw RFC 2822 message for the Gmail drafts API.
// This module only builds drafts. Nothing in Morrow ever sends mail.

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

export function buildReplyRaw({ to, subject, inReplyTo, references, body }) {
  const refs = cleanHeader([references, inReplyTo].filter(Boolean).join(' '));
  const lines = [
    `To: ${cleanHeader(to)}`,
    `Subject: ${encodeWord(replySubject(subject))}`,
    inReplyTo && `In-Reply-To: ${cleanHeader(inReplyTo)}`,
    refs && `References: ${refs}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    utf8ToBase64(String(body).replace(/\r?\n/g, '\r\n')).replace(/.{76}/g, '$&\r\n'),
  ].filter((l) => l !== undefined && l !== null && l !== false);
  return toBase64Url(lines.join('\r\n'));
}
