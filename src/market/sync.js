import { classifyRegime } from '../engine/regime.js';
import { atr } from './indicators.js';
import { normalizeProduct, normalizeTicker } from './products.js';
import { DEFAULT_UNIVERSE, scoreUniverse } from './universe.js';
import { backfillRange, closedCandles } from './candles.js';
import { createCandleTopUp } from './topup.js';

const UNIVERSE_SYNC_KEY = 'universe:last';
const BACKFILL_KEY = 'backfill:last';

export function createMarketSync({ client, repos, logger, universeLimits = DEFAULT_UNIVERSE }) {
  const db = repos.market;
  let backfillJob = null;
  const candleTopUp = createCandleTopUp({ client, repo: db, logger });

  async function fetchAllProducts() {
    const products = [];
    let after = null;
    for (let page = 0; page < 20; page += 1) {
      const res = await client.get('/v2/products', {
        query: { states: 'live', page_size: '500', ...(after ? { after } : {}) },
      });
      const rows = res.data?.result || [];
      products.push(...rows);
      after = res.data?.meta?.after || null;
      if (!after || rows.length === 0) break;
    }
    return products;
  }

  async function refreshProductsAndTickers() {
    const products = await fetchAllProducts();
    const normalized = products.map((product) => normalizeProduct(product));
    db.upsertProducts(normalized);

    const res = await client.get('/v2/tickers', {
      query: { contract_types: 'perpetual_futures,spot' },
    });
    const tickers = (res.data?.result || []).map((ticker) => normalizeTicker(ticker));

    // Spot tickers carry no quotes; L1 comes from the order-book endpoint.
    for (const ticker of tickers.filter((row) => row.symbol.endsWith('_INR'))) {
      try {
        const book = await client.get(`/v2/l2orderbook/${ticker.symbol}`);
        const result = book.data?.result;
        const bid = result?.buy?.[0];
        const ask = result?.sell?.[0];
        if (bid && ask) {
          ticker.best_bid = Number(bid.price);
          ticker.best_ask = Number(ask.price);
          ticker.bid_size = Number(bid.size);
          ticker.ask_size = Number(ask.size);
        }
      } catch (err) {
        logger.warn('spot orderbook failed', { symbol: ticker.symbol, error: err.code || err.message });
      }
    }

    db.upsertTickers(tickers);

    return {
      products: normalized.length,
      tradeable: normalized.filter((product) => product.tradeable).length,
      perps: normalized.filter((product) => product.market_type === 'perp' && product.tradeable).length,
      spot: normalized.filter((product) => product.market_type === 'spot' && product.tradeable).length,
      tickers: tickers.length,
    };
  }

  function candleStats() {
    const stats = new Map();
    for (const product of db.tradeableProducts()) {
      const count = db.candleCount(product.symbol, '1h');
      if (!count) {
        stats.set(product.symbol, { days: 0, atrPct: null });
        continue;
      }
      const candles = closedCandles(db.getCandles(product.symbol, '1h', 200), '1h');
      const atrSeries = atr(candles, 14);
      const lastAtr = atrSeries[atrSeries.length - 1];
      const lastClose = candles[candles.length - 1]?.close;
      stats.set(product.symbol, {
        days: Math.floor(count / 24),
        atrPct: lastAtr && lastClose ? (lastAtr / lastClose) * 100 : null,
      });
    }
    return stats;
  }

  function profitabilityFromLatestBacktest() {
    const run = repos.backtest.latestCompleted();
    if (!run) return { map: new Map(), runId: null };
    const rows = repos.backtest.symbolPerformance(run.id);
    const map = new Map();
    for (const row of rows) {
      map.set(row.symbol, {
        trades: row.trades,
        net_pnl: row.net_pnl,
        expectancy: row.expectancy,
      });
    }
    return { map, runId: run.id };
  }

  function recomputeUniverse() {
    const products = db.tradeableProducts();
    const tickers = new Map(db.listTickers().map((ticker) => [ticker.symbol, ticker]));
    const profit = profitabilityFromLatestBacktest();
    const rows = scoreUniverse({
      products,
      tickers,
      candleStats: candleStats(),
      profitability: profit.map,
      limits: universeLimits,
    });
    const ts = Date.now();
    db.saveUniverse(ts, rows);
    const eligible = rows.filter((row) => row.eligible);
    const summary = {
      ts,
      total: rows.length,
      eligible: eligible.length,
      perpsEligible: eligible.filter((row) => row.market_type === 'perp').length,
      spotEligible: eligible.filter((row) => row.market_type === 'spot').length,
      profitabilityRunId: profit.runId,
      profitabilitySymbols: profit.map.size,
    };
    db.setSyncState(UNIVERSE_SYNC_KEY, summary);
    return summary;
  }

  async function computeRegimes() {
    const { rows } = db.latestUniverse();
    const targets = rows.filter((row) => row.eligible);
    const saved = [];
    const skipped = [];
    for (const target of targets) {
      const candles = closedCandles(db.getCandles(target.symbol, '1h', 250), '1h');
      if (candles.length < 60) {
        skipped.push({ symbol: target.symbol, reason: 'insufficient_history' });
        continue;
      }
      const classification = classifyRegime(candles);
      const candleTs = candles[candles.length - 1].ts;
      const existing = db.getRegime(target.symbol);
      if (existing && existing.ts >= candleTs) continue;
      saved.push({
        symbol: target.symbol,
        regime: classification.regime,
        confidence: classification.confidence,
        inputs: classification.inputs,
        ts: candleTs,
      });
    }
    if (saved.length) db.saveRegimes(saved);
    return { classified: saved.length, skipped: skipped.length };
  }

  async function refreshAll() {
    const counts = await refreshProductsAndTickers();
    const universe = recomputeUniverse();
    const regimes = await computeRegimes();
    const summary = { at: Date.now(), counts, universe, regimes };
    db.setSyncState('market:last_refresh', summary);
    logger.info('market refresh', summary);
    return summary;
  }

  function candidatesForBackfill(maxPerps) {
    const products = db.tradeableProducts();
    const tickers = new Map(db.listTickers().map((ticker) => [ticker.symbol, ticker]));
    const perps = products
      .filter((product) => product.market_type === 'perp')
      .sort((a, b) => (tickers.get(b.symbol)?.turnover_usd || 0) - (tickers.get(a.symbol)?.turnover_usd || 0))
      .slice(0, maxPerps);
    const spot = products.filter((product) => product.market_type === 'spot');
    return [...perps, ...spot];
  }

  async function runBackfill({ days = 365, maxPerps = 60 } = {}) {
    const startedAt = Date.now();
    backfillJob = {
      running: true,
      startedAt,
      days,
      total: 0,
      done: 0,
      current: null,
      results: [],
      error: null,
    };
    try {
      await refreshProductsAndTickers();
      const candidates = candidatesForBackfill(maxPerps);
      backfillJob.total = candidates.length;
      const endMs = Date.now();
      const startMs = endMs - Math.max(30, days) * 86_400_000;

      for (const product of candidates) {
        backfillJob.current = product.symbol;
        try {
          const fifteen = await backfillRange({
            client,
            repo: db,
            symbol: product.symbol,
            resolution: '15m',
            startMs,
            endMs,
          });
          const hourly = await backfillRange({
            client,
            repo: db,
            symbol: product.symbol,
            resolution: '1h',
            startMs,
            endMs,
          });
          const extras = [];
          if (product.market_type === 'perp') {
            for (const prefix of ['FUNDING:', 'MARK:', 'OI:']) {
              extras.push(
                await backfillRange({
                  client,
                  repo: db,
                  symbol: `${prefix}${product.symbol}`,
                  resolution: '1h',
                  startMs,
                  endMs,
                }),
              );
            }
          }
          backfillJob.results.push({ symbol: product.symbol, fifteen, hourly, extras });
        } catch (err) {
          backfillJob.results.push({ symbol: product.symbol, error: err.code || err.message });
          logger.warn('backfill failed for symbol', { symbol: product.symbol, error: err.code || err.message });
        }
        backfillJob.done += 1;
        db.setSyncState(BACKFILL_KEY, {
          running: true,
          startedAt,
          total: backfillJob.total,
          done: backfillJob.done,
          current: backfillJob.current,
        });
      }

      recomputeUniverse();
      await computeRegimes();
      backfillJob.running = false;
      backfillJob.finishedAt = Date.now();
      backfillJob.universe = db.getSyncState(UNIVERSE_SYNC_KEY);
      db.setSyncState(BACKFILL_KEY, {
        running: false,
        startedAt,
        finishedAt: backfillJob.finishedAt,
        total: backfillJob.total,
        done: backfillJob.done,
      });
      logger.info('backfill complete', {
        symbols: backfillJob.total,
        durationMs: backfillJob.finishedAt - startedAt,
      });
    } catch (err) {
      backfillJob.running = false;
      backfillJob.error = err.code || err.message;
      backfillJob.finishedAt = Date.now();
      db.setSyncState(BACKFILL_KEY, {
        running: false,
        error: backfillJob.error,
        finishedAt: backfillJob.finishedAt,
      });
      logger.error('backfill failed', { error: backfillJob.error });
    }
    return backfillJob;
  }

  function startBackfill(options) {
    if (backfillJob?.running) return { started: false, job: backfillJob };
    runBackfill(options).catch(() => {});
    return { started: true, job: backfillJob };
  }

  function backfillStatus() {
    return backfillJob || db.getSyncState(BACKFILL_KEY);
  }

  /**
   * Gap-only top-up for the scheduled task. A manual backfill still owns full-history
   * rebuilds; this only advances each series to the next closed bar.
   */
  async function topUpCandles({ maxPerps = 100, now = Date.now() } = {}) {
    if (backfillJob?.running) return { at: now, ran: false, skipped: 'backfill_running' };
    const candidates = candidatesForBackfill(maxPerps);
    const summary = await candleTopUp.run({ candidates, now });
    if (summary.ran) {
      db.setSyncState('candles:last_topup', summary);
      if (summary.requests > 0) logger.info('candle top-up', summary);
    }
    return summary;
  }

  function candleTopUpStatus() {
    return db.getSyncState('candles:last_topup');
  }

  function marketView(marketType = null) {
    const universe = db.latestUniverse(marketType);
    const tickers = new Map(db.listTickers().map((ticker) => [ticker.symbol, ticker]));
    const products = new Map(db.listProducts().map((product) => [product.symbol, product]));
    const regimes = new Map(db.latestRegimes().map((regime) => [regime.symbol, regime]));
    return {
      ts: universe.ts,
      rows: universe.rows.map((row) => {
        const ticker = tickers.get(row.symbol) || {};
        const product = products.get(row.symbol) || {};
        const regime = regimes.get(row.symbol) || null;
        return {
          ...row,
          ticker: {
            price: ticker.price,
            change24hPct:
              ticker.price && ticker.open24h ? ((ticker.price - ticker.open24h) / ticker.open24h) * 100 : null,
            turnover: ticker.turnover_usd,
            turnoverInr: ticker.turnover_inr,
            volume: ticker.volume,
            fundingRate: ticker.funding_rate,
            oi: ticker.oi,
            oiValue: ticker.oi_value,
            spotPrice: ticker.spot_price,
            bestBid: ticker.best_bid,
            bestAsk: ticker.best_ask,
            bidSize: ticker.bid_size,
            askSize: ticker.ask_size,
            ts: ticker.ts,
          },
          product: {
            description: product.description,
            takerFee: product.taker_fee,
            makerFee: product.maker_fee,
            tickSize: product.tick_size,
            contractValue: product.contract_value,
            contractUnit: product.contract_unit_currency,
            initialMargin: product.initial_margin,
            maintenanceMargin: product.maintenance_margin,
            quote: product.quote_asset,
          },
          regime: regime
            ? { regime: regime.regime, confidence: regime.confidence, ts: regime.ts }
            : null,
        };
      }),
    };
  }

  return {
    refreshProductsAndTickers,
    recomputeUniverse,
    computeRegimes,
    refreshAll,
    runBackfill,
    startBackfill,
    backfillStatus,
    topUpCandles,
    candleTopUpStatus,
    marketView,
    candidatesForBackfill,
  };
}
