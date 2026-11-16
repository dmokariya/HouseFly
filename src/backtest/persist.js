import fs from 'node:fs';
import path from 'node:path';

/** Persists a completed backtest result (cells, trades, report, JSON, run status). */
export function persistBacktestResult({ repos, config, runId, result, state = null }) {
  const cells = result.cells.map((cell) => ({
    run_id: runId,
    strategy_id: cell.strategy_id,
    version: cell.version || '1.0.0',
    params_json: JSON.stringify(cell.params || {}),
    market_type: cell.market_type,
    regime: cell.regime,
    trades: cell.trades,
    wins: cell.wins,
    losses: cell.losses,
    win_rate: cell.winRate,
    gross_pnl: cell.grossPnl,
    fees: cell.fees,
    spread_cost: cell.spreadCost,
    slippage_cost: cell.slippageCost,
    funding_cost: cell.fundingCost,
    net_pnl: cell.netPnl,
    profit_factor: cell.profitFactor,
    expectancy: cell.expectancy,
    avg_win: cell.avgWin,
    avg_loss: cell.avgLoss,
    payoff: cell.payoff,
    max_dd_pct: cell.maxDDPct,
    consistency: cell.consistency,
    friction_multiple: cell.frictionMultiple,
    sharpe: cell.sharpe,
    lcb: cell.lcb,
    stability: cell.stability,
    gated: cell.gated ? 1 : 0,
    gate_reasons_json: JSON.stringify(cell.gateReasons),
    wf_json: JSON.stringify(cell.wf),
    symbols_json: JSON.stringify(cell.symbols),
    funding_excluded: 0,
  }));
  const trades = result.trades.map((trade) => ({ run_id: runId, ...trade }));
  repos.backtest.insertCells(cells);
  repos.backtest.insertTrades(trades);

  fs.mkdirSync(config.paths.reportsDir, { recursive: true });
  const reportPath = path.join(config.paths.reportsDir, `backtest-${runId}.md`);
  const jsonPath = path.join(config.paths.reportsDir, `backtest-${runId}.json`);
  fs.writeFileSync(reportPath, result.reportMarkdown);
  fs.writeFileSync(
    jsonPath,
    JSON.stringify({ summary: result.summary, cells: result.cells, folds: result.folds }, null, 2),
  );
  repos.backtest.finishRun(runId, {
    status: 'complete',
    summary: result.summary,
    report: result.reportMarkdown,
  });
  return {
    ...(state || {}),
    running: false,
    finishedAt: Date.now(),
    summary: result.summary,
    reportPath,
  };
}
