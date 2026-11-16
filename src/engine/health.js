import os from 'node:os';
import { databaseInfo } from '../db/index.js';
import { emitEvent } from '../events.js';

/**
 * Periodic system-health sampler. Real measurements only: process memory, DB size and
 * counts, scheduler state, power state, risk-hash status. Stored in SQLite so the
 * dashboard shows history rather than invented values.
 */
export function createHealthMonitor({ db, config, repos, getState, getConnections = null, logger }) {
  const startedAt = Date.now();

  function sample(reason = 'scheduled') {
    const mem = process.memoryUsage();
    const dbInfo = databaseInfo(db);
    const state = getState();
    const payload = {
      reason,
      pid: process.pid,
      node: process.version,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      loadAvg1: Math.round(os.loadavg()[0] * 100) / 100,
      dbSizeBytes: dbInfo.sizeBytes,
      dbJournalMode: dbInfo.journalMode,
      auditRows: db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n,
      healthRows: repos.health.count(),
      power: state.power,
      autoTrader: state.autoTrader,
      mode: state.mode,
      safeMode: state.safeMode,
      schedulerRunning: state.scheduler?.running ?? false,
      riskHashOk: config.riskStatus.ok,
      connections: getConnections ? getConnections() : null,
    };
    const ts = Date.now();
    repos.health.insert(ts, payload);
    const cutoff = ts - config.app.retention.healthDays * 86_400_000;
    const pruned = repos.health.prune(cutoff);
    if (pruned > 0) logger.debug('pruned health rows', { pruned });
    emitEvent('health', { ts, data: payload });
    return { ts, data: payload };
  }

  return { sample };
}
