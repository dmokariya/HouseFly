export function createPositionsRepository(db) {
  const insertStmt = db.prepare(`
    INSERT INTO positions (
      mode, market_type, symbol, status, opened_at, strategy_id, signal_id, side, qty,
      entry_price, notional, margin, leverage, stop, target, liquidation, regime,
      time_stop_hours, fees_entry, spread_cost, slippage_cost, last_price, last_funding_ts, updated_at
    ) VALUES (
      @mode, @market_type, @symbol, 'open', @opened_at, @strategy_id, @signal_id, @side, @qty,
      @entry_price, @notional, @margin, @leverage, @stop, @target, @liquidation, @regime,
      @time_stop_hours, @fees_entry, @spread_cost, @slippage_cost, @last_price, @last_funding_ts, @updated_at
    )
  `);
  const markStmt = db.prepare(
    'UPDATE positions SET last_price = ?, mfe_pct = ?, mae_pct = ?, updated_at = ? WHERE id = ?',
  );
  const closeStmt = db.prepare(`
    UPDATE positions SET
      status = 'closed', closed_at = ?, exit_price = ?, exit_reason = ?, fees_exit = ?,
      gross_pnl = ?, net_pnl = ?, funding_paid = ?, spread_cost = ?, slippage_cost = ?,
      last_price = ?, updated_at = ?
    WHERE id = ?
  `);
  const getStmt = db.prepare('SELECT * FROM positions WHERE id = ?');
  const openStmt = db.prepare("SELECT * FROM positions WHERE status = 'open' ORDER BY opened_at");
  const openByModeStmt = db.prepare("SELECT * FROM positions WHERE status = 'open' AND mode = ? ORDER BY opened_at");
  const closedStmt = db.prepare("SELECT * FROM positions WHERE status = 'closed' ORDER BY closed_at DESC LIMIT ?");
  const closedRangeStmt = db.prepare(`
    SELECT * FROM positions
    WHERE status = 'closed' AND closed_at >= ? AND closed_at <= ?
    ORDER BY closed_at DESC LIMIT ?
  `);
  const openCountStmt = db.prepare("SELECT COUNT(*) AS n FROM positions WHERE status = 'open'");
  const openCountByModeStmt = db.prepare("SELECT COUNT(*) AS n FROM positions WHERE status = 'open' AND mode = ?");
  const openForStrategyStmt = db.prepare(
    "SELECT * FROM positions WHERE status = 'open' AND strategy_id = ? AND symbol = ?",
  );
  const manualStmt = db.prepare('UPDATE positions SET manual = ? WHERE id = ?');
  const breakStmt = db.prepare('UPDATE positions SET break_session_id = ? WHERE id = ?');
  const fundingStmt = db.prepare(
    'UPDATE positions SET funding_paid = COALESCE(funding_paid, 0) + ?, last_funding_ts = ?, updated_at = ? WHERE id = ?',
  );
  const pnlByMarketStmt = db.prepare(`
    SELECT market_type,
      COUNT(*) AS trades,
      COALESCE(SUM(net_pnl), 0) AS realized,
      COALESCE(SUM(CASE WHEN closed_at >= ? THEN net_pnl ELSE 0 END), 0) AS today_realized,
      COALESCE(SUM(CASE WHEN closed_at >= ? THEN 1 ELSE 0 END), 0) AS today_trades
    FROM positions
    WHERE status = 'closed'
    GROUP BY market_type
  `);
  const pnlByMarketByModeStmt = db.prepare(`
    SELECT market_type,
      COUNT(*) AS trades,
      COALESCE(SUM(net_pnl), 0) AS realized,
      COALESCE(SUM(CASE WHEN closed_at >= ? THEN net_pnl ELSE 0 END), 0) AS today_realized,
      COALESCE(SUM(CASE WHEN closed_at >= ? THEN 1 ELSE 0 END), 0) AS today_trades
    FROM positions
    WHERE status = 'closed' AND mode = ?
    GROUP BY market_type
  `);

  return {
    create: (row) =>
      Number(
        insertStmt.run({
          ...row,
          last_funding_ts: row.last_funding_ts ?? row.opened_at ?? Date.now(),
        }).lastInsertRowid,
      ),
    mark: (id, { lastPrice, mfePct, maePct }) => markStmt.run(lastPrice, mfePct, maePct, Date.now(), id),
    close: (id, { exitPrice, exitReason, feesExit, grossPnl, netPnl, fundingPaid = 0, spreadCost = 0, slippageCost = 0, closedAt = Date.now() }) =>
      closeStmt.run(
        closedAt,
        exitPrice,
        exitReason,
        feesExit,
        grossPnl,
        netPnl,
        fundingPaid,
        spreadCost,
        slippageCost,
        exitPrice,
        Date.now(),
        id,
      ),
    get: (id) => getStmt.get(id) || null,
    open: () => openStmt.all(),
    openByMode: (mode) => openByModeStmt.all(mode),
    closed: (limit = 200) => closedStmt.all(Math.max(1, Math.min(2000, limit))),
    closedRange: (from, to, limit = 2000) =>
      closedRangeStmt.all(from, to, Math.max(1, Math.min(5000, limit))),
    openCount: (mode = null) => (mode ? openCountByModeStmt.get(mode).n : openCountStmt.get().n),
    openForStrategy: (strategyId, symbol) => openForStrategyStmt.get(strategyId, symbol) || null,
    setManual: (id, manual) => manualStmt.run(manual ? 1 : 0, id),
    setBreakSession: (id, sessionId) => breakStmt.run(sessionId, id),
    addFunding: (id, amount, boundaryTs) => fundingStmt.run(amount, boundaryTs, Date.now(), id),
    pnlByMarket: (sinceTs, mode = null) =>
      mode ? pnlByMarketByModeStmt.all(sinceTs, sinceTs, mode) : pnlByMarketStmt.all(sinceTs, sinceTs),
  };
}
