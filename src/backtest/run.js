import Database from 'better-sqlite3';
import { loadConfig } from '../config.js';
import { STRATEGIES, getStrategy, validateRegistry } from '../strategies/registry.js';
import { aggregateCandles } from '../strategies/lib.js';
import { atr } from '../market/indicators.js';
import { createCostModel } from './costs.js';
import { simulateStrategy } from './engine.js';
import { generateGrid, selectBest } from './optimizer.js';
import {
  attachWalkForward,
  buildFolds,
  computeMetrics,
  evaluateGates,
} from './metrics.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

function readCandles(db, symbol, resolution, limit) {
  return db
    .prepare(
      'SELECT ts, open, high, low, close, volume FROM candles WHERE symbol = ? AND resolution = ? ORDER BY ts DESC LIMIT ?',
    )
    .all(symbol, resolution, limit)
    .reverse();
}

function loadSeries(db, symbol) {
  const fifteen = readCandles(db, symbol, '15m', 40_000);
  const hourly = readCandles(db, symbol, '1h', 12_000);
  if (!hourly.length) return null;
  const fundingRows = readCandles(db, `FUNDING:${symbol}`, '1h', 12_000).map((candle) => ({
    ts: candle.ts,
    value: candle.close,
  }));
  return {
    candles: {
      '15m': fifteen,
      '1h': hourly,
      '4h': aggregateCandles(hourly, 4 * HOUR),
      '1d': aggregateCandles(hourly, DAY),
    },
    funding: fundingRows.length ? fundingRows : null,
    regimes: null,
    crossSections: [],
  };
}

function buildCrossSections({ seriesBySymbol, symbols, startMs, endMs }) {
  const snapshots = [];
  const firstDay = Math.ceil(startMs / DAY) * DAY;
  for (let ts = firstDay; ts <= endMs; ts += DAY) {
    const rows = [];
    for (const symbol of symbols) {
      const series = seriesBySymbol.get(symbol);
      if (!series) continue;
      const hourly = series.candles['1h'];
      let index = -1;
      for (let i = hourly.length - 1; i >= 0; i -= 1) {
        if (hourly[i].ts <= ts) {
          index = i;
          break;
        }
      }
      if (index < 721) continue;
      const closes = hourly.slice(0, index + 1).map((candle) => candle.close);
      const latest = closes[closes.length - 1];
      const close30 = closes[closes.length - 721];
      const close5 = closes[closes.length - 121];
      if (!close30 || !close5) continue;
      const returns = [];
      for (let i = closes.length - 720; i < closes.length; i += 1) {
        returns.push(Math.log(closes[i] / closes[i - 1]));
      }
      const avg = returns.reduce((sum, value) => sum + value, 0) / returns.length;
      const variance =
        returns.reduce((sum, value) => sum + (value - avg) ** 2, 0) / returns.length;
      const vol30 = Math.sqrt(variance) * Math.sqrt(720) * 100;
      const atrValue = atr(hourly.slice(0, index + 1), 14)[index];
      rows.push({
        symbol,
        return30: (latest / close30 - 1) * 100,
        return5: (latest / close5 - 1) * 100,
        vol30,
        atr: atrValue,
        close: latest,
      });
    }
    if (rows.length >= 10) snapshots.push({ ts, rows });
  }
  return snapshots;
}

/**
 * A deliberately simple portfolio pass. Trades are generated independently per
 * (strategy, symbol) at fixed risk; this filters the chronological book against the
 * approved concurrency and allocation caps so the reported DD/exposure is not a
 * 2%-risk-per-trade fiction. Correlation clusters are still not modelled.
 */
function applyPortfolioConstraints(trades, risk) {
  const accepted = [];
  const openByMarket = { perp: [], spot: [] };
  const sorted = [...trades].sort(
    (a, b) => a.entry_ts - b.entry_ts || a.exit_ts - b.exit_ts,
  );
  const notional = (trade) => Number(trade.notional) || 0;
  const sum = (list) => list.reduce((total, trade) => total + notional(trade), 0);
  for (const trade of sorted) {
    const market = trade.market_type === 'spot' ? 'spot' : 'perp';
    openByMarket[market] = openByMarket[market].filter((open) => open.exit_ts > trade.entry_ts);
    const equity = market === 'spot' ? risk.spotEquity : risk.perpEquity;
    const value = notional(trade);
    if (openByMarket[market].length >= risk.maxConcurrentPositions) continue;
    if (sum(openByMarket[market]) + value > equity * (risk.maxCapitalAllocationPct / 100)) continue;
    if (
      sum(openByMarket[market].filter((open) => open.strategy_id === trade.strategy_id)) + value >
      equity * (risk.maxStrategyAllocationPct / 100)
    ) {
      continue;
    }
    if (
      sum(openByMarket[market].filter((open) => open.symbol === trade.symbol)) + value >
      equity * (risk.maxInstrumentExposurePct / 100)
    ) {
      continue;
    }
    openByMarket[market].push(trade);
    accepted.push(trade);
  }
  return accepted;
}

function buildReport({ options, symbols, cells, trades, summary, folds }) {
  const lines = [];
  lines.push('# HOUSEFLY backtest diagnostics');
  lines.push('');
  lines.push(`Generated: ${new Date(summary.runAt).toISOString()}`);
  lines.push('');
  lines.push('## Run');
  lines.push('');
  lines.push(`- Days: ${options.days}`);
  lines.push(`- Symbols: ${symbols.length} (${symbols.join(', ')})`);
  if (summary.fundingMissing?.length) {
    lines.push(
      `- Skipped for missing funding history: ${summary.fundingMissing.join(', ')}`,
    );
  }
  lines.push(`- Strategies: ${options.strategies?.length || STRATEGIES.length}`);
  lines.push(`- Trades: ${trades.length}; end-of-data exits: ${summary.endOfDataTrades || 0}`);
  lines.push(
    `- Cells: ${cells.length}; regime-eligible: ${summary.regimeEligible}; live-eligible: ${summary.liveEligible}`,
  );
  lines.push(
    `- Data: ${new Date(summary.dataStart).toISOString()} → ${new Date(summary.dataEnd).toISOString()}`,
  );
  lines.push(
    `- Holdout: reserved from ${new Date(summary.holdoutStart).toISOString()} (${summary.holdoutDays} days); never used for selection`,
  );
  lines.push('');
  lines.push('## Costs and assumptions');
  lines.push('');
  lines.push('- Fees: product taker rate per fill; a missing fee uses a conservative fallback, never zero.');
  lines.push(
    '- Spread and slippage: recorded separately per trade; observed spread with fallback. Friction multiples are shown at 1x, 2x and 3x spread/slippage stress.',
  );
  lines.push(
    '- No market-impact model: historical L2 is unavailable; spread and slippage are flat bps and capacity is not claimed.',
  );
  lines.push('- Latency: entry at the next bar open; stop-first when a bar touches stop and target; gaps through a stop fill at the bar open.');
  lines.push('- Partial fills: capped at displayed L1 depth (current snapshot, not historical depth).');
  lines.push('- Liquidation: perps only; trades whose stop sits inside the liquidation buffer are rejected.');
  lines.push('- **Funding included** from Delta first-party `FUNDING:` candles: values are percent per funding interval, converted to a fraction and charged at each product interval (long pays positive funding; short receives).');
  lines.push('- Spot TDS not modelled (user decision). Spot is long-only.');
  lines.push('- Current product list and current universe are used (survivorship bias); gates are conservative.');
  lines.push('');
  lines.push('## Live gates');
  lines.push('');
  lines.push('A cell must have ≥100 trades, positive expectancy and LCB, friction multiple ≥3, PF ≥1.2, drawdown ≤20%, consistency ≥0.5, stability ≥0.5, and a regime the strategy is allowed to trade.');
  lines.push('');
  if (!cells.some((cell) => !cell.gated)) {
    lines.push(
      `**No cell qualifies for paper promotion in this run.** The honest denominator is ${summary.regimeEligible} regime-eligible cells, not ${cells.length}; this is a valid outcome, not an error.`,
    );
    lines.push('');
  }
  lines.push('| Strategy | Market | Regime | N | Win% | PF | Net | Exp | DD% | M1x | M2x | M3x | LCB | Stability | Portfolio net | Verdict |');
  lines.push('|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|');
  const sorted = [...cells].sort((a, b) => (b.expectancy ?? -Infinity) - (a.expectancy ?? -Infinity));
  for (const cell of sorted.slice(0, 80)) {
    lines.push(
      `| ${cell.strategy_id}@${cell.version || '1.0.0'} | ${cell.market_type} | ${cell.regime} | ${cell.trades} | ${cell.winRate === null ? '—' : (cell.winRate * 100).toFixed(1)} | ${cell.profitFactor === null ? '—' : cell.profitFactor.toFixed(2)} | ${cell.netPnl === null ? '—' : cell.netPnl.toFixed(2)} | ${cell.expectancy === null ? '—' : cell.expectancy.toFixed(2)} | ${cell.maxDDPct === null ? '—' : cell.maxDDPct.toFixed(1)} | ${cell.stress['1x'].frictionMultiple === null ? '—' : cell.stress['1x'].frictionMultiple.toFixed(2)} | ${cell.stress['2x'].frictionMultiple === null ? '—' : cell.stress['2x'].frictionMultiple.toFixed(2)} | ${cell.stress['3x'].frictionMultiple === null ? '—' : cell.stress['3x'].frictionMultiple.toFixed(2)} | ${cell.lcb === null ? '—' : cell.lcb.toFixed(2)} | ${cell.stability === null ? '—' : cell.stability.toFixed(2)} | ${cell.portfolio.netPnl === null ? '—' : cell.portfolio.netPnl.toFixed(2)} | ${cell.gated ? `gated: ${cell.gateReasons.join(', ')}` : 'PAPER-ELIGIBLE'} |`,
    );
  }
  lines.push('');
  lines.push('## Gate failure overview');
  lines.push('');
  const reasonCounts = new Map();
  for (const cell of cells) {
    for (const reason of cell.gateReasons) {
      reasonCounts.set(reason, (reasonCounts.get(reason) || 0) + 1);
    }
  }
  if (reasonCounts.size) {
    lines.push('| Reason | Cells |');
    lines.push('|---|---:|');
    for (const [reason, count] of [...reasonCounts.entries()].sort((a, b) => b[1] - a[1])) {
      lines.push(`| ${reason} | ${count} |`);
    }
  } else {
    lines.push('No gate failures.');
  }
  lines.push('');
  lines.push('## Strategy summary');
  lines.push('');
  lines.push('| Strategy | Market | Trades | Trades/day | Win% | Payoff | Stop% | Quick-stop% | Net | Expectancy | Fees | Spread | Slippage | Funding |');
  lines.push('|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const row of summary.strategyStats) {
    lines.push(
      `| ${row.strategy_id} | ${row.market_type} | ${row.trades} | ${row.tradesPerDay === null ? '—' : row.tradesPerDay.toFixed(2)} | ${row.winRate === null ? '—' : (row.winRate * 100).toFixed(1)} | ${row.payoff === null ? '—' : row.payoff.toFixed(2)} | ${row.stopRate === null ? '—' : (row.stopRate * 100).toFixed(1)} | ${row.quickStopRate === null ? '—' : (row.quickStopRate * 100).toFixed(1)} | ${row.netPnl === null ? '—' : row.netPnl.toFixed(2)} | ${row.expectancy === null ? '—' : row.expectancy.toFixed(2)} | ${row.fees === null ? '—' : row.fees.toFixed(2)} | ${row.spreadCost === null ? '—' : row.spreadCost.toFixed(2)} | ${row.slippageCost === null ? '—' : row.slippageCost.toFixed(2)} | ${row.fundingCost === null ? '—' : row.fundingCost.toFixed(2)} |`,
    );
  }
  lines.push('');
  lines.push('## Cost totals');
  lines.push('');
  const totals = trades.reduce(
    (acc, trade) => ({
      fees: acc.fees + trade.fees,
      spread: acc.spread + trade.spread_cost,
      slippage: acc.slippage + trade.slippage_cost,
      funding: acc.funding + (trade.funding_cost || 0),
      gross: acc.gross + trade.gross_pnl,
      net: acc.net + trade.net_pnl,
    }),
    { fees: 0, spread: 0, slippage: 0, funding: 0, gross: 0, net: 0 },
  );
  lines.push(`- Gross P&L: ${totals.gross.toFixed(2)}`);
  lines.push(`- Fees: ${totals.fees.toFixed(2)}`);
  lines.push(`- Spread: ${totals.spread.toFixed(2)}`);
  lines.push(`- Slippage: ${totals.slippage.toFixed(2)}`);
  lines.push(`- Funding: ${totals.funding.toFixed(2)} (percent per interval)`);
  lines.push(`- Net P&L: ${totals.net.toFixed(2)}`);
  if (!summary.tdsModelled) {
    lines.push(
      '- Spot TDS is not modelled. A 1% TDS on sell proceeds would reduce spot net P&L further; treat spot results as pre-TDS.',
    );
  }
  lines.push('');
  lines.push('## Evidence quality flags');
  lines.push('');
  if (summary.feeFallbackSymbols.length) {
    lines.push(
      `- Missing taker fee replaced by a conservative fallback for: ${summary.feeFallbackSymbols.join(', ')}.`,
    );
  }
  if (summary.allowGatedPaper) {
    lines.push(
      '- **HOUSEFLY_ALLOW_GATED_PAPER is enabled.** This run is not evidence-bearing for the paper gate.',
    );
  }
  lines.push(
    `- Universe-filtered trades: ${summary.universeEligibleTrades} of ${trades.length}. The backtest deliberately includes ineligible perps; the cell table is standalone evidence, not a live-universe book.`,
  );
  lines.push('');
  lines.push('## Universe-filter sensitivity');
  lines.push('');
  lines.push('| Strategy | Market | Regime | All N | All net | Eligible N | Eligible net | Eligible M |');
  lines.push('|---|---|---|---:|---:|---:|---:|---:|');
  for (const cell of sorted.filter((row) => row.universeEligible.trades > 0).slice(0, 20)) {
    lines.push(
      `| ${cell.strategy_id} | ${cell.market_type} | ${cell.regime} | ${cell.trades} | ${cell.netPnl === null ? '—' : cell.netPnl.toFixed(2)} | ${cell.universeEligible.trades} | ${cell.universeEligible.netPnl === null ? '—' : cell.universeEligible.netPnl.toFixed(2)} | ${cell.universeEligible.frictionMultiple === null ? '—' : cell.universeEligible.frictionMultiple.toFixed(2)} |`,
    );
  }
  lines.push('');
  lines.push('## Signal rejections');
  lines.push('');
  lines.push('| Reason | Count |');
  lines.push('|---|---:|');
  for (const [reason, count] of Object.entries(summary.rejections || {})) {
    lines.push(`| ${reason} | ${count} |`);
  }
  lines.push('');
  lines.push('## Parameter optimization');
  lines.push('');
  if (summary.optimization?.results?.length) {
    lines.push('The execution overlay (stop ATR, target R:R, time stop) and each strategy\'s declared entry parameters are scanned on a small perp panel. Selection uses the first 120 days (IS); the next 30 days are validation only. Strategy source and version stay unchanged, and nothing is promoted automatically.');
    lines.push(
      `Only ${summary.optimization.results.length} strategies are scanned in this run; the adjusted p-value uses the family trial count (${summary.optimization.trialCount}). Strategies without a parameter scan have no optimizer selection bias, but cell selection across the full run still exists.`,
    );
    lines.push('');
    lines.push('| Strategy | Grid | Trials (family) | Best params | IS exp | Validation exp | Stability | Adj. p | Recommended |');
    lines.push('|---|---:|---:|---|---:|---:|---:|---:|---|');
    for (const row of summary.optimization.results) {
      lines.push(
        `| ${row.strategy_id} | ${row.gridSize} | ${summary.optimization.trialCount || row.gridSize} | ${JSON.stringify(row.best.params)} | ${row.best.isExpectancy === null ? '—' : row.best.isExpectancy.toFixed(2)} | ${row.best.validationExpectancy === null ? '—' : row.best.validationExpectancy.toFixed(2)} | ${row.stability.toFixed(2)} | ${row.best.adjustedP.toFixed(3)} | ${row.recommended ? 'yes' : 'no'} |`,
      );
    }
  } else {
    lines.push('Not run for this report.');
  }
  lines.push('');
  lines.push('## Symbol and direction breakdown');
  lines.push('');
  const bySymbol = new Map();
  for (const trade of trades) {
    const key = `${trade.symbol}|${trade.market_type}|${trade.side}`;
    if (!bySymbol.has(key)) bySymbol.set(key, []);
    bySymbol.get(key).push(trade);
  }
  lines.push('| Symbol | Market | Side | Trades | Net | Win% |');
  lines.push('|---|---|---|---:|---:|---:|');
  for (const [key, group] of bySymbol) {
    const [symbol, market, side] = key.split('|');
    const net = group.reduce((sum, trade) => sum + trade.net_pnl, 0);
    const winRate = group.filter((trade) => trade.net_pnl > 0).length / group.length;
    lines.push(`| ${symbol} | ${market} | ${side} | ${group.length} | ${net.toFixed(2)} | ${(winRate * 100).toFixed(1)} |`);
  }
  lines.push('');
  lines.push('## Portfolio-constrained pass');
  lines.push('');
  lines.push(
    `- Standalone trades: ${trades.length}; accepted after portfolio caps (${summary.portfolioCaps}): ${summary.portfolioTrades}.`,
  );
  lines.push(
    '- The pass enforces concurrency, total allocation, per-strategy and per-instrument notional caps. Correlation clusters and execution slippage from overlap are not modelled.',
  );
  lines.push('');
  lines.push('## Holdout');
  lines.push('');
  lines.push(
    `- Reserved window starts ${new Date(summary.holdoutStart).toISOString()} and is excluded from every selection run.`,
  );
  lines.push(
    '- It has not been evaluated here. A holdout result must be produced by a separate, explicitly approved run and used once.',
  );
  lines.push('');
  lines.push('## Walk-forward folds');
  lines.push('');
  lines.push(
    `Folds: ${folds.length} (IS 120d / purge ${summary.foldPurgeDays}d / validation 30d / purge ${summary.foldPurgeDays}d / OOS 30d, step 60d).`,
  );
  lines.push('');
  lines.push('Cell stability uses the median IS-vs-OOS expectancy stability across folds with trades in both segments. Both segments must be positive; a consistently losing cell scores 0, not 1.');
  lines.push('');
  const detail = sorted.find((cell) => cell.wf?.folds?.length);
  if (detail) {
    lines.push(`Per-fold detail for ${detail.strategy_id}/${detail.regime}/${detail.market_type}:`);
    lines.push('');
    lines.push('| IS start | IS exp | Val exp | OOS exp | Stability |');
    lines.push('|---|---:|---:|---:|---:|');
    for (const fold of detail.wf.folds) {
      lines.push(
        `| ${new Date(fold.fold.isStart).toISOString().slice(0, 10)} | ${fold.is.expectancy === null ? '—' : fold.is.expectancy.toFixed(2)} | ${fold.validation.expectancy === null ? '—' : fold.validation.expectancy.toFixed(2)} | ${fold.oos.expectancy === null ? '—' : fold.oos.expectancy.toFixed(2)} | ${fold.stability === null ? '—' : fold.stability.toFixed(2)} |`,
      );
    }
    lines.push('');
  }
  lines.push('## Interpretation guardrails');
  lines.push('');
  lines.push('- Quick-stop% is the share of stop-outs closed within 3 hours; use it as a false-breakout proxy, not a label.');
  lines.push('- No strategy is promoted by this report. Promotion is an Edge Score decision in M7.');
  lines.push('- A single trade cannot change a verdict.');
  lines.push('- Funding is included from first-party funding candles; spot TDS is still not modelled and is shown as a warning only.');
  lines.push('- Past simulation is not a guarantee of future profit.');
  return lines.join('\n');
}

/**
 * Scans execution parameters on a two-symbol perp panel. Selection uses the first 120 days
 * (IS); the next 30 days are the validation segment. OOS data is never used to choose
 * parameters, and nothing is promoted automatically.
 */
function optimizeParameters({
  strategyIds,
  products,
  seriesBySymbol,
  tickers,
  config,
  risk,
  startMs,
  latencyBars,
  trialCount = 0,
}) {
  const isEnd = startMs + 120 * DAY;
  const validationEnd = isEnd + 30 * DAY;
  const panel = products.filter((product) => product.market_type === 'perp').slice(0, 2);
  const results = [];

  for (const strategyId of strategyIds) {
    const strategy = getStrategy(strategyId);
    const ranges = config.strategyRanges?.[strategyId];
    if (!strategy || !ranges) continue;
    const grid = generateGrid(ranges);
    const pooled = new Map();

    for (const product of panel) {
      const series = seriesBySymbol.get(product.symbol);
      if (!series) continue;
      const model = createCostModel({
        marketType: product.market_type,
        product,
        ticker: tickers.get(product.symbol) || null,
        costs: config.costs,
      });
      for (const params of grid) {
        const key = JSON.stringify(params);
        if (!pooled.has(key)) pooled.set(key, { params, isTrades: [], valTrades: [] });
        const bucket = pooled.get(key);
        const { trades } = simulateStrategy({
          strategy,
          symbol: product.symbol,
          marketType: product.market_type,
          product,
          ticker: tickers.get(product.symbol),
          series,
          model,
          risk,
          tradeParams: params,
          latencyBars,
          startTs: startMs,
          endTs: validationEnd,
        });
        for (const trade of trades) {
          if (trade.entry_ts < isEnd) bucket.isTrades.push(trade);
          else if (trade.entry_ts < validationEnd) bucket.valTrades.push(trade);
        }
      }
    }

    const selection = selectBest({
      candidates: [...pooled.values()].map((bucket) => ({
        params: bucket.params,
        isTrades: bucket.isTrades,
        valTrades: bucket.valTrades,
      })),
      gridSize: grid.length,
      trialCount: trialCount || grid.length,
    });
    if (!selection) continue;
    results.push({
      strategy_id: strategyId,
      gridSize: grid.length,
      panel: panel.map((product) => product.symbol),
      best: selection.best,
      stability: selection.stability,
      recommended: selection.recommended,
    });
  }

  return {
    isEnd,
    validationEnd,
    trialCount: trialCount || 0,
    panel: panel.map((product) => product.symbol),
    results,
  };
}

/**
 * Runs the complete backtest synchronously inside a worker. Reads SQLite read-only.
 */
export function runBacktest({ rootDir, options = {}, onProgress = null }) {
  validateRegistry();
  const config = loadConfig({ rootDir, env: {} });
  const db = new Database(config.paths.dbFile, { readonly: true });
  const startedAt = Date.now();

  const days = Math.min(730, Math.max(30, Number(options.days) || 365));
  // A once-only holdout: the cutoff is supplied by the service and persisted. Selection
  // data ends before it; the reserved window is never re-consumed by later runs.
  const holdoutStart = Number(options.holdoutStart) || Date.now() - 30 * DAY;
  const endMs = Math.min(Date.now(), holdoutStart);
  const startMs = endMs - days * DAY;
  const perpLimit = Math.min(30, Math.max(1, Number(options.perpLimit) || 20));
  const strategyIds = Array.isArray(options.strategies) && options.strategies.length
    ? new Set(options.strategies)
    : null;
  const strategies = STRATEGIES.filter((strategy) => !strategyIds || strategyIds.has(strategy.id));

  const products = db.prepare('SELECT * FROM products WHERE tradeable = 1').all();
  const tickers = new Map(
    db.prepare('SELECT * FROM ticker_snapshots').all().map((ticker) => [ticker.symbol, ticker]),
  );
  const universeTs = db.prepare('SELECT MAX(ts) AS ts FROM universe_scores').get().ts;
  const universe = new Map(
    (universeTs
      ? db.prepare('SELECT * FROM universe_scores WHERE ts = ?').all(universeTs)
      : []
    ).map((row) => [row.symbol, row]),
  );

  const eligibleForCrossSection = products
    .filter((product) => product.market_type === 'perp' && universe.get(product.symbol)?.eligible)
    .map((product) => product.symbol);
  const crossSectionSymbols =
    eligibleForCrossSection.length >= 10
      ? eligibleForCrossSection
      : products
          .filter((product) => product.market_type === 'perp')
          .sort((a, b) => (tickers.get(b.symbol)?.turnover_usd || 0) - (tickers.get(a.symbol)?.turnover_usd || 0))
          .slice(0, Math.max(10, perpLimit))
          .map((product) => product.symbol);

  const perps = products
    .filter((product) => product.market_type === 'perp')
    .sort((a, b) => (tickers.get(b.symbol)?.turnover_usd || 0) - (tickers.get(a.symbol)?.turnover_usd || 0));
  const eligiblePerps = perps.filter((product) => universe.get(product.symbol)?.eligible);
  const perpsForPanel = [
    ...eligiblePerps,
    ...perps.filter((product) => !universe.get(product.symbol)?.eligible),
  ].slice(0, perpLimit);
  const spots = products.filter((product) => product.market_type === 'spot');
  const selectedProducts = [...perpsForPanel, ...spots];

  const seriesBySymbol = new Map();
  const selected = [];
  const fundingMissing = [];
  for (const product of selectedProducts) {
    const series = loadSeries(db, product.symbol);
    if (!series) continue;
    if (series.candles['1h'].length < 300) continue;
    if (product.market_type === 'perp' && (!series.funding || !series.funding.length)) {
      fundingMissing.push(product.symbol);
      continue;
    }
    seriesBySymbol.set(product.symbol, series);
    selected.push(product);
  }

  const crossSections = buildCrossSections({
    seriesBySymbol,
    symbols: crossSectionSymbols.filter((symbol) => seriesBySymbol.has(symbol)),
    startMs,
    endMs,
  });
  for (const series of seriesBySymbol.values()) series.crossSections = crossSections;

  const folds = buildFolds(startMs, endMs);
  const risk = {
    riskPct: config.riskLimits.risk_per_trade_pct,
    maxPositionNotionalPct: config.riskLimits.max_position_notional_pct,
    maxLeverage: config.riskLimits.max_leverage,
    maintenanceMarginRate: 0.005,
    perpEquity: 10_000,
    spotEquity: 100_000,
    maxConcurrentPositions: config.riskLimits.max_concurrent_positions,
    maxCapitalAllocationPct: config.riskLimits.max_capital_allocation_pct,
    maxStrategyAllocationPct: config.riskLimits.max_strategy_allocation_pct,
    maxInstrumentExposurePct: config.riskLimits.max_instrument_exposure_pct,
  };
  const latencyBars = Number(config.costs.latency_bars) || 1;

  const allTrades = [];
  const rejections = {};
  const feeFallbackSymbols = [];
  let processed = 0;
  const total = selected.length * strategies.length;

  for (const product of selected) {
    const series = seriesBySymbol.get(product.symbol);
    const ticker = tickers.get(product.symbol) || null;
    const model = createCostModel({
      marketType: product.market_type,
      product,
      ticker,
      costs: config.costs,
    });
    if (model.feeFallback) feeFallbackSymbols.push(product.symbol);
    for (const strategy of strategies) {
      const { trades, rejections: rejected } = simulateStrategy({
        strategy,
        symbol: product.symbol,
        marketType: product.market_type,
        product,
        ticker,
        series,
        model,
        risk,
        latencyBars,
        startTs: startMs,
        endTs: endMs,
      });
      const universeEligible = universe.get(product.symbol)?.eligible ? 1 : 0;
      for (const trade of trades) trade.universe_eligible = universeEligible;
      allTrades.push(...trades);
      for (const [reason, count] of Object.entries(rejected)) {
        rejections[reason] = (rejections[reason] || 0) + count;
      }
      processed += 1;
      onProgress?.({
        processed,
        total,
        symbol: product.symbol,
        strategy: strategy.id,
        trades: allTrades.length,
      });
    }
  }

  const groups = new Map();
  for (const trade of allTrades) {
    const key = `${trade.strategy_id}|${trade.regime}|${trade.market_type}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(trade);
  }

  const portfolioTrades = applyPortfolioConstraints(allTrades, risk);
  const portfolioGroups = new Map();
  for (const trade of portfolioTrades) {
    const key = `${trade.strategy_id}|${trade.regime}|${trade.market_type}`;
    if (!portfolioGroups.has(key)) portfolioGroups.set(key, []);
    portfolioGroups.get(key).push(trade);
  }

  const cells = [];
  for (const [key, trades] of groups) {
    const [strategyId, regime, marketType] = key.split('|');
    const strategy = getStrategy(strategyId);
    const allocatedCapital = marketType === 'spot' ? 100_000 : 10_000;
    const metrics = computeMetrics(trades, { allocatedCapital });
    const stress2 = computeMetrics(trades, { allocatedCapital, stress: 2 });
    const stress3 = computeMetrics(trades, { allocatedCapital, stress: 3 });
    const universeTrades = trades.filter((trade) => trade.universe_eligible === 1);
    const universeMetrics = universeTrades.length
      ? computeMetrics(universeTrades, { allocatedCapital })
      : null;
    const portfolioMetrics = computeMetrics(portfolioGroups.get(key) || [], { allocatedCapital });
    const wf = attachWalkForward(trades, folds, allocatedCapital);
    const gates = evaluateGates({ metrics, stability: wf.stability, strategy, regime });
    const symbolsCount = {};
    for (const trade of trades) symbolsCount[trade.symbol] = (symbolsCount[trade.symbol] || 0) + 1;
    cells.push({
      strategy_id: strategyId,
      version: strategy.version,
      params: strategy.params,
      market_type: marketType,
      regime,
      ...metrics,
      stability: wf.stability,
      gated: gates.gated,
      gateReasons: gates.reasons,
      wf,
      symbols: symbolsCount,
      stress: {
        '1x': { netPnl: metrics.netPnl, frictionMultiple: metrics.frictionMultiple },
        '2x': { netPnl: stress2.netPnl, frictionMultiple: stress2.frictionMultiple },
        '3x': { netPnl: stress3.netPnl, frictionMultiple: stress3.frictionMultiple },
      },
      universeEligible: universeMetrics
        ? {
            trades: universeMetrics.trades,
            netPnl: universeMetrics.netPnl,
            expectancy: universeMetrics.expectancy,
            frictionMultiple: universeMetrics.frictionMultiple,
          }
        : { trades: 0, netPnl: 0, expectancy: null, frictionMultiple: null },
      portfolio: {
        trades: portfolioMetrics.trades,
        netPnl: portfolioMetrics.netPnl,
        expectancy: portfolioMetrics.expectancy,
        maxDDPct: portfolioMetrics.maxDDPct,
        ruin: portfolioMetrics.ruin,
      },
    });
  }

  const strategyStats = [];
  for (const strategy of strategies) {
    for (const marketType of ['perp', 'spot']) {
      const trades = allTrades.filter(
        (trade) => trade.strategy_id === strategy.id && trade.market_type === marketType,
      );
      if (!trades.length) continue;
      const metrics = computeMetrics(trades, {
        allocatedCapital: marketType === 'spot' ? 100_000 : 10_000,
      });
      strategyStats.push({
        strategy_id: strategy.id,
        market_type: marketType,
        trades: metrics.trades,
        tradesPerDay: days ? metrics.trades / days : null,
        winRate: metrics.winRate,
        netPnl: metrics.netPnl,
        expectancy: metrics.expectancy,
        avgWin: metrics.avgWin,
        avgLoss: metrics.avgLoss,
        payoff: metrics.payoff,
        stopRate: metrics.stopRate,
        quickStopRate: metrics.quickStopRate,
        fees: metrics.fees,
        spreadCost: metrics.spreadCost,
        slippageCost: metrics.slippageCost,
        fundingCost: metrics.fundingCost,
      });
    }
  }

  let optimization = null;
  if (options.optimize !== false) {
    const optimizeIds = Array.isArray(options.optimizeStrategies) && options.optimizeStrategies.length
      ? options.optimizeStrategies
      : ['S01', 'S02', 'S14'];
    const trialCount = optimizeIds.reduce(
      (sum, strategyId) =>
        sum +
        (config.strategyRanges?.[strategyId]
          ? generateGrid(config.strategyRanges[strategyId]).length
          : 0),
      0,
    );
    optimization = optimizeParameters({
      strategyIds: optimizeIds,
      products: selected,
      seriesBySymbol,
      tickers,
      config,
      risk,
      startMs,
      latencyBars,
      trialCount,
    });
  }

  const summary = {
    runAt: Date.now(),
    durationMs: Date.now() - startedAt,
    days,
    dataStart: startMs,
    dataEnd: endMs,
    holdoutStart,
    holdoutDays: Math.max(0, Math.round((Date.now() - holdoutStart) / DAY)),
    foldPurgeDays: folds[0]?.purgeDays ?? 7,
    symbols: selected.map((product) => product.symbol),
    strategies: strategies.map((strategy) => strategy.id),
    trades: allTrades.length,
    endOfDataTrades: allTrades.filter((trade) => trade.exit_reason === 'end_of_data').length,
    cells: cells.length,
    regimeEligible: cells.filter(
      (cell) => !cell.gateReasons.includes('regime_not_allowed_for_live'),
    ).length,
    liveEligible: cells.filter((cell) => !cell.gated).length,
    portfolioTrades: portfolioTrades.length,
    portfolioCaps: 'concurrency, total allocation, per-strategy and per-instrument caps',
    universeEligibleTrades: allTrades.filter((trade) => trade.universe_eligible === 1).length,
    feeFallbackSymbols,
    tdsModelled: Boolean(config.costs.spot?.tds_modelled),
    allowGatedPaper: Boolean(config.runtime?.allowGatedPaper),
    rejections,
    fundingIncluded: true,
    fundingUnit: 'percent_per_interval',
    fundingMissing,
    strategyStats,
    optimization,
  };
  const reportMarkdown = buildReport({
    options: { ...options, days, strategies: summary.strategies },
    symbols: summary.symbols,
    cells,
    trades: allTrades,
    summary,
    folds,
  });
  db.close();

  return {
    summary,
    cells,
    trades: allTrades,
    reportMarkdown,
    folds,
  };
}
