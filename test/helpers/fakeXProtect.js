// -----------------------------------------------------------------------------
// A fake XProtect API Gateway, faithful to Milestone's documentation (see
// test/fixtures/xprotect/README.md): the identity provider, the REST
// resources the integration reads (sites, cameras, alarm statistics, alarms,
// user-defined events, events) and the Events and State WebSocket (sessions,
// subscriptions, getState, live events).
//
// One object, two transports: `network()` and `FakeWebSocket` plug it in the
// unit tests without any socket; test/helpers/serve-fake.mjs serves it over
// real HTTPS and WebSocket for the test in a locked Docker container.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { HttpError } from '../../src/xprotect/http.js';

const fixture = (name) =>
  JSON.parse(readFileSync(new URL(`../fixtures/xprotect/${name}.json`, import.meta.url), 'utf8'));

export const USERNAME = 'gladys';
export const PASSWORD = 'correct horse';
export const NOW = Date.parse('2026-12-16T08:00:00Z');

export const CAMERAS = {
  FRONT: '8c3f2e1a-4b5d-4e6f-9a7b-1c2d3e4f5a01',
  GARDEN: '8c3f2e1a-4b5d-4e6f-9a7b-1c2d3e4f5a02',
  GARAGE: '8c3f2e1a-4b5d-4e6f-9a7b-1c2d3e4f5a03',
};

export const TYPES = {
  MOTION_STARTED: '6eb95dd6-7ccc-4bce-99f8-af0d0b582d77',
  MOTION_STOPPED: '6f55a7a7-d21c-4629-ac18-af1975e395a2',
  COMMUNICATION_STARTED: 'dd3e6464-7dc0-405a-a92f-6150587563e8',
  COMMUNICATION_STOPPED: '0ee90664-2924-42a0-a816-4129d0ecabdc',
  COMMUNICATION_ERROR: 'a334af1c-4b4b-4957-9e5f-ab8ca07feab6',
};
const MOTION_GROUP = 'f1c4d0b5-6a3e-4b8f-9d2c-7e1a5b9c3d01';
const COMMUNICATION_GROUP = 'f1c4d0b5-6a3e-4b8f-9d2c-7e1a5b9c3d02';

const json = (status, body) => ({
  status,
  headers: { 'content-type': 'application/json; charset=utf-8' },
  body: Buffer.from(body === undefined ? '' : JSON.stringify(body)),
});

const error = (status, errorText) => json(status, { httpCode: status, details: [{ errorText }] });

let counter = 0;
const guid = () => {
  counter += 1;
  return `0e0e0e0e-0000-4000-8000-${String(counter).padStart(12, '0')}`;
};

export class FakeXProtect {
  constructor({
    now = () => NOW,
    tokenLifetimeS = 3600,
    alarmsApi = 'ok', // 'ok' | 'forbidden' | 'missing' | 'error' (500)
    eventsApi = true,
  } = {}) {
    this.now = now;
    this.tokenLifetimeS = tokenLifetimeS;
    this.alarmsApi = alarmsApi;
    this.eventsApi = eventsApi;
    this.users = new Map([[USERNAME, PASSWORD]]);
    this.tokens = new Map();
    this.down = false;
    this.cameras = structuredClone(fixture('cameras').array);
    this.site = structuredClone(fixture('sites').array);
    this.alarms = structuredClone(fixture('alarms').array);
    this.userEvents = structuredClone(fixture('userDefinedEvents').array);
    this.triggered = [];
    this.logins = 0;
    this.requests = [];
    /** Current states, by source then state group: event type. */
    this.state = new Map();
    for (const camera of this.cameras) {
      if (camera.enabled) {
        this.setState(camera.id, COMMUNICATION_GROUP, TYPES.COMMUNICATION_STARTED);
        this.setState(camera.id, MOTION_GROUP, TYPES.MOTION_STOPPED);
      }
    }
    this.sessions = new Map();
    this.connections = new Set();
    this.inactiveTimeoutSeconds = 30;
  }

  setState(cameraId, group, type) {
    const source = `cameras/${cameraId}`;
    if (!this.state.has(source)) {
      this.state.set(source, new Map());
    }
    this.state.get(source).set(group, type);
  }

  // --- REST ---------------------------------------------------------------------

  /** @returns {{ status, headers, body: Buffer }} */
  handle({ method = 'GET', url, headers = {}, body }) {
    const target = new URL(url);
    const path = target.pathname.replace(/\/+$/, '');
    this.requests.push({ method, path, query: target.search });
    if (path.toLowerCase() === '/api/idp/connect/token' && method === 'POST') {
      return this.token(String(body ?? ''));
    }
    const match = path.match(/^\/api\/rest\/v1\/(.+)$/);
    if (!match) {
      return error(404, 'Not Found');
    }
    const auth = headers.Authorization ?? headers.authorization ?? '';
    if (!this.validToken(auth.replace(/^Bearer /, ''))) {
      return error(401, 'Unauthorized');
    }
    const resource = match[1];
    const query = target.searchParams;
    if (method === 'GET' && resource === 'sites') {
      return json(200, { array: this.site });
    }
    if (method === 'GET' && resource === 'cameras') {
      return json(200, { array: this.cameras });
    }
    if (method === 'GET' && resource === 'userDefinedEvents') {
      return json(200, { array: this.userEvents });
    }
    if (resource.startsWith('alarm')) {
      if (this.alarmsApi === 'missing') {
        return error(404, 'Not Found');
      }
      if (this.alarmsApi === 'error') {
        return error(500, 'Internal server error.');
      }
      if (this.alarmsApi === 'forbidden') {
        return error(403, 'Calling user lacks required permissions or roles.');
      }
    }
    if (method === 'GET' && resource === 'alarmStatistics') {
      const byState = new Map();
      for (const alarm of this.alarms) {
        byState.set(alarm.state.level, (byState.get(alarm.state.level) ?? 0) + 1);
      }
      return json(200, {
        data:
          query.get('include') === 'byState'
            ? { byState: [...byState].map(([level, count]) => ({ level, count })) }
            : {},
      });
    }
    if (method === 'GET' && resource === 'alarms') {
      return this.listAlarms(query);
    }
    if (method === 'POST' && resource === 'events') {
      let payload;
      try {
        payload = JSON.parse(String(body ?? ''));
      } catch {
        return error(400, 'Bad request.');
      }
      if (!payload?.type || !payload.datatype) {
        return error(400, 'Bad request.');
      }
      const known = this.userEvents.some((event) => event.id === payload.type);
      if (!known) {
        return error(
          403,
          'Unauthorized to trigger the event type or unauthorized to access the source.',
        );
      }
      const event = {
        specversion: '1.0',
        type: payload.type,
        source: payload.source ?? null,
        time: new Date(this.now()).toISOString(),
        id: guid(),
        datatype: 'none',
      };
      this.triggered.push(event);
      return json(202, { data: event });
    }
    return error(404, 'Not Found, the requested id does not exist');
  }

  token(body) {
    const form = new URLSearchParams(body);
    if (form.get('grant_type') !== 'password' || form.get('client_id') !== 'GrantValidatorClient') {
      return json(400, { error: 'unsupported_grant_type' });
    }
    if (this.users.get(form.get('username')) !== form.get('password')) {
      return json(400, {
        error: 'invalid_grant',
        error_description: 'invalid_username_or_password',
      });
    }
    this.logins += 1;
    const token = `token-${this.logins}-${guid()}`;
    this.tokens.set(token, this.now() + this.tokenLifetimeS * 1000);
    return json(200, {
      access_token: token,
      expires_in: this.tokenLifetimeS,
      token_type: 'Bearer',
      scope: 'managementserver',
    });
  }

  validToken(token) {
    const expires = this.tokens.get(token);
    return expires !== undefined && this.now() < expires;
  }

  /** Expire every token (as an hour passing would). */
  expireTokens() {
    this.tokens.clear();
  }

  listAlarms(query) {
    let list = [...this.alarms];
    const time = query.get('time');
    if (time) {
      const gt = time.match(/^gt:'(.+)'$/);
      if (!gt) {
        return error(400, 'Bad request.');
      }
      list = list.filter((alarm) => Date.parse(alarm.time) > Date.parse(gt[1]));
    }
    const order = query.get('orderBy') ?? "asc:'time'";
    list.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    if (order.startsWith('desc')) {
      list.reverse();
    }
    const size = Number(query.get('size') ?? 100);
    const page = Number(query.get('page') ?? 0);
    return json(200, {
      array: list.slice(page * size, page * size + size),
      _links: { prev: null, next: null },
    });
  }

  /** A new alarm on a camera (state New). */
  addAlarm({ cameraId = CAMERAS.FRONT, name = 'Intrusion', priority = 'High', at } = {}) {
    const alarm = {
      id: guid(),
      localId: this.alarms.length + 10,
      source: cameraId ? `cameras/${cameraId}` : null,
      time: new Date(at ?? this.now()).toISOString(),
      lastUpdatedTime: new Date(at ?? this.now()).toISOString(),
      assignedTo: null,
      name,
      message: 'Motion Started',
      category: null,
      priority: { id: guid(), level: 1, name: priority },
      state: { id: guid(), level: 1, name: 'New' },
    };
    this.alarms.push(alarm);
    return alarm;
  }

  // --- Events and State WebSocket -------------------------------------------------

  /** A WebSocket upgrade: the HTTP status refused, or 101 and a connection. */
  upgrade(headers = {}) {
    if (!this.eventsApi) {
      return { status: 404 };
    }
    const auth = headers.Authorization ?? headers.authorization ?? '';
    if (!this.validToken(auth.replace(/^Bearer /, ''))) {
      return { status: 401 };
    }
    return { status: 101 };
  }

  /** A connection: `send` answers through `reply`; returns the connection. */
  connect(reply) {
    const connection = { reply, session: null, open: true };
    this.connections.add(connection);
    return connection;
  }

  disconnect(connection) {
    connection.open = false;
    this.connections.delete(connection);
  }

  /** A command received from a client. */
  command(connection, text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch {
      return { close: 1003 };
    }
    const { command, commandId } = message ?? {};
    const answer = (body) => connection.reply(JSON.stringify({ commandId, ...body }));
    if (command === 'startSession') {
      let session = message.sessionId ? this.sessions.get(message.sessionId.toLowerCase()) : null;
      const resumed = Boolean(session);
      if (!session) {
        session = { id: guid(), filters: [], events: [] };
        this.sessions.set(session.id, session);
      }
      connection.session = session;
      answer({
        sessionId: session.id,
        inactiveTimeoutSeconds: this.inactiveTimeoutSeconds,
        status: resumed ? 200 : 201,
      });
      if (resumed && message.eventId) {
        const index = session.events.findIndex((event) => event.id === message.eventId);
        const missed = session.events.slice(index + 1);
        if (missed.length > 0) {
          connection.reply(JSON.stringify({ events: missed }));
        }
      }
      return null;
    }
    if (!connection.session) {
      answer({ status: 400, error: { errorText: 'No session' } });
      return null;
    }
    if (command === 'addSubscription') {
      const filters = Array.isArray(message.filters) ? message.filters : [];
      if (!filters.some((filter) => filter.modifier === 'include')) {
        answer({ status: 400, error: { errorText: 'At least one include filter is required' } });
        return null;
      }
      connection.session.filters.push(...filters);
      answer({ subscriptionId: guid(), status: 200 });
      return null;
    }
    if (command === 'getState') {
      const states = [];
      for (const [source, groups] of this.state) {
        for (const [group, type] of groups) {
          if (this.subscribed(connection.session, source, type)) {
            states.push({
              specVersion: '1.0',
              type,
              source,
              time: new Date(this.now()).toISOString(),
              stategroupid: group,
            });
          }
        }
      }
      answer({ status: 200, states });
      return null;
    }
    answer({ status: 400, error: { errorText: `Unknown command ${command}` } });
    return null;
  }

  subscribed(session, source, type) {
    const [resource, id] = source.split('/');
    const matches = (list, value) =>
      list.includes('*') || list.map((v) => v.toLowerCase()).includes(value);
    const hit = (filter) =>
      matches(filter.resourceTypes ?? [], resource) &&
      matches(filter.sourceIds ?? [], id) &&
      matches(filter.eventTypes ?? [], type);
    return (
      session.filters.some((filter) => filter.modifier === 'include' && hit(filter)) &&
      !session.filters.some((filter) => filter.modifier === 'exclude' && hit(filter))
    );
  }

  /** A camera event: updates the state and reaches every subscribed client. */
  event(cameraId, type) {
    const group =
      type.startsWith('6e') || type.startsWith('6f') ? MOTION_GROUP : COMMUNICATION_GROUP;
    this.setState(cameraId, group, type);
    const event = {
      specversion: '1.0',
      type,
      source: `cameras/${cameraId}`,
      id: guid(),
      time: new Date(this.now()).toISOString(),
      stategroupid: group,
      datatype: 'none',
    };
    for (const session of this.sessions.values()) {
      if (this.subscribed(session, event.source, type)) {
        session.events.push(event);
      }
    }
    for (const connection of this.connections) {
      if (
        connection.open &&
        connection.session &&
        this.subscribed(connection.session, event.source, type)
      ) {
        connection.reply(JSON.stringify({ events: [event] }));
      }
    }
    return event;
  }
}

/** The HTTP seam of the client, answered by fake gateways by origin. */
export function network(servers) {
  return async (url, { method = 'GET', headers = {}, body } = {}) => {
    const fake = servers[new URL(url).origin];
    if (!fake || fake.down) {
      throw new HttpError('connect ECONNREFUSED', 'ECONNREFUSED');
    }
    return fake.handle({ method, url, headers, body });
  };
}

/**
 * A WebSocket class speaking to fake gateways by origin, with the events of
 * the `ws` package the link listens to.
 */
export function fakeWebSocketClass(servers) {
  return class FakeWebSocket extends EventEmitter {
    static instances = [];

    constructor(url, options = {}) {
      super();
      FakeWebSocket.instances.push(this);
      this.url = url;
      this.options = options;
      this.closed = false;
      const origin = new URL(url.replace(/^ws/, 'http')).origin;
      const fake = servers[origin];
      setImmediate(() => {
        if (!fake || fake.down) {
          this.emit(
            'error',
            Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
          );
          this.emit('close', 1006, '');
          return;
        }
        const { status } = fake.upgrade(options.headers);
        if (status !== 101) {
          this.emit('unexpected-response', {}, { statusCode: status });
          return;
        }
        this.fake = fake;
        this.connection = fake.connect((text) => {
          if (!this.closed) {
            setImmediate(() => !this.closed && this.emit('message', Buffer.from(text)));
          }
        });
        this.emit('open');
      });
    }

    send(text) {
      if (this.closed) {
        throw new Error('WebSocket is not open');
      }
      const result = this.fake.command(this.connection, String(text));
      if (result?.close) {
        this.close(result.close);
      }
    }

    ping() {
      setImmediate(() => !this.closed && this.emit('pong'));
    }

    close(code = 1000, reason = '') {
      if (this.closed) {
        return;
      }
      this.closed = true;
      if (this.connection) {
        this.fake.disconnect(this.connection);
      }
      setImmediate(() => this.emit('close', code, Buffer.from(reason)));
    }

    terminate() {
      this.close(1006);
    }

    /** The server drops the connection (network loss). */
    drop(code = 1006) {
      this.close(code);
    }
  };
}
