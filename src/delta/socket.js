import WebSocket from 'ws';
import { HttpsProxyAgent } from 'https-proxy-agent';

const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 20_000, 30_000];

/**
 * Minimal, observable WebSocket wrapper used by both Delta sockets.
 * - optional HTTP proxy (trueIP) for the upgrade request
 * - heartbeat every 30 s is requested from the server
 * - watchdog forces a reconnect if nothing arrives for 40 s
 * - bounded exponential reconnect, never a tight loop
 */
export function createSocketClient({
  name,
  url,
  proxyUrl = '',
  logger = null,
  onOpen = null,
  onMessage = null,
  onState = null,
  heartbeat = true,
  watchdogMs = 40_000,
}) {
  let socket = null;
  let state = 'closed';
  let closedByUser = false;
  let attempts = 0;
  let reconnectTimer = null;
  let watchdogTimer = null;
  let lastMessageAt = null;
  let connectedAt = null;
  let lastError = null;
  let messages = 0;

  const api = {
    name,
    send,
    close,
    snapshot,
    get state() {
      return state;
    },
  };

  function snapshot() {
    return {
      name,
      state,
      connectedAt,
      lastMessageAt,
      lastError,
      attempts,
      messages,
      url,
    };
  }

  function setState(next, detail = null) {
    state = next;
    if (detail) lastError = detail;
    logger?.info('socket state', { socket: name, state: next, detail });
    try {
      onState?.(next, detail);
    } catch (err) {
      logger?.error('socket onState failed', { socket: name, error: err.message });
    }
  }

  function send(payload) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    return true;
  }

  function startWatchdog() {
    stopWatchdog();
    watchdogTimer = setInterval(() => {
      if (state !== 'open') return;
      if (lastMessageAt && Date.now() - lastMessageAt > watchdogMs) {
        setState('stalled', `no message for ${Math.round((Date.now() - lastMessageAt) / 1000)}s`);
        try {
          socket?.terminate();
        } catch {
          /* already gone */
        }
      }
    }, 5_000);
    watchdogTimer.unref?.();
  }

  function stopWatchdog() {
    if (watchdogTimer) clearInterval(watchdogTimer);
    watchdogTimer = null;
  }

  function scheduleReconnect() {
    if (closedByUser || reconnectTimer) return;
    const delay = BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length - 1)];
    attempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
    reconnectTimer.unref?.();
  }

  function connect() {
    if (closedByUser) return;
    setState(attempts === 0 ? 'connecting' : 'reconnecting');
    const options = { handshakeTimeout: 15_000 };
    if (proxyUrl) options.agent = new HttpsProxyAgent(proxyUrl);
    try {
      socket = new WebSocket(url, options);
    } catch (err) {
      setState('error', err.message);
      scheduleReconnect();
      return;
    }

    socket.on('open', () => {
      connectedAt = Date.now();
      lastMessageAt = Date.now();
      setState('open');
      if (heartbeat) send({ type: 'enable_heartbeat' });
      try {
        onOpen?.(api);
      } catch (err) {
        logger?.error('socket onOpen failed', { socket: name, error: err.message });
      }
      startWatchdog();
    });

    socket.on('message', (buffer) => {
      messages += 1;
      lastMessageAt = Date.now();
      let message;
      try {
        message = JSON.parse(buffer.toString());
      } catch {
        return;
      }
      if (message?.type === 'heartbeat') return;
      try {
        onMessage?.(message, api);
      } catch (err) {
        logger?.error('socket onMessage failed', { socket: name, error: err.message });
      }
    });

    socket.on('error', (err) => {
      lastError = err.message;
      logger?.warn('socket error', { socket: name, error: err.message });
    });

    socket.on('unexpected-response', (_req, res) => {
      lastError = `http_${res.statusCode}`;
      logger?.warn('socket upgrade rejected', { socket: name, status: res.statusCode });
    });

    socket.on('close', (code, reason) => {
      stopWatchdog();
      setState('closed', code ? `close_${code}${reason?.length ? `: ${reason}` : ''}` : null);
      if (!closedByUser) scheduleReconnect();
    });
  }

  function close() {
    closedByUser = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    stopWatchdog();
    try {
      socket?.close(1000);
    } catch {
      /* already closed */
    }
    socket = null;
    setState('closed');
  }

  return Object.assign(api, {
    connect() {
      closedByUser = false;
      connect();
      return api;
    },
  });
}
