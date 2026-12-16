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

// ---------- Clean up drafts ----------
import { findStaleDrafts, deleteStaleDrafts } from '../src/lib/cleanup.js';
import { DAY } from './fake-gmail.mjs';

function withReplyIn(gmail, threadId) {
  const get = gmail.getThread;
  const seen = [];
  gmail.getThread = async (id, f) => {
    seen.push(id);
    const t = await get(id, f);
    if (id === threadId) t.messages.push({ id: 'sent1', threadId, labelIds: ['SENT'], internalDate: String(NOW) });
    return t;
  };
  return seen;
}

test('clean up finds drafts on threads you answered and leaves live ones alone', async () => {
  const { gmail, state } = await sorted();
  withReplyIn(gmail, 't-1');
  const out = await findStaleDrafts({ gmail, state, now: NOW });
  assert.deepEqual(out.drafts.map((d) => [d.id, d.reason]), [['1', 'answered']]);
  assert.equal(gmail.calls.deleted.length, 0, 'finding deletes nothing');
});

test('clean up never offers a draft you edited', async () => {
  const { gmail, state } = await sorted();
  withReplyIn(gmail, 't-1');
  const item = state.items.find((i) => i.id === '1');
  gmail.draftText[item.draftId] = 'My own words.';
  const out = await findStaleDrafts({ gmail, state, now: NOW });
  assert.equal(out.drafts.length, 0);
  assert.equal(out.kept, 1);
});

test('clean up finds quiet mail and mail marked done, and skips Gmail for what it already knows', async () => {
  const { gmail, state } = await sorted();
  const seen = withReplyIn(gmail, 'none');
  state.items.find((i) => i.id === '2').done = true;
  const out = await findStaleDrafts({ gmail, state, now: NOW + 20 * DAY });
  assert.deepEqual(out.drafts.map((d) => d.reason).sort(), ['done', 'quiet']);
  assert.deepEqual(seen, ['t-1'], 'only the thread that decides the answer is read');
});

test('clean up deletes only the drafts you picked, and keeps one you edited since', async () => {
  const { gmail, state } = await sorted();
  const [a, b] = state.items;
  gmail.draftText[b.draftId] = 'Changed after the list was shown.';
  const out = await deleteStaleDrafts({ gmail, state, ids: [a.id, b.id] });
  assert.equal(out.deleted, 1);
  assert.equal(out.kept, 1);
  assert.equal(gmail.calls.deleted.length, 1);
  assert.equal(out.state.items.find((i) => i.id === a.id).draftId, '');
  assert.ok(out.state.items.find((i) => i.id === b.id).draftId);
});
