import test from 'node:test';
import assert from 'node:assert/strict';
import { generateGrid, normalPValue, selectBest } from '../../src/backtest/optimizer.js';

function trades(netValues) {
  return netValues.map((net, index) => ({
    entry_ts: index * 3_600_000,
    exit_ts: index * 3_600_000 + 1_800_000,
    net_pnl: net,
    gross_pnl: net + 1,
    fees: 0.5,
    spread_cost: 0.25,
    slippage_cost: 0.25,
    funding_cost: 0,
    exit_reason: 'target',
  }));
}

test('grid generation is deterministic, supports nested strategy params and caps at 80', () => {
  const small = generateGrid({ a: [1, 2], b: [3, 4, 5] });
  assert.equal(small.length, 6);
  assert.deepEqual(small[0], { a: 1, b: 3 });
  const nested = generateGrid({ stopAtr: [1, 2], strategy: { fast: [10, 20], slow: [50, 100] } });
  assert.equal(nested.length, 8);
  assert.deepEqual(nested[1], { stopAtr: 1, strategy: { fast: 10, slow: 100 } });
  const large = generateGrid({ a: [1, 2, 3, 4], b: [1, 2, 3, 4], c: [1, 2, 3, 4], d: [1, 2, 3, 4] });
  assert.equal(large.length, 80);
});

test('normal p-value shrinks as t grows', () => {
  assert.ok(normalPValue(0) > normalPValue(2));
  assert.ok(normalPValue(2) > normalPValue(5));
  assert.ok(normalPValue(5) < 0.001);
});

test('selection prefers a stable, significant parameter set', () => {
  const strong = trades([5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15]);
  const weak = trades([2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2, 2, -2]);
  const selection = selectBest({
    candidates: [
      { params: { stopAtr: 1 }, isTrades: strong, valTrades: strong },
      { params: { stopAtr: 2 }, isTrades: weak, valTrades: weak },
    ],
    gridSize: 2,
  });
  assert.equal(selection.best.params.stopAtr, 1);
  assert.equal(selection.recommended, true);
  assert.ok(selection.stability >= 0.5);
});

test('complexity penalty breaks ties toward fewer parameters', () => {
  const good = trades([5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15]);
  const selection = selectBest({
    candidates: [
      { params: { a: 1 }, isTrades: good, valTrades: good },
      { params: { a: 1, b: 2, c: 3 }, isTrades: good, valTrades: good },
    ],
    gridSize: 2,
  });
  assert.equal(Object.keys(selection.best.params).length, 1);
});

test('multiple-testing adjustment scales the p-value', () => {
  const good = trades([5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15, 5, 15]);
  const one = selectBest({ candidates: [{ params: { a: 1 }, isTrades: good, valTrades: good }], gridSize: 1 });
  const many = selectBest({ candidates: [{ params: { a: 1 }, isTrades: good, valTrades: good }], gridSize: 27 });
  assert.ok(many.best.adjustedP >= one.best.adjustedP);
  assert.equal(many.best.adjustedP, Math.min(1, one.best.pValue * 27));
});
