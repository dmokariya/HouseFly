import { buildBacktestGateMap, cellKey } from './eligibility.js';

export class TraderError extends Error {
  constructor(code, message, status = 409, details = {}) {
    super(message);
    this.name = 'TraderError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * AutoTrader controls new paper entries only. Position management keeps running while
 * AutoTrader is off. Entries are blocked by Power OFF, Break mode and the risk caps.
 */
export function createAutoTrader({
  appState,
  audit,
  repos,
  execution,
  breakEngine,
  power,
  logger,
  config = {},
}) {
  let debugOverrideLogged = false;

  function isOn() {
    return appState.get('auto_trader', 'off') === 'on';
  }

  function start({ actor = 'user' } = {}) {
    if (power.snapshot().power !== 'on') {
      throw new TraderError('POWER_OFF', 'Power ON is required before AutoTrader can start', 409);
    }
    if (breakEngine.active()) {
      throw new TraderError('BREAK_ACTIVE', 'AutoTrader cannot start during Break', 409);
    }
    appState.set('auto_trader', 'on');
    audit.append({ actor, action: 'autotrader_start' });
    logger.info('autotrader started');
    return { autoTrader: 'on' };
  }

  function stop({ actor = 'user' } = {}) {
    if (!isOn()) return { autoTrader: 'off' };
    appState.set('auto_trader', 'off');
    audit.append({ actor, action: 'autotrader_stop' });
    logger.info('autotrader stopped');
    return { autoTrader: 'off' };
  }

  function run() {
    if (!isOn()) return { skipped: 'off' };
    if (power.snapshot().power !== 'on') return { skipped: 'power_off' };
    if (breakEngine.active()) return { skipped: 'break' };

    const cutoff = Date.now() - 20 * 60_000;
    // Paper mode trades shadow entries that passed the regime/market filters AND the
    // current universe eligibility gate. Gated/watch-only instruments never receive new
    // paper entries; they can still collect signal/decision evidence.
    const signals = repos.strategies
      .listSignals({ limit: 300 })
      .filter(
        (signal) =>
          signal.status === 'shadow' &&
          signal.ts >= cutoff &&
          ['long', 'short'].includes(signal.side),
      );
    if (!signals.length) return { skipped: 'no_signals' };

    // Capital preservation: live entries require the exact strategy/regime/market
    // cell to have passed the latest backtest. Paper entries obey allowGatedPaper
    // to accumulate forward-testing evidence.
    const mode = appState.get('mode', 'paper');
    const allowGatedPaper = mode === 'paper' && config?.runtime?.allowGatedPaper === true;
    const gates = allowGatedPaper ? null : buildBacktestGateMap(repos, config?.riskLimits);
    if (allowGatedPaper && !debugOverrideLogged) {
      debugOverrideLogged = true;
      logger.warn('paper entries bypass backtest gate (debug override)');
    }

    const seenSymbols = new Set();
    const currentlyOpenSymbols = new Set(repos.positions.open().map((p) => p.symbol));
    const opened = [];
    const rejected = [];
    for (const signal of signals) {
      if (currentlyOpenSymbols.has(signal.symbol) || seenSymbols.has(signal.symbol)) {
        rejected.push({ signal: signal.id, symbol: signal.symbol, reason: 'symbol_already_open' });
        continue;
      }
      seenSymbols.add(signal.symbol);
      if (Number(signal.eligible) !== 1) {
        rejected.push({ signal: signal.id, symbol: signal.symbol, reason: 'not_universe_eligible' });
        continue;
      }
      if (gates) {
        const gate = gates.cells.get(cellKey(signal.strategy_id, signal.regime, signal.market_type));
        if (!gate?.eligible) {
          rejected.push({
            signal: signal.id,
            symbol: signal.symbol,
            strategy: signal.strategy_id,
            reason: 'backtest_gate_not_passed',
            gateReasons: gate?.reasons ?? ['no_backtest_cell'],
            backtestRun: gates.runId,
          });
          continue;
        }
      }
      if (repos.orders.bySignal(signal.id)) continue;
      if (opened.length >= 3) break;
      const result = execution.openFromSignal(signal, { actor: 'autotrader' });
      if (result.ok) {
        opened.push({
          positionId: result.position.id,
          symbol: signal.symbol,
          side: signal.side,
          strategy: signal.strategy_id,
        });
        audit.append({
          actor: 'autotrader',
          action: 'paper_entry',
          subject: `${signal.strategy_id}/${signal.symbol}`,
          detail: { positionId: result.position.id, side: signal.side, qty: result.position.qty },
        });
      } else {
        rejected.push({ signal: signal.id, symbol: signal.symbol, reason: result.reason });
      }
    }
    return { opened: opened.length, positions: opened, rejected, backtestRun: gates?.runId ?? null };
  }

  return { start, stop, run, isOn };
}
