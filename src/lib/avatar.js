// A round avatar: initials on a soft gradient picked from the address, so the same sender always
// gets the same colours. The account shows its Google photo, and companies show their logo.

const PAIRS = [
  ['#5e5ce6', '#0a84ff'], ['#0a84ff', '#64d2ff'], ['#30d158', '#34c759'], ['#ff9f0a', '#ff375f'],
  ['#bf5af2', '#5e5ce6'], ['#ff375f', '#ff9f0a'], ['#64d2ff', '#30d158'], ['#ac8e68', '#ff9f0a'],
];

export function initials(name = '', email = '') {
  const n = String(name || '').trim();
  if (n) {
    const words = n.split(/\s+/).filter((w) => /\p{L}/u.test(w));
    if (words.length) return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
  }
  const local = String(email || '').split('@')[0].replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return (local[0] || '?').toUpperCase();
}

export function avatarColors(seed = '') {
  let h = 0;
  for (const c of String(seed).toLowerCase()) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return PAIRS[h % PAIRS.length];
}

// The name to show: the one in Your voice, else the part of the address before the @.
export function displayName(settings = {}) {
  const n = String(settings.voice?.name || settings.profile?.name || '').trim();
  if (n) return n;
  const local = String(settings.account || '').split('@')[0];
  return local ? local.replace(/[._-]+/g, ' ').replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : '';
}

// With a Google photo the avatar shows it; if the photo can't load, the initials stay.
// Big mail providers, where an address belongs to one person and the domain says nothing about them.
const PERSONAL = /^(gmail|googlemail|yahoo|ymail|rocketmail|outlook|hotmail|live|msn|icloud|me|mac|aol|proton|protonmail|pm|gmx|mail|yandex|zoho|fastmail|hey|tutanota|tuta|qq|163|126|naver|rediffmail)\./i;
const NOT_A_PERSON = /^(no-?reply|do-?not-?reply|donotreply|noreply|notifications?|notify|alerts?|news(letters?)?|digest|marketing|promo(tions)?|updates?|support|team|hello|hi|info|billing|receipts?|accounts?|security|admin|system|mailer|services?|orders?|invoices?|feedback|community|welcome|product|announcements?|messages?|reminders?|mail)([._+-]|$)/i;
// Second-level names that sit under a country, as in bbc.co.uk.
const SLD = /^(co|com|org|net|ac|gov|edu|ltd|plc|or|ne|go)$/i;

// The company's own web address for a sender, such as aliexpress.com for em.aliexpress.com.
export function senderDomain(email = '') {
  const domain = String(email).toLowerCase().split('@')[1] || '';
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return '';
  const parts = domain.split('.');
  const keep = parts.length > 2 && parts[parts.length - 1].length === 2 && SLD.test(parts[parts.length - 2]) ? 3 : 2;
  const site = parts.slice(-keep).join('.');
  // Judge the company's own address, so mail.anthropic.com isn't mistaken for mail.com.
  return PERSONAL.test(site) ? '' : site;
}

// A company sends this: an app, a shop, a bank or its systems, not one person writing.
export function isCompanySender({ fromEmail = '', org = false, status = '' } = {}) {
  if (!senderDomain(fromEmail)) return false;
  return !!org || status === 'promotion' || NOT_A_PERSON.test(String(fromEmail).split('@')[0]);
}

// The company's logo, from Google's icon service, which answers 404 when it has none.
export const logoUrl = (domain, size = 64) => `https://t3.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&size=${size >= 64 ? 128 : 64}&url=${encodeURIComponent(`https://${domain}`)}`;

// Logos are kept on this computer once fetched, so they show without the internet and the
// icon service is asked about each company only once a month. A company with no logo is
// remembered for a week. Kept small: at most 300 companies, the oldest dropped first.
const LOGO_KEY = 'morrow.logos';
const LOGO_DAYS = 30;
const NO_LOGO_DAYS = 7;
const LOGO_MAX = 300;
const DAY_MS = 24 * 3600 * 1000;

function logoStore(store = globalThis.localStorage) {
  const read = () => { try { return JSON.parse(store?.getItem(LOGO_KEY) || '{}') || {}; } catch { return {}; } };
  return {
    get(domain, now = Date.now()) {
      const e = read()[domain];
      if (!e) return null;
      const days = e.data ? LOGO_DAYS : NO_LOGO_DAYS;
      return now - (e.at || 0) < days * DAY_MS ? e : null;
    },
    set(domain, data, now = Date.now()) {
      const all = read();
      all[domain] = { at: now, data: data || '' };
      const keys = Object.keys(all);
      if (keys.length > LOGO_MAX) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - LOGO_MAX).forEach((k) => delete all[k]);
      try { store?.setItem(LOGO_KEY, JSON.stringify(all)); } catch { /* Storage full or off: the logo still shows. */ }
    },
  };
}
export const logoCache = logoStore;

// Keeps a loaded logo as a small picture, when the icon service allows it to be read.
function keepLogo(doc, img, domain, cache) {
  try {
    const c = doc.createElement('canvas');
    const side = Math.min(128, img.naturalWidth || 128);
    c.width = side;
    c.height = side;
    c.getContext('2d').drawImage(img, 0, 0, side, side);
    cache.set(domain, c.toDataURL('image/png'));
  } catch { /* The service didn't allow reading it: the browser's own cache keeps it instead. */ }
}

export function avatarEl(doc, { name = '', email = '', size = 32, photo = '', logo = '', storage = globalThis.localStorage } = {}) {
  const [a, b] = avatarColors(email || name);
  const span = doc.createElement('span');
  span.className = 'avatar';
  span.setAttribute('aria-hidden', 'true');
  span.style.cssText = `--a:${a};--b:${b};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px`;
  span.textContent = initials(name, email);
  // What the avatar shows. It adds a class to itself once its picture loads, so redraws compare
  // this instead, and keep the drawn picture rather than load it again.
  span.setAttribute('data-sig', [size, name, email, photo, logo].join('|'));
  if (/^https:\/\//.test(photo)) {
    const img = doc.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    // Ask Google for a sharp copy at this size.
    img.src = photo.replace(/=s\d+(-c)?$/, '') + `=s${size * 2}-c`;
    img.addEventListener('load', () => span.classList.add('has-photo'));
    img.addEventListener('error', () => img.remove());
    span.append(img);
  } else if (logo) {
    // A company's logo sits on white, like Apple Mail's brand icons. If it can't load, the initials stay.
    const cache = logoStore(storage);
    const kept = cache.get(logo);
    if (kept && !kept.data) return span;
    const img = doc.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.className = 'logo';
    const shown = () => span.classList.add('has-logo');
    if (kept?.data) {
      img.addEventListener('load', shown);
      img.addEventListener('error', () => img.remove());
      img.src = kept.data;
    } else {
      // First ask in a way that lets Morrow keep a copy; if the service won't allow that, just show it.
      let readable = true;
      img.crossOrigin = 'anonymous';
      img.addEventListener('load', () => {
        if (img.naturalWidth < 16) { img.remove(); cache.set(logo, ''); return; }
        shown();
        if (readable) keepLogo(doc, img, logo, cache);
      });
      img.addEventListener('error', () => {
        if (readable) { readable = false; img.removeAttribute('crossorigin'); img.src = logoUrl(logo, size); return; }
        img.remove();
        cache.set(logo, '');
      });
      img.src = logoUrl(logo, size);
    }
    span.append(img);
  }
  return span;
}
