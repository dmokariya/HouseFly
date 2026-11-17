/**
 * Dynamic universe scoring. Every inclusion/exclusion records the metric and threshold
 * that caused it. Weights and gates come from config/universe.json (approved).
 */

export const DEFAULT_UNIVERSE = {
  weights: {
    liquidity: 0.3,
    spread: 0.18,
    fee: 0.12,
    volatility: 0.14,
    funding: 0.08,
    history: 0.05,
    profitability: 0.13,
  },
  perp: {
    max_eligible: 40,
    watch: 60,
    min_turnover_usd_24h: 200_000,
    max_spread_bps: 15,
    min_depth_usd: 500,
    max_round_trip_fee_bps: 10,
    max_funding_bps_per_8h: 15,
    min_history_days: 14,
    min_eligible_turnover_usd: 500_000,
    max_eligible_spread_bps: 10,
    min_eligible_history_days: 30,
  },
  spot: {
    max_eligible: 50,
    min_turnover_inr_24h: 200_000,
    max_spread_bps: 75,
    min_depth_inr: 100_000,
    max_fee_bps_per_side: 10,
    min_history_days: 14,
    min_eligible_turnover_inr: 200_000,
    max_eligible_spread_bps: 75,
    min_eligible_history_days: 30,
  },
  volatility_target_pct: 1.5,
};

const clamp01 = (value) => Math.min(1, Math.max(0, value));

function spreadBps(ticker) {
  if (!ticker?.best_bid || !ticker?.best_ask) return null;
  const mid = (ticker.best_bid + ticker.best_ask) / 2;
  if (!mid) return null;
  return ((ticker.best_ask - ticker.best_bid) / mid) * 10_000;
}

function depth(ticker, product, marketType) {
  if (!ticker?.bid_size || !ticker?.ask_size) return null;
  const size = ticker.bid_size + ticker.ask_size;
  if (marketType === 'spot') return size * (ticker.price || ticker.mark_price || 0);
  const contractValue = Number(product.contract_value) || 0;
  return size * contractValue * (ticker.price || ticker.mark_price || 0);
}

function normLog(value, max) {
  if (!value || value <= 0) return 0;
  return clamp01(Math.log10(value) / Math.log10(Math.max(max, 10)));
}

function profitFor(profitability, symbol, marketType) {
  const raw =
    profitability instanceof Map ? profitability.get(symbol) : profitability?.[symbol];
  if (!raw) return { expectancy: null, netPnl: null, trades: 0, expectancyPct: null };
  const capital = marketType === 'spot' ? 100_000 : 10_000;
  const trades = Number(raw.trades) || 0;
  const expectancy = raw.expectancy === null || raw.expectancy === undefined ? null : Number(raw.expectancy);
  const netPnl = raw.net_pnl === null || raw.net_pnl === undefined ? null : Number(raw.net_pnl);
  return {
    expectancy,
    netPnl,
    trades,
    expectancyPct: expectancy === null || !trades ? null : (expectancy / capital) * 100,
  };
}

/**
 * @param {object} params
 * @param {Array} params.products normalized product rows
 * @param {Map<string, object>} params.tickers ticker rows by symbol
 * @param {Map<string, {days:number, atrPct:number|null}>} params.candleStats
 * @param {Map<string, {trades:number, netPnl:number, expectancy:number}>} [params.profitability]
 * @param {object} [params.limits] overrides merged over DEFAULT_UNIVERSE
 */
export function scoreUniverse({
  products,
  tickers,
  candleStats,
  profitability = new Map(),
  limits = DEFAULT_UNIVERSE,
}) {
  const perpCandidates = [];
  const spotCandidates = [];

  for (const product of products) {
    if (!product.tradeable) continue;
    const ticker = tickers.get(product.symbol);
    if (!ticker) continue;
    const stats = candleStats.get(product.symbol) || { days: 0, atrPct: null };
    const spread = spreadBps(ticker);
    const depthValue = depth(ticker, product, product.market_type);
    const feeBps = product.taker_fee * 10_000;
    const fundingPct = ticker.funding_rate;
    const fundingBps = fundingPct === null ? null : Math.abs(fundingPct) * 100;
    const price = ticker.price || ticker.mark_price || 0;
    const reasons = [];
    const profit = profitFor(profitability, product.symbol, product.market_type);

    if (product.market_type === 'perp') {
      const gate = limits.perp;
      if (!(ticker.turnover_usd >= gate.min_turnover_usd_24h)) {
        reasons.push({ gate: 'turnover_usd', value: ticker.turnover_usd, threshold: gate.min_turnover_usd_24h });
      }
      if (spread === null || spread > gate.max_spread_bps) {
        reasons.push({ gate: 'spread_bps', value: spread, threshold: gate.max_spread_bps });
      }
      if (depthValue === null || depthValue < gate.min_depth_usd) {
        reasons.push({ gate: 'depth_usd', value: depthValue, threshold: gate.min_depth_usd });
      }
      if (feeBps * 2 > gate.max_round_trip_fee_bps) {
        reasons.push({ gate: 'round_trip_fee_bps', value: feeBps * 2, threshold: gate.max_round_trip_fee_bps });
      }
      if (fundingBps !== null && fundingBps > gate.max_funding_bps_per_8h) {
        reasons.push({ gate: 'funding_bps_8h', value: fundingBps, threshold: gate.max_funding_bps_per_8h });
      }
      if (stats.days < gate.min_history_days) {
        reasons.push({ gate: 'history_days', value: stats.days, threshold: gate.min_history_days });
      }
      perpCandidates.push({
        symbol: product.symbol,
        market_type: 'perp',
        price,
        turnover: ticker.turnover_usd || 0,
        spread,
        feeBps,
        fundingBps,
        depth: depthValue,
        atrPct: stats.atrPct,
        historyDays: stats.days,
        ...profit,
        reasons,
        metrics: {
          turnoverUsd: ticker.turnover_usd,
          spreadBps: spread,
          roundTripFeeBps: feeBps * 2,
          fundingBpsPer8h: fundingBps,
          depthUsd: depthValue,
          atrPct: stats.atrPct,
          historyDays: stats.days,
          expectancy: profit.expectancy,
          expectancyPct: profit.expectancyPct,
          profitTrades: profit.trades,
          backtestNetPnl: profit.netPnl,
        },
      });
    } else if (product.market_type === 'spot') {
      const gate = limits.spot;
      if (!(ticker.turnover_inr >= gate.min_turnover_inr_24h)) {
        reasons.push({
          gate: 'turnover_inr',
          value: ticker.turnover_inr,
          threshold: gate.min_turnover_inr_24h,
        });
      }
      if (spread === null || spread > gate.max_spread_bps) {
        reasons.push({ gate: 'spread_bps', value: spread, threshold: gate.max_spread_bps });
      }
      if (depthValue === null || depthValue < gate.min_depth_inr) {
        reasons.push({ gate: 'depth_inr', value: depthValue, threshold: gate.min_depth_inr });
      }
      if (feeBps > gate.max_fee_bps_per_side) {
        reasons.push({ gate: 'fee_bps', value: feeBps, threshold: gate.max_fee_bps_per_side });
      }
      if (stats.days < gate.min_history_days) {
        reasons.push({ gate: 'history_days', value: stats.days, threshold: gate.min_history_days });
      }
      spotCandidates.push({
        symbol: product.symbol,
        market_type: 'spot',
        price,
        turnover: ticker.turnover_usd || 0,
        spread,
        feeBps,
        fundingBps: 0,
        depth: depthValue,
        atrPct: stats.atrPct,
        historyDays: stats.days,
        ...profit,
        reasons,
        metrics: {
          turnoverInr: ticker.turnover_inr,
          spreadBps: spread,
          feeBps,
          depthInr: depthValue,
          atrPct: stats.atrPct,
          historyDays: stats.days,
          expectancy: profit.expectancy,
          expectancyPct: profit.expectancyPct,
          profitTrades: profit.trades,
          backtestNetPnl: profit.netPnl,
        },
      });
    }
  }

  const scoreGroup = (rows, marketType) => {
    if (!rows.length) return rows;
    const maxTurnover = Math.max(...rows.map((row) => row.turnover || 0), 1);
    const gate = marketType === 'perp' ? limits.perp : limits.spot;
    for (const row of rows) {
      const liquidity = normLog(row.turnover, maxTurnover);
      const spreadScore = row.spread === null ? 0 : 1 - clamp01(row.spread / gate.max_spread_bps);
      const feeLimit = marketType === 'perp' ? limits.perp.max_round_trip_fee_bps : limits.spot.max_fee_bps_per_side;
      const feeValue = marketType === 'perp' ? row.feeBps * 2 : row.feeBps;
      const feeScore = 1 - clamp01(feeValue / feeLimit);
      const volScore =
        row.atrPct === null
          ? 0.5
          : 1 - clamp01(Math.abs(row.atrPct - limits.volatility_target_pct) / limits.volatility_target_pct);
      const fundingScore =
        marketType === 'perp'
          ? 1 - clamp01((row.fundingBps ?? 0) / limits.perp.max_funding_bps_per_8h)
          : 1;
      const historyScore = clamp01(row.historyDays / 90);
      const profitScore =
        row.expectancyPct === null
          ? 0.5
          : 1 / (1 + Math.exp(-row.expectancyPct / 0.25));
      const weights = { profitability: 0, ...limits.weights };
      row.score =
        100 *
        (liquidity * weights.liquidity +
          spreadScore * weights.spread +
          feeScore * weights.fee +
          volScore * weights.volatility +
          fundingScore * weights.funding +
          historyScore * weights.history +
          profitScore * weights.profitability);
      row.passedGates = row.reasons.length === 0;
      const eligibleTurnoverFloor =
        marketType === 'perp' ? gate.min_eligible_turnover_usd : gate.min_eligible_turnover_inr;
      const qualityTurnover =
        marketType === 'perp' ? row.metrics.turnoverUsd : row.metrics.turnoverInr;
      const eligibleSpreadCap = gate.max_eligible_spread_bps;
      const eligibleHistoryFloor = gate.min_eligible_history_days ?? gate.min_history_days;
      if (
        row.passedGates &&
        ((qualityTurnover ?? 0) < eligibleTurnoverFloor ||
          row.spread === null ||
          row.spread > eligibleSpreadCap ||
          row.historyDays < eligibleHistoryFloor)
      ) {
        row.watch = true;
        row.reasons.push({
          gate: 'watch_only',
          value: qualityTurnover,
          threshold: eligibleTurnoverFloor,
          spread: row.spread,
          maxSpread: eligibleSpreadCap,
          historyDays: row.historyDays,
          minHistoryDays: eligibleHistoryFloor,
        });
      }
      row.eligible = row.reasons.length === 0;
      row.metrics.volSuitability = volScore;
      row.metrics.historyScore = historyScore;
      row.metrics.profitabilityScore = profitScore;
    }
    return rows;
  };

  scoreGroup(perpCandidates, 'perp');
  scoreGroup(spotCandidates, 'spot');

  const passingPerps = perpCandidates
    .filter((row) => row.eligible)
    .sort((a, b) => b.score - a.score);
  passingPerps.forEach((row, index) => {
    if (index >= limits.perp.max_eligible) {
      row.eligible = false;
      row.reasons.push({ gate: 'rank', value: index + 1, threshold: limits.perp.max_eligible });
    }
  });

  const passingSpot = spotCandidates
    .filter((row) => row.eligible)
    .sort((a, b) => b.score - a.score);
  passingSpot.forEach((row, index) => {
    if (index >= limits.spot.max_eligible) {
      row.eligible = false;
      row.reasons.push({ gate: 'rank', value: index + 1, threshold: limits.spot.max_eligible });
    }
  });

  return [...perpCandidates, ...spotCandidates].sort((a, b) => {
    if (a.market_type !== b.market_type) return a.market_type === 'perp' ? -1 : 1;
    return b.score - a.score;
  });
}
