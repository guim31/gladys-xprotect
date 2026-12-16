// -----------------------------------------------------------------------------
// The Events and State WebSocket of the API Gateway (XProtect 2023 R3 or
// later): the live events, after Milestone's documentation ("Events and State
// WebSocket API") and its EventsAndStateWebSocketApiPython sample.
//
//   wss://<gateway>/api/ws/events/v1/      Authorization: Bearer <token>
//   → { command: 'startSession', commandId, sessionId, eventId }
//   ← { commandId, sessionId, status: 201 }  (200: an earlier session resumed,
//      the events missed since `eventId` follow)
//   → { command: 'addSubscription', commandId, filters: [...] }   (new session)
//   → { command: 'getState', commandId }
//   ← { commandId, status: 200, states: [{ type, source, stategroupid }] }
//   ← { events: [{ id, type, source: 'cameras/<id>', time, stategroupid }] }
//
// A session survives a lost connection for 30 seconds (server setting): the
// link resumes it with the id of the last event received, so nothing is lost
// over a short drop, and over the reconnection that renews the token before
// it expires (the token is only checked at the connection).
//
// `ws` (already a dependency of the SDK) rather than the WebSocket of Node:
// it takes the Authorization header and the self-signed certificate option.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import WebSocketClient from 'ws';
import { ERROR_KINDS, XProtectError } from './client.js';

const logger = createLogger({ name: 'xprotect-events' });

export const EVENT_TYPES = Object.freeze({
  MOTION_STARTED: '6eb95dd6-7ccc-4bce-99f8-af0d0b582d77',
  MOTION_STOPPED: '6f55a7a7-d21c-4629-ac18-af1975e395a2',
  COMMUNICATION_STARTED: 'dd3e6464-7dc0-405a-a92f-6150587563e8',
  COMMUNICATION_STOPPED: '0ee90664-2924-42a0-a816-4129d0ecabdc',
  COMMUNICATION_ERROR: 'a334af1c-4b4b-4957-9e5f-ab8ca07feab6',
});

// The camera events followed: every type of the motion and communication
// state groups, so getState returns states the link understands.
export const SUBSCRIPTION = Object.freeze([
  {
    modifier: 'include',
    resourceTypes: ['cameras'],
    sourceIds: ['*'],
    eventTypes: Object.values(EVENT_TYPES),
  },
]);

export const EVENTS_TIMINGS = {
  handshakeMs: 15_000,
  commandMs: 15_000,
  pingMs: 30_000,
  retryMinMs: 2_000,
  retryMaxMs: 60_000,
};

// setTimeout overflows above this (about 24.8 days).
const MAX_TIMER_MS = 2 ** 31 - 1;

const EMPTY_ID = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;

export class EventsLink {
  /**
   * @param {object} options
   * @param {import('./client.js').XProtectClient} options.client
   * @param {Function} [options.WebSocket] the WebSocket class (tests replace it)
   * @param {Function} options.onOpen called with the current states after each (re)connection
   * @param {Function} options.onEvents called with each batch of live events
   * @param {Function} options.onDown called with the error when the link fails or is lost
   * @param {object} [options.timings] overrides of EVENTS_TIMINGS
   * @param {boolean} [options.timers] the ping and renewal timers (off in tests)
   * @param {() => number} [options.now]
   */
  constructor({
    client,
    WebSocket = WebSocketClient,
    onOpen,
    onEvents,
    onDown,
    timings,
    timers = true,
    now = () => Date.now(),
  }) {
    this.client = client;
    this.WebSocket = WebSocket;
    this.onOpen = onOpen;
    this.onEvents = onEvents;
    this.onDown = onDown;
    this.timings = { ...EVENTS_TIMINGS, ...timings };
    this.timersEnabled = timers;
    this.now = now;
    this.ws = null;
    this.sessionId = '';
    this.lastEventId = '';
    this.commandId = 0;
    this.pending = new Map();
    this.up = false;
    this.stopped = false;
    this.failures = 0;
    this.retryTimer = null;
    this.pingTimer = null;
    this.renewTimer = null;
    this.alive = true;
    this.lastError = null;
    this.connecting = null;
    this.opening = null;
    this.generation = 0;
  }

  /** Open the link and keep it open; resolves after the first attempt. */
  async start() {
    try {
      await this.connect();
    } catch {
      // connect() already scheduled the next attempt.
    }
  }

  /**
   * One connection attempt; a call during an attempt shares it. The current
   * states go to onOpen once the attempt is over, so a link lost while
   * onOpen runs can start its next attempt.
   */
  connect() {
    if (this.stopped) {
      return Promise.resolve();
    }
    if (!this.connecting) {
      const attempt = this.attempt().finally(() => {
        this.connecting = null;
      });
      this.connecting = attempt;
      this.opening = attempt.then(async (states) => {
        if (!states) {
          return;
        }
        try {
          await this.onOpen(states);
        } catch (err) {
          logger.warn(`Current states not handled: ${err.message}`);
        }
      });
    }
    return this.opening;
  }

  async attempt() {
    this.generation += 1;
    const generation = this.generation;
    // Stopped, or replaced by a newer attempt, while awaiting.
    const stale = () => this.stopped || generation !== this.generation;
    let ws;
    let states;
    try {
      const token = await this.client.accessToken();
      if (stale()) {
        return;
      }
      ws = await this.open(token);
      if (stale()) {
        closeQuietly(ws);
        return;
      }
      this.ws = ws;
      const session = await this.command('startSession', {
        sessionId: this.sessionId,
        eventId: this.sessionId ? this.lastEventId : '',
      });
      if (session.status !== 200 || !this.sessionId) {
        // A new session (the first, or an expired one): subscribe again.
        await this.command('addSubscription', { filters: SUBSCRIPTION });
      }
      this.sessionId = String(session.sessionId ?? '');
      const state = await this.command('getState');
      if (stale() || this.ws !== ws) {
        closeQuietly(ws);
        return;
      }
      states = Array.isArray(state.states) ? state.states : [];
      this.up = true;
      this.failures = 0;
      this.lastError = null;
      this.schedulePing();
      this.scheduleRenewal();
    } catch (err) {
      if (stale()) {
        closeQuietly(ws);
        return;
      }
      this.failed(ws, err);
      throw err;
    }
    return states;
  }

  /** The WebSocket, once open; rejects on a refused upgrade. */
  open(token) {
    return new Promise((resolve, reject) => {
      const ws = new this.WebSocket(this.client.eventsUrl, {
        headers: { Authorization: `Bearer ${token}` },
        rejectUnauthorized: !this.client.server.acceptSelfSigned,
        handshakeTimeout: this.timings.handshakeMs,
      });
      let opened = false;
      ws.on('unexpected-response', (_req, res) => {
        const status = res?.statusCode;
        ws.terminate?.();
        reject(upgradeError(status));
      });
      ws.on('open', () => {
        opened = true;
        resolve(ws);
      });
      ws.on('message', (data) => this.receive(ws, data));
      ws.on('pong', () => {
        this.alive = true;
      });
      ws.on('error', (err) => {
        if (!opened) {
          reject(socketError(err));
        }
      });
      ws.on('close', (code, reason) => {
        if (!opened) {
          reject(new XProtectError(ERROR_KINDS.UNREACHABLE, `Closed before opening (${code})`));
          return;
        }
        this.closed(ws, code, String(reason ?? ''));
      });
    });
  }

  command(name, fields = {}) {
    const ws = this.ws;
    this.commandId += 1;
    const commandId = this.commandId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(commandId);
        reject(new XProtectError(ERROR_KINDS.UNREACHABLE, `${name}: no answer`));
      }, this.timings.commandMs);
      timer.unref?.();
      this.pending.set(commandId, {
        resolve: (response) => {
          clearTimeout(timer);
          const status = Number(response.status);
          if (status >= 200 && status < 300) {
            resolve(response);
            return;
          }
          const detail = response.error?.errorText ?? '';
          reject(
            new XProtectError(
              status === 401 || status === 403 ? ERROR_KINDS.FORBIDDEN : ERROR_KINDS.HTTP,
              `${name}: ${status} ${detail}`.trim(),
              status,
            ),
          );
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      try {
        ws.send(JSON.stringify({ command: name, commandId, ...fields }));
      } catch (err) {
        this.pending.get(commandId)?.reject(socketError(err));
        this.pending.delete(commandId);
      }
    });
  }

  receive(ws, data) {
    if (ws !== this.ws) {
      return;
    }
    let message;
    try {
      message = JSON.parse(String(data));
    } catch {
      logger.debug('Unreadable message ignored');
      return;
    }
    if (message?.commandId !== undefined && message.commandId !== null) {
      const pending = this.pending.get(Number(message.commandId));
      if (pending) {
        this.pending.delete(Number(message.commandId));
        pending.resolve(message);
      }
      return;
    }
    if (Array.isArray(message?.events) && message.events.length > 0) {
      const last = [...message.events].reverse().find((event) => event?.id);
      if (last && !EMPTY_ID.test(String(last.id))) {
        this.lastEventId = String(last.id);
      }
      Promise.resolve(this.onEvents(message.events)).catch((err) =>
        logger.warn(`Events not handled: ${err.message}`),
      );
    }
  }

  schedulePing() {
    clearInterval(this.pingTimer);
    if (!this.timersEnabled) {
      return;
    }
    this.alive = true;
    const ws = this.ws;
    this.pingTimer = setInterval(() => {
      if (!this.alive) {
        // No pong since the last ping: the link is dead without a close.
        ws.terminate?.();
        return;
      }
      this.alive = false;
      try {
        ws.ping?.();
      } catch {
        ws.terminate?.();
      }
    }, this.timings.pingMs);
    this.pingTimer.unref?.();
  }

  /** Reconnect before the token expires, resuming the session. */
  scheduleRenewal() {
    clearTimeout(this.renewTimer);
    const at = this.client.renewAt;
    if (!this.timersEnabled || at === null) {
      return;
    }
    this.renewTimer = setTimeout(
      () => {
        logger.debug('Renewing the token of the event link');
        this.reconnect();
      },
      Math.min(MAX_TIMER_MS, Math.max(1000, at - this.now())),
    );
    this.renewTimer.unref?.();
  }

  /** Close the current socket and open a new one at once (same session). */
  reconnect() {
    const ws = this.ws;
    this.dropSocket(ws);
    this.connect().catch(() => {});
  }

  /**
   * Forget a socket. A socket that is no longer the current one (an older
   * attempt) is only closed: the state of the link is not its business.
   */
  dropSocket(ws, reason = null) {
    if (ws && this.ws && ws !== this.ws) {
      closeQuietly(ws);
      return;
    }
    clearInterval(this.pingTimer);
    clearTimeout(this.renewTimer);
    this.up = false;
    if (ws && this.ws === ws) {
      this.ws = null;
    }
    const error = reason ?? new XProtectError(ERROR_KINDS.UNREACHABLE, 'Link closed');
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
    closeQuietly(ws);
  }

  closed(ws, code, reason) {
    if (ws !== this.ws) {
      return;
    }
    const err =
      code === 1008
        ? new XProtectError(ERROR_KINDS.AUTH, `Token refused by the event server (${reason})`)
        : new XProtectError(ERROR_KINDS.UNREACHABLE, `Event link closed (${code})`);
    if (!this.up) {
      // Still connecting: the pending command fails with this reason, and
      // the attempt handles it.
      this.dropSocket(ws, err);
      return;
    }
    this.failed(ws, err);
  }

  failed(ws, err) {
    if (ws && this.ws && ws !== this.ws) {
      closeQuietly(ws);
      return;
    }
    const wasUp = this.up;
    this.dropSocket(ws);
    if (err?.kind === ERROR_KINDS.AUTH) {
      this.client.forgetToken();
    }
    this.lastError = err;
    if (this.stopped) {
      return;
    }
    this.failures += 1;
    if (wasUp || this.failures === 1) {
      Promise.resolve(this.onDown(err)).catch(() => {});
    }
    this.scheduleRetry(err);
  }

  scheduleRetry(err) {
    clearTimeout(this.retryTimer);
    if (!this.timersEnabled || this.stopped) {
      return;
    }
    const delay =
      err?.kind === ERROR_KINDS.UNSUPPORTED
        ? this.timings.retryMaxMs
        : Math.min(
            this.timings.retryMaxMs,
            this.timings.retryMinMs * 2 ** Math.min(10, this.failures - 1),
          );
    this.retryTimer = setTimeout(() => {
      this.connect().catch(() => {});
    }, delay);
    this.retryTimer.unref?.();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.dropSocket(this.ws);
  }
}

function upgradeError(status) {
  if (status === 401) {
    return new XProtectError(ERROR_KINDS.AUTH, 'Event link: token refused', 401);
  }
  if (status === 403) {
    return new XProtectError(ERROR_KINDS.FORBIDDEN, 'Event link: forbidden', 403);
  }
  if (status === 404) {
    return new XProtectError(
      ERROR_KINDS.UNSUPPORTED,
      'No Events and State WebSocket (XProtect 2023 R3 or later needed)',
      404,
    );
  }
  return new XProtectError(ERROR_KINDS.HTTP, `Event link: HTTP ${status}`, status);
}

function socketError(err) {
  if (err instanceof XProtectError) {
    return err;
  }
  const code = err?.code ?? '';
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code)) {
    return new XProtectError(ERROR_KINDS.CERTIFICATE, `Certificate refused (${code})`);
  }
  return new XProtectError(
    ERROR_KINDS.UNREACHABLE,
    `Event link failed: ${code || err?.message || 'error'}`,
  );
}

function closeQuietly(ws) {
  try {
    ws?.close?.(1000);
  } catch {
    ws?.terminate?.();
  }
}
