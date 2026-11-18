import { Worker } from 'node:worker_threads';
import { persistBacktestResult } from './persist.js';

const DAY = 86_400_000;
const HOLDOUT_DAYS = 30;

function resolveHoldoutStart(repos) {
  const saved = repos.market.getSyncState('backtest:holdout_start');
  const value = Number(saved);
  if (Number.isFinite(value) && value > 0) return value;
  const start = Date.now() - HOLDOUT_DAYS * DAY;
  repos.market.setSyncState('backtest:holdout_start', start);
  return start;
}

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

  const interrupted = repos.backtest.failRunning('interrupted_by_restart');
  if (interrupted.changes) {
    logger.warn('marked interrupted backtests as failed', { count: interrupted.changes });
  }

  function persistResult(runId, result) {
    state = persistBacktestResult({ repos, config, runId, result, state });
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
    // The holdout cutoff is fixed the first time a backtest runs and never moves. Selection
    // data ends before it; the reserved window is not re-consumed by later runs.
    const holdoutStart = Number(options.holdoutStart) || resolveHoldoutStart(repos);
    const runOptions = { ...options, holdoutStart };
    const runId = repos.backtest.createRun(runOptions);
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
      workerData: { rootDir, options: { ...runOptions, runId } },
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
      if (state.runId) {
        repos.backtest.finishRun(state.runId, {
          status: 'failed',
          error: 'interrupted_by_shutdown',
        });
      }
      state = { ...state, running: false, error: 'interrupted_by_shutdown', finishedAt: Date.now() };
    }
  }

  return { start, status, close };
}
