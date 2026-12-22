// Link: the Chrome extension on this computer shares what you did with Morrow for Windows. On
// unless you turn it off in Settings, Chrome extension. It listens on 127.0.0.1 only, so nothing else
// on the network can reach it; every request needs the key from the link code, and a web page
// (any Origin but a Chrome extension's) is refused. The worker's globalThis.morrowLink does the
// work; this file only carries the messages. Nothing here can send, delete or forward mail.
import http from 'node:http';
import { LINK_PORT, MAX_LINK_BODY, linkAllowed, pairAllowed } from '../../src/lib/link.js';

export function makeLinkServer({ link = () => globalThis.morrowLink, port = LINK_PORT, host = '127.0.0.1', log = () => {} } = {}) {
  let server = null;
  let key = '';

  const onRequest = (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(body == null ? '' : JSON.stringify(body));
    };
    const path = String(req.url || '').split('?')[0];
    const who = { remote: req.socket.remoteAddress, origin: req.headers.origin, auth: req.headers.authorization };
    // Morrow's own extension asks for the key once, so there is no code to copy.
    const pairing = path === '/link/pair' && req.method === 'POST' && pairAllowed(who);
    if (!pairing && !linkAllowed(who, key)) return send(401, { error: 'Not allowed' });
    if (path === '/link/pair' && !pairing) return send(401, { error: 'Not allowed' });
    let size = 0;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_LINK_BODY) req.destroy();
      else parts.push(c);
    });
    req.on('end', async () => {
      let body = null;
      if (req.method === 'POST') {
        try { body = parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}; } catch { return send(400, { error: 'Bad JSON' }); }
      }
      const worker = link();
      if (!worker) return send(503, { error: 'Morrow is starting. Try again in a moment.' });
      const out = await worker.handle(req.method, path, body);
      send(out.status, out.body);
    });
  };

  return {
    // Start, stop or change the key to match Settings.
    async sync({ on, key: k } = {}) {
      key = /^[0-9a-f]{64}$/.test(k || '') ? k : '';
      const want = !!on && !!key;
      if (want && !server) {
        server = http.createServer(onRequest);
        server.requestTimeout = 330000;
        await new Promise((resolve) => {
          server.once('error', (e) => { log(`Link with Chrome could not start on port ${port}: ${e.code || e.message}`); server = null; resolve(); });
          server.listen(port, host, resolve);
        });
      } else if (!want && server) {
        await new Promise((r) => server.close(() => r()));
        server = null;
      }
      return !!server;
    },
    running: () => !!server,
    port: () => server?.address()?.port || 0,
  };
}
