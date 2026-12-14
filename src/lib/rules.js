// Filters run before the AI and cost nothing.
// { field: 'from' | 'subject' | 'any', contains: 'text', target: 'status:todo' | 'smart:<label name>' }
export function matchRule(email, rules = []) {
  for (const r of rules) {
    const needle = String(r.contains || '').trim().toLowerCase();
    if (!needle || !r.target) continue;
    const from = `${email.from} ${email.fromEmail}`.toLowerCase();
    const subject = String(email.subject).toLowerCase();
    const hay = r.field === 'from' ? from : r.field === 'subject' ? subject : `${from} ${subject}`;
    if (hay.includes(needle)) return r;
  }
  return null;
}

// What a filter means for one email. A filter that picks a smart label files the mail as FYI.
export function ruleDecision(rule, settings) {
  const [kind, ...rest] = String(rule.target).split(':');
  const value = rest.join(':');
  const smart = kind === 'smart' && (settings.smartLabels || []).some((l) => l.name === value) ? value : '';
  const status = kind === 'status' && ['needs_reply', 'todo', 'fyi', 'promotion'].includes(value) ? value : 'fyi';
  return {
    status,
    smartLabel: smart,
    priority: status === 'needs_reply' || status === 'todo' ? 'normal' : 'low',
    summary: '',
    draft: '',
    needsReply: false,
    byRule: true,
  };
}
