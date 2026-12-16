// -----------------------------------------------------------------------------
// Integration configuration: defaults (they mirror the `default` values of the
// manifest `config_schema`, see test/manifest.test.js) and normalization, so
// the rest of the code never deals with strings, blanks or `undefined`.
//
// One XProtect system per integration, reached through its API Gateway (on
// the management server, HTTPS by default): its address, a basic user and its
// password. The password lives in a `secret` field only: an address carrying
// credentials (`user:pass@host`) is refused rather than kept in a plain text
// field.
// -----------------------------------------------------------------------------

export const LANGUAGES = ['en', 'fr', 'de', 'es'];

// Seconds between two reads of the alarms (the live events come through the
// Events and State WebSocket, without polling). The API Gateway is a local
// server with no quota; the Smart Client reads its alarm list as often.
export const ALARM_INTERVALS = ['10', '30', '60'];

export const DEFAULT_CONFIG = {
  url: '',
  username: '',
  password: '',
  accept_self_signed: false,
  alarm_interval: '30',
  allow_user_events: false,
  language: 'fr',
};

// A host name or an IPv4 address; an IPv6 address goes between brackets.
const HOST_PATTERN = /^([a-z0-9]([a-z0-9_-]*[a-z0-9])?)(\.[a-z0-9]([a-z0-9_-]*[a-z0-9])?)*$/i;

/**
 * The API Gateway address as typed: `192.0.2.20` (HTTPS), `https://vms.lan`,
 * `http://192.0.2.20:8080`, `[2001:db8::20]`. A path (`/api/rest/v1`, or the
 * address of a gateway published under a sub-path) is kept, without its
 * trailing `/api…` part.
 * @returns {{ origin: string, base: string, label: string, secure: boolean } | null}
 */
export function parseServer(raw) {
  const text = String(raw ?? '').trim();
  if (!text || text.includes('@')) {
    return null;
  }
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text);
  let url;
  try {
    url = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    return null;
  }
  if (url.search || url.hash) {
    return null;
  }
  const host = url.hostname;
  const ipv6 = host.startsWith('[') && host.endsWith(']');
  if (!ipv6 && !HOST_PATTERN.test(host)) {
    return null;
  }
  // `https://vms/api/rest/v1` or `https://vms/API/` were pasted from the docs:
  // the integration adds the API paths itself.
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api(\/.*)?$/i, '');
  return {
    origin: url.origin,
    base: `${url.origin}${path}`,
    label: url.port ? `${host}:${url.port}` : host,
    secure: url.protocol === 'https:',
  };
}

const pickOption = (value, options, fallback) =>
  options.includes(String(value ?? '')) ? String(value) : fallback;

// A boolean field may arrive as a string from older form engines.
const flag = (value, fallback) =>
  value === undefined || value === null || value === ''
    ? fallback
    : value === true || value === 'true';

/**
 * @param {Record<string, unknown>} raw the configuration returned by the SDK
 * @returns {object} `server` is null until the address, user name and
 *   password are usable; `problem` then says which is missing.
 */
export function normalizeConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const text = (key) => (typeof source[key] === 'string' ? source[key].trim() : '');
  // A password may legitimately start or end with a space: kept as typed.
  const password = typeof source.password === 'string' ? source.password : '';
  const typed = text('url');
  const address = typed ? parseServer(typed) : null;
  const username = text('username');

  let problem = null;
  if (!typed) {
    problem = 'noUrl';
  } else if (!address) {
    problem = 'invalidUrl';
  } else if (!username || !password) {
    problem = 'noCredentials';
  }
  const language = text('language');
  return {
    server: problem
      ? null
      : {
          ...address,
          username,
          password,
          acceptSelfSigned: flag(source.accept_self_signed, DEFAULT_CONFIG.accept_self_signed),
        },
    problem,
    alarmIntervalMs:
      Number(pickOption(source.alarm_interval, ALARM_INTERVALS, DEFAULT_CONFIG.alarm_interval)) *
      1000,
    allowUserEvents: flag(source.allow_user_events, DEFAULT_CONFIG.allow_user_events),
    language: LANGUAGES.includes(language) ? language : DEFAULT_CONFIG.language,
  };
}
