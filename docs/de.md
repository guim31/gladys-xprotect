# Milestone XProtect

## Überblick

Diese Integration verbindet Gladys mit **Milestone XProtect**, der Videomanagement-Software (Essential+, kostenlos bis 8 Kameras, Express+, Professional+, Expert, Corporate), über ihr offizielles **API
Gateway**, in deinem Netzwerk. Nichts läuft über eine Cloud.

- ein Gerät pro Kamera: ob sie online ist, ob sie aktiviert ist, und die von der Bewegungserkennung von
  XProtect gesehene Bewegung, live;
- ein XProtect-Systemgerät: ob das API Gateway antwortet, die offenen Alarme und der letzte Alarm;
- Szenen-Auslöser bei einem neuen Alarm, bei Bewegung und bei einer Kamera, die offline geht;
- eine Szenenaktion, die ein benutzerdefiniertes Ereignis von XProtect auslöst (standardmäßig aus), und
  ein Dashboard-Widget.

> **Developed without the hardware: feedback welcome.** Ohne die Hardware entwickelt: Rückmeldungen sind
> willkommen. Diese Integration wurde nach der öffentlichen Dokumentation der REST-APIs von XProtect und
> den offiziellen Beispielen von Milestone geschrieben und gegen ein originalgetreues falsches API
> Gateway getestet, ohne XProtect-Server zur Hand (er braucht Windows und eine Lizenz). Sag in den
> [Issues](https://github.com/guim31/gladys-xprotect/issues), was funktioniert und was nicht.

Diese Integration ist nicht mit Milestone Systems verbunden, dem Hersteller von XProtect.

## Voraussetzungen

- **XProtect 2023 R3 oder neuer** (die Live-Ereignisse brauchen den Events-and-State-WebSocket der 2023 R3).
- Das **API Gateway**, wie standardmäßig auf dem Management-Server installiert, von Gladys aus erreichbar
  (HTTPS, Port 443).
- Ein **Basisbenutzer** von XProtect für Gladys (Management Client → Sicherheit → Basisbenutzer): Das
  API Gateway meldet nur Basisbenutzer an, keine Windows-Benutzer. Gib seiner Rolle die Kameras, die
  Gladys sehen soll.
- Für die Alarme: eine Lizenz mit dem **Alarm Manager** und eine Rolle, die die Alarme sehen darf. Ohne
  sie funktionieren die Kameras, und die Alarmfunktionen entfallen.

## Konfiguration

In Gladys: **Integrationen → Milestone XProtect → Konfiguration**.

| Feld                                    | Was einzugeben ist                                                                                                                                   |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adresse des API Gateway                 | Die Adresse des Management-Servers, z. B. `192.168.1.20`. Standardmäßig HTTPS; schreib `http://192.168.1.20`, wenn das Gateway ohne Zertifikat läuft |
| Basisbenutzer                           | Der Name des Basisbenutzers                                                                                                                          |
| Passwort                                | Sein Passwort                                                                                                                                        |
| Selbstsigniertes Zertifikat akzeptieren | An, wenn dein Server ein eigenes Zertifikat nutzt (im Heimnetz üblich). Standardmäßig aus: Das Zertifikat wird dann geprüft                          |
| Alarmaktualisierung                     | Wie oft die Alarme gelesen werden: 10 Sekunden, 30 Sekunden (Standard) oder 1 Minute                                                                 |
| Benutzerdefinierte Ereignisse erlauben  | Erlaubt Szenen, benutzerdefinierte Ereignisse von XProtect auszulösen. Standardmäßig aus                                                             |
| Sprache der Namen                       | Sprache der Funktionsnamen, die beim Hinzufügen eines Geräts vergeben werden                                                                         |

Klicke dann auf **Verbindung prüfen**: Die Aktion listet die Kameras auf, sagt, ob die Live-Ereignisse
ankommen, zählt die offenen Alarme und nennt die benutzerdefinierten Ereignisse. Öffne den Tab
**Entdecken** und füge die gewünschten Geräte hinzu.

## Geräte

### XProtect-System

| Funktion      | Bedeutung                                                  |
| ------------- | ---------------------------------------------------------- |
| Online        | Das API Gateway antwortet                                  |
| Offene Alarme | Nicht geschlossene Alarme im Alarm Manager (Alarm Manager) |
| Letzter Alarm | Der Name des neuesten Alarms (Alarm Manager)               |

### Kameras

| Funktion  | Bedeutung                                                                   |
| --------- | --------------------------------------------------------------------------- |
| Online    | Die Kamera ist aktiviert und kommuniziert mit ihrem Aufzeichnungsserver     |
| Aktiviert | Die Kamera ist im Management Client aktiviert                               |
| Bewegung  | Die Bewegungserkennung von XProtect sieht Bewegung (1) oder nicht (0), live |

Das Transport-Badge jedes Geräts wechselt auf „nicht erreichbar“, wenn es offline geht. **Kein Kamerabild**: Das API Gateway liefert kein Standbild (das Video läuft nur über WebRTC), daher haben die
Kameras keine Bildfunktion und können nicht in einer Nachricht gesendet werden.

## Dashboard-Widget

**XProtect**: die Kameras online (Kameras online), die Kameras, die gerade Bewegung sehen (Bewegung jetzt), die offenen Alarme (Offene Alarme) und die letzten Ereignisse (Bewegungen, Alarme, offline gegangene Kameras), das neueste zuerst. In seinen Einstellungen: **Kamera** (leer lassen für das ganze System) und **Letzte Ereignisse anzeigen**. Die letzten Ereignisse werden im Speicher gehalten: Die Liste
beginnt nach einem Neustart leer.

## Szenen-Auslöser

- **XProtect: neuer Alarm**: XProtect löst einen Alarm aus. Filter: **Kamera** (die Quelle des Alarms) und **Priorität** (wie XProtect sie nennt, z. B. High). Variablen: **Alarmname**, **Alarmmeldung**, **Priorität**, **Kameraname**.
- **XProtect: Bewegung erkannt**: Auf einer Kamera beginnt Bewegung. Filter: **Kamera**. Variable: **Kameraname**.
- **XProtect: Kamera offline**: Eine Kamera hat seit 30 Sekunden keine Verbindung, ist deaktiviert, oder XProtect antwortet nicht mehr. Filter: **Kamera**. Variable: **Kameraname**.

Bewegung und Offline lösen nur für die zu Gladys hinzugefügten Kameras aus.

## Szenenaktionen

**XProtect: benutzerdefiniertes Ereignis auslösen**: löst ein benutzerdefiniertes Ereignis von XProtect über seinen Namen aus (**Name des Ereignisses**, wie im Management Client). Die Regeln von XProtect
erledigen den Rest: eine Aufnahme starten, eine PTZ-Kamera auf ein Preset schicken, einen Alarm auslösen,
eine E-Mail senden… Dafür muss **Benutzerdefinierte Ereignisse erlauben** in der Konfiguration aktiviert sein; sonst schlägt die Aktion mit einer Meldung fehl. **Verbindung prüfen** listet die Namen auf.

## Szenenbeispiele

- Wenn ein Alarm der Priorität High eintrifft, eine Nachricht mit dem Alarmnamen und dem Kameranamen
  senden.
- Wenn nachts Bewegung an der Gartenkamera erkannt wird, die Außenbeleuchtung einschalten.
- Wenn Gladys in den Modus „abwesend“ wechselt, das benutzerdefinierte Ereignis „Abwesend“ auslösen,
  dessen XProtect-Regel die Aufnahme aller Kameras startet.
- Wenn eine Kamera offline geht, den Haushalt warnen.

## Aktualisierung und Last

- Bewegung und Kommunikation der Kameras kommen **live** über den Events-and-State-WebSocket des API
  Gateway; die Verbindung setzt ihre Sitzung nach einer kurzen Unterbrechung fort, ohne Ereignisse zu
  verlieren, und erneuert ihr Token, bevor es abläuft.
- Die Alarme werden alle 10, 30 oder 60 Sekunden gelesen (zwei kleine Anfragen). Die Kameraliste wird
  alle 5 Minuten und bei **Suchen** im Tab „Entdecken“ neu gelesen.
- Das API Gateway ist ein lokaler Server ohne Kontingent. Das Anmelde-Token gilt eine Stunde
  (Standardwert von XProtect) und wird rechtzeitig erneuert.

## Fehlerbehebung

- **Benutzername oder Passwort abgelehnt**: Prüfe sie und ob es ein **Basisbenutzer** ist. Nach einer
  Ablehnung wartet die Integration 15 Minuten, bevor sie es erneut versucht (ein Basisbenutzer kann nach wiederholten Fehlschlägen gesperrt werden); **Verbindung prüfen** versucht es sofort.
- **Zertifikat nicht vertrauenswürdig**: Aktiviere **Selbstsigniertes Zertifikat akzeptieren** oder
  installiere ein Zertifikat für die eingegebene Adresse.
- **Live-Ereignisse kommen nicht an**: XProtect 2023 R3 oder neuer ist nötig, mit laufendem Event Server.
- **Keine Alarmfunktion**: Die Lizenz hat keinen Alarm Manager, oder die Rolle darf die Alarme nicht
  sehen.
- **Eine Kamera fehlt**: Gib der Rolle des Benutzers Zugriff darauf und klicke dann im Tab „Entdecken“ auf **Suchen**.
- Ausführliche Protokolle: Setze `LOG_LEVEL=debug` in den Einstellungen der Integration.

## Grenzen

- Kein Kamerabild, kein Live-Video, keine Aufnahmesteuerung außer über benutzerdefinierte Ereignisse.
- Nur Basisbenutzer (das API Gateway kann keinen Windows-Benutzer anmelden).
- Ein XProtect-System (ein Management-Server) pro Integration; die Kameras untergeordneter Standorte
  einer Milestone Federated Architecture werden nicht gelesen.
- Die Alarme werden nach Status gezählt: Ein Alarm ist offen, solange sein Status nicht „Closed“ ist
  (Stufe 11, der Standardwert von XProtect).
- Ohne XProtect-Server entwickelt: siehe den Hinweis oben.
