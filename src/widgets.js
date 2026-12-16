// -----------------------------------------------------------------------------
// Dashboard widget (manifest `widgets`, Gladys 5.1+): `xprotect`.
//
// The use case: a glance at the wall tablet — "are all the cameras recording
// what they should, is something moving, is an alarm waiting?" — so the
// widget shows:
//   - tiles: the enabled cameras online (5/6), the cameras seeing motion now, and the
//     open alarms when the system has the Alarm Manager;
//   - the recent events, newest first: motion, alarms, cameras gone offline
//     (card-list, list display, the date under the title), which a setting
//     hides;
// for every camera, or the one chosen in the widget settings. No button: the
// only command (a user-defined event) is a scene action, off by default.
//
// Budget (8 components, ≤ 2 texts): one caption, three tiles, one card-list
// or one caption. The recent events are kept in memory: empty after a
// restart.
// -----------------------------------------------------------------------------

import { WIDGET_COLORS } from '@gladysassistant/integration-sdk';
import { RECENT_KINDS, WIDGET_KEY } from './hub.js';
import { ERROR_TEXT, pick } from './texts.js';

export const MAX_EVENTS_SHOWN = 6;

export const TEXT = {
  configure: {
    en: 'Enter the address, user name and password of XProtect in the configuration of the integration.',
    fr: "Saisissez l'adresse, le nom d'utilisateur et le mot de passe de XProtect dans la configuration de l'intégration.",
    de: 'Gib Adresse, Benutzername und Passwort von XProtect in der Konfiguration der Integration ein.',
    es: 'Introduzca la dirección, el nombre de usuario y la contraseña de XProtect en la configuración de la integración.',
  },
  unknown: {
    en: 'This camera is no longer in XProtect: choose another one in the widget settings.',
    fr: "Cette caméra n'est plus dans XProtect : choisissez-en une autre dans les réglages du widget.",
    de: 'Diese Kamera ist nicht mehr in XProtect: Wähle eine andere in den Widget-Einstellungen.',
    es: 'Esta cámara ya no está en XProtect: elija otra en la configuración del widget.',
  },
  noEvent: {
    en: 'No event since the integration started.',
    fr: "Aucun événement depuis le démarrage de l'intégration.",
    de: 'Kein Ereignis seit dem Start der Integration.',
    es: 'Ningún evento desde el inicio de la integración.',
  },
  eventsDown: {
    en: 'Live events not received: motion is not up to date.',
    fr: "Événements en direct non reçus : le mouvement n'est pas à jour.",
    de: 'Live-Ereignisse kommen nicht an: Die Bewegung ist nicht aktuell.',
    es: 'Eventos en directo no recibidos: el movimiento no está actualizado.',
  },
  online: {
    en: 'Cameras online',
    fr: 'Caméras en ligne',
    de: 'Kameras online',
    es: 'Cámaras en línea',
  },
  motionNow: { en: 'Motion now', fr: 'Mouvement', de: 'Bewegung jetzt', es: 'Movimiento' },
  alarms: {
    en: 'Open alarms',
    fr: 'Alarmes ouvertes',
    de: 'Offene Alarme',
    es: 'Alarmas abiertas',
  },
};

// What happened, in the list of recent events.
export const KIND_TEXT = {
  [RECENT_KINDS.MOTION]: { en: 'Motion', fr: 'Mouvement', de: 'Bewegung', es: 'Movimiento' },
  [RECENT_KINDS.ALARM]: { en: 'Alarm', fr: 'Alarme', de: 'Alarm', es: 'Alarma' },
  [RECENT_KINDS.OFFLINE]: { en: 'Offline', fr: 'Hors ligne', de: 'Offline', es: 'Sin conexión' },
};

const t = (text, language) => pick(text, language);
const fit = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

function message(text, language) {
  return {
    ttl_seconds: 300,
    components: [{ type: 'text', variant: 'body', text: t(text, language) }],
  };
}

/** "Motion · Front door", "Alarm · Intrusion · Garage". */
export function eventTitle(event, cameraName, language) {
  const parts = [t(KIND_TEXT[event.kind], language)];
  if (event.title) {
    parts.push(event.title);
  }
  if (cameraName) {
    parts.push(cameraName);
  }
  return fit(parts.join(' · '), 60);
}

async function get(hub, { settings, language = 'en' }) {
  const view = hub.view();
  if (!view.configured) {
    return message(TEXT.configure, language);
  }
  let shown = view.cameras;
  let chosen = null;
  if (settings?.camera) {
    chosen = view.cameras.find((camera) => camera.externalId === settings.camera);
    if (!chosen) {
      return message(TEXT.unknown, language);
    }
    shown = [chosen];
  }
  const components = [];
  if (view.read === false) {
    components.push({
      type: 'text',
      variant: 'caption',
      text: fit(t(ERROR_TEXT[view.error?.kind] ?? ERROR_TEXT.unreachable, language), 120),
    });
  } else if (view.read === true && !view.eventsUp) {
    components.push({ type: 'text', variant: 'caption', text: t(TEXT.eventsDown, language) });
  }

  // A camera disabled on purpose in XProtect is not counted as missing.
  const enabled = shown.filter((camera) => camera.enabled);
  const onlineCount = enabled.filter((camera) => camera.online).length;
  const moving = shown.filter((camera) => camera.motion).length;
  components.push(
    {
      type: 'value',
      value: `${onlineCount}/${enabled.length}`,
      label: t(TEXT.online, language),
      icon: 'video',
      color: onlineCount === enabled.length ? WIDGET_COLORS.SUCCESS : WIDGET_COLORS.DANGER,
    },
    {
      type: 'value',
      value: moving,
      label: t(TEXT.motionNow, language),
      icon: 'activity',
      ...(moving > 0 ? { color: WIDGET_COLORS.WARNING } : {}),
    },
  );
  if (view.alarms !== null && view.alarms !== undefined && !chosen) {
    components.push({
      type: 'value',
      value: view.alarms,
      label: t(TEXT.alarms, language),
      icon: 'bell',
      ...(view.alarms > 0 ? { color: WIDGET_COLORS.DANGER } : {}),
    });
  }

  if (settings?.show_events !== false) {
    const names = new Map(view.cameras.map((camera) => [camera.id, camera.name]));
    const events = view.recent.filter((event) => !chosen || event.cameraId === chosen.id);
    if (events.length > 0) {
      components.push({
        type: 'card-list',
        display: 'list',
        items: events.slice(0, MAX_EVENTS_SHOWN).map((event) => ({
          title: eventTitle(event, names.get(event.cameraId), language),
          date: new Date(event.at).toISOString(),
        })),
      });
    } else if (view.read === true) {
      components.push({ type: 'text', variant: 'caption', text: t(TEXT.noEvent, language) });
    }
  }
  // Events nudge the widget (requestWidgetRefresh); the TTL is a net.
  return { ttl_seconds: 60, components };
}

export const WIDGETS = {
  [WIDGET_KEY]: { get },
};
