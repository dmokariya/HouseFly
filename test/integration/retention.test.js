import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrap } from '../../src/bootstrap.js';
import { pruneExpired } from '../../src/db/retention.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';

const DAY = 86_400_000;

test('retention prunes old events and universe snapshots, keeping recent rows', async (t) => {
  const root = makeTempRoot();
  const ctx = bootstrap({
    rootDir: root,
    env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' },
  });
  t.after(async () => {
    await ctx.close();
    removeTempRoot(root);
  });

  ctx.db.exec('DELETE FROM events; DELETE FROM universe_scores;');
  const now = Date.UTC(2026, 10, 18, 3, 0, 0);
  const event = ctx.db.prepare(
    "INSERT INTO events (ts, type, severity, data_json) VALUES (?, 'test', 'info', NULL)",
  );
  event.run(now - 100 * DAY);
  event.run(now - 1 * DAY);

  const universe = ctx.db.prepare(
    'INSERT INTO universe_scores (ts, symbol, market_type, score, eligible, reasons_json, metrics_json) VALUES (?, ?, ?, ?, ?, NULL, NULL)',
  );
  universe.run(now - 10 * DAY, 'OLDUSD', 'perp', 1, 1);
  universe.run(now - 1 * DAY, 'NEWUSD', 'perp', 1, 1);

  const pruned = pruneExpired(ctx.db, { now, eventsDays: 90, universeDays: 7 });
  assert.equal(pruned.prunedEvents, 1);
  assert.equal(pruned.prunedUniverse, 1);
  assert.deepEqual(
    ctx.db.prepare('SELECT symbol FROM universe_scores').all().map((row) => row.symbol),
    ['NEWUSD'],
  );
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 1);
});
