// A round avatar for the account: initials on a soft gradient picked from the address, so the
// same account always gets the same colours. No photo is fetched, so nothing extra is shared.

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
export function avatarEl(doc, { name = '', email = '', size = 32, photo = '' } = {}) {
  const [a, b] = avatarColors(email || name);
  const span = doc.createElement('span');
  span.className = 'avatar';
  span.setAttribute('aria-hidden', 'true');
  span.style.cssText = `--a:${a};--b:${b};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.4)}px`;
  span.textContent = initials(name, email);
  if (/^https:\/\//.test(photo)) {
    const img = doc.createElement('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    // Ask Google for a sharp copy at this size.
    img.src = photo.replace(/=s\d+(-c)?$/, '') + `=s${size * 2}-c`;
    img.addEventListener('load', () => span.classList.add('has-photo'));
    img.addEventListener('error', () => img.remove());
    span.append(img);
  }
  return span;
}
