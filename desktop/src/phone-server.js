// Phone link: Morrow for iPhone talks to this computer over Tailscale or your Wi-Fi. Off until you
// turn it on in Settings. Every request needs the key from the pairing code and must come from a
// private address; a browser (anything with an Origin) is refused. The worker's
// globalThis.morrowPhone does the work; this file only carries the messages.
import http from 'node:http';
import os from 'node:os';
import { PHONE_PORT, MAX_PHONE_BODY, phoneAllowed, remoteAllowed } from '../../src/lib/phone.js';

// Where the phone can find this computer: Tailscale first (works away from home), then Wi-Fi.
export function localAddresses(ifaces = os.networkInterfaces()) {
  const out = [];
  for (const list of Object.values(ifaces || {})) {
    for (const a of list || []) {
      if (a.internal || a.family !== 'IPv4' && a.family !== 4) continue;
      if (!remoteAllowed(a.address) || a.address.startsWith('127.')) continue;
      out.push(a.address);
    }
  }
  const tailscale = (h) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h);
  return [...new Set([...out.filter(tailscale), ...out.filter((h) => !tailscale(h))])];
}

export function makePhoneServer({ phone = () => globalThis.morrowPhone, port = PHONE_PORT, log = () => {} } = {}) {
  let server = null;
  let key = '';

  const onRequest = (req, res) => {
    const send = (code, body) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(body == null ? '' : JSON.stringify(body));
    };
    if (!phoneAllowed({ remote: req.socket.remoteAddress, origin: req.headers.origin, auth: req.headers.authorization }, key)) return send(401, { error: 'Not allowed' });
    const path = String(req.url || '').split('?')[0];
    let size = 0;
    const parts = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_PHONE_BODY) req.destroy();
      else parts.push(c);
    });
    req.on('end', async () => {
      let body = null;
      if (req.method === 'POST') {
        try { body = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { return send(400, { error: 'Bad JSON' }); }
      }
      const worker = phone();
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
        server.requestTimeout = 180000;
        await new Promise((resolve) => {
          server.once('error', (e) => { log(`Phone link could not start on port ${port}: ${e.code || e.message}`); server = null; resolve(); });
          server.listen(port, '0.0.0.0', resolve);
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
