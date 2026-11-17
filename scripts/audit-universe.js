#!/usr/bin/env node
/**
 * Audits the latest universe snapshot against the configured gates.
 * Usage: npm run audit-universe [-- --json]
 *
 * Hard checks fail the process (non-zero exit). Warnings are informational.
 */
import Database from 'better-sqlite3';
import { loadConfig } from '../src/config.js';

const config = loadConfig();
const db = new Database(config.paths.dbFile, { readonly: true });
const limits = config.universe;
const now = Date.now();
const checks = [];
const warnings = [];

function check(name, ok, detail = '') {
  checks.push({ name, ok, detail });
}
function warn(name, detail) {
  warnings.push({ name, detail });
}
function parse(row) {
  return {
    ...row,
    eligible: Boolean(row.eligible),
    reasons: row.reasons_json ? JSON.parse(row.reasons_json) : [],
    metrics: row.metrics_json ? JSON.parse(row.metrics_json) : {},
  };
}
function gateFailures(row) {
  return row.reasons.filter((reason) => reason.gate !== 'rank');
}
function primaryReason(row) {
  const failures = gateFailures(row);
  if (!failures.length) return row.reasons.some((r) => r.gate === 'rank') ? 'rank_cap' : 'unknown';
  return failures.map((r) => r.gate).join('+');
}
function money(value, symbol = '$') {
  if (!Number.isFinite(Number(value))) return '—';
  const locale = symbol === '₹' ? 'en-IN' : 'en-US';
  return `${symbol}${Number(value).toLocaleString(locale, { maximumFractionDigits: 0 })}`;
}

const ts = db.prepare('SELECT MAX(ts) AS ts FROM universe_scores').get()?.ts;
if (!ts) {
  console.error('No universe snapshot found. Turn the Engine ON and refresh market.');
  process.exit(1);
}
const rows = db
  .prepare('SELECT * FROM universe_scores WHERE ts = ? ORDER BY market_type, score DESC')
  .all(ts)
  .map(parse);
const snapshotAgeMin = (now - ts) / 60_000;
const perps = rows.filter((row) => row.market_type === 'perp');
const spots = rows.filter((row) => row.market_type === 'spot');
const eligiblePerps = perps.filter((row) => row.eligible);
const eligibleSpots = spots.filter((row) => row.eligible);
const rankOnly = rows.filter(
  (row) => !row.eligible && row.reasons.length === 1 && row.reasons[0].gate === 'rank',
);
const watch = rows.filter((row) => row.reasons.some((reason) => reason.gate === 'watch_only'));

// --- hard checks -----------------------------------------------------------
const weightSum = Object.values(limits.weights).reduce((sum, value) => sum + value, 0);
check('score weights sum to 1', Math.abs(weightSum - 1) < 1e-9, `sum=${weightSum.toFixed(4)}`);
check(
  'same snapshot for perps and spot',
  perps.length > 0 && spots.length > 0,
  `${perps.length} perps, ${spots.length} spot`,
);
check(
  'every eligible row has no gate failure',
  rows.filter((row) => row.eligible).every((row) => gateFailures(row).length === 0),
  `${rows.filter((row) => row.eligible).length} eligible rows`,
);
check(
  'every ineligible row has a reason',
  rows.filter((row) => !row.eligible).every((row) => row.reasons.length > 0),
  `${rows.filter((row) => !row.eligible).length} ineligible rows`,
);
check(
  'eligible perps within max_eligible',
  eligiblePerps.length <= limits.perp.max_eligible,
  `${eligiblePerps.length}/${limits.perp.max_eligible}`,
);
check(
  'eligible spot within max_eligible',
  eligibleSpots.length <= limits.spot.max_eligible,
  `${eligibleSpots.length}/${limits.spot.max_eligible}`,
);
check(
  'watch rows passed the hard gates',
  watch.every((row) => row.reasons.filter((reason) => reason.gate !== 'watch_only').length === 0),
  `${watch.length} watch-only rows`,
);
check(
  'no duplicate symbol in snapshot',
  new Set(rows.map((row) => `${row.symbol}|${row.market_type}`)).size === rows.length,
  `${rows.length} rows`,
);
check('scores are finite 0..100', rows.every((row) => Number.isFinite(row.score) && row.score >= 0 && row.score <= 100));
check(
  'eligible perps meet every configured gate',
  eligiblePerps.every((row) => {
    const m = row.metrics;
    return (
      (m.turnoverUsd ?? 0) >= limits.perp.min_turnover_usd_24h &&
      (m.spreadBps ?? Infinity) <= limits.perp.max_spread_bps &&
      (m.depthUsd ?? 0) >= limits.perp.min_depth_usd &&
      (m.roundTripFeeBps ?? Infinity) <= limits.perp.max_round_trip_fee_bps &&
      (m.fundingBpsPer8h === null || m.fundingBpsPer8h <= limits.perp.max_funding_bps_per_8h) &&
      (m.historyDays ?? 0) >= (limits.perp.min_eligible_history_days ?? limits.perp.min_history_days)
    );
  }),
  `${eligiblePerps.length} eligible perps`,
);
check(
  'eligible spot meets every configured gate',
  eligibleSpots.every((row) => {
    const m = row.metrics;
    return (
      (m.turnoverInr ?? 0) >= limits.spot.min_turnover_inr_24h &&
      (m.spreadBps ?? Infinity) <= limits.spot.max_spread_bps &&
      (m.depthInr ?? 0) >= limits.spot.min_depth_inr &&
      (m.feeBps ?? Infinity) <= limits.spot.max_fee_bps_per_side &&
      (m.historyDays ?? 0) >= (limits.spot.min_eligible_history_days ?? limits.spot.min_history_days)
    );
  }),
  `${eligibleSpots.length} eligible spot`,
);

// --- warnings --------------------------------------------------------------
if (snapshotAgeMin > 15) {
  warn('stale universe snapshot', `${snapshotAgeMin.toFixed(1)} minutes old — Engine may be OFF`);
}
const ticker = db.prepare('SELECT MAX(ts) AS ts FROM ticker_snapshots').get();
const tickerAgeMin = ticker?.ts ? (now - ticker.ts) / 60_000 : null;
if (tickerAgeMin === null || tickerAgeMin > 15) {
  warn('stale ticker snapshot', tickerAgeMin === null ? 'no tickers' : `${tickerAgeMin.toFixed(1)} minutes old`);
}
if (limits.perp.max_spread_bps > config.riskLimits.max_spread_bps) {
  warn(
    'universe/live spread mismatch',
    `universe allows ${limits.perp.max_spread_bps} bps perps but live risk limit is ${config.riskLimits.max_spread_bps} bps`,
  );
}
if (limits.spot.max_spread_bps > config.riskLimits.spot_max_spread_bps) {
  warn(
    'universe/live spot spread mismatch',
    `universe allows ${limits.spot.max_spread_bps} bps spot but live risk limit is ${config.riskLimits.spot_max_spread_bps} bps`,
  );
}
const lowTurnover = eligiblePerps.filter((row) => row.metrics.turnoverUsd < 500_000);
if (lowTurnover.length) {
  warn(
    'thin eligible perps',
    `${lowTurnover.length} eligible perps turn over under $500k: ${lowTurnover.map((row) => row.symbol).join(', ')}`,
  );
}
if (watch.length) {
  warn(
    'watch-only instruments',
    `${watch.length} hard-gate passers below the quality floor: ${watch.map((row) => row.symbol).join(', ')}`,
  );
}
const feeEdge = eligibleSpots.filter((row) => row.metrics.feeBps >= limits.spot.max_fee_bps_per_side);
if (feeEdge.length) {
  warn('spot fee at the gate', `${feeEdge.length} spot pairs sit exactly at the fee cap`);
}

// --- backfill coverage -----------------------------------------------------
const tradeablePerps = db
  .prepare("SELECT COUNT(*) AS n FROM products WHERE market_type = 'perp' AND tradeable = 1")
  .get().n;
const historyPerps = db
  .prepare(`
    SELECT COUNT(*) AS n FROM (
      SELECT c.symbol FROM candles c
      JOIN products p ON p.symbol = c.symbol
      WHERE c.resolution = '1h'
      GROUP BY c.symbol HAVING COUNT(*) >= 1440
    )
  `)
  .get().n;
check(
  'backfill coverage',
  historyPerps >= 30,
  `${historyPerps} symbols with >=60 days of 1h candles (of ${tradeablePerps} tradeable perps)`,
);
const highTurnoverNoHistory = db
  .prepare(`
    SELECT t.symbol, t.turnover_usd
    FROM ticker_snapshots t
    JOIN products p ON p.symbol = t.symbol
    WHERE p.market_type = 'perp' AND p.tradeable = 1
      AND NOT EXISTS (
        SELECT 1 FROM candles c WHERE c.symbol = t.symbol AND c.resolution = '1h'
        GROUP BY c.symbol HAVING COUNT(*) >= 1440
      )
    ORDER BY t.turnover_usd DESC LIMIT 8
  `)
  .all();
if (highTurnoverNoHistory.length) {
  warn(
    'liquid symbols with <60 days of history',
    highTurnoverNoHistory.map((row) => `${row.symbol} (${money(row.turnover_usd)})`).join(', '),
  );
}

// --- report ----------------------------------------------------------------
const failureCounts = new Map();
for (const row of rows) {
  for (const reason of gateFailures(row)) {
    failureCounts.set(reason.gate, (failureCounts.get(reason.gate) || 0) + 1);
  }
}
const multiReason = rows.filter((row) => gateFailures(row).length > 1).length;
const failed = checks.filter((entry) => !entry.ok);

if (process.argv.includes('--json')) {
  console.log(
    JSON.stringify(
      {
        snapshot: { ts, ageMinutes: snapshotAgeMin, tickerAgeMinutes: tickerAgeMin },
        counts: {
          rows: rows.length,
          perps: perps.length,
          spots: spots.length,
          eligiblePerps: eligiblePerps.length,
          eligibleSpots: eligibleSpots.length,
          watchOnly: watch.length,
          rankOnly: rankOnly.length,
          multiReason,
        },
        failures: Object.fromEntries([...failureCounts].sort((a, b) => b[1] - a[1])),
        checks,
        warnings,
        eligible: rows.filter((row) => row.eligible),
        watch: watch.map((row) => row.symbol),
        rankOnly: rankOnly.map((row) => row.symbol),
      },
      null,
      2,
    ),
  );
} else {
  console.log('HOUSEFLY universe audit');
  console.log(`Snapshot: ${new Date(ts).toISOString()} (${snapshotAgeMin.toFixed(1)} min old)`);
  if (tickerAgeMin !== null) console.log(`Tickers:  ${tickerAgeMin.toFixed(1)} min old`);
  console.log(
    `Rows: ${rows.length} · eligible ${eligiblePerps.length + eligibleSpots.length} ` +
      `(${eligiblePerps.length} perps + ${eligibleSpots.length} spot) · watch ${watch.length} · rank-capped ${rankOnly.length}`,
  );
  console.log(
    `Gate failures (counted per symbol): ${[...failureCounts]
      .sort((a, b) => b[1] - a[1])
      .map(([gate, n]) => `${gate} ${n}`)
      .join(' · ')}`,
  );
  console.log(`Symbols failing more than one gate: ${multiReason}`);
  console.log('');
  console.log('Eligible perps');
  console.log('SYMBOL       SCORE  TURNOVER      SPREAD  DEPTH        DAYS  FUNDING');
  for (const row of eligiblePerps) {
    const m = row.metrics;
    console.log(
      `${row.symbol.padEnd(12)} ${row.score.toFixed(1).padStart(5)}  ${money(m.turnoverUsd).padStart(12)}  ` +
        `${String(m.spreadBps?.toFixed(1) ?? '—').padStart(6)}  ${money(m.depthUsd).padStart(12)}  ` +
        `${String(m.historyDays ?? '—').padStart(4)}  ${m.fundingBpsPer8h?.toFixed(2) ?? '—'}`,
    );
  }
  console.log('');
  console.log('Eligible spot');
  console.log('SYMBOL       SCORE  TURNOVER INR  SPREAD  DEPTH INR    DAYS  FEE');
  for (const row of eligibleSpots) {
    const m = row.metrics;
    console.log(
      `${row.symbol.padEnd(12)} ${row.score.toFixed(1).padStart(5)}  ${money(m.turnoverInr, '₹').padStart(12)}  ` +
        `${String(m.spreadBps?.toFixed(1) ?? '—').padStart(6)}  ${money(m.depthInr, '₹').padStart(12)}  ` +
        `${String(m.historyDays ?? '—').padStart(4)}  ${m.feeBps?.toFixed(1)}`,
    );
  }
  console.log('');
  console.log('Non-qualifying by primary reason');
  const byPrimary = new Map();
  for (const row of rows.filter((entry) => !entry.eligible)) {
    const key = primaryReason(row);
    byPrimary.set(key, (byPrimary.get(key) || 0) + 1);
  }
  for (const [reason, count] of [...byPrimary].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${reason.padEnd(34)} ${count}`);
  }
  console.log('');
  console.log(`Checks: ${checks.length - failed.length}/${checks.length} passed`);
  for (const entry of checks) {
    console.log(`  ${entry.ok ? 'PASS' : 'FAIL'}  ${entry.name}${entry.detail ? ` — ${entry.detail}` : ''}`);
  }
  if (warnings.length) {
    console.log('');
    console.log('Warnings');
    for (const entry of warnings) console.log(`  WARN  ${entry.name} — ${entry.detail}`);
  }
}

db.close();
process.exitCode = failed.length ? 1 : 0;
