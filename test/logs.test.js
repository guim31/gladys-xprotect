// -----------------------------------------------------------------------------
// What the integration writes at the default level (info): the lifecycle
// only. A normal cycle — alarm reads, motion, states, scene events, widget —
// writes nothing; a failure that repeats is logged once, and its end once.
// Never the password of the configuration, nor a token.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAMERAS, PASSWORD, TYPES, createAll, createWorld } from './helpers/world.js';

/** Capture the lines of the SDK logger at a level. */
function captureLogs(t, level = 'info') {
  const previous = process.env.LOG_LEVEL;
  process.env.LOG_LEVEL = level;
  t.after(() => {
    process.env.LOG_LEVEL = previous;
  });
  const lines = [];
  const record =
    (stream) =>
    (...args) =>
      lines.push({
        stream,
        text: args.map((arg) => (arg instanceof Error ? arg.stack : String(arg))).join(' '),
      });
  t.mock.method(console, 'log', record('out'));
  t.mock.method(console, 'error', record('err'));
  t.mock.method(console, 'warn', record('err'));
  return {
    lines,
    clear: () => lines.splice(0),
    texts: () => lines.map((line) => line.text),
  };
}

async function world(t, options = {}) {
  const w = await createWorld(options);
  t.after(() => w.app.stop());
  return w;
}

const tokens = (w) => [...w.server.tokens.keys()];

function assertNoSecret(texts, w) {
  for (const text of texts) {
    for (const secret of [PASSWORD, ...tokens(w)]) {
      assert.ok(!text.includes(secret), `a secret is in the logs: ${secret.slice(0, 4)}…`);
    }
  }
}

test('a normal cycle writes nothing at info', async (t) => {
  const logs = captureLogs(t);
  const w = await world(t);
  const start = logs.texts().join('\n');
  assert.match(start, /Connected to XProtect at 192\.0\.2\.20: 3 camera\(s\)/);
  assert.match(start, /Live events of XProtect connected/);
  await createAll(w);
  logs.clear();

  for (let i = 0; i < 3; i += 1) {
    await w.event(CAMERAS.FRONT, TYPES.MOTION_STARTED);
    await w.event(CAMERAS.FRONT, TYPES.MOTION_STOPPED);
    w.clock.advance(30_000);
    w.server.addAlarm({ name: `Intrusion ${i}` });
    await w.hub.refresh();
    await w.fake.widgetGet('xprotect', { settings: {}, language: 'fr' });
    w.clock.advance(5 * 60_000);
    await w.hub.refresh();
  }
  assert.deepEqual(logs.texts(), []);
  assertNoSecret(logs.texts(), w);
});

test('a failure that repeats is logged once, its end once, without secret', async (t) => {
  const logs = captureLogs(t);
  const w = await world(t);
  await createAll(w);
  logs.clear();
  w.server.down = true;
  for (let i = 0; i < 4; i += 1) {
    w.clock.advance(30_000);
    await w.hub.refresh();
  }
  const failures = logs.texts().filter((text) => text.includes('cannot be read'));
  assert.equal(failures.length, 1);
  w.server.down = false;
  await w.hub.refresh();
  w.clock.advance(30_000);
  await w.hub.refresh();
  assert.equal(logs.texts().filter((text) => text.includes('answers again')).length, 1);
  assertNoSecret(logs.texts(), w);
});

test('wrong credentials and every action: no password, no token in the logs', async (t) => {
  const logs = captureLogs(t, 'debug');
  const w = await world(t);
  await w.fake.action('test_connection', {});
  await w.fake.sceneAction('trigger_user_event', { event: 'Away mode' });
  await w.fake.configUpdated({ ...w.fake.config, password: 'wrong' });
  await w.fake.action('test_connection', {});
  assert.ok(logs.texts().some((text) => text.includes('Credentials refused')));
  assertNoSecret(logs.texts(), w);
  assert.ok(!logs.texts().some((text) => text.includes('wrong')), 'not even the wrong password');
});
