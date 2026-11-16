import { createSocketClient } from './socket.js';

export const DELTA_PUBLIC_WS = 'wss://public-socket.india.delta.exchange';

/**
 * Public market-data socket. Channel names differ across Delta doc versions
 * (`v2/ticker` in the new docs, `ticker` in older samples); the subscription response
 * tells us what was accepted, and it is shown in Health rather than assumed.
 */
export function createPublicSocket({ proxyUrl = '', logger = null, channels = [] } = {}) {
  const state = {
    subscriptions: null,
    rejected: [],
    lastTicker: null,
    lastTyping: null,
    types: {},
  };

  const client = createSocketClient({
    name: 'public',
    url: DELTA_PUBLIC_WS,
    proxyUrl,
    logger,
    onOpen(socket) {
      if (channels.length) socket.send({ type: 'subscribe', payload: { channels } });
    },
    onMessage(message) {
      const type = message?.type || 'unknown';
      state.lastType = type;
      state.types[type] = (state.types[type] || 0) + 1;
      if (type === 'subscriptions') {
        state.subscriptions = Array.isArray(message.channels)
          ? message.channels.map((channel) => ({
              name: channel.name,
              symbols: channel.symbols || [],
              error: channel.error || null,
            }))
          : null;
        state.rejected = (state.subscriptions || []).filter((channel) => channel.error).map((c) => c.name);
      }
      if (type === 'v2/ticker' || type === 'ticker') {
        // Public socket sends a compact payload: { d: [{ s, m, ohlc: [o,h,l,c], ... }], sy, ts }.
        const rows = Array.isArray(message.d) ? message.d : [message];
        const row = rows.find((entry) => entry.s || entry.symbol);
        if (row) {
          const symbol = row.s || row.symbol;
          state.lastTicker = {
            symbol,
            markPrice: row.m ?? row.mark_price ?? null,
            price: Array.isArray(row.ohlc) ? row.ohlc[3] : (row.close ?? null),
            at: Date.now(),
          };
        }
        state.tickerUpdates = (state.tickerUpdates || 0) + 1;
      }
    },
  });

  return {
    connect: () => client.connect(),
    close: () => client.close(),
    snapshot: () => ({ ...client.snapshot(), ...state }),
  };
}
