// Simple rules run before the AI and cost nothing.
// { field: 'from' | 'subject' | 'any', contains: 'text', label: 'Name' }
export function matchRule(email, rules = []) {
  for (const r of rules) {
    const needle = String(r.contains || '').trim().toLowerCase();
    if (!needle || !r.label) continue;
    const from = `${email.from} ${email.fromEmail}`.toLowerCase();
    const subject = String(email.subject).toLowerCase();
    const hay = r.field === 'from' ? from : r.field === 'subject' ? subject : `${from} ${subject}`;
    if (hay.includes(needle)) return r;
  }
  return null;
}
