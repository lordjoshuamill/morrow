import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemPrompt, buildUserContent, normalizeDecision, decisionSchema, MAX_BODY } from '../src/lib/prompt.js';
import { buildRequest } from '../src/lib/classify.js';
import { withDefaults } from '../src/lib/settings.js';

const settings = withDefaults({ voice: { name: 'Joshua', signOff: 'Best, Joshua' } });
const names = settings.labels.map((l) => l.name);

test('system prompt carries labels, voice and the injection warning', () => {
  const s = buildSystemPrompt(settings);
  for (const l of settings.labels) assert.ok(s.includes(`- ${l.name}: ${l.description}`));
  assert.ok(s.includes('Best, Joshua'));
  assert.match(s, /untrusted content/);
});

test('email content is wrapped and capped', () => {
  const u = buildUserContent({ from: 'a', to: 'b', date: 'd', subject: 's', body: 'x'.repeat(MAX_BODY + 500) });
  assert.ok(u.startsWith('<email>') && u.endsWith('</email>'));
  assert.ok(u.length < MAX_BODY + 200);
});

test('schema limits labels to the user list', () => {
  assert.deepEqual(decisionSchema(names).properties.label.enum, names);
});

test('normalizes model output defensively', () => {
  assert.deepEqual(normalizeDecision({ label: 'Nope', needs_reply: true, draft: '  ', priority: 'x' }, names), {
    label: names[0], needsReply: false, priority: 'normal', summary: '', draft: '',
  });
  const ok = normalizeDecision({ label: 'Money', needs_reply: true, draft: 'Hi', priority: 'urgent', summary: 's' }, names);
  assert.equal(ok.needsReply, true);
  assert.equal(ok.label, 'Money');
});

test('request uses structured output, low effort and fallbacks only where supported', () => {
  const email = { from: 'a', to: 'b', date: 'd', subject: 's', body: 'b' };
  const opus = buildRequest(email, settings);
  assert.equal(opus.model, 'claude-opus-5-5');
  assert.equal(opus.output_config.effort, 'low');
  assert.equal(opus.output_config.format.type, 'json_schema');
  assert.equal(opus.fallbacks, 'default');
  assert.equal(opus.thinking, undefined);
  const haiku = buildRequest(email, { ...settings, model: 'claude-haiku-5-5' });
  assert.equal(haiku.fallbacks, undefined);
  assert.equal(haiku.betas, undefined);
});
