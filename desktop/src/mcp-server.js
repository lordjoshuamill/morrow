// Morrow for Windows answers other AI apps (MCP) on this computer only: 127.0.0.1, with the key
// from Settings, and never a web page (a browser always sends an Origin). The worker's
// globalThis.morrowMcp does the work; this file only carries the messages.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { MCP_PORT, allowed, BRIDGE_SOURCE } from '../../src/lib/mcp.js';

const MAX_BODY = 256 * 1024;

export function makeMcpServer({ mcp = () => globalThis.morrowMcp, port = MCP_PORT, log = () => {} } = {}) {
  let server = null;
  let key = '';

  const onRequest = (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(body == null ? '' : JSON.stringify(body));
    };
    if (!allowed({ host: req.headers.host, origin: req.headers.origin, auth: req.headers.authorization }, key)) return send(401, { error: 'Not allowed' });
    if (req.url !== '/mcp') return send(404, { error: 'Not found' });
    if (req.method !== 'POST') return send(405, { error: 'Use POST' });
    let size = 0;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) req.destroy();
      else parts.push(c);
    });
    req.on('end', async () => {
      let msg;
      try { msg = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
      const worker = mcp();
      if (!worker) return send(503, { jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32000, message: 'Morrow is starting. Try again in a moment.' } });
      const batch = Array.isArray(msg) ? msg.slice(0, 20) : [msg];
      const out = (await Promise.all(batch.map((m) => worker.handle(m, String(req.headers['user-agent'] || ''))))).filter(Boolean);
      if (!out.length) return send(202);
      send(200, Array.isArray(msg) ? out : out[0]);
    });
  };

  return {
    // Start, stop or change the key to match Settings.
    async sync({ on, key: k } = {}) {
      key = k || '';
      const want = !!on && key.length >= 32;
      if (want && !server) {
        server = http.createServer(onRequest);
        await new Promise((resolve) => {
          server.once('error', (e) => { log(`AI apps could not start on port ${port}: ${e.code || e.message}`); server = null; resolve(); });
          server.listen(port, '127.0.0.1', resolve);
        });
      } else if (!want && server) {
        await new Promise((r) => server.close(() => r()));
        server = null;
      }
      return !!server;
    },
    running: () => !!server,
  };
}

// The bridge AI apps start, written next to Morrow's data so its path never changes with updates.
export function writeBridge(dir) {
  const file = path.join(dir, 'morrow-mcp.cjs');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== BRIDGE_SOURCE) fs.writeFileSync(file, BRIDGE_SOURCE);
  return file;
}

