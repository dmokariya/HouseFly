/**
 * Delta rate limit: 20,000 weight per fixed 5-minute window, per user/IP.
 * We keep a local ledger so the app stops before Delta answers 429, and reserve a slice
 * for emergency actions (protective exits, reconciliation).
 */
export class RateLimitError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'RateLimitError';
    this.code = 'rate_limit';
    this.details = details;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createRateLimiter({
  limit = 20_000,
  windowMs = 300_000,
  reserve = 500,
  logger = null,
} = {}) {
  const entries = [];

  function prune(now = Date.now()) {
    while (entries.length && now - entries[0].at >= windowMs) entries.shift();
  }

  function used(now = Date.now()) {
    prune(now);
    return entries.reduce((sum, entry) => sum + entry.weight, 0);
  }

  async function acquire(weight = 1, { urgent = false } = {}) {
    if (!Number.isFinite(weight) || weight <= 0) throw new RateLimitError('invalid weight');
    const cap = limit - (urgent ? 0 : reserve);
    const deadline = Date.now() + 10_000;
    for (;;) {
      const now = Date.now();
      const current = used(now);
      if (current + weight <= cap) {
        entries.push({ at: now, weight });
        return { used: current + weight, cap, limit };
      }
      prune(now);
      // When would enough weight expire for this request?
      let excess = current + weight - cap;
      let waitMs = windowMs;
      for (const entry of entries) {
        excess -= entry.weight;
        if (excess <= 0) {
          waitMs = Math.max(0, windowMs - (now - entry.at) + 25);
          break;
        }
      }
      if (now + waitMs > deadline) {
        throw new RateLimitError('local rate budget exhausted', {
          used: current,
          requested: weight,
          cap,
          retryInMs: waitMs,
        });
      }
      logger?.warn('rate limiter waiting', { used: current, requested: weight, waitMs });
      await sleep(Math.max(50, Math.min(waitMs, 2000)));
    }
  }

  function penalize(resetMs) {
    const wait = Number(resetMs);
    if (!Number.isFinite(wait) || wait <= 0) return;
    const weight = Math.max(0, limit - used());
    if (weight > 0) entries.push({ at: Date.now(), weight });
    logger?.warn('rate limit 429', { resetMs: wait, blockedWeight: weight });
  }

  /** Aligns the local ledger with Delta's quota endpoint. */
  function seed(used, resetInMs) {
    const weight = Math.max(0, Math.min(limit, Number(used) || 0));
    const reset = Math.max(0, Math.min(windowMs, Number(resetInMs) || windowMs));
    entries.length = 0;
    if (weight > 0) entries.push({ at: Date.now() - (windowMs - reset), weight });
  }

  return {
    acquire,
    penalize,
    seed,
    used: () => used(),
    snapshot: () => ({
      limit,
      windowMs,
      reserve,
      used: used(),
      remaining: Math.max(0, limit - used()),
    }),
  };
}
