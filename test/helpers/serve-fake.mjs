// -----------------------------------------------------------------------------
// The fake API Gateway (fakeXProtect.js) over real HTTPS and WebSocket, to
// test the Docker image of the integration in a locked container against a
// server on the network. Not part of the unit tests.
//
//   node test/helpers/serve-fake.mjs  (env: PORT, CERT, KEY, TOKEN_LIFETIME_S)
//
// Control routes, for the test script: POST /_fake/event?camera=<id>&type=<guid>,
// POST /_fake/alarm?camera=<id>&name=<text>, POST /_fake/drop (closes every
// WebSocket), GET /_fake/triggered.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import https from 'node:https';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { FakeXProtect } from './fakeXProtect.js';

const fake = new FakeXProtect({
  now: () => Date.now(),
  tokenLifetimeS: Number(process.env.TOKEN_LIFETIME_S ?? 3600),
});
// Live dates: the alarms of the fixtures are in the past.
const port = Number(process.env.PORT ?? 8443);
const secure = Boolean(process.env.CERT);

const handler = (req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const url = new URL(req.url, `https://${req.headers.host}`);
    if (url.pathname.startsWith('/_fake/')) {
      const query = url.searchParams;
      let body = { ok: true };
      if (url.pathname === '/_fake/event') {
        fake.event(query.get('camera'), query.get('type'));
      } else if (url.pathname === '/_fake/alarm') {
        body = fake.addAlarm({
          cameraId: query.get('camera'),
          name: query.get('name') ?? 'Intrusion',
        });
      } else if (url.pathname === '/_fake/drop') {
        for (const socket of wss.clients) {
          socket.terminate();
        }
      } else if (url.pathname === '/_fake/triggered') {
        body = { triggered: fake.triggered, logins: fake.logins };
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }
    const answer = fake.handle({
      method: req.method,
      url: url.href,
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    });
    res.writeHead(answer.status, answer.headers);
    res.end(answer.body);
  });
};

const server = secure
  ? https.createServer(
      { cert: readFileSync(process.env.CERT), key: readFileSync(process.env.KEY) },
      handler,
    )
  : http.createServer(handler);

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const { status } = fake.upgrade(req.headers);
  if (status !== 101 || !req.url.startsWith('/api/ws/events/v1')) {
    socket.write(`HTTP/1.1 ${status === 101 ? 404 : status} Refused\r\n\r\n`);
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    const connection = fake.connect((text) => ws.send(text));
    ws.on('message', (data) => {
      const result = fake.command(connection, String(data));
      if (result?.close) {
        ws.close(result.close);
      }
    });
    ws.on('close', () => fake.disconnect(connection));
  });
});

server.listen(port, () => {
  console.log(`Fake XProtect API Gateway on ${secure ? 'https' : 'http'}://0.0.0.0:${port}`);
});
