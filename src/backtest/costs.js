/**
 * Cost and fill model shared by the backtest engine.
 * Funding uses the proven percent-per-interval unit and is never silently estimated.
 */
export function createCostModel({ marketType, product, ticker, costs }) {
  const quotes = ticker && ticker.best_bid && ticker.best_ask ? ticker : null;
  const mid = quotes ? (quotes.best_bid + quotes.best_ask) / 2 : ticker?.price || 0;
  const observedSpreadBps =
    quotes && mid ? ((quotes.best_ask - quotes.best_bid) / mid) * 10_000 : null;
  const fallback = costs[marketType]?.spread_bps_fallback ?? 5;
  return {
    marketType,
    mid,
    spreadBps: observedSpreadBps ?? fallback,
    slippageBps: costs[marketType]?.slippage_bps ?? 1,
    feeRate: Number(product?.taker_fee) || 0,
    fundingIncluded: marketType === 'perp' && Boolean(costs.perp?.funding_included),
    tdsModelled: marketType === 'spot' ? Boolean(costs.spot?.tds_modelled) : false,
    depth: quotes ? { bid: quotes.bid_size, ask: quotes.ask_size } : { bid: null, ask: null },
    costs,
  };
}

function stressFactor(costs, stress) {
  return stress ? costs.stress?.spread_multiplier ?? 1.5 : 1;
}

export function entryFill({ price, side, model, stress = false }) {
  const spread = (model.spreadBps / 2 / 10_000) * stressFactor(model.costs, stress);
  const slip = (model.slippageBps / 10_000) * (stress ? model.costs.stress?.slippage_multiplier ?? 2 : 1);
  const fill = side === 'long' ? price * (1 + spread + slip) : price * (1 - spread - slip);
  return { fill, spreadPerUnit: price * spread, slipPerUnit: price * slip };
}

export function exitFill({ price, side, model, stress = false }) {
  const spread = (model.spreadBps / 2 / 10_000) * stressFactor(model.costs, stress);
  const slip = (model.slippageBps / 10_000) * (stress ? model.costs.stress?.slippage_multiplier ?? 2 : 1);
  const fill = side === 'long' ? price * (1 - spread - slip) : price * (1 + spread + slip);
  return { fill, spreadPerUnit: price * spread, slipPerUnit: price * slip };
}

export function liquidationPrice({ entry, side, leverage, maintenanceMarginRate = 0.005 }) {
  const inverse = 1 / Math.max(1, leverage);
  if (side === 'long') return entry * (1 - inverse + maintenanceMarginRate);
  return entry * (1 + inverse - maintenanceMarginRate);
}

export function fundingCost({ notional, ratePercent, side, intervals = 1 }) {
  const direction = side === 'long' ? 1 : -1;
  return {
    cost: notional * (ratePercent / 100) * direction * intervals,
    included: true,
    unit: 'percent_per_interval',
  };
}
