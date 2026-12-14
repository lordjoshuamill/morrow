// Rules for people: how Morrow treats mail from one sender, a whole domain or a name.
// { match: 'ada@x.example' | '@x.example' | 'Ada Banda', status: '' | status, urgent, smartLabel, noDraft, note }

const STATUSES = ['needs_reply', 'todo', 'fyi', 'promotion'];
const NOTE_MAX = 300;

export function normalizePerson(r = {}) {
  return {
    match: String(r.match || '').trim().slice(0, 120),
    status: STATUSES.includes(r.status) ? r.status : '',
    urgent: !!r.urgent,
    smartLabel: String(r.smartLabel || ''),
    noDraft: !!r.noDraft,
    note: String(r.note || '').trim().slice(0, NOTE_MAX),
  };
}

// An address, a domain written as @domain (or just domain.tld), or a name.
export function personMatches(rule, email = {}) {
  const m = String(rule?.match || '').trim().toLowerCase();
  if (!m) return false;
  const addr = String(email.fromEmail || '').toLowerCase();
  const name = String(email.fromName || email.from || '').toLowerCase();
  if (m.includes('@') && !m.startsWith('@')) return addr === m;
  const domain = m.replace(/^@/, '');
  if (m.startsWith('@') || /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(m)) {
    const host = addr.split('@')[1] || '';
    return host === domain || host.endsWith(`.${domain}`);
  }
  const words = name.replace(/[^\p{L}\p{N}@.]+/gu, ' ').trim();
  return words === m || ` ${words} `.includes(` ${m} `);
}

export const findPerson = (email, people = []) => (people || []).find((r) => personMatches(r, email)) || null;

// Whether the AI still has to read the email: not when the rule already says what it is
// and no draft is wanted.
export function personSkipsAI(rule) {
  return !!rule && !!rule.status && (rule.status !== 'needs_reply' || rule.noDraft) && !rule.note;
}

// A decision built from the rule alone.
export function personDecision(rule, settings, email = {}) {
  const smart = (settings.smartLabels || []).some((l) => l.name === rule.smartLabel) ? rule.smartLabel : '';
  return {
    status: rule.status,
    smartLabel: smart,
    priority: rule.urgent ? 'urgent' : rule.status === 'promotion' ? 'low' : 'normal',
    summary: String(email.snippet || '').slice(0, 140),
    draft: '',
    needsReply: rule.status === 'needs_reply',
    byRule: true,
    byPerson: true,
    noDraft: !!rule.noDraft,
  };
}

// The rule on top of what the AI decided.
export function applyPerson(d, rule, settings) {
  if (!rule || d.skipped) return d;
  const out = { ...d, byPerson: true };
  if (rule.status) {
    out.status = rule.status;
    out.needsReply = rule.status === 'needs_reply';
    if (!out.needsReply) out.draft = '';
  }
  if (rule.urgent) out.priority = 'urgent';
  if (rule.smartLabel && (settings.smartLabels || []).some((l) => l.name === rule.smartLabel)) out.smartLabel = rule.smartLabel;
  if (rule.noDraft) {
    out.draft = '';
    out.noDraft = true;
  }
  // Marked Needs Reply by the rule but the AI wrote nothing: the hand-marked pass will draft it.
  if (out.status === 'needs_reply' && !out.draft && !rule.noDraft) out.byRule = true;
  return out;
}
