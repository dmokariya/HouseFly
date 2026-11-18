/** Normalisation of Delta product and ticker payloads into storage rows. */

function tagNames(product) {
  const raw = product?.product_specs?.tags;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((tag) => (typeof tag === 'string' ? tag : tag?.name || ''))
    .filter(Boolean);
}

export function normalizeProduct(product, now = Date.now()) {
  const tags = tagNames(product);
  const topTag = product?.top_tag || product?.product_specs?.top_tag;
  const xstock = tags.some((tag) => /xstock/i.test(tag)) || topTag === 'tradfi';
  const type =
    product?.contract_type === 'spot'
      ? 'spot'
      : product?.contract_type === 'perpetual_futures'
        ? 'perp'
        : 'other';
  const spotInr = type === 'spot' && /_INR$/.test(product.symbol);
  const tradeable =
    (type === 'perp' && !xstock) || spotInr
      ? product?.state === 'live' && product?.trading_status === 'operational'
      : false;

  return {
    id: product.id,
    symbol: product.symbol,
    description: product.description || '',
    contract_type: product.contract_type,
    market_type: type,
    state: product.state || null,
    trading_status: product.trading_status || null,
    underlying: product.underlying_asset?.symbol || null,
    quote_asset: product.quoting_asset?.symbol || null,
    tick_size: String(product.tick_size ?? ''),
    contract_value: String(product.contract_value ?? ''),
    contract_unit_currency: product.contract_unit_currency || null,
    taker_fee: Number(product.taker_commission_rate) || 0,
    maker_fee: Number(product.maker_commission_rate) || 0,
    zero_commission_on_buy:
      product?.zero_commission_on_buy ?? product?.product_specs?.zero_commission_on_buy
        ? 1
        : 0,
    initial_margin: String(product.initial_margin ?? ''),
    maintenance_margin: String(product.maintenance_margin ?? ''),
    max_leverage: null,
    funding_interval_seconds: Number(product.product_specs?.rate_exchange_interval) || 28800,
    funding_clamp_value: Number(product.product_specs?.funding_clamp_value) || null,
    tags_json: JSON.stringify(tags),
    tradeable: tradeable ? 1 : 0,
    updated_at: now,
  };
}

const numberOrNull = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

export function normalizeTicker(ticker, now = Date.now()) {
  const quotes = ticker.quotes || {};
  const isSpot = ticker.contract_type === 'spot';
  const volume = Number(ticker.volume) || 0;
  const price = Number(ticker.close) || 0;
  return {
    symbol: ticker.symbol,
    ts: now,
    mark_price: numberOrNull(ticker.mark_price),
    price: numberOrNull(ticker.close),
    open24h: numberOrNull(ticker.open),
    high24h: numberOrNull(ticker.high),
    low24h: numberOrNull(ticker.low),
    volume: numberOrNull(ticker.volume),
    turnover_usd: numberOrNull(ticker.turnover_usd),
    turnover_inr: isSpot ? volume * price : null,
    oi: numberOrNull(ticker.oi),
    oi_value: numberOrNull(ticker.oi_value_usd ?? ticker.oi_value),
    funding_rate: numberOrNull(ticker.funding_rate),
    best_bid: numberOrNull(quotes.best_bid),
    best_ask: numberOrNull(quotes.best_ask),
    bid_size: numberOrNull(quotes.bid_size),
    ask_size: numberOrNull(quotes.ask_size),
    spot_price: numberOrNull(ticker.spot_price),
    raw_json: JSON.stringify(ticker),
  };
}
