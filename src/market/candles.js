export const RESOLUTION_SECONDS = {
  '1m': 60,
  '3m': 180,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '2h': 7200,
  '4h': 14_400,
  '6h': 21_600,
  '1d': 86_400,
  '1w': 604_800,
};

const MAX_ROWS_PER_REQUEST = 4_000;
const WINDOW_ROWS = 3_800;

/**
 * Drop candles that are still forming. Delta returns the current partial bar, and treating
 * it as closed makes strategies repaint within the bar (and produces incomplete 4h/1d
 * aggregates). Only bars whose close time has passed are decision inputs.
 */
export function closedCandles(candles, resolution, now = Date.now()) {
  const seconds = RESOLUTION_SECONDS[resolution];
  if (!seconds) return candles;
  const closeMs = seconds * 1000;
  return candles.filter((candle) => Number(candle.ts) + closeMs <= now);
}

/** Fetch one window of candles, returned oldest-first. */
export async function fetchCandles(client, { symbol, resolution, startMs, endMs, now = Date.now() }) {
  const res = await client.get('/v2/history/candles', {
    query: {
      symbol,
      resolution,
      start: Math.floor(startMs / 1000),
      end: Math.floor(endMs / 1000),
    },
  });
  const rows = res.data?.result || [];
  return closedCandles(
    rows
      .map((row) => ({
        symbol,
        resolution,
        ts: Number(row.time) * 1000,
        open: Number(row.open),
        high: Number(row.high),
        low: Number(row.low),
        close: Number(row.close),
        volume: row.volume === null || row.volume === undefined ? null : Number(row.volume),
      }))
      .filter(
        (row) =>
          Number.isFinite(row.ts) &&
          Number.isFinite(row.open) &&
          Number.isFinite(row.high) &&
          Number.isFinite(row.low) &&
          Number.isFinite(row.close),
      )
      .sort((a, b) => a.ts - b.ts),
    resolution,
    now,
  );
}

/**
 * Paginates backward-compatible windows because Delta caps a candle response at 4,000 rows.
 * Duplicate boundary rows are de-duplicated by timestamp before storage.
 */
export async function backfillRange({
  client,
  repo,
  symbol,
  resolution,
  startMs,
  endMs,
  now = Date.now(),
  onProgress = null,
}) {
  const seconds = RESOLUTION_SECONDS[resolution];
  if (!seconds) throw new Error(`unsupported resolution: ${resolution}`);
  const windowMs = Math.min(MAX_ROWS_PER_REQUEST, WINDOW_ROWS) * seconds * 1000;

  let cursor = startMs;
  let requests = 0;
  let inserted = 0;
  let received = 0;
  const seen = new Map();

  while (cursor < endMs) {
    const windowEnd = Math.min(cursor + windowMs, endMs);
    const rows = await fetchCandles(client, { symbol, resolution, startMs: cursor, endMs: windowEnd, now });
    requests += 1;
    received += rows.length;
    for (const row of rows) seen.set(row.ts, row);
    if (rows.length) repo.upsertCandles(rows);
    inserted = seen.size;
    onProgress?.({ symbol, resolution, requests, received, inserted, windowEnd });
    cursor = windowEnd;
  }

  const expected = Math.max(0, Math.floor((endMs - startMs) / (seconds * 1000)));
  return { symbol, resolution, requests, received, inserted, expected, gaps: Math.max(0, expected - received) };
}
