# Milestone XProtect for Gladys Assistant

A [Gladys Assistant](https://gladysassistant.com) external integration for
**Milestone XProtect**, the video management software (Essential+, free up to
8 cameras, Express+, Professional+, Expert, Corporate). It talks to the
official **API Gateway** of XProtect on your network, never to a cloud.

> **Developed without the hardware: feedback welcome.** It was written from
> Milestone's public documentation of the XProtect REST APIs and its official
> protocol samples, and tested against a faithful fake API Gateway, without an
> XProtect server (Windows and a licence). Please report what works and what
> does not in the [issues](https://github.com/guim31/gladys-xprotect/issues).

## Features

- **One device per camera**: online (enabled and communicating), enabled, and
  the **motion** seen by XProtect's motion detection, live.
- **A system device**: the API Gateway online, the **open alarms** and the
  **last alarm** (when the licence includes the Alarm Manager).
- **Scene triggers**: new alarm (filters: camera, priority), motion detected,
  camera offline (after 30 seconds).
- **Scene action**: trigger a **user-defined event** of XProtect, whose rules
  then run (record, PTZ preset, alarm, e-mail…). Off by default.
- **Dashboard widget**: cameras online, motion now, open alarms, recent events.
- Four languages (English, French, German, Spanish).

## Requirements

- XProtect **2023 R3 or later** with the **API Gateway** (installed by default
  on the management server), reachable from Gladys.
- A **basic user** of XProtect (the API Gateway cannot log in Windows users),
  whose role sees the cameras.
- For the alarms: a licence with the Alarm Manager.
- Gladys Assistant 5.1 or later.

## Installation

In Gladys: **Integrations → Install from GitHub**, address
`https://github.com/guim31/gladys-xprotect`. Then enter the address of the
API Gateway, the basic user and its password, click **Check the connection**,
and add the cameras from the **Discovery** tab. The full guide:
[English](docs/en.md), [français](docs/fr.md), [Deutsch](docs/de.md),
[español](docs/es.md).

## How it works

| What                    | API                                                  | When                                          |
| ----------------------- | ---------------------------------------------------- | --------------------------------------------- |
| Login                   | `POST /API/IDP/connect/token` (OAuth password grant) | at the start, renewed 5 minutes before expiry |
| Cameras, system name    | Configuration REST API (`cameras`, `sites`)          | every 5 minutes and on Search                 |
| Motion, communication   | Events and State WebSocket (`/api/ws/events/v1/`)    | live; session resumed after a drop            |
| Open alarms, new alarms | Alarms REST API (`alarmStatistics`, `alarms`)        | every 10, 30 or 60 seconds                    |
| Trigger a user event    | Events REST API (`POST events`)                      | on the scene action                           |

The devices are published with `should_poll: false`: the container reads on
its own timers. Self-signed certificates are accepted only when the option is
on.

## Limitations

- **No camera image**: the API Gateway serves no still image (video goes
  through WebRTC only), so the cameras have no image feature.
- Basic users only; one management server per integration; no child sites of
  a Milestone Federated Architecture.
- An alarm is "open" while its state level is not 11 (the default "Closed").
- The recent events of the widget are kept in memory.

## Development

```bash
npm ci
npm run format:check
npm run lint
npm test
npx -y github:GladysAssistant/integration-store --skip-image-check .
```

The tests run against the SDK's fake Gladys and a fake API Gateway
(`test/helpers/fakeXProtect.js`), which `test/helpers/serve-fake.mjs` also
serves over real HTTPS and WebSocket, to test the Docker image.

## Credits

- Milestone Systems, for the public documentation of the XProtect VMS REST
  APIs and the Events and State WebSocket API, and the protocol samples
  [milestonesys/mipsdk-samples-protocol](https://github.com/milestonesys/mipsdk-samples-protocol)
  (MIT): the login, the resources, the event type ids, the session commands.
  Read to understand the protocol; no code copied.
- The Milestone logo of the cover comes from
  [Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Milestone_Systems_Logo.png)
  (public domain).
- The architecture, the conformity tests and the quiet logs follow
  [gladys-blue-iris](https://github.com/guim31/gladys-blue-iris) and
  [gladys-shinobi](https://github.com/guim31/gladys-shinobi).

## Disclaimer

This project is not affiliated with Milestone Systems. XProtect and Milestone
are trademarks of Milestone Systems A/S.

## License

[Apache-2.0](LICENSE)
