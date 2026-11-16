import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

/**
 * Runs backtests in a worker thread so the dashboard and trading loops stay responsive.
 * Only one run at a time. Results are persisted as cells/trades plus Markdown and JSON.
 */
export function createBacktestService({ rootDir, repos, config, logger }) {
  let worker = null;
  let state = {
    running: false,
    runId: null,
    progress: null,
    error: null,
    startedAt: null,
    finishedAt: null,
    summary: null,
    reportPath: null,
  };

  function persistResult(runId, result) {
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
      funding_excluded: 1,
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
    state = {
      ...state,
      running: false,
      finishedAt: Date.now(),
      summary: result.summary,
      reportPath,
    };
  }

  function fail(runId, message) {
    if (runId) {
      repos.backtest.finishRun(runId, { status: 'failed', error: message });
    }
    state = { ...state, running: false, error: message, finishedAt: Date.now() };
    logger.error('backtest failed', { error: message });
  }

  function start(options = {}) {
    if (worker) return { started: false, runId: state.runId, reason: 'already_running' };
    const runId = repos.backtest.createRun(options);
    state = {
      running: true,
      runId,
      progress: { processed: 0, total: 0 },
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
      summary: null,
      reportPath: null,
    };
    worker = new Worker(new URL('./worker.js', import.meta.url), {
      workerData: { rootDir, options: { ...options, runId } },
    });
    worker.on('message', (message) => {
      if (message.type === 'progress') {
        state = { ...state, progress: message };
        return;
      }
      if (message.type === 'error') {
        fail(runId, message.error);
        worker?.terminate();
        worker = null;
        return;
      }
      if (message.type === 'result') {
        try {
          persistResult(runId, message.result);
        } catch (err) {
          fail(runId, err.message);
        }
        worker?.terminate();
        worker = null;
      }
    });
    worker.on('error', (err) => {
      fail(runId, err.message);
      worker = null;
    });
    worker.on('exit', (code) => {
      if (state.running && code !== 0) fail(runId, `worker exited with code ${code}`);
      worker = null;
    });
    return { started: true, runId };
  }

  function status() {
    return {
      running: state.running,
      runId: state.runId,
      progress: state.progress,
      error: state.error,
      startedAt: state.startedAt,
      finishedAt: state.finishedAt,
      summary: state.summary,
      reportPath: state.reportPath,
    };
  }

  function close() {
    if (worker) {
      worker.terminate();
      worker = null;
      state = { ...state, running: false };
    }
  }

  return { start, status, close };
}
