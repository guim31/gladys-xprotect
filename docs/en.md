# Milestone XProtect

## Overview

This integration connects Gladys to **Milestone XProtect**, the video management software (Essential+, free up to 8 cameras, Express+, Professional+, Expert, Corporate), through its official **API Gateway**,
on your network. Nothing goes through a cloud.

- one device per camera: whether it is online, whether it is enabled, and the motion seen by the motion
  detection of XProtect, live;
- an XProtect system device: whether the API Gateway answers, the open alarms and the last alarm;
- scene triggers on a new alarm, on motion and on a camera going offline;
- a scene action that triggers a user-defined event of XProtect (off by default), and a dashboard widget.

> **Developed without the hardware: feedback welcome.** This integration was written from the public
> documentation of the XProtect REST APIs and the official protocol samples of Milestone, and tested
> against a faithful fake API Gateway, without an XProtect server at hand (it needs Windows and a > licence). Tell what works and what does not in the
> [issues](https://github.com/guim31/gladys-xprotect/issues).

This integration is not affiliated with Milestone Systems, the publisher of XProtect.

## Requirements

- **XProtect 2023 R3 or later** (the live events need the Events and State WebSocket of 2023 R3). - The **API Gateway** installed, as by default, on the management server, reachable from Gladys (HTTPS, port 443).
- A **basic user** of XProtect for Gladys (Management Client → Security → Basic Users): the API Gateway
  logs in basic users only, not Windows users. Give its role the cameras Gladys should see.
- For the alarms: a licence that includes the **Alarm Manager**, and the role allowed to see the alarms.
  Without them, the cameras still work and the alarm features are left out.

## Configuration

In Gladys: **Integrations → Milestone XProtect → Configuration**.

| Field                                | What to enter                                                                                                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API Gateway address                  | The address of the management server, e.g. `192.168.1.20`. HTTPS by default; write `http://192.168.1.20` if the gateway is served without a certificate |
| Basic user                           | The name of the basic user                                                                                                                              |
| Password                             | Its password                                                                                                                                            |
| Accept a self-signed certificate     | On if your server uses its own certificate (common on a home network). Off by default: the certificate is then checked                                  |
| Alarm refresh                        | How often the alarms are read: 10 seconds, 30 seconds (default) or 1 minute                                                                             |
| Allow triggering user-defined events | Lets scenes trigger user-defined events of XProtect. Off by default                                                                                     |
| Language of the names                | Language of the feature names given when a device is added                                                                                              |

Then click **Check the connection**: it lists the cameras, says whether the live events arrive, counts the open alarms and names the user-defined events. Open the **Discovery** tab and add the devices you
want.

## Devices

### XProtect system

| Feature     | Meaning                                                |
| ----------- | ------------------------------------------------------ |
| Online      | The API Gateway answers                                |
| Open alarms | Alarms not closed in the Alarm Manager (Alarm Manager) |
| Last alarm  | The name of the newest alarm (Alarm Manager)           |

### Cameras

| Feature | Meaning                                                            |
| ------- | ------------------------------------------------------------------ |
| Online  | The camera is enabled and communicates with its recording server   |
| Enabled | The camera is enabled in the Management Client                     |
| Motion  | The motion detection of XProtect sees motion (1), or not (0), live |

The transport badge of each device turns to "unreachable" when it goes offline. **No camera image**:
the API Gateway serves no still image (the video only goes through WebRTC), so the cameras have no image
feature and cannot be sent in a message.

## Dashboard widget

**XProtect**: the cameras online (Cameras online), the cameras seeing motion (Motion now), the open
alarms (Open alarms), and the recent events (motion, alarms, cameras gone offline), newest first. In its
settings: **Camera** (leave empty for the whole system) and **Show the recent events**. The recent
events are kept in memory: the list starts empty after a restart.

## Scene triggers

- **XProtect: new alarm**: XProtect raises an alarm. Filters: **Camera** (the source of the alarm) and **Priority** (as XProtect names it, e.g. High). Variables: **Alarm name**, **Alarm message**, **Priority**, **Camera name**. - **XProtect: motion detected**: motion starts on a camera. Filter: **Camera**. Variable: **Camera name**.
- **XProtect: camera offline**: a camera has lost its communication for 30 seconds, is disabled, or XProtect stops answering. Filter: **Camera**. Variable: **Camera name**.

Motion and offline only fire for the cameras added to Gladys.

## Scene actions

**XProtect: trigger a user-defined event**: triggers a user-defined event of XProtect by its name (**Event name**, as in the Management Client). The rules of XProtect then do the rest: start a recording, send a PTZ camera to a preset, raise an alarm, send an e-mail… It needs **Allow triggering user-defined
events** in the configuration; otherwise it fails with a message. **Check the connection** lists the
names.

## Scene examples

- When an alarm of priority High arrives, send a message with the alarm name and the camera name.
- When motion is detected on the garden camera at night, turn the outdoor lights on.
- When Gladys switches to "away" mode, trigger the user-defined event "Away mode", whose XProtect rule
  starts recording on every camera.
- When a camera goes offline, warn the household.

## Refresh and load

- Motion and the communication of the cameras come **live** through the Events and State WebSocket of
  the API Gateway; the link resumes its session after a short drop without losing events, and renews
  its token before it expires.
- The alarms are read every 10, 30 or 60 seconds (two small requests). The camera list is read every 5
  minutes and on **Search** in the Discovery tab.
- The API Gateway is a local server without quota. The login token lasts one hour (XProtect default)
  and is renewed in time.

## Troubleshooting

- **User name or password refused**: check them, and that the user is a **basic** user. After a
  refusal, the integration waits 15 minutes before trying again (a basic user can be locked after repeated failures); **Check the connection** tries at once. - **Certificate not trusted**: enable **Accept a self-signed certificate**, or install a certificate
  issued for the address you entered.
- **Live events not received**: XProtect 2023 R3 or later is needed, with the Event Server running. - **No alarm feature**: the licence has no Alarm Manager, or the role cannot see the alarms. - **A camera is missing**: give the role of the user access to it, then click **Search** in the
  Discovery tab.
- Detailed logs: set `LOG_LEVEL=debug` in the integration settings.

## Limits

- No camera image, no live video, no recording control other than through user-defined events.
- Only basic users (the API Gateway cannot log in a Windows user).
- One XProtect system (one management server) per integration; the cameras of child sites of a
  Milestone Federated Architecture are not read.
- The alarms are counted by state: an alarm is open while its state is not "Closed" (level 11, the XProtect default).
- Developed without an XProtect server: see the note at the top.
