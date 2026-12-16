// -----------------------------------------------------------------------------
// Texts the integration sends to Gladys outside the widget (src/widgets.js):
// connection status, errors, the report of the Configuration action, the
// messages of the scene action. Four languages, the four of the Gladys
// interface; German says "du", Spanish "usted". test/i18n.test.js checks
// every table.
//
// Gladys shows in green what a handler returns and in red what it throws:
// every failure throws an ActionFailure carrying the four languages.
// -----------------------------------------------------------------------------

import { ERROR_KINDS } from './xprotect/client.js';

export const LANGUAGE_FALLBACK = 'en';

export const pick = (text, language) => text[language] ?? text[LANGUAGE_FALLBACK];

/** A multi-language object built by a function of the language. */
export const localized = (render) =>
  Object.fromEntries(['en', 'fr', 'de', 'es'].map((language) => [language, render(language)]));

/** A failure shown in red, in the user's language. */
export class ActionFailure extends Error {
  constructor(text) {
    super(text.en);
    this.name = 'ActionFailure';
    this.message = text;
  }
}

export const INIT_FAILED = {
  en: 'Initialization failed, check the integration logs.',
  fr: "L'initialisation a échoué, consultez les logs de l'intégration.",
  de: 'Initialisierung fehlgeschlagen, sieh dir die Protokolle der Integration an.',
  es: 'La inicialización ha fallado, consulte los registros de la integración.',
};

export const CONNECTION_TEXT = {
  noUrl: {
    en: 'Enter the address of your XProtect API Gateway in the configuration.',
    fr: "Saisissez l'adresse de l'API Gateway de votre XProtect dans la configuration.",
    de: 'Gib die Adresse des API Gateway deines XProtect in der Konfiguration ein.',
    es: 'Introduzca la dirección del API Gateway de su XProtect en la configuración.',
  },
  invalidUrl: {
    en: 'Address not understood, e.g. https://192.168.1.20 (no password in the address).',
    fr: "Adresse incomprise, ex. https://192.168.1.20 (pas de mot de passe dans l'adresse).",
    de: 'Adresse nicht verstanden, z. B. https://192.168.1.20 (kein Passwort in der Adresse).',
    es: 'Dirección no válida, p. ej. https://192.168.1.20 (sin contraseña en la dirección).',
  },
  noCredentials: {
    en: 'Enter the user name and password of an XProtect basic user in the configuration.',
    fr: "Saisissez le nom et le mot de passe d'un utilisateur basique XProtect dans la configuration.",
    de: 'Gib Name und Passwort eines XProtect-Basisbenutzers in der Konfiguration ein.',
    es: 'Introduzca el nombre y la contraseña de un usuario básico de XProtect en la configuración.',
  },
};

// One explanation per error kind (src/xprotect/client.js), shown in the
// connection status, the report and the action errors.
export const ERROR_TEXT = {
  [ERROR_KINDS.UNREACHABLE]: {
    en: 'The XProtect API Gateway does not answer: check its address and that the server is on.',
    fr: "L'API Gateway de XProtect ne répond pas : vérifiez son adresse et que le serveur est allumé.",
    de: 'Das API Gateway von XProtect antwortet nicht: Prüfe seine Adresse und ob der Server läuft.',
    es: 'El API Gateway de XProtect no responde: compruebe su dirección y que el servidor esté encendido.',
  },
  [ERROR_KINDS.CERTIFICATE]: {
    en: 'Certificate of the server not trusted: enable "Accept a self-signed certificate" if it is yours.',
    fr: "Certificat du serveur non reconnu : activez « Accepter un certificat auto-signé » s'il s'agit du vôtre.",
    de: 'Zertifikat des Servers nicht vertrauenswürdig: Aktiviere „Selbstsigniertes Zertifikat akzeptieren“, wenn es deins ist.',
    es: 'Certificado del servidor no reconocido: active «Aceptar un certificado autofirmado» si es el suyo.',
  },
  [ERROR_KINDS.AUTH]: {
    en: 'User name or password refused: check them, and that the user is a basic user.',
    fr: "Nom d'utilisateur ou mot de passe refusé : vérifiez-les, et que c'est un utilisateur basique.",
    de: 'Benutzername oder Passwort abgelehnt: Prüfe sie und ob es ein Basisbenutzer ist.',
    es: 'Nombre de usuario o contraseña rechazados: compruébelos y que sea un usuario básico.',
  },
  [ERROR_KINDS.FORBIDDEN]: {
    en: 'XProtect refuses this to the user: check the rights of its role in the Management Client.',
    fr: "XProtect refuse cela à l'utilisateur : vérifiez les droits de son rôle dans le Management Client.",
    de: 'XProtect verweigert das dem Benutzer: Prüfe die Rechte seiner Rolle im Management Client.',
    es: 'XProtect se lo niega al usuario: compruebe los derechos de su rol en el Management Client.',
  },
  [ERROR_KINDS.UNSUPPORTED]: {
    en: 'This XProtect does not offer this API: XProtect 2023 R3 or later with the API Gateway is needed.',
    fr: "Ce XProtect n'offre pas cette API : il faut XProtect 2023 R3 ou plus récent avec l'API Gateway.",
    de: 'Dieses XProtect bietet diese API nicht: XProtect 2023 R3 oder neuer mit dem API Gateway ist nötig.',
    es: 'Este XProtect no ofrece esta API: se necesita XProtect 2023 R3 o posterior con el API Gateway.',
  },
  [ERROR_KINDS.HTTP]: {
    en: 'XProtect answered with an error: see the integration logs.',
    fr: "XProtect a répondu par une erreur : consultez les logs de l'intégration.",
    de: 'XProtect hat mit einem Fehler geantwortet: Sieh dir die Protokolle der Integration an.',
    es: 'XProtect ha respondido con un error: consulte los registros de la integración.',
  },
};

export const ACTION_TEXT = {
  notConfigured: CONNECTION_TEXT.noUrl,
  userEventsDisabled: {
    en: 'Triggering events is disabled: enable "Allow triggering user-defined events" in the configuration.',
    fr: "Le déclenchement d'événements est désactivé : activez « Autoriser les événements définis par l'utilisateur » dans la configuration.",
    de: 'Das Auslösen von Ereignissen ist deaktiviert: Aktiviere „Benutzerdefinierte Ereignisse erlauben“ in der Konfiguration.',
    es: 'La activación de eventos está desactivada: active «Permitir los eventos definidos por el usuario» en la configuración.',
  },
  pickEvent: {
    en: 'Enter the name of a user-defined event of XProtect.',
    fr: "Saisissez le nom d'un événement défini par l'utilisateur de XProtect.",
    de: 'Gib den Namen eines benutzerdefinierten Ereignisses von XProtect ein.',
    es: 'Introduzca el nombre de un evento definido por el usuario de XProtect.',
  },
  unknownEvent: {
    en: 'No user-defined event of this name in XProtect: the Check the connection action lists them.',
    fr: "Aucun événement défini par l'utilisateur de ce nom dans XProtect : l'action Vérifier la connexion les liste.",
    de: 'Kein benutzerdefiniertes Ereignis dieses Namens in XProtect: Die Aktion Verbindung prüfen listet sie auf.',
    es: 'Ningún evento definido por el usuario con este nombre en XProtect: la acción Comprobar la conexión los enumera.',
  },
};

// The report of the "Check the connection" action.
export const REPORT_TEXT = {
  en: {
    failed: (host, reason) => `XProtect at ${host} cannot be reached. ${reason}`,
    ok: (system, host, cameras, online) =>
      `Connected to ${system} (${host}): ${cameras} cameras, ${online} online.`,
    eventsUp: 'Live events: OK.',
    eventsDown: (reason) => `Live events not received: ${reason}`,
    alarms: (count) => `Open alarms: ${count}.`,
    noAlarms: 'No alarms (Alarm Manager missing or not allowed).',
    userEvents: (list) => `User-defined events: ${list}.`,
    noUserEvents: 'No user-defined event.',
  },
  fr: {
    failed: (host, reason) => `XProtect à ${host} est injoignable. ${reason}`,
    ok: (system, host, cameras, online) =>
      `Connecté à ${system} (${host}) : ${cameras} caméras, ${online} en ligne.`,
    eventsUp: 'Événements en direct : OK.',
    eventsDown: (reason) => `Événements en direct non reçus : ${reason}`,
    alarms: (count) => `Alarmes ouvertes : ${count}.`,
    noAlarms: "Pas d'alarmes (Alarm Manager absent ou non autorisé).",
    userEvents: (list) => `Événements utilisateur : ${list}.`,
    noUserEvents: 'Aucun événement utilisateur.',
  },
  de: {
    failed: (host, reason) => `XProtect unter ${host} ist nicht erreichbar. ${reason}`,
    ok: (system, host, cameras, online) =>
      `Verbunden mit ${system} (${host}): ${cameras} Kameras, ${online} online.`,
    eventsUp: 'Live-Ereignisse: OK.',
    eventsDown: (reason) => `Live-Ereignisse kommen nicht an: ${reason}`,
    alarms: (count) => `Offene Alarme: ${count}.`,
    noAlarms: 'Keine Alarme (Alarm Manager fehlt oder nicht erlaubt).',
    userEvents: (list) => `Benutzerdefinierte Ereignisse: ${list}.`,
    noUserEvents: 'Kein benutzerdefiniertes Ereignis.',
  },
  es: {
    failed: (host, reason) => `XProtect en ${host} no está accesible. ${reason}`,
    ok: (system, host, cameras, online) =>
      `Conectado a ${system} (${host}): ${cameras} cámaras, ${online} en línea.`,
    eventsUp: 'Eventos en directo: OK.',
    eventsDown: (reason) => `Eventos en directo no recibidos: ${reason}`,
    alarms: (count) => `Alarmas abiertas: ${count}.`,
    noAlarms: 'Sin alarmas (Alarm Manager ausente o no autorizado).',
    userEvents: (list) => `Eventos de usuario: ${list}.`,
    noUserEvents: 'Ningún evento de usuario.',
  },
};

/** The success message of the scene action (and its log line). */
export const triggeredText = (name) =>
  localized(
    (language) =>
      ({
        en: `Event "${name}" triggered in XProtect.`,
        fr: `Événement « ${name} » déclenché dans XProtect.`,
        de: `Ereignis „${name}“ in XProtect ausgelöst.`,
        es: `Evento «${name}» activado en XProtect.`,
      })[language],
  );
