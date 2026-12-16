import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAutomated, automatedDecision } from '../src/lib/automated.js';
import { withDefaults } from '../src/lib/settings.js';
import { parseMessage } from '../src/lib/mime.js';
import { mail } from './fake-gmail.mjs';

const s = withDefaults({});
const e = (over = {}) => ({ fromEmail: 'ana@x.com', subject: 'Hello', snippet: '', labelIds: ['INBOX'], ...over });

test('mail from people is left for the AI', () => {
  assert.equal(isAutomated(e()), false);
  assert.equal(automatedDecision(e(), s), null);
  assert.equal(isAutomated(e({ fromEmail: 'newsroom.editor@paper.com' })), false);
});

test('machine mail is spotted by sender, headers and Gmail tabs', () => {
  for (const over of [
    { fromEmail: 'noreply@github.com' },
    { fromEmail: 'no-reply@accounts.google.com' },
    { fromEmail: 'do-not-reply@redotpay.com' },
    { fromEmail: 'notifications@github.com' },
    { listUnsubscribe: '<mailto:u@x.com>' },
    { precedence: 'bulk' },
    { autoSubmitted: 'auto-generated' },
    { labelIds: ['INBOX', 'CATEGORY_PROMOTIONS'] },
    { labelIds: ['INBOX', 'CATEGORY_UPDATES'] },
  ]) assert.equal(isAutomated(e(over)), true, JSON.stringify(over));
  assert.equal(isAutomated(e({ autoSubmitted: 'no' })), false);
});

test('machine mail never needs a reply; things to act on become To Do', () => {
  const ship = automatedDecision(e({ fromEmail: 'transaction@aliexpress.com', subject: 'Package in local transit', labelIds: ['INBOX', 'CATEGORY_UPDATES'] }), s);
  assert.equal(ship.status, 'fyi');
  assert.equal(ship.needsReply, false);
  assert.equal(ship.draft, '');
  assert.equal(automatedDecision(e({ fromEmail: 'noreply@redotpay.com', subject: 'Payment declined' }), s).status, 'todo');
  assert.equal(automatedDecision(e({ fromEmail: 'noreply@x.com', subject: 'Verify your email address' }), s).status, 'todo');
  assert.equal(automatedDecision(e({ fromEmail: 'deals@shop.com', labelIds: ['CATEGORY_PROMOTIONS'], subject: '50% off' }), s).status, 'promotion');
});

test('default smart labels are picked by keyword', () => {
  assert.equal(automatedDecision(e({ fromEmail: 'billing@x.com', listUnsubscribe: 'x', subject: 'Your invoice for December' }), s).smartLabel, '💰 Finance & Invoices');
  assert.equal(automatedDecision(e({ fromEmail: 'calendar-notification@google.com', subject: 'Invitation: Sync @ Tue' }), s).smartLabel, '📅 Calendar');
  assert.equal(automatedDecision(e({ fromEmail: 'notifications@github.com', subject: 'Run failed' }), s).smartLabel, '🔔 App Notifications');
});

test('the parser reads the headers used to spot machine mail', () => {
  const m = mail('9');
  m.payload.headers.push({ name: 'Precedence', value: 'bulk' }, { name: 'Auto-Submitted', value: 'auto-replied' });
  const p = parseMessage(m);
  assert.equal(p.precedence, 'bulk');
  assert.equal(p.autoSubmitted, 'auto-replied');
});

test('service mail gets no draft: company addresses, known apps and bulk headers', () => {
  for (const over of [
    { fromEmail: 'support@anthropic.com' },
    { fromEmail: 'team@mail.anthropic.com' },
    { fromEmail: 'hello@figma.com' },
    { fromEmail: 'billing@hostinger.com' },
    { fromEmail: 'tomas@github.com' },
    { fromEmail: 'ana@x.com', listId: '<repo.github.com>' },
    { fromEmail: 'ana@x.com', feedbackId: '123:campaign:esp' },
    { fromEmail: 'ana@x.com', githubReason: 'review_requested' },
  ]) assert.equal(isAutomated(e(over)), true, JSON.stringify(over));
  // A person at one of those companies, writing from their own first.last address, is still a person.
  assert.equal(isAutomated(e({ fromEmail: 'mwila.banda@github.com' })), false);
  assert.equal(isAutomated(e({ fromEmail: 'chanda@gallery.example' })), false);
});
