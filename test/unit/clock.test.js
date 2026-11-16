import test from 'node:test';
import assert from 'node:assert/strict';
import { createClockGuard } from '../../src/delta/clock.js';

test('accepts a normal Date header', () => {
  const clock = createClockGuard({ maxSkewMs: 3000 });
  clock.observe(new Date().toUTCString());
  clock.observe(new Date().toUTCString());
  clock.observe(new Date().toUTCString());
  assert.equal(clock.isFresh(), true);
  assert.doesNotThrow(() => clock.assertFresh());
});

test('rejects a persistent skewed server clock', () => {
  const clock = createClockGuard({ maxSkewMs: 3000 });
  const future = new Date(Date.now() + 60_000).toUTCString();
  for (let i = 0; i < 3; i += 1) clock.observe(future);
  assert.equal(clock.isFresh(), false);
  assert.throws(() => clock.assertFresh(), /clock skew/);
});

test('one stale proxy sample does not block trading', () => {
  const clock = createClockGuard({ maxSkewMs: 3000 });
  clock.observe(new Date(Date.now() - 5000).toUTCString());
  clock.observe(new Date().toUTCString());
  clock.observe(new Date().toUTCString());
  assert.doesNotThrow(() => clock.assertFresh());
});

test('stays permissive until three observations exist', () => {
  const clock = createClockGuard();
  clock.observe(new Date(Date.now() + 30_000).toUTCString());
  clock.observe(new Date(Date.now() + 30_000).toUTCString());
  assert.equal(clock.snapshot().samples, 2);
  assert.doesNotThrow(() => clock.assertFresh());
});
