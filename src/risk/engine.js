import { istDayKey, istDayStartMs } from '../lib/time.js';

export class RiskError extends Error {
  constructor(code, message, status = 409, details = {}) {
    super(message);
    this.name = 'RiskError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * Hard risk enforcement. Daily loss halts new entries for that wallet for the rest of the
 * IST day; max drawdown suspends it until a manual reset. Neither breach auto-flattens.
 */
export function createRiskEngine({ repos, config, execution, audit, logger, notifier = null }) {
  const limits = config.riskLimits;
  const cache = new Map();
  let liveGate = null;

  function equityFor(wallet) {
    const mode = repos.appState?.get?.('mode', 'paper') || 'paper';
    if (mode === 'live' && execution.getLiveEquity) {
      const live = execution.getLiveEquity(wallet);
      if (live && Number.isFinite(live.equity) && live.equity > 0) {
        return live.equity;
      }
    }
    const summary = execution.walletSummary();
    return wallet === 'perp' ? summary.usd.equity : summary.inr.equity;
  }

  function refresh() {
    const now = Date.now();
    const day = istDayKey(now);
    for (const wallet of ['perp', 'spot']) {
      const equity = equityFor(wallet);
      if (!Number.isFinite(equity) || equity <= 0) continue;
      let state = repos.risk.getState(wallet);
      if (!state) {
        state = {
          wallet,
          hwm: equity,
          day_start: equity,
          day,
          halted: 0,
          suspended: 0,
          reason: null,
        };
      }
      if (state.day !== day) {
        state.day = day;
        state.day_start = equity;
        if (state.halted && state.reason === 'daily_loss' && !state.suspended) {
          state.halted = 0;
          state.reason = null;
        }
      }
      if (!state.hwm || equity > state.hwm) state.hwm = equity;
      const dailyPct = state.day_start ? ((equity - state.day_start) / state.day_start) * 100 : 0;
      const drawdownPct = state.hwm ? ((state.hwm - equity) / state.hwm) * 100 : 0;

      if (dailyPct <= -limits.max_daily_loss_pct && !state.halted) {
        state.halted = 1;
        state.reason = 'daily_loss';
        repos.risk.addBreach({
          wallet,
          kind: 'daily_loss',
          value: dailyPct,
          limit: -limits.max_daily_loss_pct,
          details: { equity, dayStart: state.day_start, day },
        });
        audit.append({
          actor: 'system',
          action: 'risk_daily_loss_breach',
          subject: wallet,
          detail: { dailyPct, limit: limits.max_daily_loss_pct, equity },
        });
        logger.error('daily loss breach', { wallet, dailyPct });
        void notifier?.notify({
          severity: 'critical',
          category: 'risk',
          title: `Daily loss limit hit · ${wallet}`,
          body: `${dailyPct.toFixed(2)}% (limit ${limits.max_daily_loss_pct}%). New entries halted; positions kept.`,
          data: { wallet, dailyPct },
          dedupeKey: `daily-loss-${wallet}-${day}`,
        });
      }
      if (drawdownPct >= limits.max_drawdown_pct && !state.suspended) {
        state.suspended = 1;
        state.reason = 'max_drawdown';
        state.halted = 1;
        repos.risk.addBreach({
          wallet,
          kind: 'max_drawdown',
          value: drawdownPct,
          limit: limits.max_drawdown_pct,
          details: { equity, hwm: state.hwm },
        });
        audit.append({
          actor: 'system',
          action: 'risk_max_drawdown_breach',
          subject: wallet,
          detail: { drawdownPct, limit: limits.max_drawdown_pct, equity, hwm: state.hwm },
        });
        logger.error('max drawdown breach', { wallet, drawdownPct });
        void notifier?.notify({
          severity: 'critical',
          category: 'risk',
          title: `Max drawdown breached · ${wallet}`,
          body: `${drawdownPct.toFixed(2)}% (limit ${limits.max_drawdown_pct}%). Trading suspended; positions kept for your decision.`,
          data: { wallet, drawdownPct },
          dedupeKey: `max-dd-${wallet}-${day}`,
        });
      }

      repos.risk.setDay(day, wallet, state.day_start);
      repos.risk.setState(state);
      cache.set(wallet, {
        ...state,
        equity,
        dailyPct,
        drawdownPct,
      });
    }
    return status();
  }

  function status() {
    if (!cache.size) refresh();
    return {
      wallets: ['perp', 'spot'].map((wallet) => {
        const state = cache.get(wallet) || {};
        return {
          wallet,
          equity: state.equity ?? equityFor(wallet),
          hwm: state.hwm ?? null,
          dayStart: state.day_start ?? null,
          dailyPct: state.dailyPct ?? null,
          drawdownPct: state.drawdownPct ?? null,
          halted: Boolean(state.halted),
          suspended: Boolean(state.suspended),
          reason: state.reason || null,
          limits: {
            max_daily_loss_pct: limits.max_daily_loss_pct,
            max_drawdown_pct: limits.max_drawdown_pct,
            risk_per_trade_pct: limits.risk_per_trade_pct,
            max_leverage: limits.max_leverage,
            max_concurrent_positions: limits.max_concurrent_positions,
            max_capital_allocation_pct: limits.max_capital_allocation_pct,
          },
        };
      }),
      unresolved: repos.risk.unresolvedBreaches(),
      live: liveGate ? liveGate.status() : { canTrade: false, blockers: ['live_gate_not_initialised'] },
    };
  }

  function preTrade({ wallet, marketType, symbol, notional, strategyId, quote, mode = 'paper' }) {
    refresh();
    const state = cache.get(wallet);
    if (state?.halted) return { ok: false, reason: 'daily_loss_or_halt' };
    if (state?.suspended) return { ok: false, reason: 'max_drawdown_suspend' };
    const open = repos.positions.open();
    if (open.length >= limits.max_concurrent_positions) return { ok: false, reason: 'max_positions' };
    if (repos.risk.openedToday(istDayStartMs(), mode) >= limits.max_daily_trades) {
      return { ok: false, reason: 'max_daily_trades' };
    }
    const equity = equityFor(wallet);
    if (!(notional > 0)) return { ok: false, reason: 'invalid_notional' };
    if (notional > equity * (limits.max_position_notional_pct / 100)) {
      return { ok: false, reason: 'notional_cap' };
    }
    const openNotional = open
      .filter((position) => position.market_type === wallet)
      .reduce((sum, position) => sum + (position.notional || 0), 0);
    if (openNotional + notional > equity * (limits.max_capital_allocation_pct / 100)) {
      return { ok: false, reason: 'allocation_cap' };
    }
    const spreadLimit = marketType === 'spot' ? limits.spot_max_spread_bps : limits.max_spread_bps;
    const quoteAgeMs = quote?.ts ? Date.now() - quote.ts : null;
    const maxQuoteAgeMs = mode === 'live' ? 120_000 : 600_000;
    if (quoteAgeMs !== null && quoteAgeMs > maxQuoteAgeMs) {
      return { ok: false, reason: 'stale_quote', ageMs: quoteAgeMs };
    }

    if (mode === 'live') {
      if (quote?.bid && quote?.ask && quote?.mid) {
        const spreadBps = ((quote.ask - quote.bid) / quote.mid) * 10_000;
        if (spreadBps > spreadLimit) return { ok: false, reason: 'spread_too_wide', spreadBps };
      }
      const gate = liveGate?.status();
      if (!gate?.canTrade) {
        return { ok: false, reason: 'live_gate_blocked', blockers: gate?.blockers || [] };
      }
      const cells = repos.edge
        .latest()
        .filter(
          (cell) =>
            cell.source === 'paper' &&
            cell.strategy_id === strategyId &&
            cell.market_type === marketType,
        );
      if (!cells.some((cell) => ['live', 'live_candidate'].includes(cell.state) && !cell.gated)) {
        return { ok: false, reason: 'cell_not_live_eligible' };
      }
      const allocation = repos.edge
        .latestAllocations()
        .find((row) => row.strategy_id === strategyId && row.market_type === marketType);
      if (!allocation || notional > allocation.budget + 1e-9) {
        return { ok: false, reason: 'allocation_budget_exceeded' };
      }
      if (marketType === 'spot' && !gate.spotVerified) {
        return { ok: false, reason: 'spot_live_unverified' };
      }
    }
    return { ok: true };
  }

  function reset({ wallet, typed, actor = 'user', reason = 'manual reset' }) {
    if (typed !== 'RESET') {
      throw new RiskError('CONFIRMATION_REQUIRED', 'Type RESET to clear a risk breach', 409);
    }
    const equity = equityFor(wallet);
    repos.risk.setState({
      wallet,
      hwm: equity,
      day_start: equity,
      day: istDayKey(),
      halted: 0,
      suspended: 0,
      reason: null,
    });
    repos.risk.resolveBreaches(actor);
    repos.risk.addReset(wallet, actor, reason);
    audit.append({ actor, action: 'risk_reset', subject: wallet, detail: { reason } });
    void notifier?.notify({
      severity: 'warning',
      category: 'risk',
      title: `Risk reset · ${wallet}`,
      body: reason,
      data: { wallet, reason },
    });
    logger.warn('risk reset', { wallet, actor, reason });
    return refresh();
  }

  function emergencyStop({ typed, flatten = false, actor = 'user' }) {
    const required = flatten ? 'FLATTEN' : 'STOP';
    if (typed !== required) {
      throw new RiskError('CONFIRMATION_REQUIRED', `Type ${required} to confirm`, 409);
    }
    const now = Date.now();
    const day = istDayKey(now);
    for (const wallet of ['perp', 'spot']) {
      const state = repos.risk.getState(wallet) || {
        wallet,
        hwm: equityFor(wallet),
        day_start: equityFor(wallet),
        day,
        halted: 0,
        suspended: 0,
        reason: null,
      };
      state.halted = 1;
      state.reason = 'emergency_stop';
      repos.risk.setState(state);
    }
    if (flatten) {
      for (const position of repos.positions.open()) {
        try {
          execution.closePosition(position.id, 'emergency_stop', actor);
        } catch (err) {
          logger.error('emergency flatten failed', { positionId: position.id, error: err.message });
        }
      }
    }
    audit.append({ actor, action: flatten ? 'emergency_stop_flatten' : 'emergency_stop', detail: {} });
    void notifier?.notify({
      severity: 'critical',
      category: 'risk',
      title: flatten ? 'Emergency stop + flatten' : 'Emergency stop',
      body: flatten ? 'Entries halted and all open positions closed.' : 'Entries halted; protective exits remain.',
      data: { flatten, actor },
    });
    logger.warn('emergency stop', { flatten, actor });
    return refresh();
  }

  return {
    refresh,
    status,
    preTrade,
    reset,
    emergencyStop,
    setLiveGate: (gate) => {
      liveGate = gate;
    },
  };
}
