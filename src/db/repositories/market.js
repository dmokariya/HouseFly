export function createMarketRepository(db) {
  const upsertProductStmt = db.prepare(`
    INSERT INTO products (
      id, symbol, description, contract_type, market_type, state, trading_status,
      underlying, quote_asset, tick_size, contract_value, contract_unit_currency,
      taker_fee, maker_fee, initial_margin, maintenance_margin, max_leverage,
      funding_interval_seconds, funding_clamp_value, zero_commission_on_buy, tags_json,
      tradeable, updated_at
    ) VALUES (
      @id, @symbol, @description, @contract_type, @market_type, @state, @trading_status,
      @underlying, @quote_asset, @tick_size, @contract_value, @contract_unit_currency,
      @taker_fee, @maker_fee, @initial_margin, @maintenance_margin, @max_leverage,
      @funding_interval_seconds, @funding_clamp_value, @zero_commission_on_buy, @tags_json,
      @tradeable, @updated_at
    )
    ON CONFLICT(symbol) DO UPDATE SET
      id = excluded.id,
      description = excluded.description,
      contract_type = excluded.contract_type,
      market_type = excluded.market_type,
      state = excluded.state,
      trading_status = excluded.trading_status,
      underlying = excluded.underlying,
      quote_asset = excluded.quote_asset,
      tick_size = excluded.tick_size,
      contract_value = excluded.contract_value,
      contract_unit_currency = excluded.contract_unit_currency,
      taker_fee = excluded.taker_fee,
      maker_fee = excluded.maker_fee,
      initial_margin = excluded.initial_margin,
      maintenance_margin = excluded.maintenance_margin,
      max_leverage = excluded.max_leverage,
      funding_interval_seconds = excluded.funding_interval_seconds,
      funding_clamp_value = excluded.funding_clamp_value,
      zero_commission_on_buy = excluded.zero_commission_on_buy,
      tags_json = excluded.tags_json,
      tradeable = excluded.tradeable,
      updated_at = excluded.updated_at
  `);

  const upsertTickerStmt = db.prepare(`
    INSERT INTO ticker_snapshots (
      symbol, ts, mark_price, price, open24h, high24h, low24h, volume, turnover_usd,
      turnover_inr, oi, oi_value, funding_rate, best_bid, best_ask, bid_size, ask_size, spot_price, raw_json
    ) VALUES (
      @symbol, @ts, @mark_price, @price, @open24h, @high24h, @low24h, @volume, @turnover_usd,
      @turnover_inr, @oi, @oi_value, @funding_rate, @best_bid, @best_ask, @bid_size, @ask_size, @spot_price, @raw_json
    )
    ON CONFLICT(symbol) DO UPDATE SET
      ts = excluded.ts,
      mark_price = excluded.mark_price,
      price = excluded.price,
      open24h = excluded.open24h,
      high24h = excluded.high24h,
      low24h = excluded.low24h,
      volume = excluded.volume,
      turnover_usd = excluded.turnover_usd,
      turnover_inr = excluded.turnover_inr,
      oi = excluded.oi,
      oi_value = excluded.oi_value,
      funding_rate = excluded.funding_rate,
      best_bid = excluded.best_bid,
      best_ask = excluded.best_ask,
      bid_size = excluded.bid_size,
      ask_size = excluded.ask_size,
      spot_price = excluded.spot_price,
      raw_json = excluded.raw_json
  `);

  const upsertCandleStmt = db.prepare(`
    INSERT INTO candles (symbol, resolution, ts, open, high, low, close, volume)
    VALUES (@symbol, @resolution, @ts, @open, @high, @low, @close, @volume)
    ON CONFLICT(symbol, resolution, ts) DO UPDATE SET
      open = excluded.open, high = excluded.high, low = excluded.low,
      close = excluded.close, volume = excluded.volume
  `);

  const upsertProductsTx = db.transaction((rows) => {
    for (const row of rows) upsertProductStmt.run(row);
  });
  const upsertTickersTx = db.transaction((rows) => {
    for (const row of rows) upsertTickerStmt.run(row);
  });
  const upsertCandlesTx = db.transaction((rows) => {
    for (const row of rows) upsertCandleStmt.run(row);
  });

  const listProductsStmt = db.prepare('SELECT * FROM products ORDER BY symbol');
  const listProductsByTypeStmt = db.prepare(
    'SELECT * FROM products WHERE market_type = ? ORDER BY symbol',
  );
  const tradeableProductsStmt = db.prepare(
    'SELECT * FROM products WHERE tradeable = 1 ORDER BY market_type, symbol',
  );
  const productStmt = db.prepare('SELECT * FROM products WHERE symbol = ?');

  const listTickersStmt = db.prepare('SELECT * FROM ticker_snapshots ORDER BY symbol');
  const tickerStmt = db.prepare('SELECT * FROM ticker_snapshots WHERE symbol = ?');

  const candlesStmt = db.prepare(`
    SELECT ts, open, high, low, close, volume FROM candles
    WHERE symbol = ? AND resolution = ?
    ORDER BY ts DESC LIMIT ?
  `);
  const candlesRangeStmt = db.prepare(`
    SELECT ts, open, high, low, close, volume FROM candles
    WHERE symbol = ? AND resolution = ? AND ts >= ? AND ts <= ?
    ORDER BY ts DESC LIMIT ?
  `);
  const candleCountStmt = db.prepare(
    'SELECT COUNT(*) AS n FROM candles WHERE symbol = ? AND resolution = ?',
  );
  const latestCandleStmt = db.prepare(
    'SELECT MAX(ts) AS ts FROM candles WHERE symbol = ? AND resolution = ?',
  );

  const insertUniverseStmt = db.prepare(`
    INSERT INTO universe_scores (ts, symbol, market_type, score, eligible, reasons_json, metrics_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const insertUniverseTx = db.transaction((ts, rows) => {
    for (const row of rows) {
      insertUniverseStmt.run(
        ts,
        row.symbol,
        row.market_type,
        row.score,
        row.eligible ? 1 : 0,
        JSON.stringify(row.reasons || []),
        JSON.stringify(row.metrics || {}),
      );
    }
  });
  const latestUniverseTsStmt = db.prepare('SELECT MAX(ts) AS ts FROM universe_scores');
  const universeByTsStmt = db.prepare(
    'SELECT * FROM universe_scores WHERE ts = ? ORDER BY score DESC',
  );

  const insertRegimeStmt = db.prepare(
    'INSERT INTO instrument_regimes (ts, symbol, regime, confidence, inputs_json) VALUES (?, ?, ?, ?, ?)',
  );
  const insertRegimesTx = db.transaction((rows) => {
    for (const row of rows) {
      insertRegimeStmt.run(row.ts, row.symbol, row.regime, row.confidence, JSON.stringify(row.inputs || {}));
    }
  });
  const latestRegimeStmt = db.prepare(`
    SELECT r.* FROM instrument_regimes r
    JOIN (SELECT symbol, MAX(ts) AS ts FROM instrument_regimes GROUP BY symbol) latest
      ON r.symbol = latest.symbol AND r.ts = latest.ts
    ORDER BY r.symbol
  `);
  const latestRegimeForStmt = db.prepare(
    'SELECT * FROM instrument_regimes WHERE symbol = ? ORDER BY ts DESC LIMIT 1',
  );
  const regimeHistoryStmt = db.prepare(
    'SELECT ts, regime, confidence FROM instrument_regimes WHERE symbol = ? ORDER BY ts DESC LIMIT ?',
  );

  const syncGetStmt = db.prepare('SELECT value_json FROM sync_state WHERE key = ?');
  const syncSetStmt = db.prepare(`
    INSERT INTO sync_state (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `);

  return {
    upsertProducts: (rows) => upsertProductsTx(rows),
    upsertTickers: (rows) => upsertTickersTx(rows),
    upsertCandles: (rows) => upsertCandlesTx(rows),
    listProducts: (marketType = null) =>
      marketType ? listProductsByTypeStmt.all(marketType) : listProductsStmt.all(),
    tradeableProducts: () => tradeableProductsStmt.all(),
    getProduct: (symbol) => productStmt.get(symbol),
    listTickers: () => listTickersStmt.all(),
    getTicker: (symbol) => tickerStmt.get(symbol),
    getCandles: (symbol, resolution, limit = 200, range = null) => {
      const rows = range
        ? candlesRangeStmt.all(symbol, resolution, range.from, range.to, limit)
        : candlesStmt.all(symbol, resolution, limit);
      return rows.reverse();
    },
    candleCount: (symbol, resolution) => candleCountStmt.get(symbol, resolution).n,
    latestCandleTs: (symbol, resolution) => latestCandleStmt.get(symbol, resolution).ts,
    saveUniverse: (ts, rows) => insertUniverseTx(ts, rows),
    latestUniverse: (marketType = null) => {
      const ts = latestUniverseTsStmt.get().ts;
      if (!ts) return { ts: null, rows: [] };
      const rows = universeByTsStmt.all(ts).map((row) => ({
        ...row,
        eligible: Boolean(row.eligible),
        reasons: row.reasons_json ? JSON.parse(row.reasons_json) : [],
        metrics: row.metrics_json ? JSON.parse(row.metrics_json) : {},
      }));
      return {
        ts,
        rows: marketType ? rows.filter((row) => row.market_type === marketType) : rows,
      };
    },
    saveRegimes: (rows) => insertRegimesTx(rows),
    latestRegimes: () =>
      latestRegimeStmt.all().map((row) => ({
        ...row,
        inputs: row.inputs_json ? JSON.parse(row.inputs_json) : {},
      })),
    getRegime: (symbol) => {
      const row = latestRegimeForStmt.get(symbol);
      return row ? { ...row, inputs: row.inputs_json ? JSON.parse(row.inputs_json) : {} } : null;
    },
    regimeHistory: (symbol, limit = 96) => regimeHistoryStmt.all(symbol, limit),
    getSyncState: (key) => {
      const row = syncGetStmt.get(key);
      return row ? JSON.parse(row.value_json) : null;
    },
    setSyncState: (key, value) => syncSetStmt.run(key, JSON.stringify(value), Date.now()),
  };
}
