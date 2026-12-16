// The last look at each draft: written as the user, to the sender, with no placeholders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wrongSide, fillPlaceholders, withDraftCheck } from '../src/lib/draftcheck.js';

const who = { senderName: 'Thandiwe Banda <thandiwe@example.com>', userName: 'Alex Banda' };
const whoElse = { senderName: 'Thandiwe Phiri', userName: 'Alex Mwale' };

test('a draft written as the sender is caught', () => {
  assert.equal(wrongSide('Dear Alex Mwale,\n\nI hope this finds you well. Could you share the link?\n\nThank you,\nThandiwe Phiri', whoElse), true);
  assert.equal(wrongSide('Hello Chidum,\n\nThanks for the call.\n\nBest regards,\nThandiwe', whoElse), true);
  assert.equal(wrongSide('Hi Alex, see you Thursday.', whoElse), true);
});

test('a normal reply from the user passes', () => {
  assert.equal(wrongSide('Hi Thandiwe,\n\nYes, I can see it. Thanks!\n\nBest,\nAlex', whoElse), false);
  assert.equal(wrongSide('Thursday at 10 works for me.', whoElse), false);
  assert.equal(wrongSide('Hi Thandiwe, Thursday works.\n\nThanks again, Thandiwe, for setting it up.\nAlex', whoElse), false);
  // Sender and user share a first name: nothing to tell apart, so nothing is dropped.
  assert.equal(wrongSide('Hi Alex,\nSure.\nAlex', { senderName: 'Alex Phiri', userName: 'Alex Mwale' }), false);
  // Shared surname only: the greeting names the sender.
  assert.equal(wrongSide('Hi Thandiwe,\nSure.\nAlex', who), false);
});

test('[Your Name] becomes the user\'s name, or goes when the name is unknown', () => {
  assert.equal(fillPlaceholders('Thanks!\n\nBest,\n[Your Name]', 'Alex Mwale'), 'Thanks!\n\nBest,\nAlex Mwale');
  assert.equal(fillPlaceholders('Thanks!\n\nBest,\n[Your Name]', ''), 'Thanks!\n\nBest,');
  assert.equal(fillPlaceholders('I can pay [your decision].', 'Alex'), 'I can pay [your decision].');
});

test('the check drops a wrong-side draft and keeps follow-ups as they are', async () => {
  const seen = [];
  const decide = withDraftCheck(async (email, opts) => ({ status: 'needs_reply', draft: opts.mode === 'followup' ? 'Hi Thandiwe, any news?\nAlex' : 'Dear Alex,\nPlease send it.\nThandiwe' }), { userName: () => 'Alex Mwale', onWrongSide: (m) => seen.push(m) });
  const email = { fromName: 'Thandiwe Phiri' };
  const sorted = await decide(email, {});
  assert.equal(sorted.draft, '');
  assert.equal(sorted.wrongSide, true);
  assert.deepEqual(seen, ['sort']);
  const follow = await decide({ fromName: 'Alex Mwale' }, { mode: 'followup' });
  assert.equal(follow.draft, 'Hi Thandiwe, any news?\nAlex');
});
