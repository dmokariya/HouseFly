import {
  adx,
  atr,
  bollinger,
  ema,
  percentileRank,
  rollingAtrPct,
} from '../market/indicators.js';

export const REGIMES = ['BULLISH', 'BEARISH', 'SIDEWAYS', 'HIGH_VOL', 'LOW_VOL'];

const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));

/**
 * Five-regime classifier on closed 1h candles.
 * Inputs are recorded with every classification so a decision can be explained.
 * Priority: HIGH_VOL (volatility percentile) → trend (ADX + EMA structure) →
 * LOW_VOL → SIDEWAYS.
 */
export function classifyRegime(candles) {
  if (!Array.isArray(candles) || candles.length < 60) {
    return {
      regime: 'UNKNOWN',
      confidence: 0,
      inputs: { reason: 'insufficient_history', candles: candles?.length ?? 0 },
    };
  }

  const closes = candles.map((candle) => candle.close);
  const ema20Series = ema(closes, 20);
  const ema50Series = ema(closes, 50);
  const ema200Series = ema(closes, Math.min(200, Math.floor(candles.length * 0.9)));
  const adxSeries = adx(candles, 14);
  const atrPctSeries = rollingAtrPct(candles, 14);
  const bb = bollinger(closes, 20, 2);

  const last = candles.length - 1;
  const close = closes[last];
  const ema20 = ema20Series[last];
  const ema50 = ema50Series[last];
  const ema200 = ema200Series[last];
  const adxValue = adxSeries[last] ?? 0;
  const atrValue = atr(candles, 14)[last];
  const atrPct = atrPctSeries[last];
  const volWindow = atrPctSeries
    .slice(Math.max(0, last - 100), last + 1)
    .filter((value) => value !== null);
  const volMax = volWindow.length ? Math.max(...volWindow) : null;
  const volMin = volWindow.length ? Math.min(...volWindow) : null;
  const volDispersion = volMax ? (volMax - volMin) / volMax : 0;
  const volPercentile =
    volWindow.length >= 20 && volDispersion >= 0.05 ? percentileRank(volWindow, atrPct) : null;
  const bbWidthPct =
    bb.middle[last] && bb.upper[last] !== null
      ? ((bb.upper[last] - bb.lower[last]) / bb.middle[last]) * 100
      : null;
  const trendScore = atrValue ? (ema20 - ema50) / atrValue : 0;

  const inputs = {
    close,
    ema20,
    ema50,
    ema200,
    adx: adxValue,
    atrPct,
    volPercentile,
    bbWidthPct,
    trendScore,
  };

  if (volPercentile !== null && volPercentile >= 85) {
    return {
      regime: 'HIGH_VOL',
      confidence: clamp(0.5 + (volPercentile - 85) / 30),
      inputs,
    };
  }

  const trending = adxValue >= 25 && Math.abs(trendScore) >= 0.25;
  if (trending && ema20 > ema50 && (ema200 === null || close > ema200)) {
    return {
      regime: 'BULLISH',
      confidence: clamp(0.45 + (adxValue - 20) / 60 + clamp(Math.abs(trendScore) / 4) * 0.25),
      inputs,
    };
  }
  if (trending && ema20 < ema50 && (ema200 === null || close < ema200)) {
    return {
      regime: 'BEARISH',
      confidence: clamp(0.45 + (adxValue - 20) / 60 + clamp(Math.abs(trendScore) / 4) * 0.25),
      inputs,
    };
  }

  if (volPercentile !== null && volPercentile <= 20 && adxValue < 20) {
    return {
      regime: 'LOW_VOL',
      confidence: clamp(0.5 + (20 - volPercentile) / 40),
      inputs,
    };
  }

  return {
    regime: 'SIDEWAYS',
    confidence: clamp(0.4 + (25 - Math.min(adxValue, 25)) / 50),
    inputs,
  };
}
