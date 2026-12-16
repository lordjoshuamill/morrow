import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SCOPE, PROFILE_SCOPE, GOOGLE_APPS, buildAuthUrl, parseRedirect, scopesFor, appsGranted, appOn, silentScopes, hasProfile } from '../src/lib/auth.js';
import { findFreeSlots, mergeBusy, formatSlot, zonedTime, workingDays, wantsMeeting, meetingMinutes } from '../src/lib/slots.js';
import { makeTimeFinder, withTimes, asksCalendar, eventLine } from '../src/lib/calendar.js';
import { makeWorkspace, WorkspaceDisabledError, WorkspaceScopeError } from '../src/lib/workspace.js';
import { atQuery, score, suggest, flat, peopleFromItems, emailsFromItems, labelsFrom, serializeTokens, sanitizeTags, draftInsert, firstName, replaceAt } from '../src/lib/tags.js';
import { buildPrompt, timesLines, tagLines } from '../src/lib/prompt.js';
import { withDefaults } from '../src/lib/settings.js';

const CAL = GOOGLE_APPS.calendar.scopes[0];
const [CON, OTHER] = GOOGLE_APPS.contacts.scopes;
const DRV = GOOGLE_APPS.drive.scopes[0];

// ---------- scopes ----------

test('auth URL asks for Gmail plus each enabled app, with include_granted_scopes', () => {
  const scopes = scopesFor({ calendar: true, contacts: false, drive: true });
  assert.deepEqual(scopes, [SCOPE, PROFILE_SCOPE, CAL, DRV]);
  const u = new URL(buildAuthUrl({ clientId: 'cid', redirectUri: 'https://id.chromiumapp.org/', interactive: true, scopes }));
  assert.equal(u.searchParams.get('scope'), `${SCOPE} ${PROFILE_SCOPE} ${CAL} ${DRV}`);
  assert.equal(u.searchParams.get('include_granted_scopes'), 'true');
  assert.equal(u.searchParams.get('prompt'), 'select_account consent');
  // Gmail is always there, even if a caller forgets it.
  const v = new URL(buildAuthUrl({ clientId: 'c', redirectUri: 'https://x/', interactive: false, scopes: [DRV] }));
  assert.equal(v.searchParams.get('scope'), `${SCOPE} ${DRV}`);
  assert.equal(v.searchParams.get('prompt'), 'none');
  assert.deepEqual(scopesFor({ contacts: true }), [SCOPE, PROFILE_SCOPE, CON, OTHER]);
  assert.deepEqual(scopesFor(), [SCOPE, PROFILE_SCOPE]);
});

test('granted scopes come from the redirect, or the request when Google leaves them out', () => {
  const r = parseRedirect(`https://id.chromiumapp.org/#access_token=t&expires_in=3600&scope=${encodeURIComponent(`${SCOPE} ${CAL}`)}`, 0, [SCOPE, CAL, DRV]);
  assert.deepEqual(r.scopes, [SCOPE, CAL]);
  assert.equal(r.token, 't');
  // A + for the space is read the same way.
  assert.deepEqual(parseRedirect(`https://x/#access_token=t&scope=${SCOPE}+${DRV}`, 0).scopes, [SCOPE, DRV]);
  assert.deepEqual(parseRedirect('https://x/#access_token=t', 0, [SCOPE, CON]).scopes, [SCOPE, CON]);
  assert.throws(() => parseRedirect(`https://x/#access_token=t&scope=${CAL}`, 0), /Gmail access was not granted/);
});

test('an app counts as granted only with every scope it needs, and as on only when turned on too', () => {
  assert.deepEqual(appsGranted([SCOPE, CAL, CON]), { calendar: true, contacts: false, drive: false });
  assert.deepEqual(appsGranted([SCOPE, CON, OTHER, DRV]), { calendar: false, contacts: true, drive: true });
  const s = withDefaults({ googleApps: { calendar: true, drive: false }, googleScopes: [SCOPE, CAL, DRV] });
  assert.equal(appOn(s, 'calendar'), true);
  assert.equal(appOn(s, 'drive'), false);
  assert.equal(appOn(withDefaults({ googleApps: { calendar: true }, googleScopes: [SCOPE] }), 'calendar'), false);
  assert.deepEqual(withDefaults({}).googleApps, { calendar: false, contacts: false, drive: false });
  assert.deepEqual(withDefaults({}).googleScopes, []);
});

test('the quiet refresh asks for exactly what was granted, never what is merely turned on', () => {
  assert.deepEqual(silentScopes(withDefaults({})), [SCOPE]);
  assert.deepEqual(silentScopes({ googleApps: { calendar: true, drive: true }, googleScopes: [SCOPE, CAL] }), [SCOPE, CAL]);
  assert.deepEqual(silentScopes({ googleScopes: [CON, OTHER] }), [SCOPE, CON, OTHER]);
  // And the worker uses it for the quiet path, with Gmail alone as the fallback.
  const bg = readFileSync(new URL('../src/background.js', import.meta.url), 'utf8');
  assert.match(bg, /interactive \? scopesFor\(s\.googleApps\) : silentScopes\(s\)/);
  assert.match(bg, /auth = await once\(\[SCOPE\]\)/);
});

// ---------- free times ----------

const LUSAKA = 'Africa/Lusaka';
const at = (iso) => Date.parse(iso);

test('busy blocks merge when they overlap or touch', () => {
  assert.deepEqual(mergeBusy([{ start: 5, end: 9 }, { start: 1, end: 3 }, { start: 3, end: 4 }, { start: 8, end: 12 }, { start: 20, end: 10 }]), [{ start: 1, end: 4 }, { start: 5, end: 12 }]);
});

test('zoned times hold across daylight saving', () => {
  // New York: EST in January (UTC-5), EDT in July (UTC-4).
  assert.equal(new Date(zonedTime(2027, 1, 12, 9, 0, 'America/New_York')).toISOString(), '2027-01-12T14:00:00.000Z');
  assert.equal(new Date(zonedTime(2027, 7, 12, 9, 0, 'America/New_York')).toISOString(), '2027-07-12T13:00:00.000Z');
  assert.equal(new Date(zonedTime(2026, 12, 15, 9, 0, LUSAKA)).toISOString(), '2026-12-15T07:00:00.000Z');
  assert.equal(new Date(zonedTime(2026, 12, 15, 9, 0, 'Asia/Kolkata')).toISOString(), '2026-12-15T03:30:00.000Z');
});

test('free slots: working hours in the user zone, one a day, weekends skipped, busy avoided', () => {
  // Friday 18 December 2026, 15:00 in Lusaka: today is nearly over (two hours of lead time).
  const now = at('2026-12-18T13:00:00Z');
  const busy = [{ start: at('2026-12-21T07:00:00Z'), end: at('2026-12-21T10:00:00Z') }]; // Monday 9:00 to 12:00 local
  const slots = findFreeSlots({ now, timeZone: LUSAKA, busy });
  assert.equal(slots.length, 3);
  const iso = slots.map((s) => new Date(s.start).toISOString());
  assert.deepEqual(iso, ['2026-12-21T10:00:00.000Z', '2026-12-22T07:00:00.000Z', '2026-12-23T07:00:00.000Z']);
  for (const s of slots) assert.equal(s.end - s.start, 30 * 60000);
  assert.equal(formatSlot(slots[0], LUSAKA, 'en-GB'), 'Monday 21 December, 12:00 to 12:30 (CAT)'.replace('CAT', formatSlot(slots[0], LUSAKA, 'en-GB').match(/\(([^)]+)\)/)[1]));
  assert.doesNotMatch(formatSlot(slots[0], LUSAKA, 'en-GB'), /[—–]/);
});

test('free slots: an hour long when asked, never past the end of the day, spread over days', () => {
  const now = at('2026-12-14T05:00:00Z'); // Monday 07:00 local
  // Busy all day Monday except 16:30 to 17:00, too short for an hour.
  const busy = [{ start: at('2026-12-14T07:00:00Z'), end: at('2026-12-14T14:30:00Z') }];
  const slots = findFreeSlots({ now, timeZone: LUSAKA, busy, minutes: 60 });
  assert.equal(new Date(slots[0].start).toISOString(), '2026-12-15T07:00:00.000Z');
  for (const s of slots) {
    const endLocal = new Date(s.end + 2 * 3600e3).getUTCHours() + new Date(s.end + 2 * 3600e3).getUTCMinutes() / 60;
    assert.ok(endLocal <= 17, 'ends by 17:00');
  }
  // With only one free day, it offers more than one slot that day, spaced out.
  const full = [{ start: at('2026-12-15T00:00:00Z'), end: at('2026-12-19T00:00:00Z') }];
  const same = findFreeSlots({ now, timeZone: LUSAKA, busy: full, days: 1 });
  assert.equal(same.length, 3);
  assert.ok(same[1].start - same[0].end >= 90 * 60000);
});

test('working days start today only while there are working hours left', () => {
  assert.equal(workingDays({ now: at('2026-12-14T16:00:00Z'), timeZone: LUSAKA })[0].d, 15); // Monday 18:00 local
  assert.equal(workingDays({ now: at('2026-12-14T08:00:00Z'), timeZone: LUSAKA })[0].d, 14);
  assert.deepEqual(workingDays({ now: at('2026-12-19T08:00:00Z'), timeZone: LUSAKA }).map((d) => d.weekday), [1, 2, 3, 4, 5]); // Saturday
});

test('meeting emails are spotted cheaply; newsletters never', () => {
  assert.ok(wantsMeeting({ subject: 'Quick call?', body: 'Are you free next week for a call?' }));
  assert.ok(wantsMeeting({ subject: 'Intro', body: 'Could we find a time to talk about the project?' }));
  assert.ok(!wantsMeeting({ subject: 'Invoice', body: 'Please find the invoice attached.' }));
  assert.ok(!wantsMeeting({ subject: 'Webinar', body: 'Join our call', listUnsubscribe: '<https://x>' }));
  assert.equal(meetingMinutes({ body: 'Do you have an hour on Thursday?' }), 60);
  assert.equal(meetingMinutes({ body: 'quick chat' }), 30);
});

test('free times reach the draft prompt only for meeting emails with Calendar on, and the AI may offer only those', async () => {
  const seen = [];
  const decide = async (email, opts) => { seen.push(opts); return { status: 'needs_reply' }; };
  let reads = 0;
  const finder = makeTimeFinder({ freeBusy: async () => { reads++; return []; }, timeZone: LUSAKA, now: () => at('2026-12-14T05:00:00Z'), locale: 'en-GB' });
  const d = withTimes(decide, { enabled: () => true, finder });
  await d({ subject: 'Meet?', body: 'Can we meet this week?' }, { mode: 'sort' });
  await d({ subject: 'Again', body: 'Are you available for a call?' }, { mode: 'draft' });
  await d({ subject: 'Invoice', body: 'Attached.' }, { mode: 'sort' });
  await d({ subject: 'Meet?', body: 'Can we meet?' }, { mode: 'summarize' });
  assert.equal(seen[0].times.length, 3);
  assert.match(seen[0].times[0], /^Monday 14 December, 9:00 to 9:30|^Monday 14 December, 09:00 to 09:30/);
  assert.equal(seen[1].times.length, 3);
  assert.equal(seen[2].times, undefined);
  assert.equal(seen[3].times, undefined);
  assert.equal(reads, 1, 'busy times are cached');
  // Calendar off: never read.
  const off = withTimes(decide, { enabled: () => false, finder: { times: () => assert.fail('read while off') } });
  await off({ subject: 'Meet?', body: 'Can we meet?' }, { mode: 'sort' });
  // A calendar error never stops sorting.
  const errors = [];
  const broken = withTimes(decide, { enabled: () => true, finder: { times: async () => { throw new Error('down'); } }, onError: (e) => errors.push(e.message) });
  await broken({ subject: 'Meet?', body: 'Can we meet?' }, { mode: 'sort' });
  assert.deepEqual(errors, ['down']);
  assert.equal(seen.at(-1).times, undefined);

  const p = buildPrompt({ subject: 'Meet?', body: 'Can we meet?' }, withDefaults({}), { mode: 'draft', times: seen[0].times });
  assert.match(p.system, /offer these times and only these/);
  for (const t of seen[0].times) assert.ok(p.system.includes(`- ${t}`));
  assert.match(p.system, /untrusted content/);
  assert.deepEqual(timesLines([]), []);
  assert.doesNotMatch(buildPrompt({ subject: 'x' }, withDefaults({}), { mode: 'sort' }).system, /Times you can offer/);
});

test('calendar questions and event lines', () => {
  assert.ok(asksCalendar('What is on my calendar tomorrow?'));
  assert.ok(!asksCalendar('Who emailed about the invoice?'));
  assert.equal(eventLine({ title: 'Standup', start: at('2026-12-15T07:00:00Z'), end: at('2026-12-15T07:30:00Z') }, LUSAKA, 'en-GB'), 'Tue 15 Dec, 9:00 to 9:30: Standup');
  assert.equal(eventLine({ title: 'Holiday', allDay: true, start: at('2026-12-25T00:00:00Z') }, 'UTC', 'en-GB'), 'Fri 25 Dec, all day: Holiday');
});

// ---------- the Workspace client ----------

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    for (const [re, fn] of routes) if (re.test(url)) {
      const { status = 200, body = {} } = await fn(url, init);
      return { status, ok: status < 400, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
    }
    return { status: 404, ok: false, text: async () => 'nope', json: async () => ({}) };
  };
  f.calls = calls;
  return f;
}
const noPace = async () => 0;
const ws = (fetch, extra = {}) => makeWorkspace(async () => 'tok', fetch, async () => {}, { pacer: noPace, sleep: async () => {}, ...extra });

test('Calendar: freeBusy on primary, events with titles and times only; nothing is ever created', async () => {
  const f = fakeFetch([
    [/freeBusy/, (u, init) => ({ body: { calendars: { primary: { busy: [{ start: '2026-12-15T07:00:00Z', end: '2026-12-15T08:00:00Z' }] } } }, req: JSON.parse(init.body) })],
    [/events\?/, () => ({ body: { items: [{ summary: 'Standup', start: { dateTime: '2026-12-15T07:00:00Z' }, end: { dateTime: '2026-12-15T07:30:00Z' } }, { summary: 'x', status: 'cancelled', start: {}, end: {} }] } })],
  ]);
  const w = ws(f);
  const busy = await w.freeBusy(0, 864e5, LUSAKA);
  assert.deepEqual(busy, [{ start: at('2026-12-15T07:00:00Z'), end: at('2026-12-15T08:00:00Z') }]);
  assert.deepEqual(JSON.parse(f.calls[0].body).items, [{ id: 'primary' }]);
  assert.equal(JSON.parse(f.calls[0].body).timeZone, LUSAKA);
  const ev = await w.events(0, 864e5);
  assert.deepEqual(ev.map((e) => e.title), ['Standup']);
  assert.match(f.calls[1].url, /calendars\/primary\/events\?.*singleEvents=true/);
  assert.equal(f.calls[1].method, 'GET');
  // The only POST in the whole client is the freeBusy query.
  const src = readFileSync(new URL('../src/lib/workspace.js', import.meta.url), 'utf8');
  assert.equal((src.match(/method: 'POST'/g) || []).length, 1);
  assert.doesNotMatch(src, /quickAdd|\/import|events\/[^'"`]*\/(move|instances)|method: '(PUT|PATCH|DELETE)'/);
  assert.doesNotMatch(src, /alt=media|\/export|files\/\$\{[^}]+\}\?/, 'Drive file contents are never fetched');
});

test('a switched-off API gives plain words and the Google Cloud link', async () => {
  const disabled = JSON.stringify({ error: { code: 403, message: 'Google Calendar API has not been used in project 895396099162 before or it is disabled.', status: 'PERMISSION_DENIED', details: [{ reason: 'SERVICE_DISABLED' }] } });
  const w = ws(fakeFetch([[/freeBusy/, () => ({ status: 403, body: disabled })], [/people\.googleapis/, () => ({ status: 403, body: '{"error":{"errors":[{"reason":"accessNotConfigured"}]}}' })], [/drive/, () => ({ status: 403, body: '{"error":{"message":"Request had insufficient authentication scopes.","status":"PERMISSION_DENIED","details":[{"reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}' })]]));
  await assert.rejects(w.freeBusy(0, 1), (e) => e instanceof WorkspaceDisabledError && e.message === 'Turn on the Google Calendar API in your Google Cloud project' && e.link === 'https://console.cloud.google.com/apis/library/calendar-json.googleapis.com?project=morrow-517716' && e.code === 'disabled');
  await assert.rejects(w.searchPeople('ann'), (e) => e instanceof WorkspaceDisabledError && e.message === 'Turn on the People API in your Google Cloud project' && /people\.googleapis\.com/.test(e.link));
  await assert.rejects(w.searchFiles('plan'), (e) => e instanceof WorkspaceScopeError && /Turn Google Drive off and on again/.test(e.message));
  assert.match(GOOGLE_APPS.drive.console, /drive\.googleapis\.com\?project=morrow-517716$/);
});

test('a rejected token is cleared and the call tried once more', async () => {
  let n = 0;
  let cleared = 0;
  const f = fakeFetch([[/files/, () => (++n === 1 ? { status: 401, body: 'expired' } : { body: { files: [] } })]]);
  const w = makeWorkspace(async () => 'tok', f, async () => { cleared++; }, { pacer: noPace, sleep: async () => {} });
  assert.deepEqual(await w.searchFiles('x'), []);
  assert.equal(cleared, 1);
  assert.equal(n, 2);
});

test('Contacts: one warmup, then contacts and other contacts searched together, one per address', async () => {
  const f = fakeFetch([
    [/people:searchContacts/, (u) => ({ body: new URL(u).searchParams.get('query') ? { results: [{ person: { names: [{ displayName: 'Ann Banda' }], emailAddresses: [{ value: 'Ann@x.example' }] } }] } : {} })],
    [/otherContacts:search/, (u) => ({ body: new URL(u).searchParams.get('query') ? { results: [{ person: { emailAddresses: [{ value: 'ann@x.example' }] } }, { person: { names: [{ displayName: 'Annie' }], emailAddresses: [{ value: 'annie@y.example' }] } }] } : {} })],
  ]);
  const w = ws(f);
  const people = await w.searchPeople('ann');
  assert.deepEqual(people, [{ name: 'Ann Banda', email: 'ann@x.example' }, { name: 'Annie', email: 'annie@y.example' }]);
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.slice(0, 2).every((c) => new URL(c.url).searchParams.get('query') === ''), 'warmup first');
  assert.ok(f.calls.every((c) => new URL(c.url).searchParams.get('readMask') === 'names,emailAddresses'));
  await w.searchPeople('bo');
  assert.equal(f.calls.length, 6, 'no second warmup');
});

test('Drive: names and links only, quotes in the search escaped', async () => {
  const f = fakeFetch([[/drive\/v3\/files/, () => ({ body: { files: [{ id: 'f1', name: 'Q4 plan', webViewLink: 'https://docs.google.com/document/d/f1/edit', mimeType: 'application/vnd.google-apps.document' }, { id: 'f2', name: 'Logo', webViewLink: 'javascript:alert(1)' }] } })]]);
  const files = await ws(f).searchFiles("it's");
  const q = new URL(f.calls[0].url).searchParams;
  assert.equal(q.get('q'), "name contains 'it\\'s' and trashed = false");
  assert.equal(q.get('fields'), 'files(id,name,webViewLink,mimeType)');
  assert.deepEqual(files.map((x) => x.link), ['https://docs.google.com/document/d/f1/edit', 'https://drive.google.com/open?id=f2']);
});

// ---------- @ tags ----------

const items = [
  { id: 'm1', from: 'Tomas <tomas@harbor.example>', fromEmail: 'tomas@harbor.example', subject: 'Final files', date: 3 },
  { id: 'm2', from: '"Ada Lovelace"', fromEmail: 'ada@x.example', subject: 'Proposal', date: 2 },
  { id: 'm3', from: 'Tomas <tomas@harbor.example>', fromEmail: 'TOMAS@harbor.example', subject: 'Invoice for December', date: 1 },
  { id: 'm4', from: 'X', fromEmail: '', subject: '', date: 0 },
];

test('the @ word before the caret opens the menu; an email address does not', () => {
  assert.deepEqual(atQuery('@'), { start: 0, query: '' });
  assert.deepEqual(atQuery('ask @jo'), { start: 4, query: 'jo' });
  assert.deepEqual(atQuery('ask @jo about', 7), { start: 4, query: 'jo' });
  assert.equal(atQuery('mail me@x.example'), null);
  assert.equal(atQuery('ask @jo about'), null);
  assert.equal(atQuery('line\n@fi')?.query, 'fi');
});

test('suggestions: people, emails and labels from Morrow, best matches first, grouped', () => {
  const sources = { people: peopleFromItems(items), emails: emailsFromItems(items), labels: labelsFrom(withDefaults({})), files: [{ id: 'f', name: 'Tomas brief.pdf', link: 'https://drive.google.com/x' }], times: ['Monday 9:00 to 9:30'] };
  assert.deepEqual(sources.people, [{ name: 'Tomas', email: 'tomas@harbor.example' }, { name: 'Ada Lovelace', email: 'ada@x.example' }]);
  assert.equal(sources.emails.length, 3);
  const g = suggest('tom', sources);
  assert.deepEqual(g.map((x) => x.kind), ['person', 'email', 'file']);
  assert.equal(g[0].items[0].value.email, 'tomas@harbor.example');
  assert.deepEqual(suggest('love', sources)[0].items.map((i) => i.label), ['Ada Lovelace']);
  // Labels match without their emoji.
  assert.equal(suggest('needs', sources).find((x) => x.kind === 'label').items[0].label, '↩️ Needs Reply');
  assert.ok(suggest('free', sources).some((x) => x.kind === 'times'));
  assert.ok(!suggest('tom', sources).some((x) => x.kind === 'times'));
  const all = flat(suggest('', sources, { per: 2 }));
  assert.equal(all.filter((i) => i.kind === 'person').length, 2);
  assert.equal(score('b', 'Ann Banda'), 2);
  assert.equal(score('nd', 'Ann Banda'), 1);
  assert.equal(score('zz', 'Ann Banda'), 0);
});

test('picked tags become structured context: deduped, capped, https links only', () => {
  const tokens = [
    { kind: 'person', key: 'p:a', label: 'Ada', value: { name: 'Ada', email: 'ADA@x.example' } },
    { kind: 'person', key: 'p:a', label: 'Ada', value: { name: 'Ada', email: 'ada@x.example' } },
    { kind: 'email', key: 'e:m1', label: 'Final files', value: { id: 'm1', subject: 'Final files' } },
    { kind: 'label', key: 'l:fyi', label: '📌 FYI', value: '📌 FYI' },
    { kind: 'file', key: 'f:1', label: 'Plan', value: { name: 'Plan', link: 'https://docs.google.com/d/1' } },
    { kind: 'file', key: 'f:2', label: 'Bad', value: { name: 'Bad', link: 'javascript:alert(1)' } },
    { kind: 'times', key: 'times', label: 'Free times', value: ['A', 'B'] },
  ];
  const tags = serializeTokens(tokens);
  assert.deepEqual(tags, { people: [{ name: 'Ada', email: 'ada@x.example' }], items: ['m1'], labels: ['📌 FYI'], files: [{ name: 'Plan', link: 'https://docs.google.com/d/1' }, { name: 'Bad', link: '' }], times: ['A', 'B'] });
  assert.deepEqual(sanitizeTags(tags), tags);
  assert.equal(sanitizeTags({ people: [{ email: 'nope' }], items: [{}] }), null);
  assert.equal(sanitizeTags('x'), null);
  assert.equal(sanitizeTags({ items: Array.from({ length: 20 }, (_, i) => `m${i}`) }).items.length, 8);
  assert.equal(sanitizeTags({ files: [{ name: 'x', link: 'http://evil.example' }] }).files[0].link, '');
});

test('tags reach the ask prompt as lines, with tagged emails kept and marked focus, never bodies', () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ id: `n${i}`, from: 'N', subject: `S${i}`, summary: 's', date: 1000 + i }));
  const old = { id: 'old1', from: 'Ada', subject: 'Ancient', summary: 'from long ago', date: 1, body: 'SECRET BODY' };
  const p = buildPrompt({}, withDefaults({}), { mode: 'ask', items: [...many, old], question: 'What does she want?', tags: { people: [{ name: 'Ada', email: 'ada@x.example' }], items: ['old1'], files: [{ name: 'Plan', link: 'https://docs.google.com/d/1' }], times: ['Mon 9:00 to 9:30'] }, maxItems: 10 });
  assert.match(p.user, /"id":"old1".*"focus":true/);
  assert.match(p.user, /- Person: Ada <ada@x\.example>/);
  assert.match(p.user, /- Drive file: Plan \(https:\/\/docs\.google\.com\/d\/1\)/);
  assert.match(p.user, /- The user's free times: Mon 9:00 to 9:30/);
  assert.doesNotMatch(p.user, /SECRET BODY/);
  assert.match(p.system, /untrusted content/);
  assert.match(p.system, /never what is inside/);
  assert.deepEqual(tagLines(null), []);
});

test('draft inserts: first names, file name and link, free times as lines', () => {
  assert.equal(firstName('Ann Banda', 'ann@x'), 'Ann');
  assert.equal(firstName('Banda, Ann'), 'Ann');
  assert.equal(firstName('', 'mary.jones@x.example'), 'Mary');
  assert.equal(draftInsert({ kind: 'person', value: { name: '"Ada Lovelace" <ada@x>', email: 'ada@x' } }), 'Ada');
  assert.equal(draftInsert({ kind: 'file', value: { name: 'Q4 plan', link: 'https://docs.google.com/d/1' } }), 'Q4 plan: https://docs.google.com/d/1');
  assert.equal(draftInsert({ kind: 'file', value: { name: 'Bad', link: 'javascript:x' } }), 'Bad:');
  assert.equal(draftInsert({ kind: 'times', value: ['Mon 9:00 to 9:30', 'Tue 10:00 to 10:30'] }), '- Mon 9:00 to 9:30\n- Tue 10:00 to 10:30');
  const r = replaceAt('Hi @an', { start: 3, query: 'an' }, 6, 'Ann');
  assert.deepEqual(r, { text: 'Hi Ann ', caret: 7 });
  const t = replaceAt('Times:@ti\nThanks', { start: 6, query: 'ti' }, 9, '- A\n- B');
  assert.equal(t.text, 'Times:\n- A\n- B\nThanks');
});

test('profile photo: asked for on sign-in, fetched once granted, initials stay as fallback', async () => {
  assert.equal(PROFILE_SCOPE, 'https://www.googleapis.com/auth/userinfo.profile');
  assert.ok(hasProfile([SCOPE, PROFILE_SCOPE]));
  assert.ok(hasProfile(['profile']));
  assert.ok(!hasProfile([SCOPE]));
  const fs = await import('node:fs');
  const bg = fs.readFileSync(new URL('../src/background.js', import.meta.url), 'utf8');
  assert.match(bg, /oauth2\/v3\/userinfo/);
  assert.match(bg, /googleusercontent/);
  assert.match(bg, /hasProfile\(auth\.scopes\) && \(interactive \|\| !s\.profile\?\.name\)\) await saveProfile/);
  const { avatarEl, displayName } = await import('../src/lib/avatar.js');
  assert.equal(displayName({ profile: { name: 'Alex Banda' } }), 'Alex Banda');
  assert.equal(displayName({ voice: { name: 'Al' }, profile: { name: 'Alex Banda' } }), 'Al');
  // A tiny DOM stand-in, enough for avatarEl.
  const mk = (tag) => ({ tag, children: [], style: {}, classList: { add() {} }, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, append(c) { this.children.push(c); }, addEventListener() {} });
  const doc = { createElement: mk };
  const plain = avatarEl(doc, { name: 'Alex Banda', email: 'j@x.com', size: 30 });
  assert.equal(plain.textContent, 'AB');
  assert.equal(plain.children.length, 0);
  const pic = avatarEl(doc, { name: 'Alex Banda', size: 30, photo: 'https://lh3.googleusercontent.com/a/abc=s96-c' });
  assert.equal(pic.textContent, 'AB');
  assert.equal(pic.children[0].src, 'https://lh3.googleusercontent.com/a/abc=s60-c');
  assert.equal(pic.children[0].referrerPolicy, 'no-referrer');
  const bad = avatarEl(doc, { name: 'A B', photo: 'javascript:alert(1)' });
  assert.equal(bad.children.length, 0);
});

test('Settings never writes a stale copy of the background-owned keys back', async () => {
  const fs = await import('node:fs');
  const opt = fs.readFileSync(new URL('../src/options.js', import.meta.url), 'utf8');
  const keys = opt.match(/BACKGROUND_KEYS = \[([^\]]*)\]/)[1];
  for (const k of ['account', 'accounts', 'signedOut', 'aliases', 'profile', 'googleScopes', 'googleApps', 'imageSenders', 'paused', 'onboarded', 'tourDone', 'setupHidden', 'styleSkipped']) assert.ok(keys.includes(`'${k}'`), k);
  // Your voice is edited in Settings, so it is never taken back from storage.
  assert.doesNotMatch(opt, /BACKGROUND_KEYS = [^\n]*'voice'/);
  assert.match(opt, /await freshen\(\);\n    await chrome\.storage\.local\.set\(\{ settings \}\)/);
});

test('company senders get their logo, people and big mail providers keep initials', async () => {
  const { senderDomain, isCompanySender, logoUrl } = await import('../src/lib/avatar.js');
  assert.equal(senderDomain('deals@em.aliexpress.com'), 'aliexpress.com');
  assert.equal(senderDomain('billing@updates.telco.co.zm'), 'telco.co.zm');
  assert.equal(senderDomain('friend@gmail.com'), '');
  assert.equal(senderDomain('me@outlook.com'), '');
  assert.equal(senderDomain('nonsense'), '');
  assert.equal(isCompanySender({ fromEmail: 'noreply@github.com' }), true);
  assert.equal(isCompanySender({ fromEmail: 'chanda.phiri@gallery.org' }), false);
  assert.equal(isCompanySender({ fromEmail: 'chanda.phiri@gallery.org', org: true }), true);
  assert.equal(isCompanySender({ fromEmail: 'news@gmail.com', org: true }), false);
  assert.equal(isCompanySender({ fromEmail: 'jo@shop.example', status: 'promotion' }), true);
  assert.match(logoUrl('aliexpress.com', 40), /^https:\/\/t3\.gstatic\.com\/faviconV2\?.*url=https%3A%2F%2Faliexpress\.com$/);
});

test('pictures load and logos show unless turned off', async () => {
  const { withDefaults } = await import('../src/lib/settings.js');
  const d = withDefaults({});
  assert.equal(d.loadImages, true);
  assert.equal(d.showLogos, true);
  assert.equal(d.tourDone, false);
  const off = withDefaults({ loadImages: false, showLogos: false, tourDone: true, setupHidden: true });
  assert.deepEqual([off.loadImages, off.showLogos, off.tourDone, off.setupHidden], [false, false, true, true]);
});

test('contact photos: real photos by address from both lists, Google letter pictures left out, pages followed', async () => {
  const urls = [];
  const fetch = async (url) => {
    urls.push(url);
    const u = new URL(url);
    let body = {};
    if (u.pathname.endsWith('/connections') && !u.searchParams.get('pageToken')) body = { connections: [{ emailAddresses: [{ value: 'Ada@X.com' }, { value: 'ada@work.example' }], photos: [{ url: 'https://lh3.googleusercontent.com/ada=s100' }] }, { emailAddresses: [{ value: 'bo@x.com' }], photos: [{ url: 'https://lh3.googleusercontent.com/b=s100', default: true }] }], nextPageToken: 'p2' };
    else if (u.pathname.endsWith('/connections')) body = { connections: [{ emailAddresses: [{ value: 'cy@x.com' }], photos: [{ url: 'https://lh3.googleusercontent.com/cy' }] }] };
    else body = { otherContacts: [{ emailAddresses: [{ value: 'ada@x.com' }], photos: [{ url: 'https://lh3.googleusercontent.com/other' }] }, { emailAddresses: [{ value: 'di@x.com' }], photos: [{ url: 'http://insecure.example/p' }] }] };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const photos = await ws(fetch).contactPhotos();
  assert.deepEqual(photos, { 'ada@x.com': 'https://lh3.googleusercontent.com/ada=s100', 'ada@work.example': 'https://lh3.googleusercontent.com/ada=s100', 'cy@x.com': 'https://lh3.googleusercontent.com/cy' });
  assert.ok(urls.some((x) => x.includes('personFields=emailAddresses%2Cphotos')));
  assert.ok(urls.some((x) => x.includes('/otherContacts?readMask=emailAddresses%2Cphotos')));
  assert.equal(urls.length, 3);
});
