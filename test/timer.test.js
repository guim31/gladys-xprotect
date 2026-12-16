// -----------------------------------------------------------------------------
// The timers of the container. Gladys never polls a device published with
// should_poll: false (and never polls the devices created without
// should_poll, GladysAssistant/Gladys#3198): the alarms must be read again by
// the hub's own timer, with no onPoll at all; the event link reconnects by
// itself after a drop, and renews its token before it expires; a camera
// offline fires its trigger after the grace without any other activity.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRIGGERS } from '../src/hub.js';
import {
  BASE_CONFIG,
  CAMERAS,
  FakeXProtect,
  TYPES,
  createAll,
  createWorld,
  serverIds,
  settle,
} from './helpers/world.js';

async function timedWorld(t, options = {}) {
  t.mock.timers.enable({
    apis: ['setTimeout', 'setInterval', 'Date'],
    now: Date.parse('2026-12-16T08:00:00Z'),
  });
  // The hub and the fake read the mocked clock, which the ticks move.
  const clock = { now: () => Date.now(), advance: () => {} };
  const server = options.server ?? new FakeXProtect({ now: clock.now });
  const w = await createWorld({ timers: true, clock, server, ...options });
  t.after(() => w.app.stop());
  await createAll(w);
  return w;
}

const reads = (w, path) => w.server.requests.filter((r) => r.path.endsWith(path)).length;

// In steps, so the pongs (setImmediate, not mocked) answer the pings.
async function tick(t, ms) {
  for (let left = ms; left > 0; left -= 10_000) {
    t.mock.timers.tick(Math.min(10_000, left));
    await settle();
  }
}

test('the internal timer reads the alarms without any onPoll from Gladys', async (t) => {
  const w = await timedWorld(t);
  assert.ok(w.fake.discoveredDevices.every((device) => device.should_poll === false));
  const before = reads(w, '/alarmStatistics');
  w.server.addAlarm({ name: 'Intrusion' });
  await tick(t, 30_000);
  assert.equal(reads(w, '/alarmStatistics') - before, 1, 'one read per interval');
  assert.equal(w.fake.lastState(serverIds(w.gladys).feature('open_alarms')), 2);
  assert.equal(w.fake.sceneEvents.filter((e) => e.key === TRIGGERS.ALARM).length, 1);
  await tick(t, 30_000);
  assert.equal(reads(w, '/alarmStatistics') - before, 2);
});

test('the alarm interval follows the configuration', async (t) => {
  const w = await timedWorld(t, { config: { ...BASE_CONFIG, alarm_interval: '60' } });
  const before = reads(w, '/alarmStatistics');
  await tick(t, 30_000);
  assert.equal(reads(w, '/alarmStatistics'), before);
  await tick(t, 30_000);
  assert.equal(reads(w, '/alarmStatistics'), before + 1);
});

test('the event link comes back by itself after a drop', async (t) => {
  const w = await timedWorld(t);
  w.WebSocket.instances.at(-1).drop();
  await settle();
  assert.equal(w.hub.events.up, false);
  await tick(t, 2_000);
  assert.equal(w.hub.events.up, true);
  await w.event(CAMERAS.GARDEN, TYPES.MOTION_STARTED);
  assert.equal(w.fake.sceneEvents.filter((e) => e.key === TRIGGERS.MOTION).length, 1);
});

test('the event link renews its token before it expires, in the same session', async (t) => {
  const w = await timedWorld(t);
  const sessions = w.server.sessions.size;
  const sockets = w.WebSocket.instances.length;
  await tick(t, 55 * 60_000 + 1000);
  assert.equal(w.WebSocket.instances.length, sockets + 1, 'a new socket');
  assert.equal(w.server.sessions.size, sessions, 'the session resumed');
  assert.equal(w.hub.events.up, true);
  // The old token expires: the link keeps working on the new one.
  await tick(t, 10 * 60_000);
  await w.event(CAMERAS.FRONT, TYPES.MOTION_STARTED);
  assert.equal(w.fake.sceneEvents.filter((e) => e.key === TRIGGERS.MOTION).length, 1);
});

test('camera_offline fires after the grace with no other activity', async (t) => {
  const w = await timedWorld(t, { config: { ...BASE_CONFIG, alarm_interval: '60' } });
  await w.event(CAMERAS.GARDEN, TYPES.COMMUNICATION_ERROR);
  await tick(t, 29_000);
  assert.equal(w.fake.sceneEvents.filter((e) => e.key === TRIGGERS.OFFLINE).length, 0);
  await tick(t, 1_000);
  assert.equal(w.fake.sceneEvents.filter((e) => e.key === TRIGGERS.OFFLINE).length, 1);
});
