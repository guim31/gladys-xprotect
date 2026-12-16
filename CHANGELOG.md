# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [1.0.0] - 2026-12-16

### Added

- Milestone XProtect (2023 R3 or later) through its official API Gateway, on
  the local network, with a basic user.
- One device per camera: online, enabled, and the motion of XProtect's motion
  detection, live through the Events and State WebSocket.
- An XProtect system device: API Gateway online, open alarms and last alarm
  (with a licence including the Alarm Manager).
- Scene triggers: new alarm (camera, priority), motion detected, camera
  offline.
- Scene action: trigger a user-defined event of XProtect, behind an option of
  the configuration, off by default.
- Dashboard widget: cameras online, motion now, open alarms and the recent
  events.
- "Check the connection" action, an option to accept a self-signed
  certificate, documentation in English, French, German and Spanish.

[Unreleased]: https://github.com/guim31/gladys-xprotect/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/guim31/gladys-xprotect/releases/tag/v1.0.0
