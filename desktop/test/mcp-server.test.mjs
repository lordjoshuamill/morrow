import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeMcpServer, writeBridge } from '../src/mcp-server.js';
import { makeMcp } from '../../src/lib/mcp.js';

const KEY = 'a'.repeat(64);
const PORT = 47900 + Math.floor(Math.random() * 50);
const worker = { handle: makeMcp({ listInbox: async () => [{ id: '1' }], searchMail: async () => [], readEmail: async () => ({}), saveDraft: async () => ({ saved: true }), listPromises: async () => [], listMeetings: async () => [] }) };

const post = (body, headers = {}) => fetch(`http://127.0.0.1:${PORT}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}`, ...headers }, body: JSON.stringify(body) });

test('the AI apps server answers on 127.0.0.1 with the key, and the bridge passes stdio through', async () => {
  const s = makeMcpServer({ mcp: () => worker, port: PORT });
  assert.equal(await s.sync({ on: true, key: KEY }), true);
  try {
    const r = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).result.tools.length, 6);
    assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer wrong' })).status, 401);
    assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
    const dir = mkdtempSync(path.join(tmpdir(), 'morrow-mcp-'));
    const bridge = writeBridge(dir);
    assert.match(readFileSync(bridge, 'utf8'), /MORROW_MCP_KEY/);
    const child = spawn(process.execPath, [bridge], { env: { ...process.env, MORROW_MCP_KEY: KEY, MORROW_MCP_PORT: String(PORT) } });
    const line = await new Promise((resolve) => {
      child.stdout.on('data', (d) => resolve(String(d).trim()));
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'list_inbox', arguments: {} } })}\n`);
    });
    child.kill();
    assert.equal(JSON.parse(line).id, 7);
    assert.match(JSON.parse(line).result.content[0].text, /"id": "1"/);
  } finally {
    assert.equal(await s.sync({ on: false }), false);
  }
});
