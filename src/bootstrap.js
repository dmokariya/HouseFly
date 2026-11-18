import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, readDeltaCredentials } from './config.js';
import { createLogger } from './logger.js';
import { openDatabase, databaseIntegrity } from './db/index.js';
import { migrate } from './db/migrate.js';
import { pruneExpired } from './db/retention.js';
import { createAppStateRepository } from './db/repositories/app-state.js';
import { createAuditRepository } from './db/repositories/audit.js';
import { createHealthRepository } from './db/repositories/health.js';
import { createPositionsRepository } from './db/repositories/positions.js';
import { createMarketRepository } from './db/repositories/market.js';
import { createStrategyRepository } from './db/repositories/strategies.js';
import { createBacktestRepository } from './db/repositories/backtest.js';
import { createWalletRepository } from './db/repositories/wallet.js';
import { createOrdersRepository } from './db/repositories/orders.js';
import { createBreakRepository } from './db/repositories/break.js';
import { createEdgeRepository } from './db/repositories/edge.js';
import { createRiskRepository } from './db/repositories/risk.js';
import { createNotificationRepository } from './db/repositories/notifications.js';
import { createBackupRepository } from './db/repositories/backups.js';
import { createNotifier } from './notify/notifier.js';
import { createBackupService } from './backup/service.js';
import { githubStatus } from './backup/github.js';
import { createQuoteProvider } from './execution/quotes.js';
import { createPaperBroker } from './execution/paper-broker.js';
import { createExecutionService } from './execution/service.js';
import { createBreakEngine } from './engine/break.js';
import { createAutoTrader } from './engine/autotrader.js';
import { createEdgeService } from './learning/edge-service.js';
import { createRiskEngine } from './risk/engine.js';
import { createLiveGate } from './risk/live-gate.js';
import { createLiveBroker } from './execution/live-broker.js';
import { createScheduler } from './engine/scheduler.js';
import { createPowerEngine } from './engine/power.js';
import { createHealthMonitor } from './engine/health.js';
import { createDeltaConnections } from './engine/connections.js';
import { createMarketSync } from './market/sync.js';
import { createStrategyRunner } from './engine/strategy-runner.js';
import { strategyRows, validateRegistry } from './strategies/registry.js';
import { createBacktestService } from './backtest/service.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Give the dashboard time to load before a catch-up backup blocks the event loop with
// VACUUM INTO (roughly 15s on a 445 MB database).
const BOOT_BACKUP_GRACE_MS = 90_000;

function readVersion(rootDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

/**
 * Startup sequence (documented in docs/01 §4.2):
 * config → logger → data dirs → DB open → migrations → integrity → risk hash →
 * repositories → scheduler (stopped) → power OFF → ready for HTTP.
 */
export function bootstrap({ rootDir = ROOT, env = process.env } = {}) {
  const startedAt = Date.now();
  const config = loadConfig({ rootDir, env });
  const logger = createLogger({
    dir: config.paths.logDir,
    level: config.logLevel,
    retentionDays: config.app.retention.logDays,
    toConsole: env.NODE_ENV !== 'test',
  });

  fs.mkdirSync(config.paths.dataDir, { recursive: true });
  fs.mkdirSync(config.paths.reportsDir, { recursive: true });

  const db = openDatabase(config.paths.dbFile);
  const migrationResult = migrate(db, config.paths.migrationsDir, logger);
  const integrityOk = databaseIntegrity(db);

  const repos = {
    appState: createAppStateRepository(db),
    audit: createAuditRepository(db),
    health: createHealthRepository(db),
    positions: createPositionsRepository(db),
    market: createMarketRepository(db),
    strategies: createStrategyRepository(db),
    backtest: createBacktestRepository(db),
    wallet: createWalletRepository(db),
    orders: createOrdersRepository(db),
    break: createBreakRepository(db),
    edge: createEdgeRepository(db),
    risk: createRiskRepository(db),
    notifications: createNotificationRepository(db),
    backups: createBackupRepository(db),
  };

  const seededUsd = repos.wallet.get('USD');
  const seededInr = repos.wallet.get('INR');
  repos.wallet.ensure('USD', 10_000);
  repos.wallet.ensure('INR', 100_000);
  if (!seededUsd || !seededInr) {
    repos.audit.append({
      actor: 'system',
      action: 'paper_wallet_seeded',
      subject: 'wallets',
      detail: { usd: seededUsd ? null : 10_000, inr: seededInr ? null : 100_000 },
    });
  }

  if (!config.riskStatus.ok) {
    repos.audit.append({
      actor: 'system',
      action: 'risk_hash_mismatch',
      subject: 'config/risk-limits.json',
      detail: {
        expected: config.riskStatus.expectedHash,
        actual: config.riskStatus.actualHash,
        error: config.riskStatus.error,
      },
    });
    logger.error('risk-limit hash mismatch — SAFE MODE', {
      expected: config.riskStatus.expectedHash,
      actual: config.riskStatus.actualHash,
    });
  }
  if (!integrityOk) {
    repos.audit.append({ actor: 'system', action: 'db_integrity_failed', subject: config.paths.dbFile });
    logger.error('database integrity check failed — SAFE MODE');
  }

  const safeMode = !config.riskStatus.ok || !integrityOk;
  const scheduler = createScheduler({ logger });
  const notifier = createNotifier({
    repos,
    config,
    appState: repos.appState,
    logger,
    macosEnabled: env.NODE_ENV !== 'test',
  });
  const backups = createBackupService({ db, config, repos, logger, notifier });
  const connections = createDeltaConnections({
    config,
    credentials: readDeltaCredentials({ rootDir, env }),
    logger,
    notifier,
  });
  const quoteProvider = createQuoteProvider({ repos, connections, costs: config.costs });
  const liveGate = createLiveGate({
    client: connections.client,
    config,
    appState: repos.appState,
    audit: repos.audit,
    logger,
    notifier,
  });
  const paperBroker = createPaperBroker({
    db,
    repos,
    config,
    getQuote: quoteProvider.getQuote,
    logger,
  });
  const liveBroker = createLiveBroker({
    client: connections.client,
    repos,
    gate: liveGate,
    config,
    logger,
  });
  const routingBroker = {
    open: (intent) =>
      repos.appState.get('mode', 'paper') === 'live' ? liveBroker.open(intent) : paperBroker.open(intent),
    close: (positionId, options) =>
      repos.appState.get('mode', 'paper') === 'live'
        ? liveBroker.close(positionId, options)
        : paperBroker.close(positionId, options),
    reconcile: () => liveBroker.reconcile(),
    getLiveEquity: (marketType) => liveBroker.getLiveEquity?.(marketType),
    syncBalances: () => liveBroker.syncBalances?.(),
  };
  const execution = createExecutionService({
    repos,
    broker: routingBroker,
    config,
    getQuote: quoteProvider.getQuote,
    connections,
    logger,
    notifier,
  });
  let autoTrader = null;
  let bootBackupTimer = null;
  const breakEngine = createBreakEngine({
    repos,
    audit: repos.audit,
    execution,
    logger,
    notifier,
  });
  const power = createPowerEngine({
    appState: repos.appState,
    audit: repos.audit,
    positions: repos.positions,
    scheduler,
    logger,
    safeMode,
    onPowerOn: () => connections.start(),
    onPowerOff: () => {
      connections.stop();
      backtests?.close();
    },
  });
  const risk = createRiskEngine({
    repos,
    config,
    execution,
    audit: repos.audit,
    logger,
    notifier,
  });
  risk.setLiveGate(liveGate);
  execution.setRiskCheck((args) =>
    risk.preTrade({ ...args, mode: repos.appState.get('mode', 'paper') }),
  );
  autoTrader = createAutoTrader({
    appState: repos.appState,
    audit: repos.audit,
    repos,
    execution,
    breakEngine,
    power,
    logger,
    config,
  });
  const healthMonitor = createHealthMonitor({
    db,
    config,
    repos,
    getState: () => power.snapshot(),
    getConnections: () => connections.snapshot(),
    logger,
  });
  const market = createMarketSync({
    client: connections.client,
    repos,
    logger,
    universeLimits: config.universe,
  });
  validateRegistry();
  repos.strategies.upsertStrategies(strategyRows());
  const runner = createStrategyRunner({ repos, logger, config });
  const backtests = createBacktestService({ rootDir, repos, config, logger });
  const edgeService = createEdgeService({ repos, config, logger, notifier });

  scheduler.register('health', config.app.scheduler.healthSampleMs, () =>
    healthMonitor.sample('scheduled'),
  );
  scheduler.register('retention', config.app.scheduler.retentionPruneMs, () => {
    const pruned = pruneExpired(db, {
      eventsDays: config.app.retention.eventsDays,
      universeDays: Number(config.app.retention.universeDays) || 7,
    });
    // docs/05: target DB < 2 GB with an alert. Raw tickers are an upsert and produce no
    // history, so universe snapshots are the table that actually needs a bound.
    const dbBytes = fs.statSync(config.paths.dbFile).size;
    const DB_ALERT_BYTES = 2 * 1024 ** 3;
    if (dbBytes >= DB_ALERT_BYTES) {
      const day = new Date().toISOString().slice(0, 10);
      if (repos.market.getSyncState('storage:alert_day') !== day) {
        repos.market.setSyncState('storage:alert_day', day);
        void notifier.notify({
          severity: 'warning',
          category: 'storage',
          title: 'Database above 2 GB',
          body: `${(dbBytes / 1024 / 1024).toFixed(0)} MB. Archive or prune analytics before it grows further.`,
          dedupeKey: `db-size-${day}`,
        });
      }
    }
    return pruned;
  });
  scheduler.register('egress', 60_000, () => connections.checkEgress());
  scheduler.register('market', 300_000, async () => {
    if (config.runtime.disableNetwork) return { skipped: 'network_disabled' };
    const summary = await market.refreshAll();
    const eligible = repos.market
      .latestUniverse()
      .rows.filter((row) => row.eligible)
      .map((row) => row.symbol);
    connections.subscribeTickers(eligible);
    return summary;
  });
  scheduler.register(
    'candles',
    300_000,
    () => market.topUpCandles(),
    { immediate: false },
  );
  scheduler.register('strategies', 300_000, () => runner.runNow());
  scheduler.register('positions', 5_000, () => execution.manage());
  scheduler.register('autotrader', 15_000, () => autoTrader.run());
  scheduler.register('edge', 900_000, () => edgeService.run());
  scheduler.register('risk', 30_000, () => risk.refresh());
  // A boot must not wait for a backup: VACUUM INTO on a multi-hundred-MB database takes
  // 15s+ and used to block the HTTP listener. The periodic task keeps the normal cadence;
  // a backup that is already due is caught up shortly after the dashboard is loadable, and
  // is skipped entirely after a quick restart.
  const lastBackup = repos.backups.latest();
  const backupDue =
    !lastBackup || Date.now() - Number(lastBackup.ts) >= config.app.backup.intervalMs;
  scheduler.register(
    'backup',
    config.app.backup.intervalMs,
    () => backups.runBackup({ trigger: 'scheduled' }),
    { immediate: false },
  );
  if (backupDue) {
    // Unref'd: a pending catch-up must never keep the process (or a test runner) alive
    // after shutdown. The scheduler still runs it at the normal cadence.
    bootBackupTimer = setTimeout(() => {
      if (!scheduler.isRunning()) return;
      try {
        scheduler.runNow('backup');
      } catch (err) {
        logger.error('catch-up backup failed', { error: err.message });
      }
    }, BOOT_BACKUP_GRACE_MS);
    bootBackupTimer.unref?.();
  }
  scheduler.register('vacuum', 86_400_000, () => {
    const last = repos.market.getSyncState('db:last_vacuum') || 0;
    if (Date.now() - last < 30 * 86_400_000) return { skipped: 'recent' };
    db.exec('VACUUM');
    repos.market.setSyncState('db:last_vacuum', Date.now());
    logger.info('database vacuum complete');
    return { vacuumed: true, at: Date.now() };
  });

  power.boot();
  // PowerStation owns the OS process lifecycle. Starting the process starts the
  // background engine unless powerOffByDefault is configured; stopping the process stops
  // everything. SAFE MODE keeps background work stopped.
  const powerOffByDefault = Boolean(config.app?.boot?.powerOffByDefault);
  if (!safeMode && !powerOffByDefault) {
    try {
      power.on({ actor: 'boot' });
    } catch (err) {
      logger.error('engine autostart failed', { error: err.message });
    }
  }

  logger.info('HouseFly ready', {
    version: readVersion(rootDir),
    host: config.app.host,
    port: config.app.port,
    migrationsApplied: migrationResult.applied.length,
    migrationsSkipped: migrationResult.skipped.length,
    safeMode,
    riskHashOk: config.riskStatus.ok,
  });

  let closed = false;
  /** Stops every background loop, closes sockets and releases SQLite/log handles once. */
  async function close() {
    if (closed) return;
    closed = true;
    if (bootBackupTimer) {
      clearTimeout(bootBackupTimer);
      bootBackupTimer = null;
    }
    scheduler.stop();
    connections.stop();
    try {
      backtests?.close();
    } catch {
      /* already closed */
    }
    try {
      db.close();
    } catch {
      /* already closed */
    }
    await logger.close();
  }

  return {
    config,
    logger,
    db,
    repos,
    scheduler,
    power,
    healthMonitor,
    connections,
    market,
    runner,
    backtests,
    wallet: repos.wallet,
    broker: paperBroker,
    paperBroker,
    liveBroker,
    routingBroker,
    liveGate,
    risk,
    execution,
    autoTrader,
    breakEngine,
    quoteProvider,
    edgeService,
    notifier,
    backups,
    githubStatus: () => githubStatus(rootDir),
    safeMode,
    integrityOk,
    migrationResult,
    startedAt,
    version: readVersion(rootDir),
    rootDir,
    close,
  };
}
