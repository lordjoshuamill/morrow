// Showing an HTML email safely. The panel puts it in a sandboxed frame where no script can run,
// and a content security policy keeps every outside request off, pictures included, until the
// person asks for pictures for that one email. Anything that can run code or send data is removed
// from the HTML too, as a second guard.

const REMOTE = /<img\b[^>]*\b(?:src|srcset|data-src|data-original|data-lazy-src)\s*=\s*["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\/|\bbackground\s*=\s*["']?\s*(?:https?:)?\/\//i;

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

// A transparent picture that stands in for one that isn't loaded yet.
export const BLANK_IMG = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const LAZY = ['data-src', 'data-original', 'data-lazy-src', 'data-lazy', 'data-url'];
const isRemote = (u = '') => /^\s*(https?:)?\/\//i.test(u);
// "//cdn.example.com/a.png" means the sender's own scheme; in the frame it would point inside
// Morrow, so it becomes https.
const fixScheme = (u = '') => u.replace(/^(\s*)\/\//, '$1https://');
const fixSrcset = (v = '') => v.split(',').map((x) => fixScheme(x.trim())).join(', ');
const fixCssUrls = (css = '') => css.replace(/url\(\s*(["']?)\s*\/\//gi, 'url($1https://');

// Pictures: fix scheme-less links, bring in lazy-load sources (no script runs here to do it), and
// with pictures off, swap outside pictures for a blank stand-in so nothing shows as broken.
export function fixImages(doc, { images = false } = {}) {
  for (const img of doc.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    const lazy = LAZY.map((k) => img.getAttribute(k)).find((v) => v && isRemote(v));
    if (lazy && (!src || /^data:image\/(gif|png);base64,.{0,200}$/i.test(src) || /blank|spacer|placeholder|lazy/i.test(src))) img.setAttribute('src', lazy);
    const lazySet = img.getAttribute('data-srcset');
    if (lazySet && !img.getAttribute('srcset')) img.setAttribute('srcset', lazySet);
    if (img.getAttribute('src')) img.setAttribute('src', fixScheme(img.getAttribute('src')));
    if (img.getAttribute('srcset')) img.setAttribute('srcset', fixSrcset(img.getAttribute('srcset')));
    img.removeAttribute('loading');
    if (!images && (isRemote(img.getAttribute('src')) || isRemote(img.getAttribute('srcset') || ''))) {
      img.removeAttribute('srcset');
      img.setAttribute('src', BLANK_IMG);
      img.classList.add('m-off');
    }
  }
  for (const n of doc.querySelectorAll('[background]')) n.setAttribute('background', fixScheme(n.getAttribute('background')));
  for (const n of doc.querySelectorAll('[style]')) n.setAttribute('style', fixCssUrls(n.getAttribute('style')));
  for (const n of doc.querySelectorAll('style')) n.textContent = fixCssUrls(n.textContent);
  return doc;
}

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
img.m-off { background: #f2f2f5; border-radius: 4px; }
a { color: #0071e3; }
`;

// The whole document for the frame's srcdoc.
export function emailDocument(doc, { images = false } = {}) {
  sanitizeEmailDoc(doc);
  fixImages(doc, { images });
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
