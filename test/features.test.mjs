import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personMatches, findPerson, personSkipsAI, personDecision, applyPerson, normalizePerson } from '../src/lib/people.js';
import { snoozeChoices, snooze, unsnooze, wakeDue, nextWake } from '../src/lib/snooze.js';
import { parseUnsubscribe, unsubscribeCompose, newsletterSenders } from '../src/lib/newsletters.js';
import { briefData, briefDue, greeting } from '../src/lib/brief.js';
import { groupItems, boxItems } from '../src/lib/view.js';
import { withDefaults } from '../src/lib/settings.js';
import { processEmail, freshState } from '../src/lib/run.js';
import { buildSystemPrompt } from '../src/lib/prompt.js';

const NOW = new Date(2026, 11, 15, 9, 0).getTime(); // Tuesday 9:00
const ada = { fromEmail: 'ada@harbor.example', fromName: 'Ada Banda', from: 'Ada Banda <ada@harbor.example>' };

test('people rules match an address, a domain or a name', () => {
  assert.ok(personMatches({ match: 'ada@harbor.example' }, ada));
  assert.ok(personMatches({ match: '@harbor.example' }, ada));
  assert.ok(personMatches({ match: 'harbor.example' }, { fromEmail: 'x@mail.harbor.example' }));
  assert.ok(personMatches({ match: 'Ada Banda' }, ada));
  assert.ok(personMatches({ match: 'banda' }, ada));
  assert.ok(!personMatches({ match: 'ad' }, ada));
  assert.ok(!personMatches({ match: 'bob@harbor.example' }, ada));
  assert.ok(!personMatches({ match: '@evil-harbor.example' }, ada));
  assert.equal(findPerson(ada, [{ match: 'nobody' }, { match: '@harbor.example', urgent: true }]).urgent, true);
  assert.deepEqual(normalizePerson({ match: ' x ', status: 'bogus', note: 'n'.repeat(400) }).note.length, 300);
});

test('a people rule can skip the AI, or steer it with a note', async () => {
  const settings = withDefaults({ people: [{ match: '@harbor.example', status: 'todo', urgent: true, smartLabel: '💰 Finance & Invoices' }] });
  assert.equal(settings.people.length, 1);
  const rule = settings.people[0];
  assert.ok(personSkipsAI(rule));
  const d = personDecision(rule, settings, { snippet: 'Invoice attached' });
  assert.equal(d.status, 'todo');
  assert.equal(d.priority, 'urgent');
  assert.equal(d.smartLabel, '💰 Finance & Invoices');
  assert.ok(!personSkipsAI({ ...rule, note: 'formal' }));
  const out = applyPerson({ status: 'needs_reply', needsReply: true, draft: 'Hi', priority: 'normal', smartLabel: '' }, { status: '', noDraft: true, urgent: true }, settings);
  assert.equal(out.draft, '');
  assert.equal(out.priority, 'urgent');
  const p = buildSystemPrompt(settings, 'sort', { personNote: 'Always reply formally.' });
  assert.match(p, /note about this sender\. Follow it: Always reply formally\./);
});

test('processEmail applies a people rule and passes its note to the AI', async () => {
  const settings = withDefaults({ people: [{ match: 'ada@harbor.example', note: 'Always reply formally.', urgent: true }] });
  const calls = [];
  const gmail = { listLabels: async () => [], createLabel: async (n) => ({ id: `L-${n}` }), modifyMessage: async () => {}, createDraft: async () => ({ id: 'd1' }) };
  const decide = async (email, opts) => (calls.push(opts), { status: 'needs_reply', smartLabel: '', priority: 'normal', summary: 's', draft: 'Dear Ada', needsReply: true });
  const state = freshState();
  const item = await processEmail({ gmail, decide, settings, state, now: NOW }, { ...ada, id: 'm1', threadId: 't1', subject: 'Hi', snippet: 'x', internalDate: NOW, listUnsubscribe: '' });
  assert.equal(calls[0].personNote, 'Always reply formally.');
  assert.equal(item.priority, 'urgent');
  assert.equal(item.draftId, 'd1');
  assert.equal(item.fromEmail, 'ada@harbor.example');
});

test('snooze times, snoozing, waking and unsnoozing', async () => {
  const c = Object.fromEntries(snoozeChoices(NOW).map((x) => [x.key, new Date(x.at)]));
  assert.equal(c.later.getHours(), 12);
  assert.equal(c.tonight.getHours(), 18);
  assert.equal(c.tomorrow.getDate(), 16);
  assert.equal(c.tomorrow.getHours(), 8);
  assert.equal(c.weekend.getDay(), 6);
  assert.equal(c.nextweek.getDay(), 1);
  assert.ok(c.nextweek > new Date(NOW));
  const late = new Date(2026, 11, 15, 17, 50).getTime();
  assert.equal(snoozeChoices(late).find((x) => x.key === 'tonight'), undefined);
  assert.equal(snoozeChoices(late)[0].label, 'Later today');
  assert.equal(snoozeChoices(new Date(2026, 11, 15, 22, 0).getTime())[0].label, 'In 3 hours');

  const mods = [];
  const gmail = { modifyThread: async (id, add, remove) => mods.push({ id, add, remove }) };
  let state = { ...freshState(), items: [{ id: 'm1', threadId: 't1', status: 'todo', date: NOW - 1000, at: NOW }, { id: 'm2', threadId: 't2', status: 'fyi', date: NOW, at: NOW }], opened: ['m1'] };
  await assert.rejects(snooze({ gmail, state, id: 'm1', until: NOW + 1000, now: NOW }), /future/);
  ({ state } = await snooze({ gmail, state, id: 'm1', until: NOW + 3600e3, now: NOW }));
  assert.deepEqual(mods.at(-1), { id: 't1', add: [], remove: ['INBOX'] });
  assert.equal(groupItems(state, { now: NOW }).todo.length, 0);
  assert.equal(boxItems(state, 'snoozed', { now: NOW }).length, 1);
  assert.equal(nextWake(state), NOW + 3600e3);
  let out = await wakeDue({ gmail, state, now: NOW + 1000 });
  assert.equal(out.woke.length, 0);
  out = await wakeDue({ gmail, state, now: NOW + 3600e3 + 1 });
  assert.equal(out.woke.length, 1);
  assert.deepEqual(mods.at(-1), { id: 't1', add: ['INBOX', 'UNREAD'], remove: [] });
  state = out.state;
  assert.equal(state.items[0].id, 'm1');
  assert.ok(!state.opened.includes('m1'));
  assert.equal(groupItems(state, { now: NOW + 3600e3 + 1 }).todo[0].id, 'm1');
  ({ state } = await snooze({ gmail, state, id: 'm2', until: NOW + 7200e3, now: NOW }));
  ({ state } = await unsnooze({ gmail, state, id: 'm2' }));
  assert.equal(state.items.find((i) => i.id === 'm2').snoozedUntil, undefined);
  assert.deepEqual(mods.at(-1).add, ['INBOX']);
});

test('newsletters: unsubscribe links are parsed safely and senders grouped by volume', () => {
  assert.deepEqual(parseUnsubscribe('<https://news.example/u?id=1>, <mailto:leave@news.example?subject=Unsubscribe%20me>'), { url: 'https://news.example/u?id=1', mailto: 'leave@news.example', subject: 'Unsubscribe me' });
  assert.equal(parseUnsubscribe('<javascript:alert(1)>'), null);
  assert.equal(parseUnsubscribe('<http://plain.example/u>'), null);
  assert.match(unsubscribeCompose({ mailto: 'leave@news.example' }), /^https:\/\/mail\.google\.com\/mail\/\?view=cm&fs=1&to=leave%40news\.example&su=unsubscribe$/);
  const items = [
    { id: '1', from: 'Dense', fromEmail: 'd@dense.example', unsub: { url: 'https://dense.example/u' }, date: NOW - 1000 },
    { id: '2', from: 'Dense', fromEmail: 'd@dense.example', unsub: { url: 'https://dense.example/u2' }, date: NOW, archived: true },
    { id: '3', from: 'Shop', fromEmail: 's@shop.example', unsub: { mailto: 'u@shop.example' }, date: NOW },
    { id: '4', from: 'Old', fromEmail: 'o@old.example', unsub: { url: 'https://old.example' }, date: NOW - 60 * 864e5 },
    { id: '5', from: 'Ada', fromEmail: 'ada@x.example', date: NOW },
  ];
  const s = newsletterSenders(items, { now: NOW });
  assert.deepEqual(s.map((x) => [x.email, x.count, x.inInbox]), [['d@dense.example', 2, 1], ['s@shop.example', 1, 1]]);
  assert.equal(s[0].unsub.url, 'https://dense.example/u2');
});

test('the morning brief counts what needs you and picks urgent mail first', () => {
  const state = {
    items: [
      { id: 'a', status: 'needs_reply', priority: 'normal', draftId: 'd', date: NOW - 3600e3 },
      { id: 'b', status: 'todo', priority: 'urgent', date: NOW - 7200e3 },
      { id: 'c', status: 'fyi', priority: 'low', date: NOW },
      { id: 'd', status: 'todo', priority: 'normal', snoozedUntil: NOW + 3600e3, date: NOW },
    ],
    waiting: { t9: { threadId: 't9', to: 'x', subject: 'y', since: NOW - 864e5 } },
  };
  const b = briefData(state, { now: NOW });
  assert.deepEqual([b.needsYou, b.drafts, b.urgent, b.waiting, b.wakingToday], [2, 1, 1, 1, 1]);
  assert.deepEqual(b.top, ['b', 'a']);
  assert.equal(greeting(NOW), 'Good morning');
  assert.equal(briefDue('', new Date(2026, 11, 15, 4, 0).getTime()).due, false);
  const due = briefDue('', NOW);
  assert.ok(due.due);
  assert.equal(briefDue(due.day, NOW).due, false);
});

test('the harmless ResizeObserver notice is not logged as an error', async () => {
  const { catchUncaught } = await import('../src/lib/log.js');
  const handlers = {};
  const logged = [];
  catchUncaught({ addEventListener: (k, f) => (handlers[k] = f) }, { error: (m) => logged.push(m) });
  handlers.error({ message: 'ResizeObserver loop completed with undelivered notifications.' });
  handlers.error({ message: 'Real failure' });
  assert.deepEqual(logged, ['Uncaught error']);
});
