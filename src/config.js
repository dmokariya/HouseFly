import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Minimal .env reader. Values are never logged. Existing process.env values win,
 * matching common dotenv behaviour.
 */
export function readEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

function readJson(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`${label} is missing or unreadable: ${file} (${err.code || err.message})`);
  }
  try {
    return { raw, data: JSON.parse(raw) };
  } catch (err) {
    throw new Error(`${label} is not valid JSON: ${file} (${err.message})`);
  }
}

function requireNumber(value, name, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`config: ${name} must be a number`);
  }
  if (integer && !Number.isInteger(value)) throw new Error(`config: ${name} must be an integer`);
  if (value < min || value > max) throw new Error(`config: ${name} must be between ${min} and ${max}`);
  return value;
}

function validateApp(app) {
  if (!app || typeof app !== 'object') throw new Error('config: app.json must be an object');
  if (typeof app.host !== 'string' || !app.host) throw new Error('config: app.host is required');
  requireNumber(app.port, 'app.port', { min: 1, max: 65535, integer: true });
  if (typeof app.timezone !== 'string' || !app.timezone) throw new Error('config: app.timezone is required');
  if (typeof app.dataDir !== 'string' || !app.dataDir) throw new Error('config: app.dataDir is required');
  if (typeof app.logDir !== 'string' || !app.logDir) throw new Error('config: app.logDir is required');
  if (app.region !== 'india') {
    throw new Error('config: app.region must be "india" — this build targets Delta Exchange India only');
  }
  if (!app.backup || typeof app.backup.dir !== 'string' || !app.backup.dir) {
    throw new Error('config: app.backup.dir is required');
  }
  requireNumber(app.backup.retentionCount, 'app.backup.retentionCount', { min: 1, max: 365, integer: true });
  requireNumber(app.backup.intervalMs, 'app.backup.intervalMs', { min: 60_000, max: 7 * 86_400_000 });
  return app;
}

function validateRiskLimits(limits) {
  const required = [
    'max_daily_loss_pct',
    'max_drawdown_pct',
    'risk_per_trade_pct',
    'max_leverage',
    'max_concurrent_positions',
    'max_capital_allocation_pct',
    'max_strategy_allocation_pct',
    'max_instrument_exposure_pct',
    'max_position_notional_pct',
    'max_daily_trades',
  ];
  for (const key of required) {
    if (typeof limits[key] !== 'number') throw new Error(`risk-limits: ${key} must be a number`);
  }
  if (limits.max_daily_loss_pct <= 0 || limits.max_daily_loss_pct > 100) {
    throw new Error('risk-limits: max_daily_loss_pct out of range');
  }
  if (limits.max_capital_allocation_pct <= 0 || limits.max_capital_allocation_pct > 100) {
    throw new Error('risk-limits: max_capital_allocation_pct out of range');
  }
  return limits;
}

export function readDeltaCredentials({ rootDir = DEFAULT_ROOT, env = process.env } = {}) {
  const effective = { ...readEnvFile(path.join(rootDir, '.env')), ...env };
  return {
    apiKey: effective.DELTA_API_KEY || '',
    apiSecret: effective.DELTA_API_SECRET || '',
    proxyUrl: effective.DELTA_PROXY_URL || '',
    expectedEgressIp: effective.DELTA_EXPECTED_EGRESS_IP || '',
    liveFlag: effective.DELTA_LIVE_TRADING_ENABLED === 'true',
  };
}

/**
 * Loads configuration from a root directory. Accepts an env override so tests can build
 * an isolated root without mutating the real config, data directory or process.env.
 */
export function loadConfig({ rootDir = DEFAULT_ROOT, env = process.env, envFile = true } = {}) {
  const effectiveEnv = { ...(envFile ? readEnvFile(path.join(rootDir, '.env')) : {}), ...env };

  const appFile = path.join(rootDir, 'config', 'app.json');
  const riskFile = path.join(rootDir, 'config', 'risk-limits.json');
  const approvedFile = path.join(rootDir, 'config', 'risk-limits.approved.json');

  const { data: app } = readJson(appFile, 'config/app.json');
  validateApp(app);
  const { raw: riskRaw, data: riskLimits } = readJson(riskFile, 'config/risk-limits.json');
  validateRiskLimits(riskLimits);
  const { data: universe } = readJson(path.join(rootDir, 'config', 'universe.json'), 'config/universe.json');
  if (!universe.weights || !universe.perp || !universe.spot) {
    throw new Error('config: universe.json must define weights, perp and spot gates');
  }
  const { data: costs } = readJson(path.join(rootDir, 'config', 'costs.json'), 'config/costs.json');
  if (!costs.perp || !costs.spot) throw new Error('config: costs.json must define perp and spot');
  const { data: strategyRanges } = readJson(
    path.join(rootDir, 'config', 'strategies.json'),
    'config/strategies.json',
  );

  const actualHash = crypto.createHash('sha256').update(riskRaw).digest('hex');
  let approved = null;
  let approvedError = null;
  try {
    approved = readJson(approvedFile, 'config/risk-limits.approved.json').data;
  } catch (err) {
    approvedError = err.message;
  }
  const riskOk = Boolean(
    approved &&
      typeof approved.sha256 === 'string' &&
      approved.sha256 === actualHash &&
      (approved.file === undefined || approved.file === 'risk-limits.json'),
  );

  const port = effectiveEnv.HOUSEFLY_PORT
    ? requireNumber(Number(effectiveEnv.HOUSEFLY_PORT), 'HOUSEFLY_PORT', {
        min: 1,
        max: 65535,
        integer: true,
      })
    : app.port;

  const dataDir = path.resolve(rootDir, effectiveEnv.HOUSEFLY_DATA_DIR || app.dataDir);
  const logDir = path.resolve(
    rootDir,
    effectiveEnv.HOUSEFLY_LOG_DIR || path.join(dataDir === path.resolve(rootDir, app.dataDir) ? app.logDir : 'logs'),
  );
  const rawBackupDir = effectiveEnv.HOUSEFLY_BACKUP_DIR || app.backup.dir;
  const backupDir = rawBackupDir.startsWith('~/')
    ? path.join(os.homedir(), rawBackupDir.slice(2))
    : path.resolve(rootDir, rawBackupDir);

  const envSummary = {
    hasApiKey: Boolean(effectiveEnv.DELTA_API_KEY),
    hasApiSecret: Boolean(effectiveEnv.DELTA_API_SECRET),
    hasProxy: Boolean(effectiveEnv.DELTA_PROXY_URL),
    liveTradingFlag: effectiveEnv.DELTA_LIVE_TRADING_ENABLED === 'true',
    expectedEgressIp: effectiveEnv.DELTA_EXPECTED_EGRESS_IP || null,
  };

  return {
    rootDir,
    app: { ...app, port, host: app.host },
    riskLimits,
    universe,
    costs,
    strategyRanges,
    riskStatus: {
      ok: riskOk,
      actualHash,
      expectedHash: approved?.sha256 || null,
      approved: approved || null,
      error: approvedError,
      checkedAt: Date.now(),
    },
    envSummary,
    uiToken: effectiveEnv.HOUSEFLY_UI_TOKEN?.trim() || null,
    logLevel: effectiveEnv.HOUSEFLY_LOG_LEVEL || 'info',
    runtime: {
      disableNetwork: effectiveEnv.HOUSEFLY_DISABLE_NETWORK === '1',
      // Paper entries forward-test and accumulate paper evidence unless strictly gated.
      // Tri-state: env 1 forces bypass on, env 0 forces the exact gate, unset follows
      // app.json's trading.paperModeBypassesBacktestGate.
      allowGatedPaper:
        effectiveEnv.HOUSEFLY_ALLOW_GATED_PAPER === '1'
          ? true
          : effectiveEnv.HOUSEFLY_ALLOW_GATED_PAPER === '0'
            ? false
            : app.trading?.paperModeBypassesBacktestGate === true,
    },
    paths: {
      configDir: path.join(rootDir, 'config'),
      dataDir,
      logDir,
      dbFile: path.join(dataDir, 'housefly.db'),
      backupDir,
      migrationsDir: path.join(rootDir, 'src', 'db', 'migrations'),
      webDir: path.join(rootDir, 'web'),
      reportsDir: path.join(dataDir, 'reports'),
    },
  };
}
