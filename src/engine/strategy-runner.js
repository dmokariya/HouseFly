import { STRATEGIES } from '../strategies/registry.js';
import { evaluateCandidate, detectConflict } from './decision.js';
import { classifyRegime } from './regime.js';
import { aggregateCandles, stdev } from '../strategies/lib.js';
import { atr } from '../market/indicators.js';
import { closedCandles } from '../market/candles.js';
import { buildBacktestGateMap, cellKey } from './eligibility.js';

const FOUR_HOURS = 4 * 3_600_000;
const DAY = 86_400_000;
const NOISE_REASONS = new Set([
  'no_setup',
  'insufficient_history',
  'insufficient_session_history',
  'not_rebalance_window',
  'opening_range_incomplete',
  'funding_unavailable',
  'min_universe_not_met',
  'not_in_cross_section',
  'middle_of_ranking',
  'trend_too_strong',
]);

/**
 * Evaluates all 15 strategies over every symbol with enough closed candles and writes
 * shadow signals, rejection reasons and conflict records. No orders, no wallet writes.
 */
export function createStrategyRunner({ repos, logger, config = {} }) {
  function buildCrossSection() {
    const { rows } = repos.market.latestUniverse();
    const eligible = rows.filter((row) => row.eligible && row.market_type === 'perp');
    const crossSection = [];
    for (const row of eligible) {
      const candles = closedCandles(repos.market.getCandles(row.symbol, '1h', 760), '1h');
      if (candles.length < 721) continue;
      const closes = candles.map((candle) => candle.close);
      const latest = closes[closes.length - 1];
      const close30 = closes[closes.length - 721];
      const close5 = closes[closes.length - 121];
      if (!close30 || !close5) continue;
      const logReturns = [];
      for (let i = 1; i < closes.length; i += 1) {
        logReturns.push(Math.log(closes[i] / closes[i - 1]));
      }
      const vol30 = (stdev(logReturns.slice(-720)) || 0) * Math.sqrt(720) * 100;
      crossSection.push({
        symbol: row.symbol,
        return30: (latest / close30 - 1) * 100,
        return5: (latest / close5 - 1) * 100,
        vol30,
        atr: atr(candles, 14)[candles.length - 1],
        close: latest,
      });
    }
    return crossSection;
  }

  function runNow() {
    const started = Date.now();
    const now = Date.now();
    const products = repos.market.listProducts().filter((product) => product.tradeable);
    const universeMap = new Map(repos.market.latestUniverse().rows.map((row) => [row.symbol, row]));
    const crossSection = buildCrossSection();
    const gateState = buildBacktestGateMap(repos, config?.riskLimits);

    const decisions = [];
    const accepted = [];
    let evaluated = 0;
    let signals = 0;
    let rejected = 0;
    let duplicates = 0;
    let errors = 0;
    let symbols = 0;
    let backtestGated = 0;

    for (const product of products) {
      const candles1h = closedCandles(repos.market.getCandles(product.symbol, '1h', 320), '1h', now);
      if (candles1h.length < 250) continue;
      symbols += 1;

      const candles15m = closedCandles(
        repos.market.getCandles(product.symbol, '15m', 420),
        '15m',
        now,
      );
      const regimeRow = repos.market.getRegime(product.symbol);
      const regime = regimeRow
        ? { regime: regimeRow.regime, confidence: regimeRow.confidence, inputs: regimeRow.inputs }
        : classifyRegime(candles1h);
      const funding =
        product.market_type === 'perp'
          ? repos.market.getCandles(`FUNDING:${product.symbol}`, '1h', 40).map((candle) => candle.close)
          : null;

      const context = {
        symbol: product.symbol,
        marketType: product.market_type,
        now,
        candles: {
          '15m': candles15m,
          '1h': candles1h,
          '4h': aggregateCandles(candles1h, FOUR_HOURS).slice(-300),
          '1d': aggregateCandles(candles1h, DAY).slice(-40),
        },
        regime,
        funding,
        crossSection,
      };
      const fourHour = context.candles['4h'];
      const daily = context.candles['1d'];
      const barTsByTimeframe = {
        '15m': candles15m[candles15m.length - 1]?.ts ?? candles1h[candles1h.length - 1].ts,
        '1h': candles1h[candles1h.length - 1].ts,
        '4h': fourHour[fourHour.length - 1]?.ts ?? candles1h[candles1h.length - 1].ts,
        '1d': daily[daily.length - 1]?.ts ?? candles1h[candles1h.length - 1].ts,
      };
      const eligible = Boolean(universeMap.get(product.symbol)?.eligible);

      for (const strategy of STRATEGIES) {
        evaluated += 1;
        let signal;
        try {
          signal = strategy.evaluate({ ...context, params: strategy.params });
        } catch (err) {
          errors += 1;
          decisions.push({
            ts: Date.now(),
            strategy_id: strategy.id,
            symbol: product.symbol,
            action: 'error',
            reason: err.message,
          });
          continue;
        }

        const verdict = evaluateCandidate({ strategy, signal, context });
        if (verdict.kind === 'none') {
          if (!NOISE_REASONS.has(verdict.reason)) {
            decisions.push({
              ts: Date.now(),
              strategy_id: strategy.id,
              symbol: product.symbol,
              action: 'no_trade',
              reason: verdict.reason,
            });
          }
          continue;
        }
        if (verdict.kind === 'reject') {
          rejected += 1;
          decisions.push({
            ts: Date.now(),
            strategy_id: strategy.id,
            symbol: product.symbol,
            action: 'rejected',
            reason: verdict.reason,
            detail: { side: signal.action, regime: regime.regime, marketType: product.market_type },
          });
          continue;
        }

        const gate = gateState.cells.get(cellKey(strategy.id, regime.regime, product.market_type));
        const backtestEligible = Boolean(gate?.eligible);
        const gateReasons = gate?.reasons ?? ['no_backtest_cell'];
        const result = repos.strategies.insertSignal({
          ts: Date.now(),
          bar_ts: barTsByTimeframe[strategy.primary] ?? barTsByTimeframe['1h'],
          strategy_id: strategy.id,
          version: strategy.version,
          symbol: product.symbol,
          market_type: product.market_type,
          regime: regime.regime,
          regime_confidence: regime.confidence,
          eligible: eligible ? 1 : 0,
          side: signal.action,
          entry: signal.entry,
          stop: signal.stop,
          target: signal.target,
          rr: signal.rr,
          time_stop_hours: signal.timeStopHours ?? null,
          mode: 'shadow',
          status: 'shadow',
          reasons_json: JSON.stringify(signal.reasons || []),
          features_json: JSON.stringify({
            ...(signal.features || {}),
            universeEligible: eligible,
            backtestGate: {
              eligible: backtestEligible,
              reasons: gateReasons,
              runId: gateState.runId,
            },
          }),
        });
        if (result.changes === 0) {
          duplicates += 1;
          continue;
        }
        signals += 1;
        accepted.push({
          id: Number(result.lastInsertRowid),
          symbol: product.symbol,
          side: signal.action,
          strategy: strategy.id,
        });
        if (!backtestEligible) {
          backtestGated += 1;
          decisions.push({
            ts: Date.now(),
            strategy_id: strategy.id,
            symbol: product.symbol,
            action: 'no_trade',
            reason: 'backtest_gate_not_passed',
            detail: {
              side: signal.action,
              regime: regime.regime,
              marketType: product.market_type,
              gateReasons,
              backtestRun: gateState.runId,
            },
          });
        }
      }
    }

    let conflicts = 0;
    const bySymbol = new Map();
    for (const item of accepted) {
      if (!bySymbol.has(item.symbol)) bySymbol.set(item.symbol, []);
      bySymbol.get(item.symbol).push(item);
    }
    for (const [symbol, list] of bySymbol) {
      if (!detectConflict(list)) continue;
      conflicts += list.length;
      for (const item of list) repos.strategies.updateSignalStatus(item.id, 'shadow_conflict');
      decisions.push({
        ts: Date.now(),
        strategy_id: null,
        symbol,
        action: 'conflict',
        reason: 'opposite_sides_same_bar',
        detail: { count: list.length, strategies: list.map((item) => item.strategy) },
      });
    }

    if (decisions.length) repos.strategies.insertDecisions(decisions);
    const summary = {
      at: Date.now(),
      durationMs: Date.now() - started,
      symbols,
      evaluated,
      signals,
      rejected,
      duplicates,
      backtestGated,
      conflicts,
      errors,
      decisions: decisions.length,
      crossSection: crossSection.length,
    };
    repos.strategies.setSyncState('strategies:last_run', summary);
    logger.info('strategy run', summary);
    return summary;
  }

  return { runNow, buildCrossSection };
}
