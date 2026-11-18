const DAY = 86_400_000;

export const HOLDOUT_DAYS = 30;
export const HOLDOUT_KEY = 'backtest:holdout_start';

/**
 * Resolve the once-only holdout cutoff.
 *
 * The cutoff is written to `sync_state` the first time a backtest runs and is reused by
 * every later in-app or script run. Selection data ends at this boundary, so the reserved
 * window is never re-consumed. Both the worker service and `scripts/backtest-now.js` must
 * use this function; falling back to `Date.now() - 30d` in each caller would move the
 * holdout forward on every run.
 */
export function resolveHoldoutStart(repos, { now = Date.now() } = {}) {
  const saved = Number(repos.market.getSyncState(HOLDOUT_KEY));
  if (Number.isFinite(saved) && saved > 0) return saved;

  const start = now - HOLDOUT_DAYS * DAY;
  repos.market.setSyncState(HOLDOUT_KEY, start);
  return start;
}
