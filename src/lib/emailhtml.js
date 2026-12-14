// Showing an HTML email safely. The panel puts it in a sandboxed frame where no script can run,
// and a content security policy keeps every outside request off, pictures included, until the
// person asks for pictures for that one email. Anything that can run code or send data is removed
// from the HTML too, as a second guard.

const REMOTE = /<img\b[^>]*\bsrc\s*=\s*["']?\s*https?:|url\(\s*["']?\s*https?:|\bbackground\s*=\s*["']?\s*https?:/i;

// True when the email has pictures that would load from the sender's server.
export const hasRemoteImages = (html = '') => REMOTE.test(String(html));

// The policy for the frame. Pictures and fonts from outside load only when the person asks.
export function emailCsp(images = false) {
  const outside = images ? ' https: http:' : '';
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    `img-src data: cid:${outside}`,
    `font-src data:${outside}`,
    "form-action 'none'",
  ].join('; ');
}

const DROP = 'script, iframe, frame, frameset, object, embed, applet, form, input, button, select, textarea, link, meta, base, portal, audio, video, source, track';
const BAD_URL = /^\s*(javascript|vbscript|data:text\/html)/i;

// Clean a parsed email document in place.
export function sanitizeEmailDoc(doc) {
  doc.querySelectorAll(DROP).forEach((n) => n.remove());
  for (const n of doc.querySelectorAll('*')) {
    for (const { name, value } of [...n.attributes]) {
      const k = name.toLowerCase();
      if (k.startsWith('on') || k === 'ping' || k === 'formaction' || k === 'srcdoc' || k === 'http-equiv') n.removeAttribute(name);
      else if ((k === 'href' || k === 'src' || k === 'xlink:href' || k === 'action') && BAD_URL.test(value)) n.removeAttribute(name);
    }
    if (n.tagName === 'A') {
      n.setAttribute('target', '_blank');
      n.setAttribute('rel', 'noopener noreferrer');
    }
  }
  return doc;
}

const FRAME_STYLE = `
html { background: #fff; color-scheme: light; }
body { margin: 0; padding: 16px; color: #1d1d1f; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; overflow-wrap: anywhere; }
img { max-width: 100%; height: auto; }
a { color: #0071e3; }
`;

// The whole document for the frame's srcdoc.
export function emailDocument(doc, { images = false } = {}) {
  sanitizeEmailDoc(doc);
  const meta = doc.createElement('meta');
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', emailCsp(images));
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  const base = doc.createElement('base');
  base.setAttribute('target', '_blank');
  const style = doc.createElement('style');
  style.textContent = FRAME_STYLE;
  doc.head.prepend(meta, charset, base, style);
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}
