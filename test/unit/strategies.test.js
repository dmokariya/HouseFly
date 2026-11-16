import test from 'node:test';
import assert from 'node:assert/strict';
import { STRATEGIES, validateRegistry, getStrategy } from '../../src/strategies/registry.js';
import { evaluateCandidate, detectConflict } from '../../src/engine/decision.js';
import { aggregateCandles } from '../../src/strategies/lib.js';

const HOUR = 3_600_000;

function candles({ n = 320, start = 100, step = 0.1, range = 0.004, volume = 100 } = {}) {
  return Array.from({ length: n }, (_, i) => {
    const close = start + step * i;
    return {
      ts: i * HOUR,
      open: close - step / 2,
      high: close * (1 + range),
      low: close * (1 - range),
      close,
      volume,
    };
  });
}

function context(overrides = {}) {
  const oneHour = candles();
  const fifteen = candles({ n: 400, step: 0.02 });
  return {
    symbol: 'BTCUSD',
    marketType: 'perp',
    now: Date.parse('2026-11-16T00:05:00Z'),
    candles: {
      '15m': fifteen,
      '1h': oneHour,
      '4h': aggregateCandles(oneHour, 4 * HOUR),
      '1d': aggregateCandles(oneHour, 24 * HOUR),
    },
    regime: { regime: 'BULLISH', confidence: 0.7, inputs: {} },
    funding: Array.from({ length: 30 }, () => 0.01),
    crossSection: null,
    ...overrides,
  };
}

test('registry has exactly 15 unique strategies with contracts', () => {
  assert.equal(validateRegistry(), true);
  assert.equal(STRATEGIES.length, 15);
  assert.deepEqual(
    STRATEGIES.map((strategy) => strategy.id),
    Array.from({ length: 15 }, (_, i) => `S${String(i + 1).padStart(2, '0')}`),
  );
  for (const strategy of STRATEGIES) {
    assert.ok(strategy.regimes.length > 0, strategy.id);
    assert.ok(strategy.marketTypes.length > 0, strategy.id);
    assert.ok(strategy.params && typeof strategy.params === 'object', strategy.id);
  }
  assert.equal(getStrategy('S15').name, 'Prior-Day Range Fade');
  assert.equal(getStrategy('S99'), null);
});

test('every strategy is deterministic and returns a valid shape', () => {
  const ctx = context();
  for (const strategy of STRATEGIES) {
    const first = strategy.evaluate(ctx);
    const second = strategy.evaluate(ctx);
    assert.deepEqual(first, second, strategy.id);
    assert.ok(['long', 'short', 'none'].includes(first.action), strategy.id);
    if (first.action !== 'none') {
      assert.ok(Number.isFinite(first.entry));
      assert.ok(Number.isFinite(first.stop));
      assert.ok(Number.isFinite(first.target));
      if (first.action === 'long') assert.ok(first.stop < first.entry && first.target > first.entry);
      else assert.ok(first.stop > first.entry && first.target < first.entry);
    }
  }
});

test('Donchian breakout produces a long signal on a confirmed channel break', () => {
  const rows = candles({ n: 300, step: 0 });
  const last = rows[rows.length - 1];
  last.close = 120;
  last.high = 121;
  last.low = 99;
  last.volume = 1000;
  const signal = getStrategy('S02').evaluate(context({ candles: { ...context().candles, '1h': rows } }));
  assert.equal(signal.action, 'long');
  assert.ok(signal.entry > signal.stop);
});

test('RSI-2 produces a long signal after a sharp drop in a flat market', () => {
  const rows = candles({ n: 300, step: 0 });
  rows[rows.length - 1].close = 90;
  rows[rows.length - 1].low = 89;
  const ctx = context({ candles: { ...context().candles, '15m': rows } });
  const signal = getStrategy('S09').evaluate(ctx);
  assert.equal(signal.action, 'long');
});

test('funding fade needs an extreme funding z-score and price extension', () => {
  const rows = candles({ n: 260, step: 0.5 });
  const funding = Array.from({ length: 30 }, () => 0);
  funding[funding.length - 1] = 5;
  const ctx = context({ candles: { ...context().candles, '1h': rows }, funding });
  const signal = getStrategy('S14').evaluate(ctx);
  assert.equal(signal.action, 'short');
  assert.equal(signal.features.fundingUnit, 'percent_per_interval');
});

test('candidate filter enforces regime, market type, spot long-only and duplicates', () => {
  const strategy = getStrategy('S01');
  const signal = { action: 'long', entry: 100, stop: 95, target: 110, rr: 2 };
  assert.equal(
    evaluateCandidate({ strategy, signal, context: context({ regime: { regime: 'SIDEWAYS' } }) }).reason,
    'regime_not_allowed',
  );
  assert.equal(
    evaluateCandidate({ strategy, signal, context: context({ marketType: 'spot', regime: { regime: 'BULLISH' } }) }).kind,
    'signal',
  );
  assert.equal(
    evaluateCandidate({
      strategy,
      signal: { ...signal, action: 'short' },
      context: context({ marketType: 'spot', regime: { regime: 'BULLISH' } }),
    }).reason,
    'SKIPPED_SPOT_LONG_ONLY',
  );
  assert.equal(
    evaluateCandidate({ strategy, signal, context: context(), duplicate: true }).kind,
    'duplicate',
  );
  assert.equal(
    evaluateCandidate({ strategy, signal: { action: 'none', reason: 'no_setup' }, context: context() }).kind,
    'none',
  );
});

test('conflict detection notices opposite sides on one symbol', () => {
  assert.equal(detectConflict([{ side: 'long' }, { side: 'short' }]), true);
  assert.equal(detectConflict([{ side: 'long' }, { side: 'long' }]), false);
});

test('strategy entry parameters change decisions', () => {
  const rows = candles({ n: 300, step: 0 });
  const lastBar = rows[rows.length - 1];
  lastBar.close = 120;
  lastBar.high = 121;
  lastBar.low = 99;
  lastBar.volume = 1000;
  const baseCtx = context({ candles: { ...context().candles, '1h': rows } });
  const s02 = getStrategy('S02');
  assert.equal(s02.evaluate(baseCtx).action, 'long');
  const strict = s02.evaluate({
    ...baseCtx,
    params: { ...s02.params, volume_mult: 100 },
  });
  assert.equal(strict.action, 'none');

  const drop = candles({ n: 300, step: 0 });
  drop[drop.length - 1].close = 90;
  drop[drop.length - 1].low = 89;
  const dropCtx = context({ candles: { ...context().candles, '15m': drop } });
  const s09 = getStrategy('S09');
  assert.equal(s09.evaluate(dropCtx).action, 'long');
  const noRsi = s09.evaluate({
    ...dropCtx,
    params: { ...s09.params, rsi_low: -1 },
  });
  assert.equal(noRsi.action, 'none');
});
