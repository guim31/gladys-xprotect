// -----------------------------------------------------------------------------
// The Gladys devices: the XProtect system, and one device per camera.
//
// Identity: one system per integration, so the system is `…:server:server`
// (its address and name can change: neither is an identity). A camera is its
// XProtect id (a GUID, stable for the life of the camera in the system):
// `gladys.externalIds('camera', <id>)`. Feature keys are permanent once
// published (test/gladys-rules.test.js checks the couples against the core
// table).
//
// System features:
//   online       input/binary            the API Gateway answers
//   open_alarms  counter-sensor/integer  alarms not closed (Alarm Manager)
//   last_alarm   text/text               name of the newest alarm
// Camera features:
//   online       input/binary            enabled and communicating
//   enabled      input/binary            enabled in the Management Client
//   motion       motion-sensor/binary    XProtect's motion detection
// The two alarm features appear once the Alarms REST API answered (it needs
// a license including the Alarm Manager): learned, kept in /data. "Online"
// is input/binary: presence-sensor/binary would read "Presence detected".
// No camera image: the API Gateway serves no still image (video only goes
// through WebRTC), see the documentation.
//
// The devices are published with should_poll: false: the events come through
// the WebSocket and the integration reads the alarms on its own timer
// (src/hub.js), never waiting for Gladys to poll (GladysAssistant/Gladys#3198).
// -----------------------------------------------------------------------------

export const SERVER_TYPE = 'server';
export const SERVER_PLATFORM_ID = 'server';
export const CAMERA_TYPE = 'camera';

// Suffixes of the feature external ids: permanent once published.
export const SERVER_KEYS = Object.freeze({
  ONLINE: 'online',
  OPEN_ALARMS: 'open_alarms',
  LAST_ALARM: 'last_alarm',
});

export const CAMERA_KEYS = Object.freeze({
  ONLINE: 'online',
  ENABLED: 'enabled',
  MOTION: 'motion',
});

// Display bound of the alarm counter (the core never enforces it).
export const MAX_ALARMS = 100_000;

// Feature names, in the language chosen in the configuration (Gladys does not
// tell a device integration the user's language). Frozen at creation in Gladys.
export const SERVER_NAMES = {
  en: { online: 'Online', open_alarms: 'Open alarms', last_alarm: 'Last alarm' },
  fr: { online: 'En ligne', open_alarms: 'Alarmes ouvertes', last_alarm: 'Dernière alarme' },
  de: { online: 'Online', open_alarms: 'Offene Alarme', last_alarm: 'Letzter Alarm' },
  es: { online: 'En línea', open_alarms: 'Alarmas abiertas', last_alarm: 'Última alarma' },
};

export const CAMERA_NAMES = {
  en: { online: 'Online', enabled: 'Enabled', motion: 'Motion' },
  fr: { online: 'En ligne', enabled: 'Activée', motion: 'Mouvement' },
  de: { online: 'Online', enabled: 'Aktiviert', motion: 'Bewegung' },
  es: { online: 'En línea', enabled: 'Activada', motion: 'Movimiento' },
};

const names = (table, language) => table[language] ?? table.en;

export const serverIds = (gladys) => gladys.externalIds(SERVER_TYPE, SERVER_PLATFORM_ID);
export const cameraIds = (gladys, id) => gladys.externalIds(CAMERA_TYPE, String(id));

const binary = (key, category, name) => ({
  key,
  name,
  category,
  type: 'binary',
  min: 0,
  max: 1,
  read_only: true,
  has_feedback: true,
  keep_history: true,
});

const withIds = (ids, specs) =>
  specs.map(({ key, ...spec }) => ({ ...spec, external_id: ids.feature(key) }));

/** The system features: `alarms` says whether the Alarms REST API answered. */
export function serverFeatureKeys(server) {
  return server.alarms
    ? [SERVER_KEYS.ONLINE, SERVER_KEYS.OPEN_ALARMS, SERVER_KEYS.LAST_ALARM]
    : [SERVER_KEYS.ONLINE];
}

/**
 * @param {object} gladys
 * @param {{ name?: string, version?: string, alarms: boolean }} server
 * @param {{ language: string }} options
 */
export function buildServerDevice(gladys, server, { language }) {
  const ids = serverIds(gladys);
  const label = names(SERVER_NAMES, language);
  const specs = {
    [SERVER_KEYS.ONLINE]: binary(SERVER_KEYS.ONLINE, 'input', label.online),
    [SERVER_KEYS.OPEN_ALARMS]: {
      key: SERVER_KEYS.OPEN_ALARMS,
      name: label.open_alarms,
      category: 'counter-sensor',
      type: 'integer',
      min: 0,
      max: MAX_ALARMS,
      read_only: true,
      has_feedback: true,
      keep_history: true,
    },
    [SERVER_KEYS.LAST_ALARM]: {
      key: SERVER_KEYS.LAST_ALARM,
      name: label.last_alarm,
      category: 'text',
      type: 'text',
      min: 0,
      max: 0,
      read_only: true,
      has_feedback: true,
      keep_history: true,
    },
  };
  return {
    name: deviceName(server.name ? `XProtect ${server.name}` : 'XProtect'),
    external_id: ids.device,
    model: server.version ? `XProtect ${server.version}` : 'XProtect',
    should_poll: false,
    features: withIds(
      ids,
      serverFeatureKeys(server).map((key) => specs[key]),
    ),
  };
}

export function cameraFeatureKeys() {
  return [CAMERA_KEYS.ONLINE, CAMERA_KEYS.ENABLED, CAMERA_KEYS.MOTION];
}

/** @param {{ id: string, name: string }} camera */
export function buildCameraDevice(gladys, camera, { language }) {
  const ids = cameraIds(gladys, camera.id);
  const label = names(CAMERA_NAMES, language);
  return {
    name: deviceName(camera.name),
    external_id: ids.device,
    model: 'XProtect camera',
    should_poll: false,
    params: [{ name: 'XPROTECT_CAMERA_ID', value: camera.id }],
    features: withIds(ids, [
      binary(CAMERA_KEYS.ONLINE, 'input', label.online),
      binary(CAMERA_KEYS.ENABLED, 'input', label.enabled),
      binary(CAMERA_KEYS.MOTION, 'motion-sensor', label.motion),
    ]),
  };
}

export function deviceName(name) {
  return (
    String(name ?? '')
      .trim()
      .slice(0, 80) || 'XProtect'
  );
}

/** The `{ text }` of the last alarm: never empty, 200 characters at most. */
export function alarmText(alarm) {
  const name = String(alarm?.name ?? '').trim();
  return name ? { text: name.slice(0, 200) } : null;
}
