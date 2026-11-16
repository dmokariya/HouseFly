import { istDayKey } from '../lib/time.js';
import { computeMetrics } from '../backtest/metrics.js';
import { getStrategy } from '../strategies/registry.js';
import {
  allocate,
  computeEdgeScore,
  evaluateCellGates,
  nextState,
  updateStreak,
} from './edge.js';

function tradeFromPosition(position) {
  return {
    net_pnl: position.net_pnl,
    gross_pnl: position.gross_pnl,
    fees: (position.fees_entry || 0) + (position.fees_exit || 0),
    spread_cost: position.spread_cost || 0,
    slippage_cost: position.slippage_cost || 0,
    funding_cost: position.funding_paid || 0,
    entry_ts: position.opened_at,
    exit_ts: position.closed_at,
    exit_reason: position.exit_reason,
  };
}

function tradeFromBacktest(trade) {
  return {
    net_pnl: trade.net_pnl,
    gross_pnl: trade.gross_pnl,
    fees: trade.fees,
    spread_cost: trade.spread_cost,
    slippage_cost: trade.slippage_cost,
    funding_cost: trade.funding_cost,
    entry_ts: trade.entry_ts,
    exit_ts: trade.exit_ts,
    exit_reason: trade.exit_reason,
  };
}

export function createEdgeService({ repos, config, logger, notifier = null }) {
  const risk = config.riskLimits;

  function latestBacktestRun() {
    return repos.backtest.listRuns(20).find((run) => run.status === 'complete') || null;
  }

  function groupTrades(trades, mapper) {
    const groups = new Map();
    for (const trade of trades) {
      const mapped = mapper(trade);
      if (mapped.net_pnl === undefined) continue;
      const key = `${trade.strategy_id}|${trade.regime || 'UNKNOWN'}|${trade.market_type}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(mapped);
    }
    return groups;
  }

  function scoredRows({ groups, source, stabilityMap, capital }) {
    const rows = [];
    for (const [key, trades] of groups) {
      const [strategyId, regime, marketType] = key.split('|');
      const strategy = getStrategy(strategyId);
      if (!strategy) continue;
      const metrics = computeMetrics(trades, { allocatedCapital: capital(marketType) });
      const edge = computeEdgeScore(metrics, { ddLimit: risk.max_dd_for_live_pct });
      if (!edge) continue;
      const stability = stabilityMap?.get(key) ?? null;
      const span = trades.length
        ? (Math.max(...trades.map((trade) => trade.exit_ts)) - Math.min(...trades.map((trade) => trade.entry_ts))) /
          86_400_000
        : 0;
      const gates = evaluateCellGates({
        metrics,
        stability,
        strategy,
        regime,
        source,
        risk,
        paperDays: source === 'paper' ? span : null,
      });
      rows.push({
        strategy_id: strategyId,
        regime,
        market_type: marketType,
        source,
        metrics,
        edge,
        stability,
        gated: gates.gated,
        gateReasons: gates.reasons,
        score: edge.score,
        paperDays: source === 'paper' ? span : null,
      });
    }
    return rows;
  }

  function rankRows(rows) {
    const byType = new Map();
    for (const row of rows) {
      const key = `${row.source}|${row.market_type}`;
      if (!byType.has(key)) byType.set(key, []);
      byType.get(key).push(row);
    }
    for (const group of byType.values()) {
      group.sort((a, b) => b.score - a.score);
      const count = group.length;
      group.forEach((row, index) => {
        row.rankPct = count > 1 ? 100 * (1 - index / (count - 1)) : 100;
      });
    }
  }

  function run() {
    const ts = Date.now();
    const day = istDayKey();
    const latest = repos.edge.latest();
    const currentState = new Map(
      latest
        .filter((row) => row.source === 'paper')
        .map((row) => [`${row.strategy_id}|${row.regime}|${row.market_type}`, row.state]),
    );

    const paper = scoredRows({
      groups: groupTrades(
        repos.positions.closed(5000).filter((position) => position.strategy_id),
        tradeFromPosition,
      ),
      source: 'paper',
      stabilityMap: buildStabilityMap(),
      capital: (marketType) => (marketType === 'spot' ? 100_000 : 10_000),
    });

    const run = latestBacktestRun();
    const backtestGroups = run
      ? groupTrades(repos.backtest.listTrades(run.id, 100_000), tradeFromBacktest)
      : new Map();
    const backtestCells = new Map(
      (run ? repos.backtest.listCells(run.id) : []).map((cell) => [
        `${cell.strategy_id}|${cell.regime}|${cell.market_type}`,
        cell.stability,
      ]),
    );
    const backtest = scoredRows({
      groups: backtestGroups,
      source: 'backtest',
      stabilityMap: backtestCells,
      capital: (marketType) => (marketType === 'spot' ? 100_000 : 10_000),
    });

    rankRows([...paper, ...backtest]);

    const promotionRows = [];
    for (const row of paper) {
      const key = `${row.strategy_id}|${row.regime}|${row.market_type}`;
      const previous = repos.edge.getStreak(row.strategy_id, row.regime, row.market_type, 'paper');
      const pass = !row.gated && row.rankPct >= 50;
      const streak = updateStreak(previous, { pass, day });
      repos.edge.setStreak({
        strategy_id: row.strategy_id,
        regime: row.regime,
        market_type: row.market_type,
        source: 'paper',
        pass_streak: streak.pass_streak,
        fail_streak: streak.fail_streak,
        last_day: streak.last_day,
      });
      const state = nextState({
        current: currentState.get(key) || 'shadow',
        pass,
        passStreak: streak.pass_streak,
        failStreak: streak.fail_streak,
        source: 'paper',
      });
      row.state = state.state;
      if (state.changed) {
        promotionRows.push({
          strategy_id: row.strategy_id,
          regime: row.regime,
          market_type: row.market_type,
          from_state: currentState.get(key) || 'shadow',
          to_state: state.state,
          score: row.score,
          rank_pct: row.rankPct,
          reasons: row.gateReasons,
        });
      }
    }
    for (const row of backtest) row.state = 'shadow';

    const rows = [...paper, ...backtest].map((row) => {
      const metrics = row.metrics;
      return {
        ts,
        strategy_id: row.strategy_id,
        regime: row.regime,
        market_type: row.market_type,
        source: row.source,
        trades: metrics.trades,
        wins: metrics.wins,
        losses: metrics.losses,
        win_rate: metrics.winRate,
        gross_pnl: metrics.grossPnl,
        fees: metrics.fees,
        funding_cost: metrics.fundingCost,
        spread_cost: metrics.spreadCost,
        slippage_cost: metrics.slippageCost,
        net_pnl: metrics.netPnl,
        profit_factor: metrics.profitFactor,
        expectancy: metrics.expectancy,
        avg_win: metrics.avgWin,
        avg_loss: metrics.avgLoss,
        payoff: metrics.payoff,
        lcb: metrics.lcb,
        max_dd_pct: metrics.maxDDPct,
        consistency: metrics.consistency,
        friction_multiple: metrics.frictionMultiple,
        stability: row.stability,
        score: row.score,
        rank_pct: row.rankPct,
        state: row.state,
        gate_reasons_json: JSON.stringify(row.gateReasons),
        metrics_json: JSON.stringify({
          edge: row.edge.components,
          gated: row.gated,
          paperDays: row.paperDays,
        }),
      };
    });
    repos.edge.insertScores(rows);
    for (const promotion of promotionRows) {
      repos.edge.addPromotion(promotion);
      void notifier?.notify({
        severity: promotion.to_state === 'paper' ? 'warning' : 'info',
        category: 'strategy',
        title: `${promotion.strategy_id} ${promotion.regime}/${promotion.market_type} → ${promotion.to_state}`,
        body: `Edge score ${promotion.score === null ? '—' : promotion.score.toFixed(1)}; rank ${promotion.rank_pct === null ? '—' : promotion.rank_pct.toFixed(0)}%`,
        data: promotion,
        dedupeKey: `promotion-${promotion.strategy_id}-${promotion.regime}-${promotion.market_type}-${promotion.to_state}`,
      });
    }

    const latestRows = repos.edge.latest();
    const allocations = [];
    const idle = [];
    const idleState = repos.market.getSyncState('edge:idle') || {};
    const previousIdle = new Map(repos.edge.latestIdle().map((row) => [row.wallet, row]));
    for (const [marketType, walletKey] of [
      ['perp', 'USD'],
      ['spot', 'INR'],
    ]) {
      const equity =
        walletKey === 'USD'
          ? (repos.wallet.get('USD')?.available || 0) + (repos.wallet.get('USD')?.reserved || 0)
          : repos.wallet.get('INR')?.available || 0;
      const eligibleCells = latestRows.filter(
        (row) =>
          row.market_type === marketType &&
          row.source === 'paper' &&
          (row.state === 'live' || row.state === 'live_candidate') &&
          !row.gated,
      );
      const eligibleCount = eligibleCells.length;
      const state = idleState[marketType] || { daysEligible: 0, lastDay: null, rampRemaining: 0 };
      let daysEligible = state.daysEligible || 0;
      if (eligibleCount > 0) {
        if (state.lastDay !== day) daysEligible += 1;
      } else {
        daysEligible = 0;
      }
      const previous = previousIdle.get(marketType);
      const wasActive = previous ? previous.active : true;
      const activeNow = eligibleCount === 0 ? true : wasActive ? daysEligible < 3 : false;
      let rampRemaining = state.rampRemaining || 0;
      if (wasActive && !activeNow) rampRemaining = 3;
      let factor = 1;
      if (!activeNow && rampRemaining > 0) {
        const stage = 3 - rampRemaining;
        factor = [0.25, 0.5, 0.75][Math.min(2, Math.max(0, stage))];
        rampRemaining -= 1;
      }
      if (activeNow) rampRemaining = 0;

      const result = activeNow
        ? {
            wallet: marketType,
            equity,
            total: 0,
            idle: true,
            allocations: [],
            reason: eligibleCount ? 'idle_waiting_for_3_days' : 'no_live_eligible_cells',
          }
        : allocate({
            cells: latestRows.filter((row) => row.market_type === marketType),
            equity,
            risk,
            wallet: marketType,
            factor,
          });
      idleState[marketType] = { daysEligible, lastDay: day, rampRemaining };
      for (const row of result.allocations) {
        allocations.push({ ...row, ts });
      }
      if (result.allocations.length) {
        repos.edge.insertAllocations(
          result.allocations.map((row) => ({
            ts,
            strategy_id: row.strategy_id,
            regime: row.regime,
            market_type: row.market_type,
            wallet: row.wallet,
            equity: row.equity,
            budget: row.budget,
            weight: row.weight,
            edge_score: row.edge_score,
            caps_json: JSON.stringify({
              max_capital_allocation_pct: risk.max_capital_allocation_pct,
              max_strategy_allocation_pct: risk.max_strategy_allocation_pct,
              ramp_factor: factor,
            }),
            reason: row.reason,
          })),
        );
      }
      repos.edge.recordIdle(marketType, result.idle, result.reason, {
        eligible: eligibleCount,
        daysEligible,
        rampRemaining,
        rampFactor: factor,
        total: result.total,
        equity,
      });
      idle.push({
        wallet: marketType,
        active: result.idle,
        total: result.total,
        equity,
        reason: result.reason,
        daysEligible,
        rampRemaining,
      });
    }
    repos.market.setSyncState('edge:idle', idleState);

    const summary = {
      ts,
      cells: rows.length,
      paperCells: paper.length,
      backtestCells: backtest.length,
      promotions: promotionRows.length,
      idle,
      allocations: allocations.length,
      backtestRun: run ? run.id : null,
    };
    repos.market.setSyncState('edge:last_run', summary);
    logger.info('edge evaluation', summary);
    return summary;
  }

  function buildStabilityMap() {
    const run = latestBacktestRun();
    if (!run) return new Map();
    return new Map(
      repos.backtest.listCells(run.id).map((cell) => [
        `${cell.strategy_id}|${cell.regime}|${cell.market_type}`,
        cell.stability,
      ]),
    );
  }

  function view() {
    const rows = repos.edge.latest();
    const byCell = new Map();
    for (const row of rows) {
      const key = `${row.strategy_id}|${row.regime}|${row.market_type}`;
      const existing = byCell.get(key);
      if (!existing || (existing.source === 'backtest' && row.source === 'paper')) {
        byCell.set(key, row);
      }
    }
    return {
      cells: [...byCell.values()].sort((a, b) => b.score - a.score),
      idle: repos.edge.latestIdle(),
      idleHistory: repos.edge.idleHistory(40),
      allocations: repos.edge.latestAllocations(),
      promotions: repos.edge.promotions(50),
      lastRun: repos.market.getSyncState('edge:last_run'),
    };
  }

  return { run, view };
}
