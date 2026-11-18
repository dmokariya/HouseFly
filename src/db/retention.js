const DAY = 86_400_000;

/**
 * Periodically prune data that has a bounded useful life.
 *
 * Trades, orders, fills, audit, edge history, backtests and reports are never pruned.
 * `universe_scores` is a 5-minute snapshot table used only for the latest snapshot (and
 * the latest snapshot at backtest time), so keeping a short history bounds its growth.
 */
export function pruneExpired(db, { now = Date.now(), eventsDays = 90, universeDays = 7 } = {}) {
  const events = db
    .prepare('DELETE FROM events WHERE ts < ?')
    .run(now - eventsDays * DAY).changes;
  const universe = db
    .prepare('DELETE FROM universe_scores WHERE ts < ?')
    .run(now - universeDays * DAY).changes;
  return { prunedEvents: events, prunedUniverse: universe };
}
