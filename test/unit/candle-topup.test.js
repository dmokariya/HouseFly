import test from 'node:test';
import assert from 'node:assert/strict';
import { createCandleTopUp } from '../../src/market/topup.js';

const HOUR = 3_600_000;
const M15 = 900_000;
const NOW = Date.UTC(2026, 10, 18, 4, 5, 0);

const row = (timeMs, close = 1) => ({
  time: timeMs / 1000,
  open: String(close),
  high: String(close),
  low: String(close),
  close: String(close),
  volume: '1',
});

function harness({ last = {}, rows = {}, fail = new Set() } = {}) {
  const stored = [];
  const calls = [];
  const repo = {
    latestCandleTs: (symbol, resolution) => last[`${symbol}|${resolution}`] ?? null,
    upsertCandles: (batch) => stored.push(...batch),
  };
  const client = {
    async get(path, { query }) {
      const key = `${query.symbol}|${query.resolution}`;
      calls.push({ key, start: Number(query.start), end: Number(query.end) });
      if (fail.has(key)) throw Object.assign(new Error('boom'), { code: 'E_TEST' });
      return { data: { result: rows[key] || [] } };
    },
  };
  return { stored, calls, repo, client };
}

test('skips a series until the bar after the last stored one has closed', async () => {
  // 15m last bar opened 03:45; the next (04:00) closes at 04:15, after `now`.
  // 1h last bar opened 02:00; the 03:00 bar closed at 04:00, before `now`.
  const last15 = NOW - 20 * 60_000;
  const last1h = Date.UTC(2026, 10, 18, 2, 0, 0);
  const rows = {
    'BTCUSD|1h': [row(last1h), row(last1h + HOUR)],
    'FUNDING:BTCUSD|1h': [row(last1h), row(last1h + HOUR)],
    'MARK:BTCUSD|1h': [row(last1h), row(last1h + HOUR)],
    'OI:BTCUSD|1h': [row(last1h), row(last1h + HOUR)],
  };
  const { calls, stored, repo, client } = harness({
    last: { 'BTCUSD|15m': last15, 'BTCUSD|1h': last1h, 'FUNDING:BTCUSD|1h': last1h, 'MARK:BTCUSD|1h': last1h, 'OI:BTCUSD|1h': last1h },
    rows,
  });
  const topup = createCandleTopUp({ client, repo });

  const summary = await topup.run({
    candidates: [{ symbol: 'BTCUSD', market_type: 'perp' }],
    now: NOW,
  });

  assert.equal(summary.skipped, 1, 'the 15m series is not due');
  assert.equal(summary.errors, 0);
  assert.equal(summary.requests, 4);
  assert.deepEqual(
    calls.map((call) => call.key).sort(),
    ['BTCUSD|1h', 'FUNDING:BTCUSD|1h', 'MARK:BTCUSD|1h', 'OI:BTCUSD|1h'],
  );
  assert.equal(calls.find((call) => call.key === 'BTCUSD|1h').start, last1h / 1000);
  assert.ok(stored.length >= 8);
});

test('spot candidates have no funding, mark or OI series', async () => {
  const last1h = Date.UTC(2026, 10, 18, 2, 0, 0);
  const { calls, repo, client } = harness({
    last: { 'BTC_INR|15m': NOW - 20 * 60_000, 'BTC_INR|1h': last1h },
    rows: { 'BTC_INR|1h': [row(last1h), row(last1h + HOUR)] },
  });
  const topup = createCandleTopUp({ client, repo });

  const summary = await topup.run({
    candidates: [{ symbol: 'BTC_INR', market_type: 'spot' }],
    now: NOW,
  });

  assert.equal(summary.requests, 1);
  assert.deepEqual(calls.map((call) => call.key), ['BTC_INR|1h']);
});

test('a symbol with no stored history is skipped; a manual backfill is required', async () => {
  const { calls, repo, client } = harness();
  const topup = createCandleTopUp({ client, repo });

  const summary = await topup.run({
    candidates: [{ symbol: 'NEWUSD', market_type: 'perp' }],
    now: NOW,
  });

  assert.equal(calls.length, 0);
  assert.equal(summary.skipped, 5);
  assert.equal(summary.requests, 0);
});

test('one failing series is logged and counted without stopping the rest', async () => {
  const last1h = Date.UTC(2026, 10, 18, 2, 0, 0);
  const warnings = [];
  const { repo, client } = harness({
    last: { 'BTCUSD|1h': last1h, 'FUNDING:BTCUSD|1h': last1h, 'MARK:BTCUSD|1h': last1h, 'OI:BTCUSD|1h': last1h },
    rows: {
      'FUNDING:BTCUSD|1h': [row(last1h), row(last1h + HOUR)],
      'MARK:BTCUSD|1h': [row(last1h), row(last1h + HOUR)],
      'OI:BTCUSD|1h': [row(last1h), row(last1h + HOUR)],
    },
    fail: new Set(['BTCUSD|1h']),
  });
  const topup = createCandleTopUp({
    client,
    repo,
    logger: { warn: (message, data) => warnings.push({ message, data }) },
  });

  const summary = await topup.run({
    candidates: [{ symbol: 'BTCUSD', market_type: 'perp' }],
    now: NOW,
  });

  assert.equal(summary.errors, 1);
  assert.equal(summary.requests, 3);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].data.symbol, 'BTCUSD');
});

test('overlapping runs are skipped', async () => {
  const last1h = Date.UTC(2026, 10, 18, 2, 0, 0);
  const { repo, client } = harness({
    last: { 'BTCUSD|1h': last1h, 'FUNDING:BTCUSD|1h': last1h, 'MARK:BTCUSD|1h': last1h, 'OI:BTCUSD|1h': last1h },
    rows: { 'BTCUSD|1h': [row(last1h), row(last1h + HOUR)] },
  });
  const topup = createCandleTopUp({ client, repo });

  const first = topup.run({ candidates: [{ symbol: 'BTCUSD', market_type: 'perp' }], now: NOW });
  const second = await topup.run({ candidates: [{ symbol: 'BTCUSD', market_type: 'perp' }], now: NOW });
  const summary = await first;

  assert.equal(second.skipped, 'already_running');
  assert.ok(summary.requests > 0);
});
