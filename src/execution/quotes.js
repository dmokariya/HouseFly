/**
 * Price provider for paper fills and position management.
 * Preference: live WebSocket ticker → latest stored ticker snapshot.
 */
export function createQuoteProvider({ repos, connections, costs }) {
  function getQuote(symbol) {
    const ws = connections?.getTicker?.(symbol) || null;
    const ticker = repos.market.getTicker(symbol) || null;
    const mid = ws?.price || ticker?.price || ticker?.mark_price;
    if (!Number.isFinite(mid) || mid <= 0) return null;
    const marketType = ticker?.symbol?.endsWith('_INR') ? 'spot' : 'perp';
    const observed =
      ticker?.best_bid && ticker?.best_ask
        ? ((ticker.best_ask - ticker.best_bid) / mid) * 10_000
        : null;
    const spreadBps = observed ?? costs[marketType]?.spread_bps_fallback ?? 5;
    const half = (spreadBps / 2 / 10_000) * mid;
    return {
      symbol,
      mid,
      bid: ticker?.best_bid && ticker.best_bid > 0 ? ticker.best_bid : mid - half,
      ask: ticker?.best_ask && ticker.best_ask > 0 ? ticker.best_ask : mid + half,
      bidSize: ticker?.bid_size ?? null,
      askSize: ticker?.ask_size ?? null,
      source: ws ? 'ws' : 'snapshot',
      ts: ws?.at || ticker?.ts || null,
    };
  }

  return { getQuote };
}
