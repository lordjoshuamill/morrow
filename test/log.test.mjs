import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, entry, addEntries, formatLogs, makeLogger, LOG_MAX } from '../src/lib/log.js';
import { makeGmail, makePacer, unitsFor, gmailMessage, GmailRateError } from '../src/lib/gmail.js';

test('logs mask tokens, keys and addresses', () => {
  const out = redact('Bearer ya29.a0AfH6SM token sk-ant-api03-abc and lordjoshuamill@gmail.com ?access_token=xyz&x=1');
  assert.ok(!/ya29|sk-ant-api03|lordjoshuamill@|xyz/.test(out), out);
  assert.match(out, /l…@gmail\.com/);
  const e = entry('error', 'worker', 'Gmail 403 for ada@x.example', { token: 'Bearer abc.def' });
  assert.match(e.msg, /a…@x\.example/);
  assert.match(e.detail, /\[token\]/);
});

test('the log keeps the newest entries and reads as plain text', async () => {
  const many = Array.from({ length: LOG_MAX + 20 }, (_, i) => entry('info', 'w', `n${i}`, null, 1_700_000_000_000 + i));
  const kept = addEntries([], many);
  assert.equal(kept.length, LOG_MAX);
  assert.equal(kept.at(-1).msg, `n${LOG_MAX + 19}`);
  const text = formatLogs(kept.slice(-2), { version: '0.9.0', ai: 'Ollama gemma3:4b', now: 1_700_000_000_000 });
  assert.match(text, /^Morrow 0\.9\.0 logs/);
  assert.match(text, /never logged/);
  assert.match(text, /INFO  \[w\] n419/);
  // A logger batches writes and stores them.
  const box = {};
  const storage = { get: async (k) => ({ [k]: box[k] }), set: async (o) => Object.assign(box, o) };
  const log = makeLogger('panel', storage);
  log.info('opened');
  await log.error('broke', 'detail here');
  assert.deepEqual(box.logs.map((e) => e.msg), ['opened', 'broke']);
});

test('Gmail calls are paced under the per-minute limit', async () => {
  let t = 0;
  const waits = [];
  const take = makePacer({ perMinute: 20, perSecond: 10, maxWait: 120000, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
  for (let i = 0; i < 6; i++) await take(5);
  assert.ok(waits.length > 0, 'it waited instead of going over');
  assert.ok(t >= 60000, 'the fifth and sixth calls wait for the minute to roll over');
  const strict = makePacer({ perMinute: 5, perSecond: 5, maxWait: 1000, now: () => t, sleep: async (ms) => { t += ms; } });
  await strict(5);
  await assert.rejects(strict(5), GmailRateError);
  assert.equal(unitsFor('/threads/abc', 'GET'), 10);
  assert.equal(unitsFor('/drafts/abc', 'PUT'), 15);
  assert.equal(gmailMessage('{"error":{"code":403,"message":"Quota exceeded for quota metric"}}'), 'Quota exceeded for quota metric');
});

test('Gmail asking to slow down is retried, then stops the pass with a plain message', async () => {
  const slept = [];
  let calls = 0;
  const body = JSON.stringify({ error: { code: 403, message: "Quota exceeded for quota metric 'Queries'", errors: [{ reason: 'rateLimitExceeded' }] } });
  const flaky = async () => (++calls < 3 ? new Response(body, { status: 403 }) : new Response(JSON.stringify({ emailAddress: 'me@x.example' })));
  const g = makeGmail(async () => 't', flaky, async () => {}, { pacer: async () => 0, sleep: async (ms) => slept.push(ms) });
  assert.equal((await g.profile()).emailAddress, 'me@x.example');
  assert.equal(slept.length, 2);
  const always = makeGmail(async () => 't', async () => new Response(body, { status: 403 }), async () => {}, { pacer: async () => 0, sleep: async () => {} });
  const err = await always.profile().catch((e) => e);
  assert.ok(err instanceof GmailRateError);
  assert.equal(err.status, 429);
  assert.match(err.message, /slow down/);
  assert.match(err.detail, /Quota exceeded/);
});
