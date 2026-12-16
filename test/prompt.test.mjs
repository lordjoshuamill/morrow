import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSystemPrompt, buildUserContent, normalizeDecision, decisionSchema, buildPrompt, parseDecision, MAX_BODY, MODES } from '../src/lib/prompt.js';
import { buildRequest } from '../src/lib/classify.js';
import { withDefaults } from '../src/lib/settings.js';

const settings = withDefaults({ voice: { name: 'Joshua', signOff: 'Best, Joshua', preset: 'brief', sample: 'Sure, Thursday works.' }, instructions: ['Say no politely to sales pitches', 'Anything from my bank is To Do'] });
const names = settings.smartLabels.map((l) => l.name);
const email = { from: 'a', to: 'b', date: 'd', subject: 's', body: 'b' };

test('every mode carries the voice, the user rules and the injection warning', () => {
  for (const mode of MODES) {
    const s = buildSystemPrompt(settings, mode, { instruction: 'Warmer', previousDraft: 'Old' });
    assert.match(s, /untrusted content/, mode);
    assert.ok(s.includes('Best, Joshua'), mode);
    assert.ok(s.includes('- Say no politely to sales pitches'), mode);
    assert.ok(s.includes('Sure, Thursday works.'), mode);
    assert.match(s, /never sent automatically/, mode);
  }
});

test('the sort prompt lists the statuses and smart labels', () => {
  const s = buildSystemPrompt(settings);
  for (const k of ['needs_reply', 'todo', 'fyi', 'promotion']) assert.ok(s.includes(`- ${k} (${settings.statusLabels[k].name})`));
  for (const l of settings.smartLabels) assert.ok(s.includes(`- ${l.name}: ${l.description}`));
  assert.match(s, /Very brief/);
});

test('redraft and follow-up prompts say what to write', () => {
  assert.match(buildSystemPrompt(settings, 'redraft', { instruction: 'Make it shorter.', previousDraft: 'Long draft' }), /Make it shorter\.[\s\S]*Long draft/);
  assert.match(buildSystemPrompt(settings, 'followup', { days: 4 }), /4 days ago[\s\S]*follow-up/);
  assert.match(buildSystemPrompt(settings, 'draft'), /Always write a draft/);
});

test('email content is wrapped and capped', () => {
  const u = buildUserContent({ ...email, body: 'x'.repeat(MAX_BODY + 500) });
  assert.ok(u.startsWith('<email>') && u.endsWith('</email>'));
  assert.ok(u.length < MAX_BODY + 200);
});

test('schemas: one status, a smart label or none, and a draft-only schema for follow-ups and rewrites', () => {
  const s = decisionSchema(names);
  assert.deepEqual(s.properties.status.enum, ['needs_reply', 'todo', 'fyi', 'promotion']);
  assert.deepEqual(s.properties.smart_label.enum, [...names, 'none']);
  assert.deepEqual(buildPrompt(email, settings, { mode: 'followup' }).schema.required, ['summary', 'draft']);
  assert.deepEqual(buildPrompt(email, settings, { mode: 'redraft' }).schema.required, ['summary', 'draft']);
  assert.ok(buildPrompt(email, settings, { mode: 'draft' }).schema.properties.status);
  assert.equal(buildPrompt(email, settings, { mode: 'nonsense' }).mode, 'sort');
});

test('normalizes model output defensively', () => {
  assert.deepEqual(normalizeDecision({ status: 'nope', smart_label: 'x', draft: 'Hi', priority: 'x' }, names), {
    status: 'fyi', smartLabel: '', priority: 'normal', summary: '', draft: '', needsReply: false, fromPerson: true,
  });
  // Mail a company sent is remembered as such, so its logo can show.
  assert.equal(normalizeDecision({ status: 'needs_reply', from_person: false }, names).fromPerson, false);
  const ok = normalizeDecision({ status: 'needs_reply', smart_label: 'finance & invoices', draft: ' Hi ', priority: 'urgent', summary: 's' }, names);
  assert.equal(ok.needsReply, true);
  assert.equal(ok.draft, 'Hi');
  assert.equal(ok.smartLabel, '💰 Finance & Invoices');
  assert.equal(normalizeDecision({ status: 'todo', draft: 'Hi' }, names).draft, '');
  assert.equal(normalizeDecision({ status: 'fyi', smart_label: 'none' }, names).smartLabel, '');
  assert.equal(normalizeDecision({ draft: 'Nudge' }, names, 'followup').draft, 'Nudge');
  assert.equal(parseDecision('not json', settings).skipped, 'unreadable');
});

test('request uses structured output, low effort and fallbacks only where supported', () => {
  const opus = buildRequest(email, settings);
  assert.equal(opus.model, 'claude-opus-5-5');
  assert.equal(opus.output_config.effort, 'low');
  assert.equal(opus.output_config.format.type, 'json_schema');
  assert.ok(opus.output_config.format.schema.properties.smart_label);
  assert.equal(opus.fallbacks, 'default');
  assert.equal(opus.thinking, undefined);
  const haiku = buildRequest(email, { ...settings, model: 'claude-haiku-5-5' }, { mode: 'followup' });
  assert.equal(haiku.fallbacks, undefined);
  assert.equal(haiku.betas, undefined);
  assert.deepEqual(haiku.output_config.format.schema.required, ['summary', 'draft']);
});


test('only a person gets a reply draft; a service asking for something becomes a to-do', async () => {
  const { normalizeDecision, buildSystemPrompt } = await import('../src/lib/prompt.js');
  const { withDefaults } = await import('../src/lib/settings.js');
  assert.match(buildSystemPrompt(withDefaults({}), 'sort'), /from_person is true only when a real person wrote/);
  const service = normalizeDecision({ status: 'needs_reply', from_person: false, priority: 'normal', summary: 'Confirm your email.', draft: 'Hi team, confirmed.' }, []);
  assert.equal(service.status, 'todo');
  assert.equal(service.needsReply, false);
  assert.equal(service.draft, '');
  const person = normalizeDecision({ status: 'needs_reply', from_person: true, priority: 'normal', summary: 'Ada asks for the files.', draft: 'Hi Ada, sending today.' }, []);
  assert.equal(person.needsReply, true);
  assert.equal(person.draft, 'Hi Ada, sending today.');
  // A model that leaves the field out is not punished: the email is treated as from a person.
  assert.equal(normalizeDecision({ status: 'needs_reply', draft: 'Hi.' }, []).needsReply, true);
});
