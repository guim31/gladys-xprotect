// -----------------------------------------------------------------------------
// The API Gateway client against the fake gateway: the token and its renewal,
// wrong credentials (and no retry storm), an expired token, an unreachable
// server, an untrusted certificate, the readings and their parsing. Plus the
// address normalization of the configuration.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig, parseServer } from '../src/config.js';
import { ERROR_KINDS, XProtectClient, sourceCameraId, toAlarm } from '../src/xprotect/client.js';
import { HttpError } from '../src/xprotect/http.js';
import { CAMERAS, FakeXProtect, PASSWORD, USERNAME, network } from './helpers/fakeXProtect.js';
import { createClock } from './helpers/world.js';

const ORIGIN = 'https://192.0.2.20';

function setup({ password = PASSWORD, server, clock = createClock() } = {}) {
  const fake = server ?? new FakeXProtect({ now: clock.now });
  const config = normalizeConfig({ url: '192.0.2.20', username: USERNAME, password });
  const client = new XProtectClient({
    server: config.server,
    request: network({ [ORIGIN]: fake }),
    now: clock.now,
  });
  return { fake, client, clock };
}

test('the address: HTTPS by default, a path from the docs dropped, no credentials', () => {
  assert.deepEqual(parseServer('192.0.2.20'), {
    origin: 'https://192.0.2.20',
    base: 'https://192.0.2.20',
    label: '192.0.2.20',
    secure: true,
  });
  assert.equal(parseServer('http://vms.lan:8080/api/rest/v1/').base, 'http://vms.lan:8080');
  assert.equal(
    parseServer('https://example.net/xprotect/API').base,
    'https://example.net/xprotect',
  );
  assert.equal(parseServer('[2001:db8::20]').label, '[2001:db8::20]');
  assert.equal(parseServer('https://admin:secret@192.0.2.20'), null);
  assert.equal(parseServer('ftp://192.0.2.20'), null);
  assert.equal(parseServer('not a host'), null);
  assert.equal(normalizeConfig({}).problem, 'noUrl');
  assert.equal(normalizeConfig({ url: 'a b' }).problem, 'invalidUrl');
  assert.equal(normalizeConfig({ url: '192.0.2.20', username: 'x' }).problem, 'noCredentials');
  const config = normalizeConfig({
    url: '192.0.2.20',
    username: ' gladys ',
    password: ' pass ',
    alarm_interval: '7',
    accept_self_signed: 'true',
    language: 'xx',
  });
  assert.equal(config.server.username, 'gladys');
  assert.equal(config.server.password, ' pass ', 'a password is kept as typed');
  assert.equal(config.server.acceptSelfSigned, true);
  assert.equal(config.alarmIntervalMs, 30_000, 'an unknown interval falls back to the default');
  assert.equal(config.language, 'fr');
  assert.equal(config.allowUserEvents, false);
});

test('logs in once, reads the cameras, the site, the alarms and the user-defined events', async () => {
  const { fake, client } = setup();
  const cameras = await client.cameras();
  assert.deepEqual(
    cameras.map((camera) => [camera.name, camera.enabled]),
    [
      ['Front door', true],
      ['Garden', true],
      ['Garage', false],
    ],
  );
  assert.deepEqual(await client.site(), { name: 'VMS-HOME', version: '25.1.0.1' });
  assert.equal(await client.openAlarmCount(), 1, 'the closed alarm is not counted');
  const [newest] = await client.alarmsSince(null, 1);
  assert.equal(newest.name, 'Intrusion');
  assert.equal(newest.cameraId, CAMERAS.GARDEN);
  assert.equal(newest.priority, 'High');
  const later = await client.alarmsSince('2026-12-15T22:00:00.000Z');
  assert.deepEqual(
    later.map((alarm) => alarm.name),
    ['Intrusion'],
  );
  const events = await client.userDefinedEvents();
  assert.deepEqual(
    events.map((event) => event.name),
    ['Away mode', 'Doorbell pressed'],
    'the built-in events are left out',
  );
  await client.triggerEvent(events[0].id);
  assert.equal(fake.triggered.length, 1);
  assert.equal(fake.triggered[0].type, events[0].id);
  assert.equal(fake.logins, 1, 'one token for every request');
  assert.equal(client.eventsUrl, 'wss://192.0.2.20/api/ws/events/v1/');
});

test('a token is renewed before it expires, and once more on a 401', async () => {
  const { fake, client, clock } = setup();
  await client.cameras();
  clock.advance(50 * 60_000);
  await client.cameras();
  assert.equal(fake.logins, 1, 'still valid at 50 minutes');
  clock.advance(6 * 60_000);
  await client.cameras();
  assert.equal(fake.logins, 2, 'renewed 5 minutes before the end');
  // The gateway restarted and forgot its tokens.
  fake.expireTokens();
  await client.cameras();
  assert.equal(fake.logins, 3);
});

test('wrong credentials: an AUTH error, then no new try for 15 minutes unless asked', async () => {
  const { fake, client, clock } = setup({ password: 'wrong' });
  await assert.rejects(client.cameras(), (err) => err.kind === ERROR_KINDS.AUTH);
  const attempts = fake.requests.length;
  await assert.rejects(client.cameras(), (err) => err.kind === ERROR_KINDS.AUTH);
  assert.equal(fake.requests.length, attempts, 'no request while blocked');
  clock.advance(16 * 60_000);
  await assert.rejects(client.cameras(), (err) => err.kind === ERROR_KINDS.AUTH);
  assert.equal(fake.requests.length, attempts + 1);
  client.unblock();
  await assert.rejects(client.cameras());
  assert.equal(fake.requests.length, attempts + 2);
});

test('an unreachable server, an untrusted certificate, a missing API, a forbidden one', async () => {
  const { fake, client } = setup();
  fake.down = true;
  await assert.rejects(client.cameras(), (err) => err.kind === ERROR_KINDS.UNREACHABLE);
  fake.down = false;

  const untrusted = new XProtectClient({
    server: normalizeConfig({ url: '192.0.2.20', username: USERNAME, password: PASSWORD }).server,
    request: async (_url, options) => {
      assert.equal(options.insecure, false, 'certificates are checked by default');
      throw new HttpError('self-signed certificate', 'DEPTH_ZERO_SELF_SIGNED_CERT');
    },
  });
  await assert.rejects(untrusted.cameras(), (err) => err.kind === ERROR_KINDS.CERTIFICATE);

  fake.alarmsApi = 'missing';
  await assert.rejects(client.openAlarmCount(), (err) => err.kind === ERROR_KINDS.UNSUPPORTED);
  fake.alarmsApi = 'forbidden';
  await assert.rejects(client.openAlarmCount(), (err) => err.kind === ERROR_KINDS.FORBIDDEN);
});

test('an address that is not an API Gateway', async () => {
  const client = new XProtectClient({
    server: normalizeConfig({ url: '192.0.2.20', username: USERNAME, password: PASSWORD }).server,
    request: async () => ({ status: 404, headers: {}, body: Buffer.from('<html>') }),
  });
  await assert.rejects(client.cameras(), (err) => err.kind === ERROR_KINDS.UNSUPPORTED);
});

test('sources and alarms are parsed in every documented shape', () => {
  assert.equal(sourceCameraId(`cameras/${CAMERAS.FRONT}`), CAMERAS.FRONT);
  assert.equal(sourceCameraId(CAMERAS.FRONT.toUpperCase()), CAMERAS.FRONT);
  assert.equal(sourceCameraId({ id: CAMERAS.GARDEN, name: 'Garden' }), CAMERAS.GARDEN);
  assert.equal(sourceCameraId(`hardware/${CAMERAS.FRONT}`), null);
  assert.equal(sourceCameraId(null), null);
  assert.equal(toAlarm(null), null);
  assert.deepEqual(toAlarm({ id: 'a', message: 'External Event', source: null }), {
    id: 'a',
    name: 'External Event',
    message: 'External Event',
    time: '',
    priority: '',
    priorityLevel: null,
    stateLevel: null,
    cameraId: null,
    sourceName: '',
  });
});
