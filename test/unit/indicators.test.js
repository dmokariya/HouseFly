import test from 'node:test';
import assert from 'node:assert/strict';
import {
  adx,
  atr,
  ema,
  percentileRank,
  rsi,
  sma,
} from '../../src/market/indicators.js';

test('SMA and EMA match hand-computed values', () => {
  assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
  assert.deepEqual(ema([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
});

test('RSI is 100 when every change is a gain', () => {
  const values = Array.from({ length: 30 }, (_, i) => 100 + i);
  const series = rsi(values, 14);
  assert.equal(series[series.length - 1], 100);
});

test('ATR equals the constant true range', () => {
  const candles = Array.from({ length: 40 }, (_, i) => ({
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume: 1,
    ts: i,
  }));
  const series = atr(candles, 14);
  assert.equal(series[series.length - 1], 2);
});

test('ADX rises on a persistent trend', () => {
  const candles = Array.from({ length: 80 }, (_, i) => {
    const close = 100 + i * 0.8;
    return { open: close - 0.2, high: close + 0.5, low: close - 0.6, close, volume: 1, ts: i };
  });
  const series = adx(candles, 14);
  const value = series[series.length - 1];
  assert.ok(Number.isFinite(value));
  assert.ok(value > 20, `expected ADX > 20, got ${value}`);
});

test('percentile rank is bounded and monotonic', () => {
  assert.equal(percentileRank([1, 2, 3, 4], 4), 100);
  assert.equal(percentileRank([1, 2, 3, 4], 0), 0);
  assert.equal(percentileRank([1, 2, 3, 4], 2), 50);
});
