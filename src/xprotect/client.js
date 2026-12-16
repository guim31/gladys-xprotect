// -----------------------------------------------------------------------------
// Client of the XProtect API Gateway (XProtect 2023 R3 or later), after the
// public documentation of Milestone ("XProtect VMS REST API": Configuration,
// Alarms and Events REST APIs) and the official protocol samples
// (github.com/milestonesys/mipsdk-samples-protocol):
//
//   POST /API/IDP/connect/token       grant_type=password, client_id
//        GrantValidatorClient, a basic user → { access_token, expires_in }
//   GET  /api/rest/v1/sites            { array: [{ id, displayName, version }] }
//   GET  /api/rest/v1/cameras          { array: [{ id, displayName, enabled }] }
//   GET  /api/rest/v1/alarmStatistics?include=byState
//                                      { data: { byState: [{ level, count }] } }
//   GET  /api/rest/v1/alarms?time=gt:'…'&orderBy=asc:'time'
//                                      { array: [{ id, name, message, source,
//                                        time, priority, state }] }
//   GET  /api/rest/v1/userDefinedEvents
//   POST /api/rest/v1/events           { type, datatype: 'none' } → 202
//
// The live events (motion, communication) come through the Events and State
// WebSocket (src/xprotect/events.js), with the same bearer token.
//
// A token lives `expires_in` seconds (one hour by default): it is renewed a
// little before, and once more when the gateway answers 401. A refused
// password is not tried again before `authRetryMs` (a basic user may be
// locked after repeated failures), unless the user asks (`unblock`).
// -----------------------------------------------------------------------------

import { CERTIFICATE_CODES, request as httpRequest } from './http.js';

export const ERROR_KINDS = Object.freeze({
  UNREACHABLE: 'unreachable',
  CERTIFICATE: 'certificate',
  AUTH: 'auth',
  FORBIDDEN: 'forbidden',
  UNSUPPORTED: 'unsupported',
  HTTP: 'http',
});

export const CLIENT_TIMINGS = {
  timeoutMs: 15_000,
  // Renew the token this long before it expires.
  renewMarginMs: 5 * 60_000,
  authRetryMs: 15 * 60_000,
};

// State level of a closed alarm: the default "Closed" state of XProtect
// (New 1, In progress 4, On hold 9, Closed 11).
export const CLOSED_LEVEL = 11;

// User-defined events every XProtect system has (used by its own features):
// not offered to the user. Ids from Milestone's EventsRestApiPython sample.
export const BUILT_IN_USER_EVENTS = new Set([
  '85867627-b287-4439-9e55-a63701e1715b',
  '77b1e70d-ba8d-4bb8-9ee8-43b09746d82a',
  '7605f8b0-7f5f-4432-b223-0bb2dc3f1f5c',
]);

export class XProtectError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.name = 'XProtectError';
    this.kind = kind;
    this.status = status;
  }
}

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The camera id of an event or alarm source (`cameras/<id>`, an id, or `{ id }`). */
export function sourceCameraId(source) {
  if (!source) {
    return null;
  }
  if (typeof source === 'object') {
    return sourceCameraId(source.id ?? source.self ?? null);
  }
  const text = String(source);
  const slash = text.lastIndexOf('/');
  const type = slash >= 0 ? text.slice(0, slash).split('/').pop().toLowerCase() : null;
  if (type && type !== 'cameras') {
    return null;
  }
  const match = text.match(GUID);
  return match ? match[0].toLowerCase() : null;
}

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/** An alarm of the Alarms REST API, reduced to what the integration uses. */
export function toAlarm(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) {
    return null;
  }
  const source = raw.source;
  return {
    id: String(raw.id),
    name: text(raw.name) || text(raw.message) || 'Alarm',
    message: text(raw.message),
    time: text(raw.time),
    priority: text(raw.priority?.name),
    priorityLevel: Number.isInteger(raw.priority?.level) ? raw.priority.level : null,
    stateLevel: Number.isInteger(raw.state?.level) ? raw.state.level : null,
    cameraId: sourceCameraId(source),
    sourceName: typeof source === 'object' && source ? text(source.name) : '',
  };
}

export class XProtectClient {
  /**
   * @param {object} options
   * @param {object} options.server normalized server: base, label, username,
   *   password, acceptSelfSigned
   * @param {Function} [options.request] HTTP seam (src/xprotect/http.js)
   * @param {() => number} [options.now]
   * @param {object} [options.timings] CLIENT_TIMINGS overrides
   */
  constructor({ server, request = httpRequest, now = () => Date.now(), timings } = {}) {
    this.server = server;
    this.request = request;
    this.now = now;
    this.timings = { ...CLIENT_TIMINGS, ...timings };
    this.token = null;
    this.tokenExpiresAt = 0;
    this.authFailedAt = null;
    this.renewMarginMs = this.timings.renewMarginMs;
    this.login = null;
  }

  get label() {
    return this.server.label;
  }

  /** The URL of the Events and State WebSocket. */
  get eventsUrl() {
    return `${this.server.base.replace(/^http/, 'ws')}/api/ws/events/v1/`;
  }

  unblock() {
    this.authFailedAt = null;
  }

  forgetToken() {
    this.token = null;
    this.tokenExpiresAt = 0;
  }

  /** When the current token must be renewed (ms), or null without token. */
  get renewAt() {
    return this.token ? this.tokenExpiresAt - this.renewMarginMs : null;
  }

  async send(url, options) {
    try {
      return await this.request(url, {
        ...options,
        timeoutMs: this.timings.timeoutMs,
        insecure: Boolean(this.server.acceptSelfSigned),
      });
    } catch (err) {
      if (CERTIFICATE_CODES.has(err.code)) {
        throw new XProtectError(ERROR_KINDS.CERTIFICATE, `Certificate refused (${err.code})`);
      }
      throw new XProtectError(
        ERROR_KINDS.UNREACHABLE,
        `${this.label} unreachable: ${err.code ?? err.message}`,
      );
    }
  }

  /** A valid bearer token; shared by concurrent callers. */
  async accessToken() {
    if (this.token && this.now() < this.renewAt) {
      return this.token;
    }
    if (this.authFailedAt !== null && this.now() - this.authFailedAt < this.timings.authRetryMs) {
      throw new XProtectError(ERROR_KINDS.AUTH, 'Credentials refused earlier, not tried again yet');
    }
    this.login ??= this.fetchToken().finally(() => {
      this.login = null;
    });
    return this.login;
  }

  async fetchToken() {
    const body = new URLSearchParams({
      grant_type: 'password',
      username: this.server.username,
      password: this.server.password,
      client_id: 'GrantValidatorClient',
    }).toString();
    const res = await this.send(`${this.server.base}/API/IDP/connect/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
    });
    const json = parseJson(res.body);
    if (res.status === 400 || res.status === 401) {
      // invalid_grant: unknown user or wrong password (or a Windows user,
      // which the gateway cannot log in).
      this.authFailedAt = this.now();
      throw new XProtectError(
        ERROR_KINDS.AUTH,
        `Credentials refused (${json?.error ?? res.status})`,
        res.status,
      );
    }
    if (res.status === 404) {
      throw new XProtectError(
        ERROR_KINDS.UNSUPPORTED,
        'No identity provider behind this address (is it the API Gateway?)',
        404,
      );
    }
    if (res.status !== 200 || typeof json?.access_token !== 'string') {
      throw new XProtectError(ERROR_KINDS.HTTP, `Token request: HTTP ${res.status}`, res.status);
    }
    this.authFailedAt = null;
    const lifetime = Number(json.expires_in);
    const lifetimeMs = (Number.isFinite(lifetime) && lifetime > 0 ? lifetime : 3600) * 1000;
    this.token = json.access_token;
    this.tokenExpiresAt = this.now() + lifetimeMs;
    // A short-lived token is renewed at two thirds of its life.
    this.renewMarginMs = Math.min(this.timings.renewMarginMs, lifetimeMs / 3);
    return this.token;
  }

  /** One call of the REST API; a 401 renews the token and tries once more. */
  async api(method, path, { query, body } = {}, retried = false) {
    const token = await this.accessToken();
    const search = query ? `?${new URLSearchParams(query).toString()}` : '';
    const res = await this.send(`${this.server.base}/api/rest/v1/${path}${search}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !retried) {
      this.forgetToken();
      return this.api(method, path, { query, body }, true);
    }
    if (res.status >= 200 && res.status < 300) {
      return parseJson(res.body) ?? {};
    }
    const detail = errorText(parseJson(res.body));
    if (res.status === 401) {
      throw new XProtectError(ERROR_KINDS.AUTH, `${path}: token refused`, 401);
    }
    if (res.status === 403) {
      throw new XProtectError(ERROR_KINDS.FORBIDDEN, `${path}: forbidden ${detail}`.trim(), 403);
    }
    if (res.status === 404 || res.status === 501) {
      throw new XProtectError(
        ERROR_KINDS.UNSUPPORTED,
        `${path}: HTTP ${res.status} ${detail}`.trim(),
        res.status,
      );
    }
    throw new XProtectError(
      ERROR_KINDS.HTTP,
      `${path}: HTTP ${res.status} ${detail}`.trim(),
      res.status,
    );
  }

  /** The cameras the user may see. */
  async cameras() {
    const json = await this.api('GET', 'cameras');
    return (Array.isArray(json.array) ? json.array : [])
      .filter((camera) => camera && GUID.test(String(camera.id ?? '')))
      .map((camera) => ({
        id: String(camera.id).toLowerCase(),
        name: text(camera.displayName) || text(camera.name) || String(camera.id),
        enabled: camera.enabled !== false,
      }));
  }

  /** The system name and version; null when the user may not read the site. */
  async site() {
    try {
      const json = await this.api('GET', 'sites');
      const site = Array.isArray(json.array) ? json.array[0] : null;
      if (!site) {
        return null;
      }
      return {
        name: text(site.displayName) || text(site.name) || null,
        version: text(site.version) || null,
      };
    } catch (err) {
      if (err.kind === ERROR_KINDS.FORBIDDEN || err.kind === ERROR_KINDS.UNSUPPORTED) {
        return null;
      }
      throw err;
    }
  }

  /** The number of alarms not closed. */
  async openAlarmCount() {
    const json = await this.api('GET', 'alarmStatistics', { query: { include: 'byState' } });
    const byState = Array.isArray(json.data?.byState) ? json.data.byState : [];
    return byState
      .filter((entry) => Number.isInteger(entry?.level) && entry.level !== CLOSED_LEVEL)
      .reduce((sum, entry) => sum + (Number.isInteger(entry.count) ? entry.count : 0), 0);
  }

  /** The alarms raised after `sinceIso` (oldest first), or the newest ones. */
  async alarmsSince(sinceIso, size = 20) {
    const query = sinceIso
      ? { time: `gt:'${sinceIso}'`, orderBy: "asc:'time'", page: '0', size: String(size) }
      : { orderBy: "desc:'time'", page: '0', size: String(size) };
    const json = await this.api('GET', 'alarms', { query });
    const alarms = (Array.isArray(json.array) ? json.array : []).map(toAlarm).filter(Boolean);
    return sinceIso ? alarms : alarms.reverse();
  }

  /** The user-defined events, without the built-in ones. */
  async userDefinedEvents() {
    const json = await this.api('GET', 'userDefinedEvents');
    return (Array.isArray(json.array) ? json.array : [])
      .filter((event) => event?.id && !BUILT_IN_USER_EVENTS.has(String(event.id).toLowerCase()))
      .map((event) => ({
        id: String(event.id),
        name: text(event.displayName) || text(event.name) || String(event.id),
      }));
  }

  /** Trigger an event of a type (a user-defined event id). */
  async triggerEvent(type) {
    await this.api('POST', 'events', { body: { type, datatype: 'none' } });
  }
}

function parseJson(buffer) {
  try {
    return JSON.parse(Buffer.from(buffer ?? '').toString('utf8'));
  } catch {
    return null;
  }
}

/** The error text of a gateway answer ({ error: { … } } or { details: [...] }). */
function errorText(json) {
  if (!json || typeof json !== 'object') {
    return '';
  }
  const detail = Array.isArray(json.details) ? json.details[0]?.errorText : null;
  const message = detail ?? json.error?.errorText ?? json.error?.message ?? json.message;
  return typeof message === 'string' ? `(${message.slice(0, 120)})` : '';
}
