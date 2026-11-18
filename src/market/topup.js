import { backfillRange, RESOLUTION_SECONDS } from './candles.js';

const PRICE_SERIES = [{ resolution: '15m' }, { resolution: '1h' }];
const PERP_EXTRAS = ['FUNDING:', 'MARK:', 'OI:'];

/**
 * Incremental candle top-up.
 *
 * Only requests a series when a bar after the last stored one has actually closed; the
 * 5-minute scheduler tick therefore makes roughly one request per series per bar period,
 * not 500+ requests every tick. The manual/backfill path remains available for a full
 * history rebuild.
 */
export function createCandleTopUp({ client, repo, logger = null }) {
  let running = false;

  async function run({ candidates = [], now = Date.now() } = {}) {
    if (running) return { at: now, ran: false, skipped: 'already_running' };
    running = true;
    const startedAt = Date.now();
    const summary = {
      at: startedAt,
      ran: true,
      symbols: 0,
      series: 0,
      requests: 0,
      rows: 0,
      skipped: 0,
      errors: 0,
      durationMs: 0,
    };
    try {
      for (const product of candidates) {
        summary.symbols += 1;
        const series = PRICE_SERIES.map((entry) => ({
          symbol: product.symbol,
          resolution: entry.resolution,
        }));
        if (product.market_type === 'perp') {
          for (const prefix of PERP_EXTRAS) {
            series.push({ symbol: `${prefix}${product.symbol}`, resolution: '1h' });
          }
        }

        for (const item of series) {
          summary.series += 1;
          const last = repo.latestCandleTs(item.symbol, item.resolution);
          const intervalMs = RESOLUTION_SECONDS[item.resolution] * 1000;
          // `last` is the open time of the last stored bar. The next bar closes at
          // `last + 2 * interval`; until then there is nothing new to store.
          if (!last || last + 2 * intervalMs > now) {
            summary.skipped += 1;
            continue;
          }
          try {
            const result = await backfillRange({
              client,
              repo,
              symbol: item.symbol,
              resolution: item.resolution,
              startMs: last,
              endMs: now,
              now,
            });
            summary.requests += result.requests;
            summary.rows += result.inserted;
          } catch (err) {
            summary.errors += 1;
            logger?.warn?.('candle top-up failed', {
              symbol: item.symbol,
              resolution: item.resolution,
              error: err.code || err.message,
            });
          }
        }
      }
    } finally {
      running = false;
      summary.durationMs = Date.now() - startedAt;
    }
    return summary;
  }

  return { run, isRunning: () => running };
}
