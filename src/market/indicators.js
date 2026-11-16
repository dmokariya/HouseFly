/** Pure indicator functions. All inputs are oldest-first arrays; outputs align 1:1. */

export function sma(values, period) {
  const out = Array(values.length).fill(null);
  if (period <= 0) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function ema(values, period) {
  const out = Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  const alpha = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += values[i];
  let prev = seed / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * alpha + prev * (1 - alpha);
    out[i] = prev;
  }
  return out;
}

export function trueRangeSeries(candles) {
  return candles.map((candle, i) => {
    if (i === 0) return candle.high - candle.low;
    const prevClose = candles[i - 1].close;
    return Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - prevClose),
      Math.abs(candle.low - prevClose),
    );
  });
}

/** Wilder ATR, aligned to candles (null until warm). */
export function atr(candles, period = 14) {
  const out = Array(candles.length).fill(null);
  if (candles.length < period) return out;
  const tr = trueRangeSeries(candles);
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += tr[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < candles.length; i += 1) {
    prev = (prev * (period - 1) + tr[i]) / period;
    out[i] = prev;
  }
  return out;
}

export function rsi(values, period = 14) {
  const out = Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < values.length; i += 1) {
    const diff = values[i] - values[i - 1];
    avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/** Wilder ADX with +DI/-DI. */
export function adx(candles, period = 14) {
  const out = Array(candles.length).fill(null);
  if (candles.length < period * 2) return out;
  const plusDM = [0];
  const minusDM = [0];
  const tr = trueRangeSeries(candles);
  for (let i = 1; i < candles.length; i += 1) {
    const up = candles[i].high - candles[i - 1].high;
    const down = candles[i - 1].low - candles[i].low;
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
  }
  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  for (let i = 1; i <= period; i += 1) {
    trSum += tr[i];
    plusSum += plusDM[i];
    minusSum += minusDM[i];
  }
  const dxValues = [];
  let adxPrev = null;
  for (let i = period + 1; i < candles.length; i += 1) {
    trSum = trSum - trSum / period + tr[i];
    plusSum = plusSum - plusSum / period + plusDM[i];
    minusSum = minusSum - minusSum / period + minusDM[i];
    const plusDI = trSum === 0 ? 0 : (100 * plusSum) / trSum;
    const minusDI = trSum === 0 ? 0 : (100 * minusSum) / trSum;
    const sum = plusDI + minusDI;
    const dx = sum === 0 ? 0 : (100 * Math.abs(plusDI - minusDI)) / sum;
    dxValues.push(dx);
    if (dxValues.length === period) {
      adxPrev = dxValues.reduce((a, b) => a + b, 0) / period;
      out[i] = adxPrev;
    } else if (dxValues.length > period) {
      adxPrev = (adxPrev * (period - 1) + dx) / period;
      out[i] = adxPrev;
    }
  }
  return out;
}

export function bollinger(values, period = 20, mult = 2) {
  const middle = sma(values, period);
  const upper = Array(values.length).fill(null);
  const lower = Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i += 1) {
    const window = values.slice(i - period + 1, i + 1);
    const mean = middle[i];
    const variance = window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / period;
    const sd = Math.sqrt(variance);
    upper[i] = mean + mult * sd;
    lower[i] = mean - mult * sd;
  }
  return { middle, upper, lower };
}

export function donchian(candles, period = 20) {
  const upper = Array(candles.length).fill(null);
  const lower = Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i += 1) {
    const window = candles.slice(i - period + 1, i + 1);
    upper[i] = Math.max(...window.map((candle) => candle.high));
    lower[i] = Math.min(...window.map((candle) => candle.low));
  }
  return { upper, lower };
}

export function vwap(candles) {
  let pv = 0;
  let volume = 0;
  return candles.map((candle) => {
    const typical = (candle.high + candle.low + candle.close) / 3;
    pv += typical * (candle.volume || 0);
    volume += candle.volume || 0;
    return volume > 0 ? pv / volume : null;
  });
}

export function slopePct(values, lookback) {
  const clean = values.filter((value) => Number.isFinite(value));
  if (clean.length < lookback + 1 || lookback <= 0) return null;
  const first = clean[clean.length - 1 - lookback];
  const last = clean[clean.length - 1];
  if (!first) return null;
  return ((last - first) / Math.abs(first)) * 100;
}

/** Percentile rank (0-100) of `value` within `values`. */
export function percentileRank(values, value) {
  if (!values.length || !Number.isFinite(value)) return null;
  const below = values.filter((entry) => entry <= value).length;
  return (below / values.length) * 100;
}

export function rollingAtrPct(candles, period = 14) {
  const atrSeries = atr(candles, period);
  return candles.map((candle, i) =>
    atrSeries[i] === null || !candle.close ? null : (atrSeries[i] / candle.close) * 100,
  );
}
