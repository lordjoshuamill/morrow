// Reading the files attached to an email, so the summary and the draft know what is in them.
// PDF, Word, Excel, plain text and CSV. The text goes to the AI with the email and nowhere else.
// Files are read in memory and never saved. Anything that can't be read cleanly is left out.
import { b64urlToBytes } from './mime.js';

export const MAX_FILES = 3;
export const MAX_FILE_BYTES = 6_000_000;
export const MAX_CHARS = 3000;

const TEXTUAL = /^(text\/(plain|csv|markdown|tab-separated-values)|application\/csv)$/i;
const ext = (name = '') => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';

export function kindOf(mime = '', filename = '') {
  const e = ext(filename);
  if (/pdf/i.test(mime) || e === 'pdf') return 'pdf';
  if (/wordprocessingml/i.test(mime) || e === 'docx') return 'docx';
  if (/spreadsheetml/i.test(mime) || e === 'xlsx') return 'xlsx';
  if (TEXTUAL.test(mime) || ['txt', 'csv', 'md', 'tsv'].includes(e)) return 'text';
  return '';
}

// The attached files of a Gmail message payload: name, type, size and where to fetch them.
// Pictures inside the email (with a Content-ID) are not attachments.
export function listAttachments(payload, out = []) {
  if (!payload) return out;
  const name = payload.filename || '';
  if (name && kindOf(payload.mimeType, name)) {
    out.push({ name: name.slice(0, 160), mime: payload.mimeType || '', size: payload.body?.size || 0, attachmentId: payload.body?.attachmentId || '', data: payload.body?.data || '' });
  }
  for (const p of payload.parts || []) listAttachments(p, out);
  return out;
}

async function inflate(bytes, format) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const latin1 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return s;
};

// ---------- PDF ----------

// A PDF string literal "(Hello \(world\))" -> "Hello (world)".
function pdfString(s) {
  return s.replace(/\\(\d{1,3}|.)/gs, (_, c) => {
    if (/^\d/.test(c)) return String.fromCharCode(parseInt(c, 8));
    return { n: '\n', r: '', t: ' ', b: '', f: '', '(': '(', ')': ')', '\\': '\\', '\n': '' }[c] ?? c;
  });
}

// Text shown by one page's drawing commands: (..) Tj, [(..) -20 (..)] TJ, and ' and " moves.
export function pdfTextOps(content) {
  const out = [];
  const re = /\[((?:\((?:\\.|[^\\)])*\)|[^\]])*)\]\s*TJ|\(((?:\\.|[^\\)])*)\)\s*(?:Tj|'|")|(T\*|\b(?:ET|Td|TD)\b)/gs;
  let line = '';
  for (const m of content.matchAll(re)) {
    if (m[1] != null) {
      for (const part of m[1].matchAll(/\(((?:\\.|[^\\)])*)\)|(-?\d+(?:\.\d+)?)/gs)) {
        if (part[1] != null) line += pdfString(part[1]);
        else if (Number(part[2]) < -200) line += ' ';
      }
    } else if (m[2] != null) line += pdfString(m[2]);
    else if (line) {
      out.push(line);
      line = '';
    }
  }
  if (line) out.push(line);
  return out.join('\n');
}

export async function pdfText(bytes) {
  const raw = latin1(bytes);
  const parts = [];
  const re = /<<((?:(?!>>\s*stream)[\s\S]){0,2000})>>\s*stream\r?\n/g;
  let m;
  while ((m = re.exec(raw)) && parts.join('').length < MAX_CHARS * 4) {
    const dict = m[1];
    const start = m.index + m[0].length;
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    re.lastIndex = end;
    if (/\/(Subtype\s*\/Image|Type\s*\/XObject|Length1|FontFile)/.test(dict)) continue;
    let stop = end;
    while (stop > start && (bytes[stop - 1] === 10 || bytes[stop - 1] === 13)) stop -= 1;
    let body = bytes.subarray(start, stop);
    try {
      if (/FlateDecode/.test(dict)) body = await inflate(body, 'deflate');
      else if (/\/Filter/.test(dict)) continue;
    } catch { continue; }
    const text = pdfTextOps(latin1(body));
    if (text.trim()) parts.push(text);
  }
  return parts.join('\n');
}

// ---------- Word and Excel (zip files) ----------

// Finds one file inside a zip by name and returns its bytes.
export async function unzipOne(bytes, wanted) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  for (let n = 0; n < count && p + 46 <= bytes.length; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) return null;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (name === wanted) {
      const lNameLen = view.getUint16(local + 26, true);
      const lExtraLen = view.getUint16(local + 28, true);
      const data = bytes.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + size);
      if (method === 0) return data;
      if (method === 8) return inflate(data, 'deflate-raw');
      return null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

const xmlText = (xml) => xml
  .replace(/<\/w:p>|<w:br\/>|<\/si>|<w:tab\/>/g, (t) => (t === '<w:tab/>' ? ' ' : '\n'))
  .replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

export async function docxText(bytes) {
  const xml = await unzipOne(bytes, 'word/document.xml');
  return xml ? xmlText(new TextDecoder().decode(xml)) : '';
}

export async function xlsxText(bytes) {
  const xml = await unzipOne(bytes, 'xl/sharedStrings.xml');
  return xml ? xmlText(new TextDecoder().decode(xml)).split('\n').filter(Boolean).join(' | ') : '';
}

// ---------- Putting it together ----------

// Most of the text should be letters, numbers and ordinary punctuation, or it was misread.
export function readable(text = '') {
  const t = String(text).replace(/\s+/g, ' ').trim();
  if (t.length < 8) return false;
  const good = (t.match(/[\p{L}\p{N}\s.,:;'"()$€£%/@&+\-–—!?#*]/gu) || []).length;
  return good / t.length > 0.85;
}

export async function fileText(bytes, mime, name) {
  const kind = kindOf(mime, name);
  let text = '';
  if (kind === 'text') text = new TextDecoder('utf-8').decode(bytes);
  else if (kind === 'pdf') text = await pdfText(bytes);
  else if (kind === 'docx') text = await docxText(bytes);
  else if (kind === 'xlsx') text = await xlsxText(bytes);
  text = String(text).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return readable(text) ? text : '';
}

// The text of an email's attached files, for the AI: [{ name, text }], at most MAX_CHARS in all.
export async function attachmentTexts(gmail, msgId, files = [], { maxChars = MAX_CHARS } = {}) {
  const out = [];
  let left = maxChars;
  for (const f of files.filter((x) => !x.size || x.size <= MAX_FILE_BYTES).slice(0, MAX_FILES)) {
    if (left < 200) break;
    try {
      let data = f.data;
      if (!data && f.attachmentId && gmail.getAttachment) data = (await gmail.getAttachment(msgId, f.attachmentId))?.data || '';
      if (!data) continue;
      const text = await fileText(b64urlToBytes(data), f.mime, f.name);
      if (!text) continue;
      const cut = text.slice(0, left);
      out.push({ name: f.name, text: cut });
      left -= cut.length;
    } catch { /* A file that can't be read is left out. */ }
  }
  return out;
}
