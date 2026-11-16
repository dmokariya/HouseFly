import { defineStrategy } from './base.js';
import { atr, ema, last, makeSignal, median, none } from './lib.js';

export const s02 = defineStrategy({
  id: 'S02',
  name: 'Donchian Breakout',
  version: '1.0.0',
  primary: '1h',
  context: '4h',
  regimes: ['BULLISH', 'BEARISH', 'HIGH_VOL'],
  marketTypes: ['perp', 'spot'],
  params: {
    entry_lookback: 20,
    trend_ema: 200,
    volume_mult: 1.5,
    stop_atr: 2.0,
    rr: 3.0,
  },
  evaluate(ctx) {
    const {
      entry_lookback = 20,
      trend_ema = 200,
      volume_mult = 1.5,
      stop_atr = 2,
      rr = 3,
    } = ctx.params || {};
    const candles = ctx.candles['1h'];
    if (!candles || candles.length < Math.max(260, trend_ema + 10)) return none('insufficient_history');
    const atrValue = last(atr(candles, 14));
    const closes = candles.map((candle) => candle.close);
    const trend = last(ema(closes, trend_ema));
    if (!Number.isFinite(atrValue) || !Number.isFinite(trend)) return none('insufficient_history');

    const prior = candles.slice(-(entry_lookback + 1), -1);
    const channelHigh = Math.max(...prior.map((candle) => candle.high));
    const channelLow = Math.min(...prior.map((candle) => candle.low));
    const volMedian = median(candles.slice(-21, -1).map((candle) => candle.volume || 0));
    const bar = candles[candles.length - 1];
    const volumeOk = volMedian > 0 && (bar.volume || 0) > volume_mult * volMedian;

    if (bar.close > channelHigh && bar.close > trend && volumeOk) {
      const stop = bar.close - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: bar.close + (bar.close - stop) * rr,
        timeStopHours: 72,
        features: { channelHigh, channelLow, volume: bar.volume, volMedian, atr: atrValue },
      });
    }
    if (bar.close < channelLow && bar.close < trend && volumeOk) {
      const stop = bar.close + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: bar.close - (stop - bar.close) * rr,
        timeStopHours: 72,
        features: { channelHigh, channelLow, volume: bar.volume, volMedian, atr: atrValue },
      });
    }
    return none('no_setup');
  },
});
