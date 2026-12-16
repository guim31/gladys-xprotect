// -----------------------------------------------------------------------------
// The event link on its own: an attempt shared by concurrent callers, a link
// stopped while it connects, a token refused during the handshake.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from '../src/config.js';
import { XProtectClient } from '../src/xprotect/client.js';
import { EventsLink } from '../src/xprotect/events.js';
import {
  FakeXProtect,
  PASSWORD,
  USERNAME,
  fakeWebSocketClass,
  network,
} from './helpers/fakeXProtect.js';
import { createClock, settle } from './helpers/world.js';

const ORIGIN = 'https://192.0.2.20';

function setup() {
  const clock = createClock();
  const fake = new FakeXProtect({ now: clock.now });
  const servers = { [ORIGIN]: fake };
  const client = new XProtectClient({
    server: normalizeConfig({ url: '192.0.2.20', username: USERNAME, password: PASSWORD }).server,
    request: network(servers),
    now: clock.now,
  });
  const WebSocket = fakeWebSocketClass(servers);
  const calls = { open: 0, down: [] };
  const link = new EventsLink({
    client,
    WebSocket,
    timers: false,
    now: clock.now,
    onOpen: () => {
      calls.open += 1;
    },
    onEvents: () => {},
    onDown: (err) => calls.down.push(err),
  });
  return { fake, client, WebSocket, link, calls };
}

test('concurrent connects share one attempt: one socket, one session', async () => {
  const { fake, WebSocket, link, calls } = setup();
  await Promise.all([link.connect(), link.connect(), link.start()]);
  await settle();
  assert.equal(WebSocket.instances.length, 1);
  assert.equal(fake.sessions.size, 1);
  assert.equal(link.up, true);
  assert.equal(calls.open, 1);
  assert.deepEqual(calls.down, []);
  link.stop();
});

test('a link stopped while connecting does not open', async () => {
  const { fake, WebSocket, link, calls } = setup();
  const attempt = link.start();
  link.stop();
  await attempt;
  await settle();
  assert.equal(link.up, false);
  assert.equal(calls.open, 0);
  assert.ok(WebSocket.instances.every((socket) => socket.closed));
  assert.equal(fake.connections.size, 0);
});

test('a token refused during the handshake (close 1008) is forgotten', async () => {
  const { fake, client, WebSocket, link, calls } = setup();
  await client.accessToken();
  const original = fake.command.bind(fake);
  fake.command = (connection, text) => {
    fake.command = original;
    return { close: 1008, text };
  };
  await link.connect().catch(() => {});
  await settle();
  assert.equal(calls.down[0].kind, 'auth');
  assert.equal(client.token, null, 'a new token at the next attempt');
  assert.equal(WebSocket.instances.length, 1);
  await link.connect();
  assert.equal(link.up, true);
  link.stop();
});

test('a link lost while onOpen still runs can connect again at once', async () => {
  const { WebSocket, link, calls } = setup();
  const releases = [];
  link.onOpen = () => {
    calls.open += 1;
    return new Promise((resolve) => {
      releases.push(resolve);
    });
  };
  const first = link.connect();
  await settle();
  assert.equal(calls.open, 1, 'onOpen is running');
  WebSocket.instances[0].drop();
  await settle();
  assert.equal(link.up, false);
  const second = link.connect();
  await settle();
  assert.equal(WebSocket.instances.length, 2, 'a new attempt, not the old promise');
  assert.equal(link.up, true);
  releases.forEach((release) => release());
  await Promise.all([first, second]);
  link.stop();
});
