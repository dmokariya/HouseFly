import { createSocketClient } from './socket.js';

export const DELTA_PUBLIC_WS = 'wss://public-socket.india.delta.exchange';

/**
 * Public market-data socket. Channel names differ across Delta doc versions
 * (`ticker` on the public endpoint; `v2/ticker` is rejected). Subscriptions can grow
 * dynamically as positions open.
 */
export function createPublicSocket({ proxyUrl = '', logger = null, channels = [], notifier = null } = {}) {
  const state = {
    subscriptions: null,
    rejected: [],
    lastTicker: null,
    lastType: null,
    types: {},
    tickers: new Map(),
  };
  const symbols = new Set();
  for (const channel of channels) {
    for (const symbol of channel.symbols || []) if (symbol !== 'all') symbols.add(symbol);
  }

  function subscribePayload() {
    return {
      type: 'subscribe',
      payload: { channels: [{ name: 'ticker', symbols: [...symbols] }] },
    };
  }

  const client = createSocketClient({
    name: 'public',
    url: DELTA_PUBLIC_WS,
    proxyUrl,
    logger,
    onOpen(socket) {
      if (symbols.size) socket.send(subscribePayload());
    },
    onMessage(message) {      const type = message?.type || 'unknown';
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
        const rows = Array.isArray(message.d) ? message.d : [message];
        for (const row of rows) {
          const symbol = row.s || row.symbol;
          if (!symbol) continue;
          const ticker = {
            symbol,
            markPrice: row.m ?? row.mark_price ?? null,
            price: Array.isArray(row.ohlc) ? row.ohlc[3] : row.close ?? null,
            at: Date.now(),
          };
          state.tickers.set(symbol, ticker);
          state.lastTicker = ticker;
        }
        state.tickerUpdates = (state.tickerUpdates || 0) + 1;
      }
    },
    onState(state, detail) {
      if (state === 'stalled' || state === 'error') {
        void notifier?.notify({
          severity: 'warning',
          category: 'connectivity',
          title: `Public WebSocket ${state}`,
          body: detail || 'connection problem',
          dedupeKey: `ws-public-${state}`,
        });
      }
    },
  });

  return {
    connect: () => client.connect(),
    close: () => client.close(),
    subscribeTickers: (list) => {
      let added = false;
      for (const symbol of list || []) {
        if (symbol && symbol !== 'all' && !symbols.has(symbol)) {
          symbols.add(symbol);
          added = true;
        }
      }
      if (added && client.state === 'open') client.send(subscribePayload());
      return [...symbols];
    },
    getTicker: (symbol) => state.tickers.get(symbol) || null,
    snapshot: () => ({
      ...client.snapshot(),
      subscriptions: state.subscriptions,
      rejected: state.rejected,
      lastTicker: state.lastTicker,
      lastType: state.lastType,
      types: state.types,
      subscribedSymbols: [...symbols],
      tickerCount: state.tickers.size,
    }),
  };
}
