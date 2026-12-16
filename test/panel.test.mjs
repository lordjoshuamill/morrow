// The interactive panel: editing drafts, moving and archiving mail, asking about the inbox, and safe rendering.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveDraft, redraft } from '../src/lib/drafts.js';
import { removeDrafts } from '../src/lib/cleanup.js';
import { setStatus, archive, unarchive, markDone, summarize, ask, readEmail, markOpened, removeDraft } from '../src/lib/inbox.js';
import { buildPrompt, buildSystemPrompt, parseDecision, normalizeAnswer, normalizeAction } from '../src/lib/prompt.js';
import { buildRequest } from '../src/lib/classify.js';
import { buildOllamaRequest, classifyOllama } from '../src/lib/providers/ollama.js';
import { classifyChromeAI } from '../src/lib/providers/chromeai.js';
import { makeGmail } from '../src/lib/gmail.js';
import { freshState, runCycle } from '../src/lib/run.js';
import { withDefaults } from '../src/lib/settings.js';
import { b64urlToString } from '../src/lib/mime.js';
import { makeEl, emailView, answerView, groupItems, matchesQuery } from '../src/lib/view.js';
import { fakeGmail, mail, labelName, NOW } from './fake-gmail.mjs';

const settings = withDefaults({ provider: 'ollama', account: 'me@x.com', ollamaModel: 'qwen3:4b' });
const item = (extra = {}) => ({ id: 'm1', threadId: 't-m1', from: 'Ada', subject: 'Hi', status: 'needs_reply', draftId: '', draftText: '', at: NOW, date: NOW, ...extra });

// ---------- Draft editor ----------

test('Save to Gmail updates Morrow’s own draft in place, addressed to the sender', async () => {
  const gmail = fakeGmail([mail('m1', { replyTo: 'elsewhere@x.com' })]);
  gmail.draftText.d1 = 'Old text';
  const state = { ...freshState(), items: [item({ draftId: 'd1', draftText: 'Old text' })], drafted: { 't-m1': 'd1' } };
  const out = await saveDraft({ gmail, state, id: 'm1', text: 'Yes, Thursday works.' });
  assert.equal(gmail.calls.updated.length, 1);
  assert.equal(gmail.calls.updated[0].id, 'd1');
  assert.equal(gmail.calls.updated[0].threadId, 't-m1');
  assert.match(b64urlToString(gmail.calls.updated[0].raw), /^To: Ada <ada@x.com>\r\n/);
  assert.equal(gmail.calls.drafts.length, 0);
  assert.equal(gmail.draftText.d1, 'Yes, Thursday works.');
  assert.equal(out.item.draftText, 'Yes, Thursday works.');
  assert.equal(out.item.userEdited, true);
  assert.equal(out.state.drafted['t-m1'], 'd1');
});

test('Save to Gmail never updates a draft Morrow didn’t make: it makes a new one', async () => {
  const gmail = fakeGmail([mail('m1')]);
  gmail.draftText.theirs = 'Their own draft';
  const state = { ...freshState(), items: [item({ draftId: 'theirs', draftText: 'x' })], drafted: { 't-m1': 'something-else' } };
  const out = await saveDraft({ gmail, state, id: 'm1', text: 'Mine' });
  assert.equal(gmail.calls.updated.length, 0);
  assert.equal(gmail.calls.drafts.length, 1);
  assert.equal(gmail.draftText.theirs, 'Their own draft');
  assert.equal(out.state.drafted['t-m1'], out.item.draftId);
  // No draft at all: a new one too.
  const none = await saveDraft({ gmail, state: { ...freshState(), items: [item()] }, id: 'm1', text: 'Fresh' });
  assert.equal(gmail.calls.updated.length, 0);
  assert.equal(none.item.draftText, 'Fresh');
});

test('Save to Gmail makes a new draft when Morrow’s draft was sent or deleted', async () => {
  const gmail = fakeGmail([mail('m1')]);
  const state = { ...freshState(), items: [item({ draftId: 'gone', draftText: 'x' })], drafted: { 't-m1': 'gone' } };
  const out = await saveDraft({ gmail, state, id: 'm1', text: 'Again' });
  assert.equal(gmail.calls.updated.length, 1);
  assert.equal(gmail.calls.drafts.length, 1);
  assert.notEqual(out.item.draftId, 'gone');
  await assert.rejects(saveDraft({ gmail, state: out.state, id: 'm1', text: '   ' }), /empty/);
});

test('the Gmail client updates a draft with PUT /drafts/{id} and still has no way to send', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => (seen.push({ url, init }), new Response(JSON.stringify({ id: 'd9' }), { status: 200 }));
  const g = makeGmail(async () => 'tok', fetchImpl);
  await g.updateDraft('d9', 'RAW', 't1');
  assert.equal(seen[0].init.method, 'PUT');
  assert.match(seen[0].url, /\/users\/me\/drafts\/d9$/);
  assert.deepEqual(JSON.parse(seen[0].init.body), { id: 'd9', message: { raw: 'RAW', threadId: 't1' } });
  assert.ok(!Object.keys(g).some((k) => /send/i.test(k)));
});

test('Start over keeps a draft the user saved from the panel', async () => {
  const gmail = fakeGmail([mail('1', { subject: 'One' }), mail('2', { subject: 'Two' })]);
  const decide = async (e) => ({ status: 'needs_reply', smartLabel: '', needsReply: true, priority: 'normal', summary: 's', draft: `Reply to ${e.subject}` });
  let { state } = await runCycle({ gmail, decide, settings, state: {}, now: NOW, myEmail: 'me@x.com' });
  ({ state } = await saveDraft({ gmail, state, id: '1', text: 'My own words.' }));
  // Even if Gmail's copy reads the same as what was saved, the panel edit marks it as the user's.
  const out = await removeDrafts({ gmail, state });
  const kept = out.state.items.find((i) => i.id === '1');
  assert.equal(out.kept, 1);
  assert.equal(out.deleted, 1);
  assert.equal(kept.draftText, 'My own words.');
  assert.ok(kept.draftId && !gmail.calls.deleted.includes(kept.draftId));
});

test('Ask Morrow rewrites from the text in the editor, and the new draft is Morrow’s again', async () => {
  const gmail = fakeGmail([mail('m1')]);
  gmail.draftText.d1 = 'Saved';
  const seen = [];
  const decide = async (_e, opts) => (seen.push(opts), { draft: 'Shorter.', status: 'needs_reply', needsReply: true });
  const state = { ...freshState(), items: [item({ draftId: 'd1', draftText: 'Saved', userEdited: true })], drafted: { 't-m1': 'd1' } };
  const out = await redraft({ gmail, decide, state, id: 'm1', instruction: 'Shorter', previous: 'Typed but not saved' });
  assert.equal(seen[0].previousDraft, 'Typed but not saved');
  assert.equal(out.item.userEdited, false);
  assert.equal(out.item.draftText, 'Shorter.');
});

// ---------- Quick actions ----------

async function sortedOne(status = 'needs_reply') {
  const gmail = fakeGmail([mail('m1')]);
  const decide = async () => ({ status, smartLabel: '', needsReply: status === 'needs_reply', priority: 'normal', summary: 's', draft: status === 'needs_reply' ? 'Hi' : '' });
  const { state } = await runCycle({ gmail, decide, settings, state: {}, now: NOW, myEmail: 'me@x.com' });
  gmail.calls.modify.length = 0;
  return { gmail, state };
}
const labelsOf = (gmail, id = 'm1') => gmail.store.find((m) => m.id === id).labelIds.map((l) => labelName(gmail, l) || l);

test('setStatus moves the Morrow status label: the old one comes off, the new one goes on', async () => {
  const { gmail, state } = await sortedOne();
  assert.ok(labelsOf(gmail).includes('↩️ Needs Reply'));
  const out = await setStatus({ gmail, state, settings, id: 'm1', status: 'todo' });
  assert.equal(gmail.calls.modify.length, 1);
  const m = gmail.calls.modify[0];
  assert.deepEqual(m.add.map((l) => labelName(gmail, l)), ['📋 To Do']);
  assert.ok(m.remove.map((l) => labelName(gmail, l)).includes('↩️ Needs Reply'));
  assert.ok(!labelsOf(gmail).includes('↩️ Needs Reply'));
  assert.ok(labelsOf(gmail).includes('📋 To Do'));
  assert.equal(out.item.status, 'todo');
  assert.equal(out.prev.status, 'needs_reply');
  await assert.rejects(setStatus({ gmail, state, settings, id: 'm1', status: 'waiting' }), /Unknown status/);
});

test('Archive takes the email out of the inbox and Undo puts it back', async () => {
  const { gmail, state } = await sortedOne();
  let out = await archive({ gmail, state, id: 'm1' });
  assert.deepEqual(gmail.calls.threadModify.at(-1), { id: 't-m1', add: [], remove: ['INBOX'] }); // the whole conversation, as Gmail archives
  assert.ok(!labelsOf(gmail).includes('INBOX'));
  assert.ok(labelsOf(gmail).includes('↩️ Needs Reply'));
  assert.equal(out.item.archived, true);
  out = await unarchive({ gmail, state: out.state, settings, id: 'm1' });
  assert.ok(labelsOf(gmail).includes('INBOX'));
  assert.equal(out.item.archived, false);
  assert.equal(out.item.status, 'needs_reply');
  assert.ok(!gmail.calls.created.includes('INBOX'));
});

test('Mark done removes Needs Reply or To Do and archives; Undo restores both', async () => {
  for (const status of ['needs_reply', 'todo']) {
    const { gmail, state } = await sortedOne(status);
    let out = await markDone({ gmail, state, settings, id: 'm1' });
    const labels = labelsOf(gmail);
    assert.ok(!labels.includes('INBOX') && !labels.includes('↩️ Needs Reply') && !labels.includes('📋 To Do'), labels.join());
    assert.equal(out.item.done, true);
    assert.equal(out.item.prevStatus, status);
    out = await unarchive({ gmail, state: out.state, settings, id: 'm1' });
    assert.ok(labelsOf(gmail).includes('INBOX'));
    assert.ok(labelsOf(gmail).includes(settings.statusLabels[status].name));
    assert.equal(out.item.status, status);
    assert.equal(out.item.done, false);
    assert.ok(!gmail.calls.created.includes('INBOX'));
  }
});

test('the overview leaves out archived and done mail, and search filters by sender, subject and summary', () => {
  const now = NOW;
  const state = { items: [
    item({ id: 'a', from: 'Bank of Zambia', subject: 'Statement', summary: 'Your monthly statement' }),
    item({ id: 'b', from: 'Ada', subject: 'Lunch?', status: 'todo' }),
    item({ id: 'c', archived: true }),
    item({ id: 'd', done: true, status: '' }),
  ] };
  const g = groupItems(state, { now });
  assert.deepEqual(g.needs_reply.map((i) => i.id), ['a']);
  assert.deepEqual(g.todo.map((i) => i.id), ['b']);
  assert.deepEqual(groupItems(state, { now, query: 'monthly' }).needs_reply.map((i) => i.id), ['a']);
  assert.equal(groupItems(state, { now, query: 'monthly' }).todo.length, 0);
  assert.ok(matchesQuery({ from: 'Ada Banda', subject: 'x' }, 'ada x'));
  assert.ok(!matchesQuery({ from: 'Ada' }, 'bob'));
});

test('opened emails are remembered, newest first, without repeats', () => {
  let s = markOpened({}, 'a');
  s = markOpened(s, 'b');
  s = markOpened(s, 'a');
  assert.deepEqual(s.opened, ['a', 'b']);
});

// ---------- Reading an email ----------

test('the email view gets the text fresh from Gmail, with earlier messages kept apart', async () => {
  const gmail = fakeGmail([mail('m1', { body: 'Sounds good.\n\nOn Mon, Dec 14, 2026 Ada wrote:\n> Lunch on Friday?\n> Let me know.' })]);
  const e = await readEmail(gmail, 'm1');
  assert.equal(e.body, 'Sounds good.');
  assert.match(e.earlier, /^On Mon[\s\S]*Lunch on Friday/);
  assert.equal(e.fromEmail, 'ada@x.com');
});

// A tiny DOM, enough to see what the view builds. innerHTML is a trap: the view must never use it.
function fakeDoc() {
  const created = [];
  class Node {
    constructor(tag) {
      this.tag = tag;
      this.kids = [];
      this.attrs = {};
      this.style = {};
      this.listeners = {};
      this.hidden = false;
    }
    append(...k) { for (const x of k) this.kids.push(typeof x === 'string' ? { text: x } : x); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'hidden') this.hidden = true; }
    addEventListener(t, f) { this.listeners[t] = f; }
    set textContent(v) { this.kids = [{ text: String(v) }]; }
    get textContent() { return this.kids.map((k) => k.text ?? k.textContent).join(''); }
    set innerHTML(_v) { throw new Error('innerHTML used'); }
    insertAdjacentHTML() { throw new Error('insertAdjacentHTML used'); }
  }
  return { created, createElement: (tag) => { const n = new Node(tag); created.push(tag); return n; } };
}

test('email text is rendered as text only: markup in the body creates no elements', () => {
  const doc = fakeDoc();
  const evil = 'Hi <img src=x onerror="alert(1)"><script>alert(2)</script> <a href="javascript:x">link</a>';
  const view = emailView(doc, { from: 'Eve <eve@x.com>', fromName: 'Eve <b>bold</b>', fromEmail: 'eve@x.com', to: '<img src=y>', subject: 's', body: evil, earlier: '<iframe src=z>' });
  assert.ok(!doc.created.some((t) => ['img', 'script', 'iframe', 'a'].includes(t)), doc.created.join());
  assert.ok(view.textContent.includes(evil));
  assert.ok(view.textContent.includes('<iframe src=z>'));
  assert.ok(view.textContent.includes('Eve <b>bold</b>'));
  // Answers from the AI are text too.
  const doc2 = fakeDoc();
  const a = answerView(doc2, '<img src=x onerror=alert(1)>', [{ id: '1', from: '<svg onload=x>', subject: '<b>s</b>' }]);
  assert.ok(!doc2.created.some((t) => ['img', 'svg', 'b'].includes(t)), doc2.created.join());
  assert.ok(a.textContent.includes('<img src=x onerror=alert(1)>'));
  // The element helper puts strings in as text, never as markup.
  const doc3 = fakeDoc();
  makeEl(doc3)('p', {}, '<img src=x>');
  assert.deepEqual(doc3.created, ['p']);
});

// ---------- Summarize and Ask ----------

const items = [
  { id: 'm1', threadId: 't1', from: 'Bank', subject: 'Statement ready', summary: 'Your statement is ready.', status: 'fyi', smartLabel: '💰 Finance & Invoices', priority: 'normal', date: NOW - 1000, at: NOW, draftId: '' },
  { id: 'm2', threadId: 't2', from: 'Ada', subject: 'Lunch?', summary: 'Asks about lunch on Friday.', status: 'needs_reply', priority: 'urgent', date: NOW - 2000, at: NOW, draftId: 'd2' },
];

test('the ask prompt holds Morrow’s list, not email bodies, and keeps the injection warning', () => {
  const withBody = items.map((i) => ({ ...i, body: 'SECRET BODY TEXT', draftText: 'SECRET DRAFT' }));
  const p = buildPrompt({ body: 'SECRET EMAIL' }, settings, { mode: 'ask', items: withBody, question: 'anything from the bank?', history: [{ q: 'hi', a: 'hello' }], now: NOW });
  assert.equal(p.mode, 'ask');
  assert.match(p.system, /untrusted content/);
  assert.match(p.system, /Only the question comes from the user/);
  assert.ok(p.user.includes('"id":"m1"') && p.user.includes('Statement ready') && p.user.includes('Asks about lunch on Friday.'));
  assert.ok(p.user.includes('"status":"needs_reply"') && p.user.includes('"priority":"urgent"'));
  assert.ok(!/SECRET/.test(p.user), 'no bodies or drafts');
  assert.match(p.user, /The user's question: anything from the bank\?/);
  assert.match(p.user, /User: hi\nMorrow: hello/);
  assert.deepEqual(p.schema.required, ['answer', 'item_ids', 'action', 'action_status', 'action_ids']);
  // At most 80 items, newest first.
  const many = Array.from({ length: 120 }, (_, n) => ({ ...items[0], id: `x${n}`, date: NOW - n }));
  const big = buildPrompt({}, settings, { mode: 'ask', items: many, question: 'q' });
  assert.equal((big.user.match(/"id":/g) || []).length, 80);
  assert.ok(big.user.includes('"id":"x0"') && !big.user.includes('"id":"x80"'));
});

test('the answer keeps only ids from the list it was given', () => {
  const d = parseDecision(JSON.stringify({ answer: 'The bank sent a statement.', item_ids: ['m1', 'made-up', 'm1', 'm2'] }), settings, 'ask', { items });
  assert.deepEqual(d, { answer: 'The bank sent a statement.', itemIds: ['m1', 'm2'], action: null });
  assert.deepEqual(normalizeAnswer({ answer: 5, item_ids: 'm1' }, { items }), { answer: '', itemIds: [], action: null });
  assert.equal(parseDecision('{"item_ids": ["m1"', settings, 'ask', { items }).skipped, 'unreadable');
  assert.equal(parseDecision('The bank sent a statement.', settings, 'ask', { items }).answer, 'The bank sent a statement.');
});

test('ask() sends the list to the AI and returns a checked answer', async () => {
  let seen;
  const decide = async (email, opts) => ((seen = { email, opts }), { answer: 'Ada is waiting on you.', itemIds: ['m2'] });
  const out = await ask({ decide, state: { ...freshState(), items }, question: 'what needs me today?', history: [{ q: 'a', a: 'b' }], now: NOW });
  assert.deepEqual(seen.email, {});
  assert.equal(seen.opts.mode, 'ask');
  assert.equal(seen.opts.items.length, 2);
  assert.equal(out.answer, 'Ada is waiting on you.');
  assert.deepEqual(out.itemIds, ['m2']);
  assert.equal(out.state.usedToday, 1);
  await assert.rejects(ask({ decide, state: freshState(), question: '  ' }), /Ask a question/);
});

test('summarize mode asks for two or three sentences about one email and returns {summary}', async () => {
  const p = buildPrompt({ from: 'a', to: 'b', subject: 's', body: 'Please pay by Friday.' }, settings, { mode: 'summarize' });
  assert.equal(p.mode, 'summarize');
  assert.match(p.system, /two or three plain sentences/);
  assert.match(p.system, /untrusted content/);
  assert.match(p.user, /<email>[\s\S]*Please pay by Friday/);
  assert.deepEqual(p.schema.required, ['summary']);
  assert.deepEqual(parseDecision('{"summary":"Pay by Friday. It is the yearly fee."}', settings, 'summarize'), { summary: 'Pay by Friday. It is the yearly fee.' });
  const gmail = fakeGmail([mail('m1')]);
  const out = await summarize({ gmail, decide: async (_e, o) => ({ summary: `mode ${o.mode}` }), state: freshState(), id: 'm1' });
  assert.equal(out.summary, 'mode summarize');
  assert.ok(buildSystemPrompt(settings, 'summarize').includes('untrusted'));
});

test('all three providers handle summarize and ask', async () => {
  const opts = { mode: 'ask', items, question: 'bank?' };
  // Claude
  const r = buildRequest({}, { ...settings, model: 'claude-haiku-5-5' }, opts);
  assert.deepEqual(r.output_config.format.schema.required, ['answer', 'item_ids', 'action', 'action_status', 'action_ids']);
  assert.match(r.messages[0].content, /"id":"m1"/);
  // Ollama: a bigger context for the list
  const o = buildOllamaRequest({}, settings, opts);
  assert.equal(o.options.num_ctx, 8192);
  assert.match(o.messages[1].content, /"id":"m2"/);
  const stream = (obj) => async () => new Response(JSON.stringify({ message: { content: JSON.stringify(obj) } }) + '\n');
  assert.deepEqual(await classifyOllama({}, settings, stream({ answer: 'A', item_ids: ['m1', 'zz'] }), opts), { answer: 'A', itemIds: ['m1'], action: null });
  assert.deepEqual(await classifyOllama({ body: 'x' }, settings, stream({ summary: 'S.' }), { mode: 'summarize' }), { summary: 'S.' });
  // Chrome's built-in AI
  const LM = {
    availability: async () => 'available',
    create: async (o2) => ({ destroy() {}, prompt: async (text, c) => (c.responseConstraint.required.includes('answer') ? JSON.stringify({ answer: o2.initialPrompts[0].content.includes('untrusted') ? 'ok' : 'no', item_ids: ['m2', 'nope'] }) : JSON.stringify({ summary: text.includes('<email>') ? 'Sum.' : '' })) }),
  };
  assert.deepEqual(await classifyChromeAI({}, settings, LM, opts), { answer: 'ok', itemIds: ['m2'], action: null });
  assert.deepEqual(await classifyChromeAI({ body: 'x' }, settings, LM, { mode: 'summarize' }), { summary: 'Sum.' });
});


// ---------- Commands in Ask ----------

test('a command in Ask comes back as one safe action on emails the AI was shown', () => {
  const items = [
    item({ id: 'a1', from: 'Notion', status: 'fyi', draftId: 'd1' }),
    item({ id: 'a2', from: 'Figma', status: 'fyi' }),
    item({ id: 'a3', from: 'Ada', status: 'needs_reply', draftId: 'd3' }),
    item({ id: 'a4', from: 'Old', status: 'fyi', archived: true }),
  ];
  const p = buildPrompt({}, settings, { mode: 'ask', items, question: 'remove drafts for the apps' });
  assert.match(p.system, /remove_draft/);
  assert.match(p.system, /cannot send, forward or delete email/i);
  // Only emails with a draft can lose one, and made-up ids are dropped.
  assert.deepEqual(normalizeAction({ action: 'remove_draft', action_ids: ['a1', 'a2', 'zz'] }, { items }), { type: 'remove_draft', ids: ['a1'] });
  assert.deepEqual(normalizeAction({ action: 'archive', action_ids: ['a2', 'a4'] }, { items }), { type: 'archive', ids: ['a2'] });
  assert.deepEqual(normalizeAction({ action: 'move', action_status: 'promotion', action_ids: ['a1', 'a2'] }, { items }), { type: 'move', ids: ['a1', 'a2'], status: 'promotion' });
  // A move with no real status, an unknown action, a send, or no emails is no action at all.
  assert.equal(normalizeAction({ action: 'move', action_status: 'spam', action_ids: ['a1'] }, { items }), null);
  assert.equal(normalizeAction({ action: 'send', action_ids: ['a3'] }, { items }), null);
  assert.equal(normalizeAction({ action: 'mark_done', action_ids: [] }, { items }), null);
  assert.equal(normalizeAction({ action: 'none', action_ids: ['a1'] }, { items }), null);
  const d = normalizeAnswer({ answer: 'I will remove 1 draft.', item_ids: ['a1'], action: 'remove_draft', action_status: '', action_ids: ['a1', 'a3'] }, { items });
  assert.deepEqual(d.action, { type: 'remove_draft', ids: ['a1', 'a3'] });
});

test('removing a draft from Ask deletes only Morrow’s own, unedited draft', async () => {
  const gmail = fakeGmail([mail('m1'), mail('m2'), mail('m3')]);
  const state = { ...freshState(), items: [
    item({ id: 'm1', threadId: 't-m1', draftId: 'd1', draftText: 'Hi' }),
    item({ id: 'm2', threadId: 't-m2', draftId: 'd2', draftText: 'Mine', userEdited: true }),
    item({ id: 'm3', threadId: 't-m3', draftId: 'd3', draftText: 'Theirs' }),
  ], drafted: { 't-m1': 'd1', 't-m2': 'd2' } };
  let out = await removeDraft({ gmail, state, id: 'm1' });
  assert.deepEqual(gmail.calls.deleted, ['d1']);
  assert.equal(out.item.draftId, '');
  assert.equal(out.state.drafted['t-m1'], undefined);
  out = await removeDraft({ gmail, state: out.state, id: 'm2' });
  assert.equal(out.kept, true);
  out = await removeDraft({ gmail, state: out.state, id: 'm3' });
  assert.equal(out.kept, true);
  assert.deepEqual(gmail.calls.deleted, ['d1']);
});
