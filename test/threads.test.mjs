import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCycle, freshState } from '../src/lib/run.js';
import { withDefaults } from '../src/lib/settings.js';
import { b64urlToString } from '../src/lib/mime.js';
import { fakeGmail, mail, labelName, NOW, DAY } from './fake-gmail.mjs';

const settings = withDefaults({});
const me = 'me@x.com';
const headersOf = (raw) => b64urlToString(raw).split('\r\n\r\n')[0];

function aiLog() {
  const log = [];
  const decide = async (e, opts = {}) => {
    log.push({ id: e.id, mode: opts.mode || 'sort', days: opts.days });
    if (opts.mode === 'draft') return { status: 'needs_reply', smartLabel: '', needsReply: true, priority: 'normal', summary: 's', draft: 'Happy to help.' };
    if (opts.mode === 'followup') return { status: 'needs_reply', smartLabel: '', needsReply: true, priority: 'normal', summary: 's', draft: 'Just checking in on this.' };
    return { status: 'fyi', smartLabel: '', needsReply: false, priority: 'normal', summary: '', draft: '' };
  };
  return { log, decide };
}

// A Gmail where the user put the Needs Reply label on a thread by hand.
function handMarked() {
  const gmail = fakeGmail([
    mail('h1', { from: 'Chanda <chanda@x.com>', subject: 'Quote?', threadId: 'th', labels: ['INBOX', 'NR'], date: NOW - 5 * DAY }),
    mail('h2', { from: 'Bwalya <b@x.com>', subject: 'Has a draft', threadId: 'td', labels: ['INBOX', 'NR'], date: NOW - 2 * DAY }),
    { id: 'hd', threadId: 'td', labelIds: ['DRAFT'], internalDate: String(NOW), payload: { headers: [] } },
  ], { labels: [{ id: 'INBOX', name: 'INBOX' }, { id: 'NR', name: '↩️ Needs Reply' }] });
  return gmail;
}

test('a thread marked Needs Reply by hand gets one draft, to the sender', async () => {
  const gmail = handMarked();
  const ai = aiLog();
  const a = await runCycle({ gmail, decide: ai.decide, settings, state: freshState(), now: NOW, myEmail: me });
  assert.equal(a.manual.length, 1);
  assert.equal(gmail.calls.drafts.length, 1);
  assert.equal(gmail.calls.drafts[0].threadId, 'th');
  assert.match(headersOf(gmail.calls.drafts[0].raw), /^To: Chanda <chanda@x.com>/);
  assert.deepEqual(ai.log.filter((x) => x.mode === 'draft').map((x) => x.id), ['h1']); // the thread with a draft is left alone
  const item = a.state.items.find((i) => i.id === 'h1');
  assert.equal(item.status, 'needs_reply');
  assert.ok(item.draftId);

  const b = await runCycle({ gmail, decide: ai.decide, settings, state: a.state, now: NOW + 5 * 60000, myEmail: me });
  assert.equal(b.manual.length, 0);
  assert.equal(gmail.calls.drafts.length, 1);
});

test('threads Morrow itself labeled Needs Reply are not drafted twice', async () => {
  const gmail = handMarked();
  const ai = aiLog();
  const state = { ...freshState(), replyHandled: ['th'] };
  const out = await runCycle({ gmail, decide: ai.decide, settings, state, now: NOW, myEmail: me });
  assert.equal(out.manual.length, 0);
  assert.equal(gmail.calls.drafts.length, 0);
});

// The user wrote to Ada (with a Cc) and is waiting.
function waitingThread(sentAt) {
  return fakeGmail([
    mail('a1', { from: 'Ada <ada@x.com>', subject: 'Proposal', threadId: 'tw', date: sentAt - DAY }),
    mail('a2', { from: 'Me <me@x.com>', to: 'Ada <ada@x.com>', cc: 'Boss <boss@x.com>', subject: 'Re: Proposal', body: 'Here is the proposal. Does it work for you?', threadId: 'tw', labels: ['SENT'], date: sentAt }),
  ]);
}

test('Waiting goes on when the user wrote last and comes off when someone replies', async () => {
  const sentAt = NOW - DAY;
  const gmail = waitingThread(sentAt);
  const ai = aiLog();
  const a = await runCycle({ gmail, decide: ai.decide, settings, state: { ...freshState(), processed: ['a1'] }, now: NOW, myEmail: me });
  const added = gmail.calls.threadModify[0];
  assert.equal(added.id, 'tw');
  assert.deepEqual(added.add.map((l) => labelName(gmail, l)), ['⏳ Waiting']);
  assert.equal(a.state.waiting.tw.since, sentAt);
  assert.equal(a.followUps.length, 0); // only one day so far
  assert.equal(gmail.calls.drafts.length, 0);

  gmail.store.push(mail('a3', { from: 'Ada <ada@x.com>', subject: 'Re: Proposal', threadId: 'tw', date: NOW + 1000 }));
  const b = await runCycle({ gmail, decide: ai.decide, settings, state: a.state, now: NOW + 2000, myEmail: me });
  const removed = gmail.calls.threadModify.at(-1);
  assert.deepEqual(removed.remove.map((l) => labelName(gmail, l)), ['⏳ Waiting']);
  assert.deepEqual(b.state.waiting, {});
});

test('one follow-up after followUpDays, only to the To of the last message', async () => {
  const sentAt = NOW - 4 * DAY;
  const gmail = waitingThread(sentAt);
  const ai = aiLog();
  const early = await runCycle({ gmail, decide: ai.decide, settings: withDefaults({ followUpDays: 5 }), state: { ...freshState(), processed: ['a1'] }, now: NOW, myEmail: me });
  assert.equal(early.followUps.length, 0);

  const a = await runCycle({ gmail, decide: ai.decide, settings, state: early.state, now: NOW + 60000, myEmail: me });
  assert.equal(a.followUps.length, 1);
  assert.equal(gmail.calls.drafts.length, 1);
  const d = gmail.calls.drafts[0];
  assert.equal(d.threadId, 'tw');
  const h = headersOf(d.raw);
  assert.match(h, /^To: Ada <ada@x.com>\r\n/);
  assert.doesNotMatch(h, /boss@x.com|^Cc:|^Bcc:/m);
  assert.match(h, /In-Reply-To: <a2@x>/);
  assert.deepEqual(ai.log.filter((x) => x.mode === 'followup').map((x) => [x.id, x.days]), [['a2', 4]]);
  assert.equal(a.state.waiting.tw.followUpDraftId, d.id);

  // Delete the draft in Gmail: still only one follow-up per thread.
  await gmail.deleteDraft(d.id);
  const b = await runCycle({ gmail, decide: ai.decide, settings, state: a.state, now: NOW + 2 * DAY, myEmail: me });
  assert.equal(b.followUps.length, 0);
  assert.equal(gmail.calls.drafts.length, 1);
});

test('with follow-ups off, Waiting still works but nothing is drafted', async () => {
  const gmail = waitingThread(NOW - 10 * DAY);
  const ai = aiLog();
  const out = await runCycle({ gmail, decide: ai.decide, settings: withDefaults({ followUps: false }), state: { ...freshState(), processed: ['a1'] }, now: NOW, myEmail: me });
  assert.equal(out.followUps.length, 0);
  assert.ok(out.state.waiting.tw);
  assert.equal(gmail.calls.drafts.length, 0);
});

test('thread checks are capped per pass and rotate', async () => {
  const msgs = Array.from({ length: 14 }, (_, i) => mail(`s${i}`, { from: 'Me <me@x.com>', to: `p${i}@x.com`, threadId: `ts${i}`, labels: ['SENT'], date: NOW - DAY - i * 1000 }));
  const gmail = fakeGmail(msgs);
  const ai = aiLog();
  const a = await runCycle({ gmail, decide: ai.decide, settings, state: freshState(), now: NOW, myEmail: me });
  assert.equal(Object.keys(a.state.waiting).length, 10);
  const b = await runCycle({ gmail, decide: ai.decide, settings, state: a.state, now: NOW + 60000, myEmail: me });
  assert.equal(Object.keys(b.state.waiting).length, 14);
});

test('no more than three follow-ups are drafted in one pass', async () => {
  const msgs = Array.from({ length: 6 }, (_, i) => mail(`s${i}`, { from: 'Me <me@x.com>', to: `p${i}@x.com`, threadId: `ts${i}`, labels: ['SENT'], date: NOW - 5 * DAY - i * 1000 }));
  const gmail = fakeGmail(msgs);
  const out = await runCycle({ gmail, decide: aiLog().decide, settings, state: freshState(), now: NOW, myEmail: me });
  assert.equal(out.followUps.length, 3);
});
