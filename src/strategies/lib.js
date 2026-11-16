import { atr, ema, rsi, adx, bollinger, percentileRank } from '../market/indicators.js';

export const last = (values) => values[values.length - 1];
export const none = (reason = 'no_setup') => ({ action: 'none', reason });

export function median(values) {
  const clean = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!clean.length) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

export function stdev(values) {
  const clean = values.filter((value) => Number.isFinite(value));
  if (clean.length < 2) return null;
  const mean = clean.reduce((sum, value) => sum + value, 0) / clean.length;
  const variance = clean.reduce((sum, value) => sum + (value - mean) ** 2, 0) / clean.length;
  return Math.sqrt(variance);
}

export function zScore(value, values) {
  const sd = stdev(values);
  if (!sd || !Number.isFinite(value)) return null;
  const mean = values.reduce((sum, entry) => sum + entry, 0) / values.length;
  return (value - mean) / sd;
}

export function swingLow(candles, lookback, offset = 0) {
  const end = candles.length - offset;
  const slice = candles.slice(Math.max(0, end - lookback), end);
  if (!slice.length) return null;
  return Math.min(...slice.map((candle) => candle.low));
}

export function swingHigh(candles, lookback, offset = 0) {
  const end = candles.length - offset;
  const slice = candles.slice(Math.max(0, end - lookback), end);
  if (!slice.length) return null;
  return Math.max(...slice.map((candle) => candle.high));
}

export function aggregateCandles(candles, bucketMs) {
  const buckets = new Map();
  for (const candle of candles) {
    const bucket = Math.floor(candle.ts / bucketMs) * bucketMs;
    const existing = buckets.get(bucket);
    if (!existing) {
      buckets.set(bucket, {
        ts: bucket,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: candle.volume || 0,
      });
    } else {
      existing.high = Math.max(existing.high, candle.high);
      existing.low = Math.min(existing.low, candle.low);
      existing.close = candle.close;
      existing.volume += candle.volume || 0;
    }
  }
  return [...buckets.values()].sort((a, b) => a.ts - b.ts);
}

export function utcDayStart(ms = Date.now()) {
  return Math.floor(ms / 86_400_000) * 86_400_000;
}

export function sessionVwap(candles, startMs) {
  let pv = 0;
  let volume = 0;
  return candles
    .filter((candle) => candle.ts >= startMs)
    .map((candle) => {
      const typical = (candle.high + candle.low + candle.close) / 3;
      pv += typical * (candle.volume || 0);
      volume += candle.volume || 0;
      return volume > 0 ? pv / volume : null;
    });
}

export function candleRange(candle) {
  return Math.max(0, candle.high - candle.low);
}

export function upperWickRatio(candle) {
  const range = candleRange(candle);
  if (!range) return 0;
  return (candle.high - Math.max(candle.open, candle.close)) / range;
}

export function lowerWickRatio(candle) {
  const range = candleRange(candle);
  if (!range) return 0;
  return (Math.min(candle.open, candle.close) - candle.low) / range;
}

export function makeSignal(
  side,
  { entry, stop, target = null, timeStopHours = null, reasons = [], features = {} },
) {
  if (!Number.isFinite(entry) || !Number.isFinite(stop)) return none('invalid_levels');
  if (side === 'long' && stop >= entry) return none('invalid_levels');
  if (side === 'short' && stop <= entry) return none('invalid_levels');
  if (target !== null) {
    if (!Number.isFinite(target)) return none('invalid_levels');
    if (side === 'long' && target <= entry) return none('invalid_levels');
    if (side === 'short' && target >= entry) return none('invalid_levels');
  }
  const risk = Math.abs(entry - stop);
  const reward = target === null ? null : Math.abs(target - entry);
  return {
    action: side,
    entry,
    stop,
    target,
    rr: reward === null ? null : Math.round((reward / risk) * 100) / 100,
    timeStopHours,
    reasons,
    features,
  };
}

export { atr, ema, rsi, adx, bollinger, percentileRank };
