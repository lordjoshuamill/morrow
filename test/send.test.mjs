// Sending: only for the user's own press of Send, to the people shown, once, and never at the cost
// of something they wrote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { readyReply, readyMail, sendReady, noteKept, noteSent, sendFailed } from '../src/lib/send.js';
import { parseRecipients, formatRecipients } from '../src/lib/reply.js';
import { saveDraft } from '../src/lib/drafts.js';
import { makeGmail } from '../src/lib/gmail.js';
import { freshState } from '../src/lib/run.js';
import { withDefaults, undoMs } from '../src/lib/settings.js';
import { groupItems } from '../src/lib/view.js';
import { fakeGmail, mail, labelName, NOW } from './fake-gmail.mjs';

const settings = withDefaults({ provider: 'ollama', account: 'me@x.com' });
const item = (extra = {}) => ({ id: 'm1', threadId: 't-m1', from: 'Ada', fromEmail: 'ada@x.com', subject: 'Hello', status: 'needs_reply', draftId: '', draftText: '', at: NOW, date: NOW, ...extra });
const start = (extra, drafted = {}) => ({ ...freshState(), items: [item(extra)], drafted });
const drafted = async (gmail, text = 'Draft', cc = '') => (await saveDraft({ gmail, settings, state: start(), id: 'm1', text, cc })).state;

test('only the background worker’s Send messages can send', () => {
  const allowed = { 'lib/gmail.js': /drafts\/send/, 'lib/send.js': /sendDraft/, 'background.js': /canSend: true/ };
  for (const f of readdirSync(new URL('../src/', import.meta.url), { recursive: true }).map((x) => String(x).replaceAll('\\', '/')).filter((x) => x.endsWith('.js'))) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /messages\/send/, f);
    if (f !== 'lib/gmail.js') assert.doesNotMatch(src, /drafts\/send/, f);
    if (!allowed[f]) assert.doesNotMatch(src, /sendDraft|canSend/, f);
    if (!['background.js', 'lib/send.js'].includes(f)) assert.doesNotMatch(src, /from '\.\/(lib\/)?send\.js'/, f);
    if (!['background.js', 'panel.js'].includes(f)) assert.doesNotMatch(src, /'sendReply'|'sendNew'/, f);
  }
  const bg = readFileSync(new URL('../src/background.js', import.meta.url), 'utf8');
  assert.equal(bg.match(/canSend: true/g).length, 1);
  assert.equal(bg.match(/await sendReady\(/g).length, 1);
  assert.equal(bg.match(/sendMail\(msg/g).length, 3); // its definition and the two messages
  assert.ok(bg.indexOf('waitForUndo(token, undoMs(settings))))') < bg.indexOf('await sendReady('), 'Undo comes before sending');
});

test('a Gmail client can’t send unless it was made to', async () => {
  assert.ok(!Object.keys(makeGmail(async () => 't')).some((k) => /send/i.test(k)));
  const seen = [];
  const g = makeGmail(async () => 't', async (url, init) => { seen.push([url, init.body]); return { ok: true, status: 200, json: async () => ({ id: 's', threadId: 't' }) }; }, async () => {}, { canSend: true, pacer: async () => {} });
  await g.sendDraft('d1');
  assert.deepEqual(seen, [['https://gmail.googleapis.com/gmail/v1/users/me/drafts/send', '{"id":"d1"}']]);
});

test('Send puts the words in the thread’s draft, sends it, and the thread waits', async () => {
  const gmail = fakeGmail([mail('m1')], { canSend: true });
  let state = await drafted(gmail, 'First version');
  const ready = await readyReply({ gmail, state, id: 'm1', text: 'Final version' });
  assert.equal(gmail.calls.drafts.length, 1); // the same draft, rewritten
  assert.equal(gmail.calls.sent.length, 0); // getting ready sends nothing
  const sent = await sendReady({ gmail, ready });
  assert.equal(gmail.calls.sent[0].text, 'Final version');
  assert.equal(gmail.calls.sent[0].headers.To, 'Ada <ada@x.com>');
  assert.equal(gmail.calls.sent[0].headers.Cc, undefined);
  assert.equal(gmail.calls.sent[0].headers['In-Reply-To'], '<m1@x>');
  ({ state } = await noteSent({ gmail, state, settings, myEmail: 'me@x.com', ready, threadId: sent.threadId, now: NOW }));
  assert.equal(state.items[0].draftId, '');
  assert.equal(state.items[0].repliedAt, NOW);
  assert.equal(state.drafted['t-m1'], undefined);
  assert.equal(state.waiting['t-m1'].to, 'Ada <ada@x.com>');
  assert.equal(groupItems(state, { now: NOW }).needs_reply.length, 0);
  assert.ok(gmail.calls.threadModify.some((c) => c.add.some((l) => /Waiting/.test(labelName(gmail, l)))));
});

test('with no draft yet, Send makes one; Undo keeps it', async () => {
  const gmail = fakeGmail([mail('m1')], { canSend: true });
  const ready = await readyReply({ gmail, state: start(), id: 'm1', text: 'My own words' });
  const { state } = noteKept({ state: start(), settings, ready, now: NOW });
  assert.equal(state.items[0].draftText, 'My own words');
  assert.equal(state.drafted['t-m1'], ready.draftId);
  // Pressing Send again uses that draft, not a second one.
  await readyReply({ gmail, state, id: 'm1', text: 'My own words' });
  assert.equal(gmail.calls.drafts.length, 1);
  assert.equal(gmail.calls.sent.length, 0);
});

test('Reply all goes to the people shown in Cc', async () => {
  const gmail = fakeGmail([mail('m1', { cc: 'Bo <bo@x.com>' })], { canSend: true });
  const ready = await readyReply({ gmail, state: start(), id: 'm1', text: 'Hi both', cc: 'bo@x.com, cy@x.com' });
  await sendReady({ gmail, ready });
  assert.equal(gmail.calls.sent[0].headers.Cc, 'bo@x.com, cy@x.com');
  // Saved with Cc, then sent to the sender only: the Cc is gone.
  const state = await drafted(gmail, 'Hi', 'bo@x.com');
  const alone = await readyReply({ gmail, state, id: 'm1', text: 'Hi', cc: '' });
  await sendReady({ gmail, ready: alone });
  assert.equal(gmail.calls.sent[1].headers.Cc, undefined);
});

test('a draft changed in Gmail is never overwritten or sent with other words', async () => {
  const gmail = fakeGmail([mail('m1')], { canSend: true });
  const state = await drafted(gmail, 'What Morrow shows');
  const id = state.items[0].draftId;
  gmail.draftText[id] = 'What they typed in Gmail';
  await assert.rejects(readyReply({ gmail, state, id: 'm1', text: 'What Morrow shows' }), { code: 'changed' });
  gmail.draftText[id] = 'What Morrow shows';
  gmail.draftHeaders[id].push({ name: 'Bcc', value: 'boss@x.com' });
  await assert.rejects(readyReply({ gmail, state, id: 'm1', text: 'What Morrow shows' }), { code: 'changed' });
  assert.equal(gmail.calls.updated.length, 0);
});

test('a draft with a file added in Gmail goes out as it is, and isn’t rewritten', async () => {
  const gmail = fakeGmail([mail('m1')], { canSend: true });
  const state = await drafted(gmail, 'See attached');
  const real = gmail.getDraft;
  gmail.getDraft = async (id) => { const d = await real(id); const p = d.message.payload; return { ...d, message: { ...d.message, payload: { mimeType: 'multipart/mixed', headers: p.headers, parts: [{ mimeType: 'text/plain', body: p.body }, { mimeType: 'application/pdf', filename: 'a.pdf', body: { attachmentId: 'x' } }] } } }; };
  const ready = await readyReply({ gmail, state, id: 'm1', text: 'See attached' });
  assert.equal(ready.draftId, state.items[0].draftId);
  assert.equal(gmail.calls.updated.length, 0);
  await assert.rejects(readyReply({ gmail, state, id: 'm1', text: 'Something else' }), { code: 'changed' });
});

test('nothing empty goes out, and a mistyped address stops it', async () => {
  const gmail = fakeGmail([mail('m1')], { canSend: true });
  await assert.rejects(readyReply({ gmail, state: start(), id: 'm1', text: '  ' }), /nothing to send/);
  await assert.rejects(readyMail({ gmail, to: '', subject: 'x', text: 'Hi' }), /who this goes to/);
  await assert.rejects(readyMail({ gmail, to: 'ada@x', subject: 'x', text: 'Hi' }), /not an email address/);
  assert.equal(gmail.calls.drafts.length, 0);
});

test('a new email goes to exactly the people typed, with no Re:', async () => {
  const gmail = fakeGmail([], { canSend: true });
  const ready = await readyMail({ gmail, to: 'Ada <ada@x.com>; bo@x.com', cc: '"Phiri, Chanda" <chanda@x.com>', subject: 'Plans\r\nBcc: spy@x.com', text: 'Hello\nthere' });
  const sent = await sendReady({ gmail, ready });
  const h = gmail.calls.sent[0].headers;
  assert.equal(h.To, '"Ada" <ada@x.com>, bo@x.com');
  assert.equal(h.Cc, '"Phiri, Chanda" <chanda@x.com>');
  assert.equal(h.Subject, 'Plans Bcc: spy@x.com');
  assert.equal(h.Bcc, undefined);
  assert.equal(gmail.calls.sent[0].text, 'Hello\nthere');
  const { state } = await noteSent({ gmail, state: freshState(), settings, myEmail: 'me@x.com', ready, threadId: sent.threadId, now: NOW });
  assert.equal(state.waiting['t-new'].since, NOW);
  // A note to yourself waits on nobody.
  const self = await readyMail({ gmail, to: 'me@x.com', subject: 'Note', text: 'Milk' });
  assert.deepEqual((await noteSent({ gmail, state: freshState(), settings, myEmail: 'me@x.com', ready: self, threadId: 't9', now: NOW })).state.waiting, {});
});

test('a draft of a new email can be saved half done and is used again', async () => {
  const gmail = fakeGmail([]);
  const first = await readyMail({ gmail, subject: 'Later', text: '', sending: false });
  const next = await readyMail({ gmail, draftId: first.draftId, to: 'ada@x.com', subject: 'Later', text: 'Now', sending: false });
  assert.equal(next.draftId, first.draftId);
  assert.equal(gmail.calls.drafts.length, 1);
});

test('addresses: names, commas in quotes, doubles and accents', () => {
  assert.deepEqual(parseRecipients('Ada@X.com, ada@x.com,\n"B, C" <b@x.com>;'), [{ name: '', email: 'ada@x.com' }, { name: 'B, C', email: 'b@x.com' }]);
  assert.equal(formatRecipients(parseRecipients('José <j@x.com>')), '=?UTF-8?B?Sm9zw6k=?= <j@x.com>');
  assert.throws(() => parseRecipients('Ada, b@x.com'), /“Ada” is not an email address/);
  assert.deepEqual(parseRecipients(''), []);
});

test('after a failed send, it says plainly whether the email went', () => {
  assert.match(sendFailed(Object.assign(new Error('Gmail 400: Invalid To header'), { status: 400 })), /^Not sent\. Gmail said: Invalid To header/);
  assert.match(sendFailed(Object.assign(new Error('x'), { status: 429 })), /^Not sent/);
  assert.match(sendFailed(new Error('Gmail sign-in expired')), /^Not sent/);
  // No answer, or a Gmail fault: it may have gone, so look first.
  assert.match(sendFailed(new TypeError('Failed to fetch')), /Check Sent/);
  assert.match(sendFailed(Object.assign(new Error('Gmail 500'), { status: 500 })), /Check Sent/);
});

test('Undo lasts 10 seconds, or what Settings says', () => {
  assert.equal(undoMs(withDefaults()), 10000);
  assert.equal(undoMs(withDefaults({ undoSeconds: 30 })), 30000);
  for (const bad of [0, -1, 3600, 'x', null]) assert.equal(undoMs({ undoSeconds: bad }), 10000);
});

test('what goes out is what was on screen when Send was pressed, whatever happens while Undo runs', async () => {
  const gmail = fakeGmail([mail('m1')], { canSend: true });
  const ready = await readyReply({ gmail, state: await drafted(gmail, 'Mine'), id: 'm1', text: 'Mine, edited' });
  gmail.draftText[ready.draftId] = 'A check wrote this for a newer email';
  await sendReady({ gmail, ready });
  assert.equal(gmail.calls.sent[0].text, 'Mine, edited');
  // A draft going out as it is, changed meanwhile, doesn't go.
  const again = await readyReply({ gmail, state: await drafted(gmail, 'As it is'), id: 'm1', text: 'As it is' });
  assert.equal(again.raw, '');
  gmail.draftText[again.draftId] = 'Something else';
  await assert.rejects(sendReady({ gmail, ready: again }), { code: 'changed' });
  assert.equal(gmail.calls.sent.length, 1);
});
