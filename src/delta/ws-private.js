import crypto from 'node:crypto';
import { createSocketClient } from './socket.js';

export const DELTA_PRIVATE_WS = 'wss://socket.india.delta.exchange';

function wsSignature(secret, timestamp) {
  return crypto.createHmac('sha256', secret).update(`GET${timestamp}/live`).digest('hex');
}

/**
 * Private account socket: key-auth, then subscriptions to orders, positions,
 * user_trades and margins. Snapshots and sequence numbers are handled by the
 * reconciler in M6; this milestone proves transport, auth and delivery.
 */
export function createPrivateSocket({
  apiKey,
  apiSecret,
  proxyUrl = '',
  logger = null,
  notifier = null,
  channels = [
    { name: 'orders', symbols: ['all'] },
    { name: 'positions', symbols: ['all'] },
    { name: 'user_trades', symbols: ['all'] },
    { name: 'margins', symbols: ['all'] },
  ],
} = {}) {
  const state = {
    authenticated: false,
    authError: null,
    subscriptions: null,
    rejected: [],
    types: {},
  };

  if (!apiKey || !apiSecret) {
    return {
      connect: () => null,
      close: () => null,
      snapshot: () => ({ name: 'private', state: 'disabled', authenticated: false, ...state }),
    };
  }

  const client = createSocketClient({
    name: 'private',
    url: DELTA_PRIVATE_WS,
    proxyUrl,
    logger,
    onOpen(socket) {
      const timestamp = String(Math.floor(Date.now() / 1000));
      socket.send({
        type: 'key-auth',
        payload: {
          'api-key': apiKey,
          signature: wsSignature(apiSecret, timestamp),
          timestamp: Number(timestamp),
        },
      });
    },
    onMessage(message, socket) {      const type = message?.type || 'unknown';
      state.types[type] = (state.types[type] || 0) + 1;
      if (type === 'key-auth') {
        state.authenticated = message.success === true;
        if (state.authenticated) {
          socket.send({ type: 'subscribe', payload: { channels } });
        } else {
          state.authError = message.status || message.message || 'auth_failed';
        }
        return;
      }
      if (type === 'subscriptions') {
        state.subscriptions = Array.isArray(message.channels)
          ? message.channels.map((channel) => ({
              name: channel.name,
              symbols: channel.symbols || [],
              error: channel.error || null,
            }))
          : null;
        state.rejected = (state.subscriptions || []).filter((c) => c.error).map((c) => c.name);
      }
    },
    onState(state, detail) {
      if (state === 'stalled' || state === 'error') {
        void notifier?.notify({
          severity: 'warning',
          category: 'connectivity',
          title: `Private WebSocket ${state}`,
          body: detail || 'connection problem',
          dedupeKey: `ws-private-${state}`,
        });
      }
    },
  });

  return {
    connect: () => client.connect(),
    close: () => client.close(),
    snapshot: () => ({ ...client.snapshot(), ...state }),
  };
}
