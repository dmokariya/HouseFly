import { s01 } from './s01-ema-trend.js';
import { s02 } from './s02-donchian.js';
import { s03 } from './s03-htf-pullback.js';
import { s04 } from './s04-keltner.js';
import { s05 } from './s05-squeeze.js';
import { s06 } from './s06-orb.js';
import { s07 } from './s07-failed-breakout.js';
import { s08 } from './s08-liquidity-sweep.js';
import { s09 } from './s09-rsi2.js';
import { s10 } from './s10-bollinger-reversion.js';
import { s11 } from './s11-vwap-zscore.js';
import { s12 } from './s12-cross-sectional-momentum.js';
import { s13 } from './s13-cross-sectional-reversal.js';
import { s14 } from './s14-funding-fade.js';
import { s15 } from './s15-prior-day-fade.js';

export const STRATEGIES = Object.freeze([
  s01,
  s02,
  s03,
  s04,
  s05,
  s06,
  s07,
  s08,
  s09,
  s10,
  s11,
  s12,
  s13,
  s14,
  s15,
]);

const byId = new Map(STRATEGIES.map((strategy) => [strategy.id, strategy]));

export function getStrategy(id) {
  return byId.get(id) || null;
}

export function validateRegistry() {
  if (STRATEGIES.length !== 15) throw new Error(`expected 15 strategies, got ${STRATEGIES.length}`);
  const ids = new Set();
  for (const strategy of STRATEGIES) {
    if (ids.has(strategy.id)) throw new Error(`duplicate strategy id ${strategy.id}`);
    ids.add(strategy.id);
    if (!strategy.regimes.length) throw new Error(`${strategy.id} has no regimes`);
    if (!strategy.marketTypes.length) throw new Error(`${strategy.id} has no market types`);
  }
  return true;
}

export function strategyRows() {
  return STRATEGIES.map((strategy) => ({
    id: strategy.id,
    name: strategy.name,
    version: strategy.version,
    state: 'shadow',
    regimes_json: JSON.stringify(strategy.regimes),
    market_types_json: JSON.stringify(strategy.marketTypes),
    params_json: JSON.stringify(strategy.params),
    updated_at: Date.now(),
  }));
}
