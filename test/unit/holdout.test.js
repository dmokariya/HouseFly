import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HOLDOUT_DAYS,
  HOLDOUT_KEY,
  resolveHoldoutStart,
} from '../../src/backtest/holdout.js';

const DAY = 86_400_000;

function fakeMarket(initial = null) {
  const state = { value: initial, writes: 0 };
  return {
    state,
    getSyncState: (key) => (key === HOLDOUT_KEY ? state.value : null),
    setSyncState: (key, value) => {
      if (key !== HOLDOUT_KEY) return;
      state.value = value;
      state.writes += 1;
    },
  };
}

test('holdout cutoff is persisted on the first run', () => {
  const market = fakeMarket();
  const now = Date.UTC(2026, 10, 18, 3, 9, 42, 850);
  const start = resolveHoldoutStart({ market }, { now });

  assert.equal(start, now - HOLDOUT_DAYS * DAY);
  assert.equal(market.state.value, start);
  assert.equal(market.state.writes, 1);
});

test('holdout cutoff never moves on later runs', () => {
  const market = fakeMarket();
  const first = Date.UTC(2026, 10, 18, 3, 9, 42, 850);
  const saved = resolveHoldoutStart({ market }, { now: first });
  const later = resolveHoldoutStart({ market }, { now: first + 10 * DAY });

  assert.equal(later, saved);
  assert.equal(market.state.writes, 1, 'a persisted cutoff must not be rewritten');
});

test('an existing holdout cutoff is respected even if older than 30 days', () => {
  const market = fakeMarket(1_700_000_000_000);
  const start = resolveHoldoutStart({ market }, { now: Date.UTC(2026, 10, 18) });
  assert.equal(start, 1_700_000_000_000);
  assert.equal(market.state.writes, 0);
});

test('invalid persisted values are replaced, not trusted', () => {
  for (const bad of [null, 0, -1, Number.NaN, 'not-a-number']) {
    const market = fakeMarket(bad);
    const now = Date.UTC(2026, 10, 18);
    const start = resolveHoldoutStart({ market }, { now });
    assert.equal(start, now - HOLDOUT_DAYS * DAY);
    assert.equal(market.state.value, start);
  }
});
