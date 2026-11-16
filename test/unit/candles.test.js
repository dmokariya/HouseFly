import test from 'node:test';
import assert from 'node:assert/strict';
import { backfillRange, RESOLUTION_SECONDS } from '../../src/market/candles.js';

test('windows long ranges and de-duplicates boundary candles', async () => {
  const calls = [];
  const stored = [];
  const client = {
    async get(path, { query }) {
      calls.push({ path, query });
      const start = Number(query.start);
      const rows = [];
      for (let i = 0; i < 50; i += 1) {
        const time = start + i * RESOLUTION_SECONDS['15m'];
        rows.push({ time, open: '1', high: '2', low: '0.5', close: '1.5', volume: '10' });
      }
      // A duplicate of the first candle of the first window appears in later windows,
      // mirroring Delta's inclusive boundaries.
      rows.push({ time: 0, open: '1', high: '2', low: '0.5', close: '1.5', volume: '10' });
      return { data: { result: rows.reverse() } }; // Delta returns newest-first
    },
  };
  const repo = { upsertCandles: (rows) => stored.push(...rows) };

  const result = await backfillRange({
    client,
    repo,
    symbol: 'BTCUSD',
    resolution: '15m',
    startMs: 0,
    endMs: 60 * 86_400_000,
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, '/v2/history/candles');
  assert.equal(result.requests, 2);
  assert.equal(result.received, 102);
  assert.equal(result.inserted, 100); // duplicate timestamp 0 stored once
  assert.ok(stored.length >= 101);
  assert.ok(stored.every((row) => row.symbol === 'BTCUSD'));
});

test('rejects an unsupported resolution', async () => {
  await assert.rejects(
    () =>
      backfillRange({
        client: { async get() {} },
        repo: { upsertCandles() {} },
        symbol: 'BTCUSD',
        resolution: '7m',
        startMs: 0,
        endMs: 1000,
      }),
    /unsupported resolution/,
  );
});
