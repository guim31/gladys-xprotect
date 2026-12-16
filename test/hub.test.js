// -----------------------------------------------------------------------------
// The integration end to end, against the SDK's fake Gladys and the fake API
// Gateway: discovery, live events (motion, communication) and their session
// resumed after a drop, offline cameras and their trigger, alarms, the
// user-defined event action (green on success, red on every failure), the
// connection check, the persistence under /data, the widget.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateWidgetContent } from '@gladysassistant/integration-sdk';
import { HUB_TIMINGS, TRIGGERS, WIDGET_KEY } from '../src/hub.js';
import {
  BASE_CONFIG,
  CAMERAS,
  FakeXProtect,
  NOW,
  TYPES,
  cameraIds,
  createAll,
  createClock,
  createWorld,
  discovered,
  serverIds,
  settle,
} from './helpers/world.js';

async function world(t, options) {
  const w = await createWorld(options);
  t.after(() => w.app.stop());
  return w;
}

const fired = (w, key) => w.fake.sceneEvents.filter((event) => event.key === key);

test('discovers the system and one device per camera, with should_poll false', async (t) => {
  const w = await world(t);
  const devices = w.fake.discoveredDevices;
  assert.deepEqual(
    devices.map((device) => device.name),
    ['XProtect VMS-HOME', 'Front door', 'Garden', 'Garage'],
  );
  assert.ok(devices.every((device) => device.should_poll === false));
  assert.equal(discovered(w, cameraIds(w.gladys, CAMERAS.FRONT).device).model, 'XProtect camera');
  assert.equal(w.fake.connectionStatus.connected, true);
});

test('states are published once the devices are added, offline badge for the disabled camera', async (t) => {
  const w = await world(t);
  assert.equal(w.fake.states.length, 0, 'nothing before the user adds a device');
  await createAll(w);
  const front = cameraIds(w.gladys, CAMERAS.FRONT);
  const garage = cameraIds(w.gladys, CAMERAS.GARAGE);
  assert.equal(w.fake.lastState(front.feature('online')), 1);
  assert.equal(w.fake.lastState(front.feature('enabled')), 1);
  assert.equal(w.fake.lastState(front.feature('motion')), 0);
  assert.equal(w.fake.lastState(garage.feature('online')), 0);
  assert.equal(w.fake.lastState(garage.feature('enabled')), 0);
  const server = serverIds(w.gladys);
  assert.equal(w.fake.lastState(server.feature('open_alarms')), 1);
  assert.equal(w.fake.lastState(server.feature('last_alarm')), 'Intrusion');
  const badge = new Map(
    w.fake.transports.map((entry) => [entry.device_external_id, entry.transport]),
  );
  assert.equal(badge.get(garage.device), 'unreachable');
  assert.equal(badge.get(front.device), 'local');
  assert.ok(w.fake.widgetRefreshes.includes(WIDGET_KEY));
  assert.equal(fired(w, TRIGGERS.OFFLINE).length, 0, 'disabled from the start: no trigger');
});

test('motion comes live, fires its trigger once per start, and only for added cameras', async (t) => {
  const w = await world(t);
  await w.event(CAMERAS.FRONT, TYPES.MOTION_STARTED);
  assert.equal(fired(w, TRIGGERS.MOTION).length, 0, 'camera not added yet');
  await w.event(CAMERAS.FRONT, TYPES.MOTION_STOPPED);
  await createAll(w);
  const motion = cameraIds(w.gladys, CAMERAS.FRONT).feature('motion');
  await w.event(CAMERAS.FRONT, TYPES.MOTION_STARTED);
  await w.event(CAMERAS.FRONT, TYPES.MOTION_STARTED);
  assert.equal(w.fake.lastState(motion), 1);
  const events = fired(w, TRIGGERS.MOTION);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].data, {
    camera: cameraIds(w.gladys, CAMERAS.FRONT).device,
    camera_name: 'Front door',
  });
  await w.event(CAMERAS.FRONT, TYPES.MOTION_STOPPED);
  assert.equal(w.fake.lastState(motion), 0);
});

test('a lost communication: badge at once, camera_offline after the grace, back online', async (t) => {
  const w = await world(t);
  await createAll(w);
  const garden = cameraIds(w.gladys, CAMERAS.GARDEN);
  await w.event(CAMERAS.GARDEN, TYPES.COMMUNICATION_ERROR);
  assert.equal(w.fake.lastState(garden.feature('online')), 0);
  assert.equal(w.fake.transports.at(-1).transport, 'unreachable');
  assert.equal(fired(w, TRIGGERS.OFFLINE).length, 0, 'not before 30 seconds');
  w.clock.advance(HUB_TIMINGS.offlineGraceMs);
  await w.hub.refresh();
  const offline = fired(w, TRIGGERS.OFFLINE);
  assert.equal(offline.length, 1);
  assert.equal(offline[0].data.camera, garden.device);
  w.clock.advance(60_000);
  await w.hub.refresh();
  assert.equal(fired(w, TRIGGERS.OFFLINE).length, 1, 'once per loss');
  await w.event(CAMERAS.GARDEN, TYPES.COMMUNICATION_STARTED);
  assert.equal(w.fake.lastState(garden.feature('online')), 1);
  assert.equal(w.fake.transports.at(-1).transport, 'local');
});

test('a short communication drop fires nothing', async (t) => {
  const w = await world(t);
  await createAll(w);
  await w.event(CAMERAS.GARDEN, TYPES.COMMUNICATION_STOPPED);
  w.clock.advance(10_000);
  await w.event(CAMERAS.GARDEN, TYPES.COMMUNICATION_STARTED);
  w.clock.advance(60_000);
  await w.hub.refresh();
  assert.equal(fired(w, TRIGGERS.OFFLINE).length, 0);
});

test('a camera offline at the start fires nothing', async (t) => {
  const clock = createClock();
  const server = new FakeXProtect({ now: clock.now });
  server.event(CAMERAS.GARDEN, TYPES.COMMUNICATION_ERROR);
  const w = await world(t, { server, clock });
  await createAll(w);
  assert.equal(w.fake.lastState(cameraIds(w.gladys, CAMERAS.GARDEN).feature('online')), 0);
  w.clock.advance(60_000);
  await w.hub.refresh();
  assert.equal(fired(w, TRIGGERS.OFFLINE).length, 0);
});

test('the link resumes its session after a drop and gets the events missed', async (t) => {
  const w = await world(t);
  await createAll(w);
  const [socket] = w.WebSocket.instances;
  const sessions = w.server.sessions.size;
  socket.drop();
  await settle();
  assert.equal(w.hub.events.up, false);
  // Motion while the link is down, then the link comes back.
  w.server.event(CAMERAS.FRONT, TYPES.MOTION_STARTED);
  await w.hub.link.connect();
  await settle();
  assert.equal(w.server.sessions.size, sessions, 'the same session, resumed');
  assert.equal(w.hub.events.up, true);
  assert.equal(w.fake.lastState(cameraIds(w.gladys, CAMERAS.FRONT).feature('motion')), 1);
  assert.equal(fired(w, TRIGGERS.MOTION).length, 1);
});

test('events missed during a short drop are replayed by the resumed session', async (t) => {
  const w = await world(t);
  await createAll(w);
  await w.event(CAMERAS.GARDEN, TYPES.MOTION_STARTED);
  await w.event(CAMERAS.GARDEN, TYPES.MOTION_STOPPED);
  w.WebSocket.instances[0].drop();
  await settle();
  // A whole motion while the link is down: only the replay can tell it.
  w.server.event(CAMERAS.FRONT, TYPES.MOTION_STARTED);
  w.server.event(CAMERAS.FRONT, TYPES.MOTION_STOPPED);
  await w.hub.link.connect();
  await settle();
  const names = fired(w, TRIGGERS.MOTION).map((event) => event.data.camera_name);
  assert.deepEqual(names, ['Garden', 'Front door']);
  assert.equal(w.fake.lastState(cameraIds(w.gladys, CAMERAS.FRONT).feature('motion')), 0);
});

test('the link reconnects with a fresh token, and a new session when the old one expired', async (t) => {
  const w = await world(t);
  w.server.expireTokens();
  w.server.sessions.clear();
  w.hub.client.forgetToken();
  w.hub.link.reconnect();
  await settle();
  assert.equal(w.hub.events.up, true);
  assert.equal(w.server.logins, 2);
  await createAll(w);
  await w.event(CAMERAS.GARDEN, TYPES.MOTION_STARTED);
  assert.equal(fired(w, TRIGGERS.MOTION).length, 1, 'subscribed again');
});

test('an XProtect without the Events and State WebSocket: cameras without live events', async (t) => {
  const clock = createClock();
  const w = await world(t, {
    clock,
    server: new FakeXProtect({ now: clock.now, eventsApi: false }),
  });
  assert.equal(w.hub.events.up, false);
  assert.equal(w.hub.events.error.kind, 'unsupported');
  assert.equal(w.fake.connectionStatus.connected, true, 'the REST API works');
  const ack = await w.fake.action('test_connection', {});
  assert.equal(ack.success, true);
  assert.match(ack.data.message.en, /Live events not received: .*2023 R3/);
  const widget = await w.fake.widgetGet(WIDGET_KEY, { settings: {}, language: 'fr' });
  assert.ok(
    widget.data.content.components.some((component) =>
      /Événements en direct/.test(component.text ?? ''),
    ),
  );
});

test('a new alarm fires alarm_raised with its camera and priority; old ones do not', async (t) => {
  const w = await world(t);
  await createAll(w);
  assert.equal(fired(w, TRIGGERS.ALARM).length, 0, 'the alarms before the start fire nothing');
  w.clock.advance(5_000);
  w.server.addAlarm({ cameraId: CAMERAS.FRONT, name: 'Intrusion at the gate', priority: 'High' });
  w.server.addAlarm({ cameraId: null, name: 'Door forced', priority: 'Medium' });
  await w.hub.refresh();
  await w.hub.refresh();
  const alarms = fired(w, TRIGGERS.ALARM);
  assert.equal(alarms.length, 2, 'each alarm once');
  assert.deepEqual(alarms[0].data, {
    camera: cameraIds(w.gladys, CAMERAS.FRONT).device,
    camera_name: 'Front door',
    priority: 'High',
    alarm_name: 'Intrusion at the gate',
    message: 'Motion Started',
  });
  assert.equal(alarms[1].data.camera, '');
  const server = serverIds(w.gladys);
  assert.equal(w.fake.lastState(server.feature('open_alarms')), 3);
  assert.equal(w.fake.lastState(server.feature('last_alarm')), 'Door forced');
});

test('without the Alarm Manager the alarm features are left out, not an error', async (t) => {
  const clock = createClock();
  const w = await world(t, {
    clock,
    server: new FakeXProtect({ now: clock.now, alarmsApi: 'forbidden' }),
  });
  const system = discovered(w, serverIds(w.gladys).device);
  assert.deepEqual(
    system.features.map((feature) => feature.external_id.split(':').pop()),
    ['online'],
  );
  assert.equal(w.fake.connectionStatus.connected, true);
  const ack = await w.fake.action('test_connection', {});
  assert.match(ack.data.message.en, /No alarms/);
});

test('trigger_user_event: green on success, red with a message on every failure', async (t) => {
  const w = await world(t);
  const ok = await w.fake.sceneAction('trigger_user_event', { event: ' away MODE ' });
  assert.equal(ok.success, true);
  assert.equal(w.server.triggered.length, 1);
  assert.equal(w.server.triggered[0].type, 'd8b5a5a4-161d-42c0-bfb8-6a023d6f4301');

  const unknown = await w.fake.sceneAction('trigger_user_event', { event: 'Nope' });
  assert.equal(unknown.success, false);
  assert.match(unknown.error.fr, /Aucun événement/);

  const empty = await w.fake.sceneAction('trigger_user_event', {});
  assert.equal(empty.success, false);
  assert.match(empty.error.fr, /Saisissez le nom/);

  const builtIn = await w.fake.sceneAction('trigger_user_event', {
    event: 'RequestStartRecording',
  });
  assert.equal(builtIn.success, false, 'the built-in events are not offered');

  w.server.down = true;
  const down = await w.fake.sceneAction('trigger_user_event', { event: 'Away mode' });
  assert.equal(down.success, false);
  assert.match(down.error.fr, /ne répond pas/);
  assert.equal(w.server.triggered.length, 1);
});

test('trigger_user_event is refused until the configuration allows it', async (t) => {
  const w = await world(t, { config: { ...BASE_CONFIG, allow_user_events: false } });
  const ack = await w.fake.sceneAction('trigger_user_event', { event: 'Away mode' });
  assert.equal(ack.success, false);
  assert.match(ack.error.fr, /désactivé/);
  assert.equal(w.server.triggered.length, 0);
});

test('check the connection: a failure is red, and says why', async (t) => {
  const w = await world(t, { config: { ...BASE_CONFIG, password: 'wrong' } });
  assert.equal(w.fake.connectionStatus.connected, false);
  assert.match(w.fake.connectionStatus.message.fr, /refusé/);
  const ack = await w.fake.action('test_connection', {});
  assert.equal(ack.success, false);
  assert.match(ack.error.fr, /injoignable.*refusé/);
  assert.match(ack.error.en, /192\.0\.2\.20/);

  const none = await world(t, { config: {} });
  const missing = await none.fake.action('test_connection', {});
  assert.equal(missing.success, false);
  assert.match(missing.error.fr, /Saisissez l'adresse/);
  assert.equal(none.fake.discoveredDevices.length, 0);
});

test('the system down: offline everywhere, cameras fire after the grace, back again', async (t) => {
  const w = await world(t);
  await createAll(w);
  w.server.down = true;
  w.WebSocket.instances.at(-1).drop();
  await settle();
  await w.hub.refresh();
  assert.equal(w.fake.connectionStatus.connected, false);
  assert.equal(w.fake.lastState(serverIds(w.gladys).feature('online')), 0);
  assert.equal(
    w.fake.lastState(cameraIds(w.gladys, CAMERAS.FRONT).feature('online')),
    1,
    'one failed read is not enough to call the cameras offline',
  );
  w.clock.advance(30_000);
  await w.hub.refresh();
  assert.equal(w.fake.lastState(cameraIds(w.gladys, CAMERAS.FRONT).feature('online')), 0);
  w.clock.advance(HUB_TIMINGS.offlineGraceMs);
  await w.hub.refresh();
  assert.deepEqual(
    fired(w, TRIGGERS.OFFLINE)
      .map((event) => event.data.camera_name)
      .sort(),
    ['Front door', 'Garden'],
    'the enabled cameras',
  );
  w.server.down = false;
  await w.hub.refresh();
  assert.equal(w.fake.connectionStatus.connected, true);
  assert.equal(w.fake.lastState(cameraIds(w.gladys, CAMERAS.FRONT).feature('online')), 1);
});

test('failed reads while the live events flow: the cameras stay online, nothing fires', async (t) => {
  const w = await world(t);
  await createAll(w);
  w.server.down = true; // the REST API fails, the open WebSocket keeps working
  for (let i = 0; i < 4; i += 1) {
    w.clock.advance(30_000);
    await w.hub.refresh();
  }
  assert.equal(w.fake.connectionStatus.connected, false);
  assert.equal(w.fake.lastState(cameraIds(w.gladys, CAMERAS.FRONT).feature('online')), 1);
  assert.equal(fired(w, TRIGGERS.OFFLINE).length, 0);
});

test('an Alarms API answering 500 is not a failure of the system', async (t) => {
  const clock = createClock();
  const w = await world(t, {
    clock,
    server: new FakeXProtect({ now: clock.now, alarmsApi: 'error' }),
  });
  assert.equal(w.fake.connectionStatus.connected, true);
  const system = discovered(w, serverIds(w.gladys).device);
  assert.equal(system.features.length, 1, 'alarm features left out');
  await createAll(w);
  assert.equal(w.fake.lastState(cameraIds(w.gladys, CAMERAS.FRONT).feature('online')), 1);
});

test('an Alarms API that worked and fails once keeps its features', async (t) => {
  const w = await world(t);
  w.server.alarmsApi = 'error';
  await w.hub.refresh();
  assert.equal(w.fake.connectionStatus.connected, true);
  assert.equal(discovered(w, serverIds(w.gladys).device).features.length, 3);
});

test('a configuration fixed during a read is read at once', async (t) => {
  const w = await world(t, { config: { ...BASE_CONFIG, password: 'wrong' } });
  w.hub.client.unblock();
  const running = w.hub.refresh();
  await w.fake.configUpdated({ ...BASE_CONFIG });
  await running;
  await settle();
  assert.equal(w.fake.connectionStatus.connected, true);
  assert.equal(w.hub.read.ok, true);
});

test('the devices survive a restart with the system off (kept in /data)', async (t) => {
  const first = await createWorld();
  await first.app.stop();
  const clock = createClock();
  const server = new FakeXProtect({ now: clock.now });
  server.down = true;
  const w = await world(t, { clock, server, dataDir: first.dataDir });
  assert.equal(w.fake.discoveredDevices.length, 4);
  assert.equal(w.fake.connectionStatus.connected, false);
});

test('a camera added in XProtect appears at the next Search', async (t) => {
  const w = await world(t);
  w.server.cameras.push({
    ...w.server.cameras[0],
    id: '8c3f2e1a-4b5d-4e6f-9a7b-1c2d3e4f5a04',
    displayName: 'Driveway',
  });
  await w.fake.scanRequest();
  assert.ok(w.fake.discoveredDevices.some((device) => device.name === 'Driveway'));
});

test('the widget: valid content, the names given in Gladys, the recent events', async (t) => {
  const w = await world(t);
  await createAll(w);
  const front = cameraIds(w.gladys, CAMERAS.FRONT).device;
  const device = w.fake.devices.find((entry) => entry.external_id === front);
  await w.fake.deviceUpdated({ ...device, name: 'Entrée' });
  await w.event(CAMERAS.FRONT, TYPES.MOTION_STARTED);
  w.clock.advance(5_000);
  w.server.addAlarm({ cameraId: CAMERAS.GARDEN, name: 'Intrusion at the gate' });
  await w.hub.refresh();
  for (const language of ['en', 'fr', 'de', 'es']) {
    for (const settings of [{}, { camera: front }, { show_events: false }]) {
      const ack = await w.fake.widgetGet(WIDGET_KEY, { settings, language });
      assert.equal(ack.success, true, JSON.stringify(ack.error));
      validateWidgetContent(ack.data.content);
      const texts = ack.data.content.components.filter((c) => c.type === 'text');
      assert.ok(ack.data.content.components.length <= 8 && texts.length <= 2);
    }
  }
  const ack = await w.fake.widgetGet(WIDGET_KEY, { settings: {}, language: 'en' });
  const tiles = ack.data.content.components.filter((c) => c.type === 'value');
  assert.deepEqual(
    tiles.map((tile) => tile.value),
    ['2/2', 1, 2],
  );
  const list = ack.data.content.components.find((c) => c.type === 'card-list');
  assert.deepEqual(
    list.items.map((item) => item.title),
    ['Alarm · Intrusion at the gate · Garden', 'Motion · Entrée'],
  );
  const hidden = await w.fake.widgetGet(WIDGET_KEY, { settings: { show_events: false } });
  assert.ok(!hidden.data.content.components.some((c) => c.type === 'card-list'));
  const gone = await w.fake.widgetGet(WIDGET_KEY, { settings: { camera: 'ext:x:camera:gone' } });
  assert.match(gone.data.content.components[0].text, /no longer in XProtect/);
});

test('the clock of the tests is not the date of the day', () => {
  assert.equal(new Date(NOW).toISOString(), '2026-12-16T08:00:00.000Z');
});
