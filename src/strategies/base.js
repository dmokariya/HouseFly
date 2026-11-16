/**
 * Strategy contract.
 *
 * evaluate(ctx) must be a pure function of the supplied closed-candle history. It may not
 * read the clock, the database or the network, and it may not mutate ctx.
 *
 * ctx = {
 *   symbol, marketType, now,
 *   candles: { '15m': [], '1h': [], '4h': [], '1d': [] },
 *   regime: { regime, confidence, inputs },
 *   funding: [rates] | null,
 *   crossSection: [{ symbol, return30, return5, vol30, atr, close }] | null,
 *   params: { ...strategy parameter overrides, merged over the defaults },
 * }
 *
 * Return:
 *   { action: 'long'|'short', entry, stop, target|null, rr, timeStopHours, features }
 *   { action: 'none', reason }
 */
export function defineStrategy(definition) {
  const required = ['id', 'name', 'version', 'regimes', 'marketTypes', 'params', 'evaluate'];
  for (const key of required) {
    if (!(key in definition)) throw new Error(`strategy ${definition.id || '?'} missing ${key}`);
  }
  if (typeof definition.evaluate !== 'function') {
    throw new Error(`strategy ${definition.id} evaluate must be a function`);
  }
  if (!/^S\d{2}$/.test(definition.id)) {
    throw new Error(`strategy id must look like S01, got ${definition.id}`);
  }
  return Object.freeze({
    ...definition,
    regimes: Object.freeze([...definition.regimes]),
    marketTypes: Object.freeze([...definition.marketTypes]),
    params: Object.freeze({ ...definition.params }),
  });
}
