import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCycle, freshState, normalizeState } from '../src/lib/run.js';
import { withDefaults } from '../src/lib/settings.js';
import { setStatus } from '../src/lib/inbox.js';
import { saveDraft } from '../src/lib/drafts.js';
import { buildSystemPrompt, buildPrompt, languageLine, normalizeFor } from '../src/lib/prompt.js';
import { wakeDue } from '../src/lib/snooze.js';
import {
  recordStatusFix, recordDraftFix, learnedFor, learnedStatus, draftDistance, nextDelivery, screenSender, seedSenders, senderState, autoArchives, blockedSenders,
} from '../src/lib/smart.js';
import { fakeGmail, mail, NOW, DAY } from './fake-gmail.mjs';

const plain = { status: 'fyi', smartLabel: '', needsReply: false, priority: 'normal', summary: '', draft: '' };
const run = (gmail, decide, settings, state = freshState(), now = NOW) => runCycle({ gmail, decide, settings: withDefaults(settings), state, now, myEmail: 'me@x.com' });
// Gmail search by sender: the fake knows only the addresses listed in `history`.
const withHistory = (gmail, history = []) => {
  const base = gmail.listMessageIds;
  gmail.searches = [];
  gmail.listMessageIds = async (q, max, o) => {
    const m = String(q).match(/^\(from:(\S+) OR to:/);
    if (!m) return base(q, max, o);
    gmail.searches.push(m[1]);
    return history.includes(m[1]) ? [{ id: 'old-1' }] : [];
  };
  return gmail;
};

test('learning: status changes are kept as examples, newest first, and undo is not a lesson', async () => {
  const gmail = fakeGmail([mail('1', { from: 'Bo <bo@shop.com>', subject: 'Your order' }), mail('2', { from: 'Bo <bo@shop.com>', subject: 'Sale' })]);
  const settings = withDefaults();
  let state = (await run(gmail, async () => ({ ...plain, status: 'promotion' }), {})).state;
  state = (await setStatus({ gmail, state, settings, id: '1', status: 'todo' })).state;
  assert.equal(state.learned.status.length, 1);
  assert.deepEqual([state.learned.status[0].was, state.learned.status[0].now, state.learned.status[0].fromEmail], ['promotion', 'todo', 'bo@shop.com']);
  state = (await setStatus({ gmail, state, settings, id: '2', status: 'fyi', undo: true })).state;
  assert.equal(state.learned.status.length, 1, 'undo is not recorded');
  // Turned off in Settings: nothing is kept.
  state = (await setStatus({ gmail, state, settings: withDefaults({ learnFromFixes: false }), id: '2', status: 'fyi' })).state;
  assert.equal(state.learned.status.length, 1);
});

test('learning: two matching fixes for a sender win over the AI, and examples reach the prompt', async () => {
  const state = normalizeState({});
  recordStatusFix(state, { fromEmail: 'News@Shop.com', subject: 'A', status: 'todo' }, 'promotion', NOW - 2);
  recordStatusFix(state, { fromEmail: 'news@shop.com', subject: 'B', status: 'todo' }, 'promotion', NOW - 1);
  assert.equal(learnedStatus(state, { fromEmail: 'news@shop.com' }), 'todo');
  assert.equal(learnedStatus(state, { fromEmail: 'other@shop.com' }), '');
  const gmail = fakeGmail([mail('9', { from: 'Shop <news@shop.com>', subject: 'Deals' })]);
  const out = await runCycle({ gmail, decide: async () => ({ ...plain, status: 'promotion' }), settings: withDefaults(), state, now: NOW, myEmail: 'me@x.com' });
  assert.equal(out.results[0].status, 'todo');
  assert.equal(out.results[0].learned, true);
  const prompt = buildSystemPrompt(withDefaults(), 'sort', { learned: learnedFor(state, { fromEmail: 'news@shop.com' }) });
  assert.match(prompt, /you said promotion, the user moved it to todo/);
  assert.doesNotMatch(buildSystemPrompt(withDefaults(), 'summarize', { learned: learnedFor(state) }), /moved it to/);
});

test('learning: a rewritten draft is kept once, small touch-ups are not', async () => {
  assert.ok(draftDistance('Hi Ada, Thursday works for me.', 'Hi Ada, Thursday works for me!') < 0.25);
  const state = normalizeState({});
  assert.equal(recordDraftFix(state, { subject: 'x' }, 'Hi Ada, Thursday works for me.', 'Hi Ada, Thursday works for me!'), false);
  assert.equal(recordDraftFix(state, { subject: 'x', fromEmail: 'ada@x.com' }, 'Dear Ada, I would be delighted to meet on Thursday afternoon.', 'Thursday is good. J'), true);
  const p = buildSystemPrompt(withDefaults(), 'draft', { learned: learnedFor(state) });
  assert.match(p, /The user's version:\n"""\nThursday is good\. J/);
  // Saving an edit in the panel records it.
  const gmail = fakeGmail([mail('1', { subject: 'Meet?' })]);
  let s2 = (await run(gmail, async () => ({ ...plain, status: 'needs_reply', needsReply: true, draft: 'Dear Ada, I would be very happy to meet you on Thursday afternoon at the office.' }), {})).state;
  s2 = (await saveDraft({ gmail, state: s2, settings: withDefaults(), id: '1', text: 'Thursday works. Josh' })).state;
  assert.equal(s2.learned.drafts.length, 1);
  s2 = (await saveDraft({ gmail, state: s2, settings: withDefaults(), id: '1', text: 'Thursday works well. Josh' })).state;
  assert.equal(s2.learned.drafts.length, 1, 'only the first rewrite of Morrow\'s draft counts');
});

test('auto-archive: only what the user picked, never urgent mail or a person\'s FYI, and listed for undo', async () => {
  const gmail = fakeGmail([
    mail('1', { from: 'Shop <deals@shop.com>', subject: 'Sale' }),
    mail('2', { from: 'Shop <deals@shop.com>', subject: 'Last chance today' }),
    mail('3', { from: 'Ada <ada@x.com>', subject: 'FYI' }),
  ]);
  const decide = async (e) => (e.id === '3' ? { ...plain, fromPerson: true } : { ...plain, status: 'promotion', priority: e.id === '2' ? 'urgent' : 'low', fromPerson: false });
  const { state } = await run(gmail, decide, { autoArchive: { on: true, statuses: ['promotion', 'fyi'] } });
  const byId = (id) => state.items.find((i) => i.id === id);
  assert.ok(byId('1').archived && byId('1').autoArchived);
  assert.ok(!byId('2').archived, 'urgent stays');
  assert.ok(!byId('3').archived, 'a person\'s FYI stays');
  assert.deepEqual(gmail.calls.threadModify.map((m) => [m.id, m.remove]), [['t-1', ['INBOX']]]);
  // Off by default.
  const g2 = fakeGmail([mail('1', { from: 'Shop <deals@shop.com>' })]);
  const off = await run(g2, decide, {});
  assert.ok(!off.state.items[0].archived);
  assert.equal(autoArchives(withDefaults(), { status: 'promotion' }, {}), false);
});

test('screener: a first-time sender waits out of the inbox with no draft, until allowed', async () => {
  const gmail = withHistory(fakeGmail([
    mail('1', { from: 'Pat <pat@new.io>', subject: 'Quick question about your fleet' }),
    mail('2', { from: 'Ada <ada@x.com>', subject: 'Lunch?' }),
  ]), ['ada@x.com']);
  const decide = async () => ({ ...plain, status: 'needs_reply', needsReply: true, draft: 'Hi, thanks.' });
  let { state } = await run(gmail, decide, { screener: true });
  const pat = state.items.find((i) => i.id === '1');
  const ada = state.items.find((i) => i.id === '2');
  assert.ok(pat.screening && pat.archived && !pat.draftId);
  assert.ok(!ada.screening && ada.draftId);
  assert.equal(senderState(state, 'ada@x.com'), 'known');
  state = (await screenSender({ gmail, state, id: '1', allow: true })).state;
  const back = state.items.find((i) => i.id === '1');
  assert.ok(!back.screening && !back.archived);
  assert.equal(senderState(state, 'pat@new.io'), 'allowed');
  assert.ok(!state.replyHandled.includes('t-1'), 'the next check writes its draft');
  // Known now: no second Gmail search for Pat.
  const searches = gmail.searches.length;
  gmail.store.push(mail('3', { from: 'Pat <pat@new.io>', subject: 'Following up' }));
  ({ state } = await run(gmail, decide, { screener: true }, state));
  assert.equal(gmail.searches.length, searches);
  assert.ok(!state.items.find((i) => i.id === '3').screening);
});

test('screener: a blocked sender\'s later mail is archived without asking the AI', async () => {
  const gmail = withHistory(fakeGmail([mail('1', { from: 'Spam <x@cold.biz>' })]));
  let calls = 0;
  const decide = async () => (calls++, { ...plain, status: 'needs_reply', needsReply: true, draft: 'Hi' });
  let { state } = await run(gmail, decide, { screener: true });
  state = (await screenSender({ gmail, state, id: '1', allow: false })).state;
  assert.deepEqual(blockedSenders(state), ['x@cold.biz']);
  gmail.store.push(mail('2', { from: 'Spam <x@cold.biz>', subject: 'Bump' }));
  const before = calls;
  ({ state } = await run(gmail, decide, { screener: true }, state));
  const two = state.items.find((i) => i.id === '2');
  assert.equal(calls, before);
  assert.ok(two.archived && two.blocked && !two.draftId);
});

test('screener: turning it on counts everyone already in the list as known', () => {
  const state = normalizeState({ items: [{ id: '1', fromEmail: 'Ada@x.com' }], waiting: { t: { to: 'Bo <bo@y.com>, cy@z.com' } } });
  seedSenders(state);
  assert.deepEqual(Object.keys(state.senders).sort(), ['ada@x.com', 'bo@y.com', 'cy@z.com']);
});

test('newsletters on a schedule: held until the next time picked, then back together', async () => {
  const at = new Date('2026-12-14T10:00:00').getTime();
  assert.equal(nextDelivery(['12:00', '18:30'], at), new Date('2026-12-14T12:00:00').getTime());
  assert.equal(nextDelivery(['08:00'], at), new Date('2026-12-15T08:00:00').getTime());
  assert.equal(nextDelivery(['nope'], at), 0);
  const news = mail('1', { from: 'Paper <news@paper.com>', subject: 'Daily' });
  news.payload.headers.push({ name: 'List-Unsubscribe', value: '<https://paper.com/u>' });
  const gmail = fakeGmail([news, mail('2', { from: 'Ada <ada@x.com>' })]);
  const decide = async () => ({ ...plain });
  let { state } = await run(gmail, decide, { newsletters: { batch: true, times: ['12:00'] } });
  const held = state.items.find((i) => i.id === '1');
  assert.equal(held.snoozedUntil, new Date('2026-12-14T12:00:00').getTime());
  assert.ok(held.batched);
  assert.ok(!state.items.find((i) => i.id === '2').snoozedUntil);
  const out = await wakeDue({ gmail, state, now: new Date('2026-12-14T12:01:00').getTime() });
  assert.equal(out.woke.length, 1);
  assert.ok(out.woke[0].batched, 'the worker can tell newsletters from snoozed mail');
});

test('older mail is never screened, held or auto-archived', async () => {
  const { importStep, startImport } = await import('../src/lib/importer.js');
  const gmail = withHistory(fakeGmail([mail('1', { from: 'Shop <deals@shop.com>', date: NOW - 20 * DAY })]));
  const settings = withDefaults({ screener: true, autoArchive: { on: true, statuses: ['promotion'] } });
  const state = startImport(freshState(), 30);
  const out = await importStep({ gmail, decide: async () => ({ ...plain, status: 'promotion' }), settings, state, now: NOW, myEmail: 'me@x.com' });
  const item = out.state.items[0];
  assert.ok(item && !item.archived && !item.screening);
});

test('language: drafts follow the sender by default, summaries use the user\'s language, translate is read-only', () => {
  assert.match(languageLine(withDefaults()), /same language as the email/);
  assert.match(languageLine(withDefaults({ draftLanguage: 'mine', myLanguage: 'French' })), /Write the draft in French/);
  const sort = buildSystemPrompt(withDefaults({ myLanguage: 'Portuguese' }), 'sort');
  assert.match(sort, /written in Portuguese/);
  const p = buildPrompt({ body: 'Bonjour' }, withDefaults(), { mode: 'translate' });
  assert.equal(p.mode, 'translate');
  assert.match(p.system, /Translate the email below into English/);
  assert.deepEqual(Object.keys(p.schema.properties), ['summary']);
  assert.equal(normalizeFor({ summary: 'Hello' }, withDefaults(), 'translate').summary, 'Hello');
});

test('settings: the new features have safe defaults and bad values are cleaned', () => {
  const s = withDefaults({ autoArchive: { on: true, statuses: ['needs_reply', 'fyi'] }, newsletters: { batch: true, times: ['7:30', 'x', '7:30'] }, draftLanguage: 'klingon' });
  assert.deepEqual(s.autoArchive, { on: true, statuses: ['fyi'] });
  assert.deepEqual(s.newsletters.times, ['7:30']);
  assert.equal(s.draftLanguage, 'sender');
  const d = withDefaults();
  assert.equal(d.screener, false);
  assert.equal(d.autoArchive.on, false);
  assert.equal(d.newsletters.batch, false);
  assert.equal(d.learnFromFixes, true);
});

test('several accounts: every account keeps being sorted unless turned off', () => {
  assert.equal(withDefaults().sortAllAccounts, true);
  assert.equal(withDefaults({ sortAllAccounts: false }).sortAllAccounts, false);
});
