// -----------------------------------------------------------------------------
// The XProtect hub: what the integration knows of the system and its cameras,
// and everything it sends to Gladys.
//
//   - the camera list (Configuration REST API) is read at the start, every
//     `describeMs` and on "Search" in the Discovery tab: new cameras, names,
//     enabled or not;
//   - the live events come through the Events and State WebSocket
//     (src/xprotect/events.js): motion started and stopped, communication
//     started, stopped or in error, with the current state at each
//     (re)connection;
//   - the alarms (Alarms REST API) are read every `alarm_interval` seconds:
//     the open alarms and the new ones, which fire the `alarm_raised` trigger.
//
// A camera is online when the gateway answers, the camera is enabled and its
// communication is not stopped or in error. It goes offline in the transport
// badge at once, and fires `camera_offline` after `offlineGraceMs` (a short
// communication drop of a camera is common). Only the cameras added to Gladys
// fire triggers.
//
// Logs stay calm (CLAUDE.md): the lifecycle only at info, a problem once at
// its first occurrence and once when it is gone, the rest at debug.
// -----------------------------------------------------------------------------

import { DEVICE_TRANSPORTS, createLogger } from '@gladysassistant/integration-sdk';
import {
  CAMERA_KEYS,
  SERVER_KEYS,
  alarmText,
  buildCameraDevice,
  buildServerDevice,
  cameraFeatureKeys,
  cameraIds,
  serverFeatureKeys,
  serverIds,
} from './devices.js';
import { ERROR_KINDS, XProtectClient, XProtectError, sourceCameraId } from './xprotect/client.js';
import { EVENT_TYPES, EventsLink } from './xprotect/events.js';
import {
  ACTION_TEXT,
  ActionFailure,
  CONNECTION_TEXT,
  ERROR_TEXT,
  REPORT_TEXT,
  localized,
  pick,
  triggeredText,
} from './texts.js';

const logger = createLogger({ name: 'xprotect' });

export const WIDGET_KEY = 'xprotect';

// Scene trigger keys: permanent once published.
export const TRIGGERS = Object.freeze({
  ALARM: 'alarm_raised',
  MOTION: 'motion_detected',
  OFFLINE: 'camera_offline',
});

export const HUB_TIMINGS = {
  heartbeatMs: 6 * 60 * 60_000,
  // The camera list is read again this often.
  describeMs: 5 * 60_000,
  // A camera offline this long fires camera_offline.
  offlineGraceMs: 30_000,
};

// Recent events kept for the widget, alarm ids remembered against repeats.
export const MAX_RECENT = 10;
const MAX_SEEN_ALARMS = 200;
// New alarms are read from a little before the newest one seen: the time
// filter of the API is precise to 10 ms, the ids remove the repeats.
const ALARM_OVERLAP_MS = 1000;
const ALARM_PAGE = 100;
const EPOCH = '1970-01-01T00:00:00.000Z';

export const RECENT_KINDS = Object.freeze({
  MOTION: 'motion',
  ALARM: 'alarm',
  OFFLINE: 'offline',
});

const serverSignature = (config) =>
  config.server
    ? JSON.stringify([
        config.server.base,
        config.server.username,
        config.server.password,
        config.server.acceptSelfSigned,
      ])
    : null;

export class XProtectHub {
  /**
   * @param {object} options
   * @param {object} options.gladys GladysIntegration (or the SDK's fake Gladys)
   * @param {object} options.store persistence (src/store.js)
   * @param {Function} [options.request] HTTP seam (src/xprotect/http.js)
   * @param {Function} [options.WebSocket] WebSocket class of the event link
   * @param {boolean} [options.timers] periodic timers (off in most tests)
   * @param {object} [options.timings] HUB_TIMINGS overrides
   * @param {object} [options.clientTimings] CLIENT_TIMINGS overrides
   * @param {object} [options.eventsTimings] EVENTS_TIMINGS overrides
   * @param {() => number} [options.now]
   */
  constructor({
    gladys,
    store,
    request,
    WebSocket,
    timers = true,
    timings,
    clientTimings,
    eventsTimings,
    now,
  }) {
    this.gladys = gladys;
    this.store = store;
    this.request = request;
    this.WebSocket = WebSocket;
    this.timersEnabled = timers;
    this.timings = { ...HUB_TIMINGS, ...timings };
    this.clientTimings = clientTimings;
    this.eventsTimings = eventsTimings;
    this.now = now ?? (() => Date.now());
    this.config = null;
    this.signature = null;
    this.client = null;
    this.link = null;
    /** What was learned of the system: { name, version, alarms }. */
    this.system = null;
    /** By camera id: { id, name, enabled }. */
    this.cameras = new Map();
    /** By camera id: { motion: 0 | 1 | null, communicating: bool | null }. */
    this.live = new Map();
    this.read = { ok: null, error: null };
    this.lastReadAt = null;
    this.describedAt = null;
    this.events = { up: false, error: null };
    this.alarms = { count: null, last: null, since: null, seen: [], ready: false };
    /** Newest first: { at, kind, cameraId, title }. */
    this.recent = [];
    /** By camera id: when it went offline (ms), and whether it fired. */
    this.offline = new Map();
    this.cameraOnline = new Map();
    this.serverOnline = null;
    this.transports = new Map();
    this.connection = null;
    this.discovery = null;
    this.reading = null;
    this.alarmTimer = null;
    this.offlineTimer = null;
    this.stopped = false;
    /** Problems already logged, by key: their repeats go to debug. */
    this.warned = new Set();
  }

  get language() {
    return this.config?.language ?? 'en';
  }

  get online() {
    return this.read.ok === true;
  }

  // --- Logs ------------------------------------------------------------------

  /** Log a problem once (`level` warn, error or info), its repeats at debug. */
  problem(key, message, level = 'warn') {
    if (this.warned.has(key)) {
      logger.debug(message);
      return;
    }
    this.warned.add(key);
    logger[level](message);
  }

  /** The problem `key` is gone: say so once, the next occurrence logs again. */
  resolved(key, message) {
    if (this.warned.delete(key) && message) {
      logger.info(message);
    }
  }

  // --- Lifecycle -------------------------------------------------------------

  async start(config) {
    const saved = await this.store.load();
    if (saved.system && typeof saved.system === 'object') {
      this.system = {
        name: typeof saved.system.name === 'string' ? saved.system.name : null,
        version: typeof saved.system.version === 'string' ? saved.system.version : null,
        alarms: Boolean(saved.system.alarms),
      };
    }
    for (const entry of Array.isArray(saved.cameras) ? saved.cameras : []) {
      if (entry && typeof entry.id === 'string' && entry.id) {
        this.cameras.set(entry.id, {
          id: entry.id,
          name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
          enabled: entry.enabled !== false,
        });
      }
    }
    await this.reconfigure(config);
  }

  /** Gladys reconnected (it restarted): send everything again. */
  async resync(config) {
    this.gladys.forgetPublishedStates?.();
    this.transports.clear();
    this.connection = null;
    this.discovery = null;
    await this.reconfigure(config);
  }

  async reconfigure(config) {
    const next = serverSignature(config);
    const changed = next !== this.signature;
    this.config = config;
    if (changed) {
      this.signature = next;
      this.link?.stop();
      this.link = null;
      this.client = config.server
        ? new XProtectClient({
            server: config.server,
            request: this.request,
            now: this.now,
            timings: this.clientTimings,
          })
        : null;
      this.read = { ok: null, error: null };
      this.events = { up: false, error: null };
      this.describedAt = null;
      this.alarms = { count: null, last: null, since: null, seen: [], ready: false };
      this.live.clear();
      this.cameraOnline.clear();
      this.offline.clear();
      this.serverOnline = null;
      this.warned.delete('connected');
      this.warned.delete('events-connected');
      if (!config.server) {
        this.system = null;
        this.cameras.clear();
        this.save();
        if (config.problem === 'invalidUrl') {
          this.problem('config', 'The address of XProtect in the configuration is not understood');
        }
      } else {
        this.resolved('config');
      }
    }
    // A new language renames the features: the Discovery tab shows them.
    this.discovery = null;
    if (!this.client) {
      clearTimeout(this.alarmTimer);
      await this.publishDevices();
      await this.publishConnectionStatus();
      return;
    }
    await this.refresh({ describe: changed });
    if (changed) {
      this.startLink();
    }
    this.scheduleAlarms();
  }

  startLink() {
    this.link = new EventsLink({
      client: this.client,
      WebSocket: this.WebSocket,
      timers: this.timersEnabled,
      timings: this.eventsTimings,
      now: this.now,
      onOpen: (states) => this.linkOpened(states),
      onEvents: (events) => this.handleEvents(events),
      onDown: (err) => this.linkDown(err),
    });
    return this.link.start();
  }

  async stop() {
    this.stopped = true;
    clearTimeout(this.alarmTimer);
    clearTimeout(this.offlineTimer);
    this.link?.stop();
    await this.store.flush();
  }

  scheduleAlarms() {
    clearTimeout(this.alarmTimer);
    if (!this.timersEnabled || this.stopped || !this.client) {
      return;
    }
    this.alarmTimer = setTimeout(async () => {
      await this.refresh();
      this.scheduleAlarms();
    }, this.config.alarmIntervalMs);
  }

  /** Gladys polls anyway: read only when the timer is late (half a period). */
  async poll() {
    const period = this.config?.alarmIntervalMs ?? 30_000;
    if (this.lastReadAt !== null && this.now() - this.lastReadAt < period / 2) {
      return;
    }
    await this.refresh();
  }

  // --- Reading XProtect ---------------------------------------------------------

  /** Read the system. Concurrent calls share the read. */
  refresh({ describe = false } = {}) {
    if (!this.client) {
      return Promise.resolve();
    }
    if (this.reading && this.readingClient === this.client) {
      return this.reading;
    }
    // A read of a previous configuration is still running: read the new
    // server once it ends.
    const previous = this.reading ?? Promise.resolve();
    const reading = previous
      .catch(() => {})
      .then(() => this.readAll(describe))
      .finally(() => {
        if (this.reading === reading) {
          this.reading = null;
          this.readingClient = null;
        }
      });
    this.reading = reading;
    this.readingClient = this.client;
    return reading;
  }

  async readAll(describe) {
    const client = this.client;
    try {
      if (
        describe ||
        this.describedAt === null ||
        this.now() - this.describedAt >= this.timings.describeMs
      ) {
        await this.describe(client);
      }
      await this.readAlarms(client);
      if (client !== this.client) {
        return;
      }
      this.readSucceeded();
    } catch (err) {
      if (client !== this.client) {
        return;
      }
      this.readFailed(err);
    }
    this.lastReadAt = this.now();
    await this.publishDevices();
    await this.publishAllStates();
    await this.afterChanges();
  }

  async describe(client) {
    const cameras = await client.cameras();
    const site = await client.site();
    if (client !== this.client) {
      return;
    }
    const next = new Map();
    for (const camera of cameras) {
      next.set(camera.id, camera);
    }
    for (const id of this.cameras.keys()) {
      if (!next.has(id)) {
        logger.info(`Camera ${this.cameras.get(id).name} is no longer in XProtect`);
        this.live.delete(id);
        this.offline.delete(id);
      }
    }
    this.cameras = next;
    this.system = {
      name: site?.name ?? this.system?.name ?? null,
      version: site?.version ?? this.system?.version ?? null,
      alarms: this.system?.alarms ?? false,
    };
    this.describedAt = this.now();
    this.save();
  }

  /** Open alarms and new alarms; an XProtect without the Alarms API is not a failure. */
  /**
   * Open alarms and new alarms. The Alarms API missing, forbidden or failing
   * (it answers 403, 404 or 500 without an Alarm Manager licence) is not a
   * failure of the system: only the gateway itself unreachable or refusing
   * the user is.
   */
  async readAlarms(client) {
    let count;
    let alarms;
    try {
      count = await client.openAlarmCount();
      if (this.alarms.ready) {
        const from = new Date(Date.parse(this.alarms.since) - ALARM_OVERLAP_MS).toISOString();
        alarms = await client.alarmsSince(from, ALARM_PAGE);
      } else {
        // The newest alarm is the baseline: the older ones fire nothing.
        const [newest] = await client.alarmsSince(null, 1);
        alarms = newest ?? null;
      }
    } catch (err) {
      if (client !== this.client) {
        return;
      }
      if (
        [ERROR_KINDS.UNREACHABLE, ERROR_KINDS.CERTIFICATE, ERROR_KINDS.AUTH].includes(err.kind) ||
        !(err instanceof XProtectError)
      ) {
        throw err;
      }
      this.problem(
        'alarms',
        `Alarms not available (${err.message})${this.system?.alarms ? '' : ': the alarm features are left out'}`,
        'info',
      );
      // An answer that says the API is not there, or alarms never seen:
      // left out. A failure of an API that worked keeps its features.
      if (
        err.kind === ERROR_KINDS.UNSUPPORTED ||
        err.kind === ERROR_KINDS.FORBIDDEN ||
        !this.system?.alarms
      ) {
        this.setAlarmsAvailable(false);
      }
      return;
    }
    if (client !== this.client) {
      return;
    }
    this.resolved('alarms', 'Alarms available again');
    this.setAlarmsAvailable(true);
    this.alarms.count = count;
    if (!this.alarms.ready) {
      this.alarms.last = alarms;
      // No alarm at all: any alarm that appears later is new.
      this.alarms.since = alarms?.time || EPOCH;
      this.alarms.seen = alarms ? [alarms.id] : [];
      this.alarms.ready = true;
      return;
    }
    for (const alarm of alarms) {
      if (this.alarms.seen.includes(alarm.id)) {
        continue;
      }
      this.alarms.seen = [alarm.id, ...this.alarms.seen].slice(0, MAX_SEEN_ALARMS);
      if (alarm.time && Date.parse(alarm.time) > Date.parse(this.alarms.since)) {
        this.alarms.since = alarm.time;
      }
      this.alarms.last = alarm;
      await this.onAlarm(alarm);
    }
  }

  setAlarmsAvailable(available) {
    if (this.system && this.system.alarms !== available) {
      this.system.alarms = available;
      this.save();
    }
  }

  readSucceeded() {
    const wasDown = this.read.ok === false;
    this.read = { ok: true, error: null, failures: 0 };
    if (wasDown) {
      this.resolved('read', `XProtect at ${this.client.label} answers again`);
    } else if (!this.warned.has('connected')) {
      this.warned.add('connected');
      logger.info(`Connected to XProtect at ${this.client.label}: ${this.cameras.size} camera(s)`);
    }
  }

  readFailed(err) {
    const error =
      err instanceof XProtectError ? err : new XProtectError(ERROR_KINDS.HTTP, err.message);
    this.read = { ok: false, error, failures: (this.read.failures ?? 0) + 1 };
    this.problem('read', `XProtect at ${this.client.label} cannot be read: ${error.message}`);
  }

  save() {
    this.store.save({
      system: this.system,
      cameras: [...this.cameras.values()],
    });
  }

  // --- Live events -----------------------------------------------------------------

  async linkOpened(states) {
    this.events = { up: true, error: null };
    const first = !this.warned.has('events-connected');
    if (first) {
      this.warned.add('events-connected');
      logger.info('Live events of XProtect connected');
      // The first states known: a camera found offline now went offline
      // before the start, it fires no trigger.
      this.cameraOnline.clear();
    }
    this.resolved('events', 'Live events of XProtect received again');
    // The current state: a camera without a known motion state has none.
    const motion = new Map();
    for (const state of states) {
      const id = sourceCameraId(state?.source);
      if (!id) {
        continue;
      }
      if (state.type === EVENT_TYPES.MOTION_STARTED || state.type === EVENT_TYPES.MOTION_STOPPED) {
        motion.set(id, state.type === EVENT_TYPES.MOTION_STARTED ? 1 : 0);
      } else {
        this.applyCommunication(id, state.type);
      }
    }
    for (const id of this.cameras.keys()) {
      const live = this.liveOf(id);
      const before = live.motion;
      live.motion = motion.get(id) ?? 0;
      // Motion that started while the link was down, and that no resumed
      // event reported (the session expired, or no event id to resume from).
      if (!first && before === 0 && live.motion === 1) {
        await this.onMotion(id, null);
      }
    }
    await this.publishAllStates();
    await this.afterChanges();
  }

  async linkDown(err) {
    this.events = { up: false, error: err };
    this.problem('events', `Live events of XProtect not received: ${err.message}`);
    // The cameras may have been online through the link alone.
    await this.afterChanges();
    this.gladys.requestWidgetRefresh(WIDGET_KEY);
  }

  liveOf(id) {
    let live = this.live.get(id);
    if (!live) {
      live = { motion: null, communicating: null };
      this.live.set(id, live);
    }
    return live;
  }

  applyCommunication(id, type) {
    if (type === EVENT_TYPES.COMMUNICATION_STARTED) {
      this.liveOf(id).communicating = true;
    } else if (
      type === EVENT_TYPES.COMMUNICATION_STOPPED ||
      type === EVENT_TYPES.COMMUNICATION_ERROR
    ) {
      this.liveOf(id).communicating = false;
    }
  }

  async handleEvents(events) {
    let unknown = false;
    for (const event of events) {
      const id = sourceCameraId(event?.source);
      if (!id) {
        continue;
      }
      if (!this.cameras.has(id)) {
        unknown = true;
        continue;
      }
      const live = this.liveOf(id);
      if (event.type === EVENT_TYPES.MOTION_STARTED) {
        const before = live.motion;
        live.motion = 1;
        if (before !== 1) {
          await this.onMotion(id, event);
        }
      } else if (event.type === EVENT_TYPES.MOTION_STOPPED) {
        live.motion = 0;
      } else {
        this.applyCommunication(id, event.type);
      }
    }
    await this.publishAllStates();
    await this.afterChanges();
    if (unknown && this.describedAt !== null) {
      // A camera added in XProtect since the last read.
      this.describedAt = 0;
    }
  }

  async onMotion(id, event) {
    logger.debug(`Motion on ${this.cameraName(id)}`);
    if (!this.isCreated(cameraIds(this.gladys, id).device)) {
      return;
    }
    this.remember(RECENT_KINDS.MOTION, id, null, event?.time);
    await this.fire(TRIGGERS.MOTION, this.cameraData(id));
    this.gladys.requestWidgetRefresh(WIDGET_KEY);
  }

  async onAlarm(alarm) {
    logger.debug(`New alarm: ${alarm.name}`);
    const camera = alarm.cameraId && this.cameras.has(alarm.cameraId) ? alarm.cameraId : null;
    this.remember(RECENT_KINDS.ALARM, camera, alarm.name, alarm.time);
    await this.fire(TRIGGERS.ALARM, {
      ...(camera ? this.cameraData(camera) : { camera: '', camera_name: alarm.sourceName || '' }),
      priority: alarm.priority,
      alarm_name: alarm.name,
      message: alarm.message,
    });
    this.gladys.requestWidgetRefresh(WIDGET_KEY);
  }

  cameraData(id) {
    return { camera: cameraIds(this.gladys, id).device, camera_name: this.cameraName(id) };
  }

  /** The name the user gave the camera in Gladys, or its XProtect name. */
  cameraName(id) {
    const externalId = cameraIds(this.gladys, id).device;
    const device = (this.gladys.devices ?? []).find((entry) => entry.external_id === externalId);
    return device?.name || this.cameras.get(id)?.name || id;
  }

  remember(kind, cameraId, title, time) {
    const parsed = Date.parse(time ?? '');
    this.recent = [
      { at: Number.isFinite(parsed) ? parsed : this.now(), kind, cameraId, title },
      ...this.recent,
    ].slice(0, MAX_RECENT);
  }

  async fire(key, data) {
    try {
      await this.gladys.publishSceneEvent(key, data);
      this.resolved('scene-event');
    } catch (err) {
      this.problem('scene-event', `Scene event ${key} refused: ${err.message}`);
    }
  }

  // --- Devices and states --------------------------------------------------------

  isCreated(externalId) {
    return (this.gladys.devices ?? []).some((device) => device.external_id === externalId);
  }

  /**
   * Whether XProtect is up, for the cameras: the event link is up, or the
   * last read succeeded, or a single read failed (one timeout or one 5xx
   * must not fire camera_offline for every camera).
   */
  get systemReachable() {
    return (
      this.events.up || this.read.ok === true || (this.read.ok === false && this.read.failures < 2)
    );
  }

  cameraIsOnline(id) {
    const camera = this.cameras.get(id);
    return (
      this.systemReachable && Boolean(camera?.enabled) && this.live.get(id)?.communicating !== false
    );
  }

  buildDevices() {
    if (!this.client || !this.system) {
      return [];
    }
    return [
      buildServerDevice(this.gladys, this.system, { language: this.language }),
      ...[...this.cameras.values()].map((camera) =>
        buildCameraDevice(this.gladys, camera, { language: this.language }),
      ),
    ];
  }

  async publishDevices() {
    const devices = this.buildDevices();
    const key = JSON.stringify(devices);
    if (key === this.discovery) {
      return;
    }
    try {
      // Even an empty list: the Discovery tab then shows no stale device.
      await this.gladys.publishDiscoveredDevices(devices);
      this.discovery = key;
      this.resolved('discovery');
    } catch (err) {
      this.problem('discovery', `Discovered devices refused: ${err.message}`);
    }
  }

  /** "Search" in the Discovery tab: read the cameras again. */
  async rediscover() {
    this.discovery = null;
    if (!this.client) {
      await this.publishDevices();
      return;
    }
    await this.refresh({ describe: true });
  }

  /** The user added a device: the SDK forgot its values, send them again. */
  async onDeviceCreated(device) {
    // The SDK forgets the values of the created device by itself.
    await this.publishAllStates();
    this.transports.delete(device?.external_id);
    await this.publishTransports();
    this.gladys.requestWidgetRefresh(WIDGET_KEY);
  }

  async publish(ids, keys, values, what) {
    if (!this.isCreated(ids.device)) {
      return;
    }
    const states = keys
      .filter((key) => values[key] !== undefined && values[key] !== null)
      .map((key) =>
        typeof values[key] === 'object'
          ? { device_feature_external_id: ids.feature(key), text: values[key].text }
          : { device_feature_external_id: ids.feature(key), state: values[key] },
      );
    if (states.length === 0) {
      return;
    }
    try {
      await this.gladys.publishChangedStates(states, { heartbeat: this.timings.heartbeatMs });
      this.resolved('states');
    } catch (err) {
      this.problem('states', `States of ${what} refused: ${err.message}`);
    }
  }

  async publishAllStates() {
    if (!this.system) {
      return;
    }
    await this.publish(
      serverIds(this.gladys),
      serverFeatureKeys(this.system),
      {
        [SERVER_KEYS.ONLINE]: this.read.ok === null ? null : this.online ? 1 : 0,
        [SERVER_KEYS.OPEN_ALARMS]: this.alarms.count,
        [SERVER_KEYS.LAST_ALARM]: alarmText(this.alarms.last),
      },
      'the system',
    );
    for (const camera of this.cameras.values()) {
      const live = this.live.get(camera.id);
      await this.publish(
        cameraIds(this.gladys, camera.id),
        cameraFeatureKeys(),
        {
          [CAMERA_KEYS.ONLINE]:
            this.read.ok === null ? null : this.cameraIsOnline(camera.id) ? 1 : 0,
          [CAMERA_KEYS.ENABLED]: camera.enabled ? 1 : 0,
          [CAMERA_KEYS.MOTION]: live?.motion ?? null,
        },
        camera.name,
      );
    }
  }

  /** After a read or events: online changes, offline triggers, transports, status. */
  async afterChanges() {
    let changed = false;
    if (this.read.ok !== null && this.serverOnline !== this.online) {
      if (this.serverOnline !== null) {
        logger.info(
          `XProtect at ${this.client?.label} is ${this.online ? 'online again' : 'offline'}`,
        );
      }
      this.serverOnline = this.online;
      changed = true;
    }
    if (this.read.ok !== null) {
      for (const camera of this.cameras.values()) {
        const online = this.cameraIsOnline(camera.id);
        const before = this.cameraOnline.get(camera.id);
        if (before === online) {
          continue;
        }
        this.cameraOnline.set(camera.id, online);
        changed = true;
        if (online) {
          const was = this.offline.get(camera.id);
          this.offline.delete(camera.id);
          if (was?.fired) {
            logger.info(`Camera ${camera.name} is online again`);
          }
        } else {
          // Offline from the first read (disabled, or the system down at the
          // start): no trigger, only a transition fires one.
          this.offline.set(camera.id, { since: this.now(), fired: before === undefined });
        }
      }
    }
    await this.checkOffline();
    await this.publishTransports();
    await this.publishConnectionStatus();
    if (changed) {
      this.gladys.requestWidgetRefresh(WIDGET_KEY);
    }
  }

  /** Fire camera_offline for the cameras offline for `offlineGraceMs`. */
  async checkOffline() {
    clearTimeout(this.offlineTimer);
    let next = null;
    for (const [id, entry] of this.offline) {
      if (entry.fired) {
        continue;
      }
      const due = entry.since + this.timings.offlineGraceMs;
      if (this.now() >= due) {
        entry.fired = true;
        logger.info(`Camera ${this.cameraName(id)} is offline`);
        if (this.isCreated(cameraIds(this.gladys, id).device)) {
          this.remember(RECENT_KINDS.OFFLINE, id, null);
          await this.fire(TRIGGERS.OFFLINE, this.cameraData(id));
          this.gladys.requestWidgetRefresh(WIDGET_KEY);
        }
      } else {
        next = next === null ? due : Math.min(next, due);
      }
    }
    if (next !== null && this.timersEnabled && !this.stopped) {
      this.offlineTimer = setTimeout(
        () => this.checkOffline().catch(() => {}),
        Math.max(1000, next - this.now()),
      );
      this.offlineTimer.unref?.();
    }
  }

  async publishTransports() {
    const entries = [];
    const add = (externalId, reachable) => {
      if (!this.isCreated(externalId)) {
        return;
      }
      const transport = reachable ? DEVICE_TRANSPORTS.LOCAL : DEVICE_TRANSPORTS.UNREACHABLE;
      if (this.transports.get(externalId) !== transport) {
        entries.push({ external_id: externalId, transport });
      }
    };
    if (this.system && this.read.ok !== null) {
      add(serverIds(this.gladys).device, this.online);
      for (const camera of this.cameras.values()) {
        add(cameraIds(this.gladys, camera.id).device, this.cameraIsOnline(camera.id));
      }
    }
    if (entries.length === 0) {
      return;
    }
    try {
      await this.gladys.publishTransports(entries);
      for (const entry of entries) {
        this.transports.set(entry.external_id, entry.transport);
      }
      this.resolved('transports');
    } catch (err) {
      this.problem('transports', `Transports refused: ${err.message}`);
    }
  }

  /** The status under the integration name, in the Configuration screen. */
  connectionStatus() {
    const config = this.config;
    if (!config?.server) {
      return {
        connected: false,
        message: CONNECTION_TEXT[config?.problem] ?? CONNECTION_TEXT.noUrl,
      };
    }
    if (this.read.ok === null) {
      return null; // first read not done yet
    }
    if (this.read.ok === false) {
      return { connected: false, message: this.errorText(this.read.error) };
    }
    return { connected: true };
  }

  errorText(err) {
    return ERROR_TEXT[err?.kind] ?? ERROR_TEXT[ERROR_KINDS.HTTP];
  }

  async publishConnectionStatus() {
    const status = this.connectionStatus();
    if (!status) {
      return;
    }
    const key = JSON.stringify(status);
    if (key === this.connection) {
      return;
    }
    try {
      await this.gladys.setConnectionStatus(status.connected, status.message);
      this.connection = key;
      this.resolved('connection-status');
    } catch (err) {
      this.problem('connection-status', `Connection status refused: ${err.message}`);
    }
  }

  // --- Actions -------------------------------------------------------------------------

  /** An XProtect error as the user reads it; the details go to the log. */
  failure(err, what) {
    if (err instanceof ActionFailure) {
      return err;
    }
    logger.warn(`${what} failed: ${err.message}`);
    return new ActionFailure(err instanceof XProtectError ? this.errorText(err) : ERROR_TEXT.http);
  }

  /** The "Trigger a user-defined event" scene action. */
  async triggerUserEvent(input) {
    if (!this.client) {
      throw new ActionFailure(CONNECTION_TEXT[this.config?.problem] ?? ACTION_TEXT.notConfigured);
    }
    if (!this.config.allowUserEvents) {
      throw new ActionFailure(ACTION_TEXT.userEventsDisabled);
    }
    const wanted = String(input ?? '').trim();
    if (!wanted) {
      throw new ActionFailure(ACTION_TEXT.pickEvent);
    }
    let events;
    try {
      events = await this.client.userDefinedEvents();
    } catch (err) {
      throw this.failure(err, 'Reading the user-defined events');
    }
    const lower = wanted.toLowerCase();
    const event =
      events.find((entry) => entry.name.toLowerCase() === lower) ??
      events.find((entry) => entry.id.toLowerCase() === lower);
    if (!event) {
      logger.info(`User-defined event "${wanted}" not found in XProtect`);
      throw new ActionFailure(ACTION_TEXT.unknownEvent);
    }
    try {
      await this.client.triggerEvent(event.id);
    } catch (err) {
      throw this.failure(err, `Triggering the event "${event.name}"`);
    }
    logger.info(`User-defined event "${event.name}" triggered`);
    return triggeredText(event.name);
  }

  /** The "Check the connection" action of the Configuration screen. */
  async testConnection() {
    if (!this.client) {
      throw new ActionFailure(CONNECTION_TEXT[this.config?.problem] ?? CONNECTION_TEXT.noUrl);
    }
    // One more try of a refused password, asked by the user, after any read
    // already running (it may have started before the unblock).
    await this.reading?.catch(() => {});
    this.client.unblock();
    await this.refresh({ describe: true });
    const host = this.client.label;
    logger.info(`Connection test: ${this.online ? 'connected' : 'failed'}`);
    if (!this.online) {
      throw new ActionFailure(
        localized((language) =>
          REPORT_TEXT[language].failed(host, pick(this.errorText(this.read.error), language)),
        ),
      );
    }
    if (!this.events.up && this.link) {
      // A link waiting for its next attempt: try now (or wait for the
      // attempt already running).
      clearTimeout(this.link.retryTimer);
      await this.link.connect().catch(() => {});
    }
    let userEvents = null;
    try {
      userEvents = await this.client.userDefinedEvents();
    } catch (err) {
      logger.debug(`User-defined events not read: ${err.message}`);
    }
    const online = [...this.cameras.keys()].filter((id) => this.cameraIsOnline(id)).length;
    return localized((language) => {
      const text = REPORT_TEXT[language];
      const parts = [
        text.ok(this.system?.name ?? 'XProtect', host, this.cameras.size, online),
        this.events.up
          ? text.eventsUp
          : text.eventsDown(pick(this.errorText(this.events.error), language)),
        this.system?.alarms ? text.alarms(this.alarms.count ?? 0) : text.noAlarms,
      ];
      if (userEvents) {
        const names = userEvents.map((event) => event.name);
        parts.push(
          names.length > 0
            ? text.userEvents(
                names.length > 6 ? `${names.slice(0, 6).join(', ')}…` : names.join(', '),
              )
            : text.noUserEvents,
        );
      }
      return parts.join(' ');
    });
  }

  // --- Widget ------------------------------------------------------------------------

  /** What the widget shows: the system, the cameras and the recent events. */
  view() {
    return {
      configured: Boolean(this.client),
      online: this.online,
      read: this.read.ok,
      error: this.read.error,
      eventsUp: this.events.up,
      alarms: this.system?.alarms ? this.alarms.count : null,
      cameras: [...this.cameras.values()].map((camera) => ({
        id: camera.id,
        externalId: cameraIds(this.gladys, camera.id).device,
        name: this.cameraName(camera.id),
        enabled: camera.enabled,
        online: this.cameraIsOnline(camera.id),
        motion: this.live.get(camera.id)?.motion === 1,
      })),
      recent: this.recent,
    };
  }
}
