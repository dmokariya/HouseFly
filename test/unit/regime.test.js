import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRegime, REGIMES } from '../../src/engine/regime.js';

function series({ start = 100, step = 0, range = 0.002, n = 300, wave = 0 }) {
  const candles = [];
  for (let i = 0; i < n; i += 1) {
    const close = start + step * i + Math.sin(i / 7) * wave;
    candles.push({
      ts: i * 3_600_000,
      open: close,
      high: close * (1 + range),
      low: close * (1 - range),
      close,
      volume: 1,
    });
  }
  return candles;
}

test('returns UNKNOWN with insufficient history', () => {
  const result = classifyRegime(series({ n: 20 }));
  assert.equal(result.regime, 'UNKNOWN');
  assert.equal(result.confidence, 0);
});

test('classifies a persistent uptrend as BULLISH', () => {
  const result = classifyRegime(series({ step: 0.5, range: 0.002 }));
  assert.equal(result.regime, 'BULLISH');
  assert.ok(result.confidence > 0 && result.confidence <= 1);
  assert.ok(Number.isFinite(result.inputs.adx));
});

test('classifies a persistent downtrend as BEARISH', () => {
  const result = classifyRegime(series({ start: 400, step: -0.5, range: 0.002 }));
  assert.equal(result.regime, 'BEARISH');
});

test('classifies a quiet range as LOW_VOL or SIDEWAYS', () => {
  const result = classifyRegime(series({ step: 0, range: 0.0005, wave: 0.05 }));
  assert.ok(['LOW_VOL', 'SIDEWAYS'].includes(result.regime));
});

test('volatility expansion is classified HIGH_VOL', () => {
  const candles = series({ step: 0.02, range: 0.0005, n: 300 });
  for (let i = 280; i < candles.length; i += 1) {
    const close = candles[i].close;
    candles[i].high = close * 1.05;
    candles[i].low = close * 0.95;
  }
  const result = classifyRegime(candles);
  assert.equal(result.regime, 'HIGH_VOL');
});

test('every regime name is one of the five documented values', () => {
  const result = classifyRegime(series({ step: 0.1 }));
  assert.ok(REGIMES.includes(result.regime));
});
