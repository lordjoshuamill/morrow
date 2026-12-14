import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReplyRaw, replySubject, encodeWord } from '../src/lib/reply.js';
import { b64urlToString } from '../src/lib/mime.js';

const decode = (raw) => b64urlToString(raw);

test('builds a threaded plain-text reply', () => {
  const raw = buildReplyRaw({ to: 'Ada <ada@x.com>', subject: 'Quote', inReplyTo: '<m1@x>', references: '<m0@x>', body: 'Hi Ada,\nYes.' });
  const text = decode(raw);
  assert.match(text, /^To: Ada <ada@x.com>\r\n/);
  assert.match(text, /\r\nSubject: Re: Quote\r\n/);
  assert.match(text, /\r\nIn-Reply-To: <m1@x>\r\n/);
  assert.match(text, /\r\nReferences: <m0@x> <m1@x>\r\n/);
  const body = text.split('\r\n\r\n')[1].replace(/\r\n/g, '');
  assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'Hi Ada,\r\nYes.');
  assert.doesNotMatch(raw, /[+/=]/);
});

test('does not double the Re: prefix', () => {
  assert.equal(replySubject('RE: hello'), 'RE: hello');
});

test('encodes non-ASCII subjects', () => {
  assert.match(encodeWord('Café'), /^=\?UTF-8\?B\?.+\?=$/);
});

test('strips line breaks so headers cannot be injected', () => {
  const text = decode(buildReplyRaw({ to: 'a@x.com\r\nBcc: evil@x.com', subject: 'Hi\nBcc: evil@x.com', body: 'x' }));
  const headers = text.split('\r\n\r\n')[0].split('\r\n');
  assert.ok(!headers.some((h) => h.startsWith('Bcc:')));
});
