// -----------------------------------------------------------------------------
// A complete test world: the SDK's fake Gladys, a fake XProtect API Gateway
// (three cameras: Front door, Garden, Garage disabled; one closed alarm and
// one new), a temporary /data and a manual clock, with the integration wired
// on top through registerHandlers. No periodic timer runs unless
// `timers: true`: the tests read the alarms with `world.hub.refresh()` and
// send live events with `world.event()`.
// -----------------------------------------------------------------------------

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { registerHandlers } from '../../src/app.js';
import { Store } from '../../src/store.js';
import {
  CAMERAS,
  FakeXProtect,
  NOW,
  PASSWORD,
  TYPES,
  USERNAME,
  fakeWebSocketClass,
  network,
} from './fakeXProtect.js';

// The integration logs its lifecycle; keep the test output readable.
process.env.LOG_LEVEL ??= 'silent';

export const ORIGIN = 'https://192.0.2.20';

export const BASE_CONFIG = {
  url: '192.0.2.20',
  username: USERNAME,
  password: PASSWORD,
  accept_self_signed: true,
  alarm_interval: '30',
  allow_user_events: true,
  language: 'en',
};

/** A manual clock. */
export function createClock(start = NOW) {
  const clock = {
    time: start,
    now: () => clock.time,
    advance(ms) {
      clock.time += ms;
    },
  };
  return clock;
}

/** Let the handlers and the fake network settle. */
export async function settle(rounds = 30) {
  for (let i = 0; i < rounds; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * @param {object} [options]
 * @param {FakeXProtect} [options.server]
 * @param {object} [options.config] raw integration config
 * @param {Array} [options.created] devices already created in Gladys
 * @param {boolean} [options.connect]
 * @param {boolean} [options.timers]
 * @param {object} [options.timings] HUB_TIMINGS overrides
 */
export async function createWorld({
  clock = createClock(),
  server,
  config = BASE_CONFIG,
  created = [],
  connect = true,
  dataDir = mkdtempSync(join(tmpdir(), 'gladys-xprotect-')),
  timings = {},
  timers = false,
} = {}) {
  const fake = server ?? new FakeXProtect({ now: clock.now });
  const gladys = createFakeGladys({ config, devices: created });
  const servers = { [ORIGIN]: fake };
  const WebSocket = fakeWebSocketClass(servers);
  const app = registerHandlers(gladys, {
    store: new Store(dataDir),
    request: network(servers),
    WebSocket,
    timers,
    timings,
    now: clock.now,
  });
  const world = {
    gladys,
    fake: gladys.fake,
    server: fake,
    WebSocket,
    app,
    hub: app.hub,
    clock,
    dataDir,
    /** A live camera event, then let it reach Gladys. */
    async event(cameraId, type) {
      fake.event(cameraId, type);
      await settle();
    },
  };
  if (connect) {
    await gladys.connect();
    await app.ready;
    await settle();
  }
  return world;
}

export const serverIds = (gladys) => gladys.externalIds('server', 'server');
export const cameraIds = (gladys, id) => gladys.externalIds('camera', id);

/** Add every discovered device in Gladys, as the user would. */
export async function createAll(world) {
  for (const device of world.fake.discoveredDevices) {
    await world.fake.deviceCreated(device);
  }
  await settle();
}

export const discovered = (world, externalId) =>
  world.fake.discoveredDevices.find((device) => device.external_id === externalId);

export { CAMERAS, FakeXProtect, NOW, PASSWORD, TYPES, USERNAME };
