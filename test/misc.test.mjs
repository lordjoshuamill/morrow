import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchRule, ruleDecision } from '../src/lib/rules.js';
import { splitAddresses } from '../src/lib/mime.js';
import { withDefaults } from '../src/lib/settings.js';
import { costPerEmail, monthlyEstimate, formatUSD } from '../src/lib/cost.js';
import { buildAuthUrl, parseRedirect } from '../src/lib/auth.js';

test('filters match by sender, subject or either, case-insensitively', () => {
  const e = { from: 'Bankco <alerts@bankco.co.zm>', fromEmail: 'alerts@bankco.co.zm', subject: 'Statement ready' };
  const rules = [{ field: 'subject', contains: 'invoice', target: 'status:todo' }, { field: 'from', contains: 'BANKCO', target: 'status:todo' }];
  assert.equal(matchRule(e, rules).field, 'from');
  assert.equal(matchRule(e, [{ field: 'from', contains: '', target: 'status:todo' }]), null);
});

test('a filter targets a status or a smart label', () => {
  const s = withDefaults({});
  assert.deepEqual([ruleDecision({ target: 'status:todo' }, s).status, ruleDecision({ target: 'status:todo' }, s).smartLabel], ['todo', '']);
  const smart = ruleDecision({ target: 'smart:📅 Calendar' }, s);
  assert.deepEqual([smart.status, smart.smartLabel, smart.byRule, smart.draft], ['fyi', '📅 Calendar', true, '']);
  assert.equal(ruleDecision({ target: 'smart:Gone' }, s).smartLabel, '');
});

test('splits address lists, keeping quoted names together', () => {
  assert.deepEqual(splitAddresses('"Banda, Ada" <ada@x.com>, b@y.co'), ['ada@x.com', 'b@y.co']);
  assert.deepEqual(splitAddresses(''), []);
});

test('cost estimates order the models sensibly', () => {
  assert.ok(costPerEmail('claude-haiku-5-5') < costPerEmail('claude-sonnet-5-5'));
  assert.ok(costPerEmail('claude-sonnet-5-5') < costPerEmail('claude-opus-5-5'));
  assert.equal(formatUSD(monthlyEstimate('claude-haiku-5-5', 40)), '64¢');
  assert.equal(formatUSD(0.001), 'under 1¢');
});

test('auth URL asks only for Gmail modify scope', () => {
  const u = new URL(buildAuthUrl({ clientId: 'cid', redirectUri: 'https://id.chromiumapp.org/', interactive: false }));
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/gmail.modify');
  assert.equal(u.searchParams.get('prompt'), 'none');
  assert.equal(u.searchParams.get('response_type'), 'token');
});

test('parses the token redirect', () => {
  const r = parseRedirect('https://id.chromiumapp.org/#access_token=tok&expires_in=3599&scope=https://www.googleapis.com/auth/gmail.modify', 0);
  assert.equal(r.token, 'tok');
  assert.ok(r.expiresAt > 3_000_000);
  assert.throws(() => parseRedirect('https://id.chromiumapp.org/#error=access_denied'), /access_denied/);
});
