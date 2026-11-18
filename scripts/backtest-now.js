#!/usr/bin/env node
/**
 * Runs a backtest outside the app process and persists the result. Useful for long
 * runs that must survive a PowerStation/app restart.
 *
 * Usage: node scripts/backtest-now.js [days] [perpLimit]
 */
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/index.js';
import { createBacktestRepository } from '../src/db/repositories/backtest.js';
import { createMarketRepository } from '../src/db/repositories/market.js';
import { createLogger } from '../src/logger.js';
import { runBacktest } from '../src/backtest/run.js';
import { persistBacktestResult } from '../src/backtest/persist.js';
import { resolveHoldoutStart } from '../src/backtest/holdout.js';

const days = Math.min(730, Math.max(30, Number(process.argv[2]) || 365));
const perpLimit = Math.min(30, Math.max(1, Number(process.argv[3]) || 20));
const config = loadConfig();
const logger = createLogger({
  dir: config.paths.logDir,
  level: 'info',
  retentionDays: config.app.retention.logDays,
});
const db = openDatabase(config.paths.dbFile);
const repos = {
  backtest: createBacktestRepository(db),
  market: createMarketRepository(db),
};
const interrupted = repos.backtest.failRunning('interrupted_by_script_start');
if (interrupted.changes) logger.warn('marked interrupted runs as failed', { count: interrupted.changes });

// Same persisted cutoff as the in-app service: a script run must not slide the holdout.
const holdoutStart = resolveHoldoutStart(repos);
const options = { days, perpLimit, holdoutStart };
const runId = repos.backtest.createRun({ ...options, source: 'script' });
logger.info('backtest script started', { runId, days, perpLimit, holdoutStart });
let lastLog = 0;
try {
  const result = runBacktest({
    rootDir: config.rootDir,
    options,
    onProgress: (progress) => {
      const now = Date.now();
      if (now - lastLog > 30_000) {
        lastLog = now;
        logger.info('backtest progress', { runId, ...progress });
      }
    },
  });
  persistBacktestResult({ repos, config, runId, result });
  logger.info('backtest script complete', {
    runId,
    trades: result.summary.trades,
    fundingIncluded: result.summary.fundingIncluded,
    fundingMissing: result.summary.fundingMissing,
    fundingCost: result.cells.reduce((sum, cell) => sum + (cell.fundingCost || 0), 0),
    liveEligible: result.summary.liveEligible,
  });
  console.log(
    JSON.stringify(
      {
        ok: true,
        runId,
        trades: result.summary.trades,
        fundingIncluded: result.summary.fundingIncluded,
        fundingCost: result.cells.reduce((sum, cell) => sum + (cell.fundingCost || 0), 0),
        fundingMissing: result.summary.fundingMissing,
      },
      null,
      2,
    ),
  );
} catch (err) {
  repos.backtest.finishRun(runId, { status: 'failed', error: err.message });
  logger.error('backtest script failed', { runId, error: err.message });
  console.error(err);
  process.exitCode = 1;
} finally {
  db.close();
  await logger.close();
}
