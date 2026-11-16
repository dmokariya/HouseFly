import { defineStrategy } from './base.js';
import {
  adx,
  atr,
  last,
  makeSignal,
  none,
  sessionVwap,
  stdev,
  utcDayStart,
} from './lib.js';

export const s11 = defineStrategy({
  id: 'S11',
  name: 'VWAP Z-Score Reversion',
  version: '1.0.0',
  primary: '15m',
  context: '1h',
  regimes: ['SIDEWAYS', 'LOW_VOL'],
  marketTypes: ['perp', 'spot'],
  params: { z_entry: 2.0, z_exit: 0.0, adx_max: 20, stop_atr: 2.0 },
  evaluate(ctx) {
    const { z_entry = 2, adx_max = 20, stop_atr = 2 } = ctx.params || {};
    const candles = ctx.candles['15m'];
    if (!candles || candles.length < 40) return none('insufficient_history');
    const bar = last(candles);
    const dayStart = utcDayStart(bar.ts);
    const session = candles.filter((candle) => candle.ts >= dayStart);
    if (session.length < 22) return none('insufficient_session_history');
    const vwaps = sessionVwap(candles, dayStart);
    const residuals = session
      .map((candle, index) => (vwaps[index] === null ? null : candle.close - vwaps[index]))
      .filter((value) => value !== null);
    if (residuals.length < 21) return none('insufficient_session_history');
    const sd = stdev(residuals.slice(-21, -1));
    const vwap = vwaps[vwaps.length - 1];
    const adxValue = last(adx(candles, 14));
    const atrValue = last(atr(candles, 14));
    if (!sd || !vwap || !Number.isFinite(adxValue) || !Number.isFinite(atrValue)) {
      return none('insufficient_history');
    }
    const z = (bar.close - vwap) / sd;
    if (adxValue >= adx_max) return none('trend_too_strong');

    if (z <= -z_entry) {
      const stop = bar.close - stop_atr * atrValue;
      return makeSignal('long', {
        entry: bar.close,
        stop,
        target: vwap,
        timeStopHours: 4,
        features: { z, vwap, adx: adxValue, sd },
      });
    }
    if (z >= z_entry) {
      const stop = bar.close + stop_atr * atrValue;
      return makeSignal('short', {
        entry: bar.close,
        stop,
        target: vwap,
        timeStopHours: 4,
        features: { z, vwap, adx: adxValue, sd },
      });
    }
    return none('no_setup');
  },
});
