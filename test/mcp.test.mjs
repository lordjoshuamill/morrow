import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeMcp, TOOLS, allowed, newMcpKey, mcpConfig, BRIDGE_SOURCE } from '../src/lib/mcp.js';
import { withDefaults } from '../src/lib/settings.js';

const kit = {
  listInbox: async (a) => [{ id: '1', status: a.status, n: a.limit }],
  searchMail: async (a) => [{ q: a.query }],
  readEmail: async (id) => ({ id, text: 'Hi' }),
  saveDraft: async (id, body) => ({ saved: true, id, body }),
  listPromises: async () => [],
  listMeetings: async () => { throw new Error('Google Calendar is off'); },
};

test('MCP: read and draft tools only, never send, delete or forward', () => {
  const names = TOOLS.map((t) => t.name);
  assert.deepEqual(names, ['list_inbox', 'search_mail', 'read_email', 'save_reply_draft', 'list_promises', 'list_meetings']);
  assert.ok(!names.some((n) => /send|delete|trash|forward|archive/i.test(n)));
  assert.match(TOOLS.find((t) => t.name === 'save_reply_draft').description, /never sent/);
});

test('MCP: initialize, list and call tools, errors stay inside the result', async () => {
  const handle = makeMcp(kit, { version: '0.33.0' });
  const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.result.serverInfo.name, 'morrow');
  assert.ok(init.result.capabilities.tools);
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal((await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).result.tools.length, 6);
  const inbox = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_inbox', arguments: { status: 'todo', limit: 500 } } });
  assert.deepEqual(JSON.parse(inbox.result.content[0].text), [{ id: '1', status: 'todo', n: 50 }]);
  const send = await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'send_email', arguments: {} } });
  assert.equal(send.result.isError, true);
  const empty = await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'save_reply_draft', arguments: { id: '1', body: '   ' } } });
  assert.match(empty.result.content[0].text, /empty/);
  const cal = await handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'list_meetings' } });
  assert.equal(cal.result.isError, true);
  assert.equal((await handle({ jsonrpc: '2.0', id: 7, method: 'resources/list' })).error.code, -32601);
  assert.equal((await handle({ id: 8 })).error.code, -32600);
});

test('MCP: only this computer, with the key, and never a web page', () => {
  const key = newMcpKey();
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.ok(allowed({ host: '127.0.0.1:47823', auth: `Bearer ${key}` }, key));
  assert.ok(!allowed({ host: '127.0.0.1:47823', auth: 'Bearer nope' }, key));
  assert.ok(!allowed({ host: '127.0.0.1:47823', auth: `Bearer ${key}`, origin: 'https://evil.example' }, key));
  assert.ok(!allowed({ host: 'evil.example:47823', auth: `Bearer ${key}` }, key), 'DNS rebinding is refused');
  assert.ok(!allowed({ host: '127.0.0.1:47823', auth: 'Bearer ' }, ''));
  const cfg = mcpConfig({ exe: 'C:\\Morrow\\Morrow.exe', bridge: 'C:\\data\\morrow-mcp.cjs', key });
  assert.equal(JSON.parse(cfg.desktop).mcpServers.morrow.env.ELECTRON_RUN_AS_NODE, '1');
  assert.match(cfg.code, /--transport http morrow http:\/\/127\.0\.0\.1:47823\/mcp/);
  assert.match(BRIDGE_SOURCE, /host: '127\.0\.0\.1'/);
  assert.deepEqual(withDefaults().mcp, { on: false, key: '' });
  assert.deepEqual(withDefaults({ mcp: { on: true, key: 'short' } }).mcp, { on: true, key: '' });
});
