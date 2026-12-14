import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, htmlToText, trimQuoted, parseAddress, b64urlToString } from '../src/lib/mime.js';
import { toBase64Url } from '../src/lib/reply.js';

const enc = (s) => toBase64Url(s);

test('decodes UTF-8 base64url bodies', () => {
  assert.equal(b64urlToString(enc('Muli bwanji? Café ✓')), 'Muli bwanji? Café ✓');
});

test('prefers text/plain inside nested multipart', () => {
  const msg = {
    id: 'm1', threadId: 't1', snippet: 'hi',
    payload: {
      mimeType: 'multipart/mixed',
      headers: [
        { name: 'From', value: 'Ada Banda <ADA@Example.com>' },
        { name: 'Subject', value: 'Invoice 12' },
        { name: 'Message-ID', value: '<abc@x>' },
      ],
      parts: [{ mimeType: 'multipart/alternative', parts: [
        { mimeType: 'text/html', body: { data: enc('<p>HTML</p>') } },
        { mimeType: 'text/plain', body: { data: enc('Plain body\n\nOn Mon, Dec 14, 2026 Joshua wrote:\n> old') } },
      ] }],
    },
  };
  const e = parseMessage(msg);
  assert.equal(e.body, 'Plain body');
  assert.equal(e.fromEmail, 'ada@example.com');
  assert.equal(e.fromName, 'Ada Banda');
  assert.equal(e.messageId, '<abc@x>');
});

test('falls back to HTML and strips tags, scripts and entities', () => {
  assert.equal(htmlToText('<style>x{}</style><p>Hello&nbsp;<b>you</b> &amp; me</p><script>bad()</script>'), 'Hello you & me');
});

test('trims quoted history', () => {
  assert.equal(trimQuoted('Thanks!\n\n> a\n> b\n> c'), 'Thanks!');
  assert.equal(trimQuoted('Sure\n-----Original Message-----\nold'), 'Sure');
});

test('parses bare addresses', () => {
  assert.deepEqual(parseAddress('x@y.co'), { name: '', email: 'x@y.co' });
});

test('codes and invisible padding are cleaned out of email text', async () => {
  const { cleanText, decodeEntities, parseMessage } = await import('../src/lib/mime.js');
  assert.equal(decodeEntities('Don&#39;t share &amp; &rsquo;quote&rsquo; &#x2014;'), "Don't share & ’quote’ —");
  assert.equal(cleanText('See how close it is to you\n &zwnj; &zwnj;‌&zwnj;͏ ­&zwnj;'), 'See how close it is to you');
  assert.equal(cleanText('Family 👨‍👩‍👧 stays'), 'Family 👨‍👩‍👧 stays');
  const b64 = (t) => Buffer.from(t).toString('base64url');
  const msg = parseMessage({ id: 'x', snippet: 'Hi lordmill, don&#39;t share it', payload: { headers: [{ name: 'Subject', value: 'Package in transit' }], mimeType: 'text/plain', body: { data: b64('Track it here &zwnj; &zwnj; &zwnj;\nThanks') } } });
  assert.equal(msg.snippet, "Hi lordmill, don't share it");
  assert.equal(msg.body, 'Track it here\nThanks');
});
