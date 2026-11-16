import test from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter, RateLimitError } from '../../src/delta/rate-limiter.js';

test('accounts weight against the window', async () => {
  const limiter = createRateLimiter({ limit: 100, windowMs: 60_000, reserve: 10 });
  const first = await limiter.acquire(30);
  assert.equal(first.used, 30);
  await limiter.acquire(20);
  const snapshot = limiter.snapshot();
  assert.equal(snapshot.used, 50);
  assert.equal(snapshot.remaining, 50);
});

test('urgent requests may use the reserve', async () => {
  const limiter = createRateLimiter({ limit: 100, windowMs: 60_000, reserve: 10 });
  await limiter.acquire(90);
  await assert.rejects(() => limiter.acquire(5), RateLimitError);
  const urgent = await limiter.acquire(5, { urgent: true });
  assert.equal(urgent.used, 95);
});

test('rejects invalid weights', async () => {
  const limiter = createRateLimiter();
  await assert.rejects(() => limiter.acquire(0), RateLimitError);
  await assert.rejects(() => limiter.acquire(-1), RateLimitError);
});

test('429 penalty blocks the window', async () => {
  const limiter = createRateLimiter({ limit: 100, windowMs: 60_000, reserve: 10 });
  limiter.snapshot();
  await limiter.acquire(1);
  limiter.penalize(60_000);
  assert.equal(limiter.snapshot().used, 100);
});

test('seeds the ledger from Delta quota', async () => {
  const limiter = createRateLimiter({ limit: 1000, windowMs: 300000, reserve: 0 });
  limiter.seed(250, 120000);
  const snapshot = limiter.snapshot();
  assert.equal(snapshot.used, 250);
  assert.equal(snapshot.remaining, 750);
});
