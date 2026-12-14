import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchRule } from '../src/lib/rules.js';
import { costPerEmail, monthlyEstimate, formatUSD } from '../src/lib/cost.js';
import { buildAuthUrl, parseRedirect } from '../src/lib/auth.js';

test('rules match by sender, subject or either, case-insensitively', () => {
  const e = { from: 'Zanaco <alerts@zanaco.co.zm>', fromEmail: 'alerts@zanaco.co.zm', subject: 'Statement ready' };
  const rules = [{ field: 'subject', contains: 'invoice', label: 'Money' }, { field: 'from', contains: 'ZANACO', label: 'Money' }];
  assert.equal(matchRule(e, rules).label, 'Money');
  assert.equal(matchRule(e, [{ field: 'from', contains: '', label: 'X' }]), null);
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
