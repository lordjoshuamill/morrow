// A last look at each draft the AI writes, before it goes into Gmail. Small models sometimes write
// the reply as if they were the sender, or leave placeholders like [Your Name] in it.
const words = (s) => String(s || '').replace(/<[^>]*>|"/g, ' ').toLowerCase().split(/[^\p{L}\p{N}'-]+/u).filter(Boolean);
const firstName = (s) => words(s)[0] || '';

// Fill [Your Name] with the user's name, or drop it when Morrow doesn't know the name.
export function fillPlaceholders(draft, userName = '') {
  const name = String(userName || '').trim();
  return String(draft || '')
    .replace(/\[\s*(your|my)\s+(full\s+)?name\s*\]/gi, name)
    .split('\n')
    .filter((line, i, all) => line.trim() || (i > 0 && all[i - 1].trim()))
    .join('\n')
    .trim();
}

// True when the draft reads as written by the sender rather than by the user: it greets the user
// by name, or it is signed with the sender's name.
export function wrongSide(draft, { senderName = '', userName = '' } = {}) {
  const sender = firstName(senderName);
  const user = words(userName);
  if (!sender || user.includes(sender)) return false;
  const lines = String(draft || '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return false;
  const greeting = words(lines[0]);
  if (user.length && /^(hi|hello|dear|hey|good|greetings)$/.test(greeting[0] || '') && greeting.some((w) => user.includes(w)) && !greeting.includes(sender)) return true;
  const last = words(lines[lines.length - 1]);
  return lines.length > 1 && last.length <= 3 && last.includes(sender) && !last.some((w) => user.includes(w));
}

// Wrap a decide function: fill placeholders, and drop a draft written from the wrong side.
export function withDraftCheck(decide, { userName = () => '', onWrongSide = () => {} } = {}) {
  return async (email, opts = {}) => {
    const d = await decide(email, opts);
    if (!d || typeof d.draft !== 'string' || !d.draft) return d;
    const name = userName();
    const draft = fillPlaceholders(d.draft, name);
    // A follow-up is the user writing again to their own email, so the sender is the user.
    if ((opts.mode || 'sort') !== 'followup' && wrongSide(draft, { senderName: email?.fromName || email?.from, userName: name })) {
      onWrongSide(opts.mode || 'sort');
      return { ...d, draft: '', wrongSide: true };
    }
    return { ...d, draft };
  };
}
