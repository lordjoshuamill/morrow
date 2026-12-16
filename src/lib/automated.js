// Mail sent by machines: newsletters, notifications, receipts, shipping updates.
// It never needs a reply, so Morrow labels it without asking the AI. That is much faster on a
// local model and stops small models from drafting replies to no-reply addresses.

const NO_REPLY = /(^|[._+-])(no-?reply|do-?not-?reply|donotreply|noreply|notifications?|notify|mailer-daemon|postmaster|bounces?|alerts?|newsletters?|news|digest|marketing|promo(tions)?|updates?)([._+-]|@)/i;
const CATEGORIES = ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];
// Addresses that belong to a company's systems or teams rather than one person.
const SERVICE_LOCAL = /^(support|team|hello|hi|info|billing|receipts?|accounts?|account-?security|security|admin|system|automated|mailer|robot|bot|services?|orders?|invoices?|feedback|community|welcome|onboarding|product|announcements?|messages?|reminders?|calendar-notification|drive-shares-dm-noreply|comments?|mail)([._+-]|$)/i;
// Apps and services whose mail is almost always sent by their systems. A person there writing from a
// first.last address still counts as a person.
const SERVICE_DOMAINS = ['github.com', 'anthropic.com', 'claude.com', 'openai.com', 'google.com', 'youtube.com', 'notion.so', 'figma.com', 'canva.com', 'slack.com',
  'linkedin.com', 'vercel.com', 'stripe.com', 'paypal.com', 'apple.com', 'microsoft.com', 'office.com', 'zoom.us', 'atlassian.com', 'atlassian.net', 'dropbox.com',
  'adobe.com', 'aliexpress.com', 'amazon.com', 'facebookmail.com', 'instagram.com', 'tiktok.com', 'twitter.com', 'medium.com', 'substack.com',
  'discord.com', 'spotify.com', 'netflix.com', 'uber.com', 'bolt.eu', 'airbnb.com', 'booking.com', 'mailchimp.com', 'hubspot.com', 'calendly.com', 'framer.com', 'webflow.com', 'hostinger.com'];
const personal = (local) => /^[a-z]+[._-][a-z]+$/i.test(local);

// Mail from a company's systems: notifications, receipts, product news, security alerts.
export function isService(email) {
  const addr = String(email.fromEmail || '').toLowerCase();
  const [local = '', domain = ''] = addr.split('@');
  if (SERVICE_LOCAL.test(local)) return true;
  const known = SERVICE_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
  return known && !personal(local);
}
const ACTION = /\b(verify|verification|confirm|action (is )?required|declined|failed|unsuccessful|overdue|expir(es|ed|ing)|approv(e|al)|suspend|locked|reset your|security alert|sign-?in attempt|payment due|is due)\b/i;
const MONEY = /\b(invoice|receipt|payment|paid|statement|billing|bill|order|refund|subscription|renewal|charged?|transaction)\b/i;
const CALENDAR = /\b(invitation|invite|calendar|event|meeting|webinar|rsvp|reschedul\w*)\b/i;

export function isAutomated(email) {
  const labels = email.labelIds || [];
  const precedence = String(email.precedence || '').toLowerCase();
  const auto = String(email.autoSubmitted || '').toLowerCase();
  return (
    !!email.listUnsubscribe ||
    !!email.listId ||
    !!email.feedbackId ||
    !!email.githubReason ||
    isService(email) ||
    ['bulk', 'list', 'junk'].includes(precedence) ||
    (!!auto && auto !== 'no') ||
    NO_REPLY.test(`${email.fromEmail || ''}`) ||
    labels.some((l) => CATEGORIES.includes(l))
  );
}

// A smart label by keyword, only for the labels Morrow ships with (matched by a word in the name).
function smartByKeyword(email, settings) {
  const text = `${email.subject || ''} ${email.snippet || ''}`;
  const find = (word) => (settings.smartLabels || []).find((l) => new RegExp(word, 'i').test(l.name))?.name || '';
  if (MONEY.test(text)) return find('finance|invoice|money');
  if (CALENDAR.test(email.subject || '')) return find('calendar');
  if (NO_REPLY.test(email.fromEmail || '')) return find('notification');
  return '';
}

// The decision for automated mail, or null when the AI should read it.
export function automatedDecision(email, settings) {
  if (!isAutomated(email)) return null;
  const labels = email.labelIds || [];
  const action = ACTION.test(email.subject || '');
  const promo = labels.includes('CATEGORY_PROMOTIONS') || labels.includes('CATEGORY_SOCIAL');
  return {
    status: action ? 'todo' : promo ? 'promotion' : 'fyi',
    smartLabel: smartByKeyword(email, settings),
    needsReply: false,
    priority: action ? 'normal' : 'low',
    summary: '',
    draft: '',
    automated: true,
  };
}
