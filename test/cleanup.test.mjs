import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCycle } from '../src/lib/run.js';
import { removeDrafts, clearLabels } from '../src/lib/cleanup.js';
import { withDefaults } from '../src/lib/settings.js';
import { fakeGmail, mail, labelName, NOW } from './fake-gmail.mjs';

const settings = withDefaults({ provider: 'ollama', account: 'me@x.com' });
const decide = async (e) => ({ status: 'needs_reply', smartLabel: '', needsReply: true, priority: 'normal', summary: 's', draft: `Reply to ${e.subject}` });

async function sorted() {
  const gmail = fakeGmail([mail('1', { subject: 'One' }), mail('2', { subject: 'Two' })]);
  const out = await runCycle({ gmail, decide, settings, state: {}, now: NOW, myEmail: 'me@x.com' });
  return { gmail, state: out.state };
}

test('start over deletes only drafts the user has not changed', async () => {
  const { gmail, state } = await sorted();
  assert.equal(gmail.calls.drafts.length, 2);
  const [a, b] = gmail.calls.drafts.map((d) => d.id);
  gmail.draftText[b] = 'I rewrote this myself.';
  const out = await removeDrafts({ gmail, state });
  assert.deepEqual(gmail.calls.deleted, [a]);
  assert.equal(out.deleted, 1);
  assert.equal(out.kept, 1);
  assert.equal(Object.values(out.state.drafted).length, 1);
});

test('start over takes Morrow labels off and forgets the mail so it is sorted again', async () => {
  const { gmail, state } = await sorted();
  await removeDrafts({ gmail, state });
  const out = await clearLabels({ gmail, state, settings });
  assert.equal(out.cleared, 2);
  const removed = gmail.calls.modify.filter((m) => m.remove?.length).map((m) => m.remove.map((l) => labelName(gmail, l)));
  assert.deepEqual(removed, [['↩️ Needs Reply'], ['↩️ Needs Reply']]);
  assert.equal(out.state.processed.length, 0);
  assert.equal(out.state.items.length, 0);
});
