import { atr } from '../market/indicators.js';
import { entryFill, exitFill, liquidationPrice } from './costs.js';
import { classifyRegime } from '../engine/regime.js';

function indexAtOrBefore(series, ts) {
  let low = 0;
  let high = series.length - 1;
  let answer = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (series[mid].ts <= ts) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return answer;
}

function sliceUpTo(series, ts, limit) {
  const index = indexAtOrBefore(series, ts);
  if (index < 0) return [];
  return series.slice(Math.max(0, index - limit + 1), index + 1);
}

function latestRegime(regimes, ts) {
  if (!regimes) return null;
  for (let i = regimes.length - 1; i >= 0; i -= 1) {
    if (regimes[i].ts <= ts) return regimes[i];
  }
  return null;
}

function fundingRateAt(funding, ts) {
  if (!funding || !funding.length) return null;
  let low = 0;
  let high = funding.length - 1;
  let answer = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (funding[mid].ts <= ts) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return answer >= 0 ? funding[answer].value : null;
}

function latestSnapshot(snapshots, ts) {
  if (!snapshots || !snapshots.length) return null;
  let low = 0;
  let high = snapshots.length - 1;
  let answer = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (snapshots[mid].ts <= ts) {
      answer = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return answer >= 0 ? snapshots[answer].rows : null;
}

/**
 * Replays one strategy over one symbol. Entry is at the next bar open (latency), exits are
 * conservative (stop before target when both are touched in the same bar), and every cost
 * is recorded separately. Funding is charged at each product funding interval from the
 * first-party `FUNDING:` series, whose values are percent per interval.
 */
export function simulateStrategy({
  strategy,
  symbol,
  marketType,
  product,
  ticker,
  series,
  model,
  risk,
  tradeParams = {},
  latencyBars = 1,
  startTs = 0,
}) {
  const primary = strategy.primary;
  const bars = series.candles[primary];
  if (!bars || bars.length < 120) return { trades: [], rejections: { insufficient_history: 1 } };

  const warmup = primary === '15m' ? 300 : primary === '1h' ? 260 : 80;
  if (bars.length <= warmup + latencyBars) return { trades: [], rejections: { insufficient_history: 1 } };

  const atrPrimary = atr(bars, 14);
  const contractValue = marketType === 'perp' ? Number(product.contract_value) || 1 : 1;
  const equity = marketType === 'spot' ? risk.spotEquity : risk.perpEquity;
  const maxNotional = equity * (risk.maxPositionNotionalPct / 100);
  const riskAmount = equity * (risk.riskPct / 100);

  const trades = [];
  const rejections = {
    regime_not_allowed: 0,
    market_type_not_allowed: 0,
    spot_short: 0,
    gap_through_stop: 0,
    liquidation_buffer: 0,
    zero_size: 0,
    invalid_levels: 0,
  };

  let position = null;
  let pending = null;

  function closePosition(exitRaw, exitTs, exitReason, bar) {
    const { spreadPerUnit: exitSpread, slipPerUnit: exitSlip, fill: exitFillPrice } = exitFill({
      price: exitRaw,
      side: position.side,
      model,
    });
    const entryCosts = entryFill({ price: position.entryRaw, side: position.side, model });
    const gross =
      position.side === 'long'
        ? (exitRaw - position.entryRaw) * position.qty * contractValue
        : (position.entryRaw - exitRaw) * position.qty * contractValue;
    const fees = (entryCosts.fill + exitFillPrice) * position.qty * contractValue * model.feeRate;
    const spreadCost = (entryCosts.spreadPerUnit + exitSpread) * position.qty * contractValue;
    const slippageCost = (entryCosts.slipPerUnit + exitSlip) * position.qty * contractValue;
    const funding = position.fundingCost || 0;
    const net = gross - fees - spreadCost - slippageCost - funding;
    const regimeValue = position.regime || 'UNKNOWN';
    trades.push({
      strategy_id: strategy.id,
      symbol,
      market_type: marketType,
      regime: regimeValue,
      side: position.side,
      entry_ts: position.entryTs,
      exit_ts: exitTs,
      entry: position.entryRaw,
      exit: exitRaw,
      qty: position.qty,
      gross_pnl: gross,
      fees,
      spread_cost: spreadCost,
      slippage_cost: slippageCost,
      funding_cost: funding,
      net_pnl: net,
      exit_reason: exitReason,
      mfe_pct: position.mfePct,
      mae_pct: position.maePct,
      partial: position.partial ? 1 : 0,
      liquidation: exitReason === 'liquidation' ? 1 : 0,
      bars_held: bar ? Math.round((exitTs - position.entryTs) / (bars[1].ts - bars[0].ts)) : null,
    });
    position = null;
  }

  for (let i = warmup; i < bars.length; i += 1) {
    const bar = bars[i];
    if (bar.ts < startTs) continue;

    if (pending && i === pending.entryIndex) {
      const side = pending.side;
      const entryRaw = bar.open;
      const stop = pending.stop;
      if (!Number.isFinite(entryRaw) || !Number.isFinite(stop)) {
        rejections.invalid_levels += 1;
        pending = null;
      } else if ((side === 'long' && entryRaw <= stop) || (side === 'short' && entryRaw >= stop)) {
        rejections.gap_through_stop += 1;
        pending = null;
      } else {
        const stopDist = Math.abs(entryRaw - stop);
        let qty = marketType === 'perp' ? riskAmount / (stopDist * contractValue) : riskAmount / stopDist;
        const capQty = maxNotional / (entryRaw * contractValue);
        if (qty > capQty) qty = capQty;
        const depth = side === 'long' ? model.depth.ask : model.depth.bid;
        let partial = false;
        if (model.costs.partial_fills && Number.isFinite(depth) && depth > 0 && qty > depth) {
          qty = depth;
          partial = true;
        }
        const liq =
          marketType === 'perp'
            ? liquidationPrice({
                entry: entryRaw,
                side,
                leverage: risk.maxLeverage,
                maintenanceMarginRate: risk.maintenanceMarginRate,
              })
            : null;
        if (liq !== null && stopDist > 0.5 * Math.abs(entryRaw - liq)) {
          rejections.liquidation_buffer += 1;
          pending = null;
        } else if (!(qty > 0)) {
          rejections.zero_size += 1;
          pending = null;
        } else {
          position = {
            side,
            entryTs: bar.ts,
            entryRaw,
            stop,
            target: pending.target,
            qty,
            partial,
            mfePct: 0,
            maePct: 0,
            timeStopMs: pending.timeStopHours ? pending.timeStopHours * 3_600_000 : null,
            trailingAtr: pending.target === null ? tradeParams.trailingAtr ?? 2 : null,
            atrAtEntry: atrPrimary[i] ?? stopDist,
            liq,
            regime: pending.regime || 'UNKNOWN',
            fundingCost: 0,
            fundingEvents: 0,
            lastFundingTs: bar.ts,
            fundingIntervalMs:
              (Number(product.funding_interval_seconds) || 28_800) * 1000,
          };
          pending = null;
        }
      }
    }

    if (position) {
      if (marketType === 'perp' && series.funding?.length) {
        const interval = position.fundingIntervalMs;
        let boundary = Math.floor(position.lastFundingTs / interval + 1) * interval;
        while (boundary <= bar.ts) {
          const rate = fundingRateAt(series.funding, boundary);
          if (rate !== null) {
            const notional = position.qty * contractValue * (bar.close || position.entryRaw);
            const direction = position.side === 'long' ? 1 : -1;
            position.fundingCost += notional * (rate / 100) * direction;
            position.fundingEvents += 1;
          }
          position.lastFundingTs = boundary;
          boundary += interval;
        }
      }
      const long = position.side === 'long';
      const favorable = long ? bar.high : bar.low;
      const adverse = long ? bar.low : bar.high;
      position.mfePct = Math.max(position.mfePct, ((favorable - position.entryRaw) / position.entryRaw) * 100 * (long ? 1 : -1));
      position.maePct = Math.min(position.maePct, ((adverse - position.entryRaw) / position.entryRaw) * 100 * (long ? 1 : -1));

      const liqHit =
        position.liq !== null &&
        ((long && bar.low <= position.liq) || (!long && bar.high >= position.liq));
      const stopHit = long ? bar.low <= position.stop : bar.high >= position.stop;
      const targetHit =
        position.target !== null &&
        (long ? bar.high >= position.target : bar.low <= position.target);

      if (liqHit) {
        closePosition(position.liq, bar.ts, 'liquidation', bar);
      } else if (stopHit) {
        closePosition(position.stop, bar.ts, position.trailingAtr ? 'trailing' : 'stop', bar);
      } else if (targetHit) {
        closePosition(position.target, bar.ts, 'target', bar);
      } else if (position.timeStopMs && bar.ts - position.entryTs >= position.timeStopMs) {
        closePosition(bar.close, bar.ts, 'time', bar);
      } else if (position.trailingAtr) {
        // Trail with the bar that just closed; effective from the next bar. Clamp to the
        // close so a gap cannot fill a trailing stop at a better price than the market.
        if (long) {
          const nextStop = bar.high - position.trailingAtr * position.atrAtEntry;
          position.stop = Math.max(position.stop, Math.min(nextStop, bar.close));
        } else {
          const nextStop = bar.low + position.trailingAtr * position.atrAtEntry;
          position.stop = Math.min(position.stop, Math.max(nextStop, bar.close));
        }
      }
    }

    if (!position && !pending) {
      const t = bar.ts;
      const context = {
        symbol,
        marketType,
        now: t,
        candles: {
          '15m': sliceUpTo(series.candles['15m'], t, 420),
          '1h': sliceUpTo(series.candles['1h'], t, 300),
          '4h': sliceUpTo(series.candles['4h'], t, 260),
          '1d': sliceUpTo(series.candles['1d'], t, 40),
        },
        regime: latestRegime(series.regimes, t) || { regime: 'UNKNOWN', confidence: 0, inputs: {} },
        funding: series.funding
          ? sliceUpTo(series.funding, t, 40).map((entry) => entry.value)
          : null,
        crossSection: latestSnapshot(series.crossSections, t),
        params: { ...strategy.params, ...(tradeParams?.strategy || {}) },
      };

      let signal;
      try {
        signal = strategy.evaluate(context);
      } catch {
        continue;
      }
      if (!signal || signal.action === 'none' || !['long', 'short'].includes(signal.action)) continue;
      if (!strategy.marketTypes.includes(marketType)) {
        rejections.market_type_not_allowed += 1;
        continue;
      }
      if (marketType === 'spot' && signal.action === 'short') {
        rejections.spot_short += 1;
        continue;
      }

      const atrValue = atrPrimary[i];
      let stop = signal.stop;
      let target = signal.target;
      if (tradeParams.stopAtr && Number.isFinite(atrValue)) {
        stop =
          signal.action === 'long'
            ? bar.close - tradeParams.stopAtr * atrValue
            : bar.close + tradeParams.stopAtr * atrValue;
      }
      if (tradeParams.rr && Number.isFinite(stop)) {
        target =
          signal.action === 'long'
            ? bar.close + (bar.close - stop) * tradeParams.rr
            : bar.close - (stop - bar.close) * tradeParams.rr;
      }
      const validStop =
        signal.action === 'long' ? stop < bar.close : stop > bar.close;
      if (!validStop) {
        rejections.invalid_levels += 1;
        continue;
      }
      if (i + latencyBars >= bars.length) continue;
      const regimeNow =
        latestRegime(series.regimes, t) || classifyRegime(context.candles['1h']);
      pending = {
        entryIndex: i + latencyBars,
        side: signal.action,
        stop,
        target,
        timeStopHours: tradeParams.timeStopHours ?? signal.timeStopHours ?? null,
        regime: regimeNow.regime,
      };
    }
  }

  if (position) {
    const last = bars[bars.length - 1];
    closePosition(last.close, last.ts, 'end_of_data', last);
  }

  return { trades, rejections };
}
