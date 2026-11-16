export class ClockSkewError extends Error {
  constructor(skewMs, maxSkewMs) {
    super(`clock skew ${Math.round(skewMs)}ms exceeds ${maxSkewMs}ms`);
    this.name = 'ClockSkewError';
    this.code = 'clock_skew';
    this.skewMs = skewMs;
    this.maxSkewMs = maxSkewMs;
  }
}

/**
 * Delta signs requests with a timestamp that must arrive within 5 seconds. We measure the
 * skew from the response Date header, which has 1-second resolution and is sometimes stale
 * on cached responses. The guard keeps the sample closest to zero out of the last few
 * observations: proxy/cache staleness can only make the server look older, so the freshest
 * sample is the best estimate, while a real clock problem shifts every sample.
 * Blocking requires at least three samples.
 */
export function createClockGuard({ maxSkewMs = 3000, sampleSize = 5 } = {}) {
  const samples = [];
  let skewMs = null;
  let observedAt = null;

  function observe(dateHeader, at = Date.now()) {
    if (!dateHeader) return skewMs;
    const serverMs = Date.parse(dateHeader);
    if (!Number.isFinite(serverMs)) return skewMs;
    samples.push(serverMs + 500 - at);
    while (samples.length > sampleSize) samples.shift();
    skewMs = samples.reduce((best, value) => (Math.abs(value) < Math.abs(best) ? value : best), samples[0]);
    observedAt = Date.now();
    return skewMs;
  }

  function assertFresh() {
    if (samples.length >= 3 && Math.abs(skewMs) > maxSkewMs) {
      throw new ClockSkewError(skewMs, maxSkewMs);
    }
  }

  return {
    observe,
    assertFresh,
    isFresh: () => samples.length < 3 || Math.abs(skewMs) <= maxSkewMs,
    snapshot: () => ({
      skewMs: skewMs === null ? null : Math.round(skewMs),
      maxSkewMs,
      samples: samples.length,
      sampleValues: samples.map((value) => Math.round(value)),
      observedAt,
    }),
  };
}
