// Newsletter clean-up: who sends the most bulk mail, with the way out each sender offers.

// "<https://x/unsub?id=1>, <mailto:leave@x.example?subject=unsubscribe>" -> { url, mailto, subject }
export function parseUnsubscribe(header = '') {
  const out = {};
  for (const m of String(header).matchAll(/<([^>]+)>/g)) {
    const v = m[1].trim();
    if (!out.url && /^https:\/\//i.test(v)) out.url = v.slice(0, 2000);
    else if (!out.mailto && /^mailto:/i.test(v)) {
      const [addr, query = ''] = v.slice(7).split('?');
      const email = decodeURIComponent(addr).trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        out.mailto = email;
        const subject = new URLSearchParams(query).get('subject');
        if (subject) out.subject = subject.slice(0, 120);
      }
    }
  }
  return out.url || out.mailto ? out : null;
}

// A Gmail compose window addressed to the unsubscribe address. It only opens a draft: the person sends it.
export const unsubscribeCompose = (u) =>
  `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(u.mailto)}&su=${encodeURIComponent(u.subject || 'unsubscribe')}`;

const DAY = 864e5;

// Senders of bulk mail in the last `days`, most mail first.
export function newsletterSenders(items = [], { now = Date.now(), days = 30 } = {}) {
  const by = new Map();
  for (const i of items) {
    if (!i?.unsub || i.skipped || (i.date || i.at || 0) < now - days * DAY) continue;
    const key = String(i.fromEmail || i.from || '').toLowerCase();
    if (!key) continue;
    const g = by.get(key) || { key, name: i.from || i.fromEmail, email: i.fromEmail || '', count: 0, last: 0, ids: [], unsub: null, inInbox: 0 };
    g.count += 1;
    g.ids.push(i.id);
    if (!i.archived && !i.done) g.inInbox += 1;
    if ((i.date || i.at) > g.last) {
      g.last = i.date || i.at;
      g.unsub = i.unsub;
    }
    by.set(key, g);
  }
  return [...by.values()].sort((a, b) => b.count - a.count || b.last - a.last);
}
