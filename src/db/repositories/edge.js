export function createEdgeRepository(db) {
  const insertEdgeStmt = db.prepare(`
    INSERT INTO edge_scores (
      ts, strategy_id, regime, market_type, source, trades, wins, losses, win_rate,
      gross_pnl, fees, funding_cost, spread_cost, slippage_cost, net_pnl, profit_factor,
      expectancy, avg_win, avg_loss, payoff, lcb, max_dd_pct, consistency,
      friction_multiple, stability, score, rank_pct, state, gate_reasons_json, metrics_json
    ) VALUES (
      @ts, @strategy_id, @regime, @market_type, @source, @trades, @wins, @losses, @win_rate,
      @gross_pnl, @fees, @funding_cost, @spread_cost, @slippage_cost, @net_pnl, @profit_factor,
      @expectancy, @avg_win, @avg_loss, @payoff, @lcb, @max_dd_pct, @consistency,
      @friction_multiple, @stability, @score, @rank_pct, @state, @gate_reasons_json, @metrics_json
    )
  `);
  const insertEdgeTx = db.transaction((rows) => {
    for (const row of rows) insertEdgeStmt.run(row);
  });

  const latestStmt = db.prepare(`
    SELECT e.* FROM edge_scores e
    JOIN (
      SELECT strategy_id, regime, market_type, source, MAX(ts) AS ts
      FROM edge_scores GROUP BY strategy_id, regime, market_type, source
    ) latest
      ON e.strategy_id = latest.strategy_id AND e.regime = latest.regime
     AND e.market_type = latest.market_type AND e.source = latest.source AND e.ts = latest.ts
    ORDER BY e.score DESC
  `);

  const streakGetStmt = db.prepare(`
    SELECT * FROM edge_streaks WHERE strategy_id = ? AND regime = ? AND market_type = ? AND source = ?
  `);
  const streakSetStmt = db.prepare(`
    INSERT INTO edge_streaks (strategy_id, regime, market_type, source, pass_streak, fail_streak, last_day, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(strategy_id, regime, market_type, source) DO UPDATE SET
      pass_streak = excluded.pass_streak,
      fail_streak = excluded.fail_streak,
      last_day = excluded.last_day,
      updated_at = excluded.updated_at
  `);

  const promotionStmt = db.prepare(`
    INSERT INTO strategy_promotions (ts, strategy_id, regime, market_type, from_state, to_state, score, rank_pct, reasons_json, actor)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const promotionsListStmt = db.prepare('SELECT * FROM strategy_promotions ORDER BY id DESC LIMIT ?');

  const allocationStmt = db.prepare(`
    INSERT INTO allocations (ts, strategy_id, regime, market_type, wallet, equity, budget, weight, edge_score, caps_json, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const allocationTx = db.transaction((rows) => {
    for (const row of rows) allocationStmt.run(row);
  });
  const allocationsLatestStmt = db.prepare(`
    SELECT a.* FROM allocations a
    JOIN (SELECT MAX(ts) AS ts FROM allocations) latest ON a.ts = latest.ts
    ORDER BY a.budget DESC
  `);

  const idleStmt = db.prepare(
    'INSERT INTO idle_regime (ts, wallet, active, reason, details_json) VALUES (?, ?, ?, ?, ?)',
  );
  const idleLatestStmt = db.prepare(`
    SELECT i.* FROM idle_regime i
    JOIN (SELECT wallet, MAX(ts) AS ts FROM idle_regime GROUP BY wallet) latest
      ON i.wallet = latest.wallet AND i.ts = latest.ts
  `);
  const idleHistoryStmt = db.prepare(
    'SELECT * FROM idle_regime ORDER BY ts DESC LIMIT ?',
  );

  const historyStmt = db.prepare(`
    SELECT * FROM edge_scores
    WHERE strategy_id = ? AND regime = ? AND market_type = ? AND source = ?
    ORDER BY ts DESC LIMIT ?
  `);

  return {
    insertScores: (rows) => insertEdgeTx(rows),
    latest: () =>
      latestStmt.all().map((row) => ({
        ...row,
        gateReasons: row.gate_reasons_json ? JSON.parse(row.gate_reasons_json) : [],
        metrics: row.metrics_json ? JSON.parse(row.metrics_json) : {},
      })),
    getStreak: (strategyId, regime, marketType, source) =>
      streakGetStmt.get(strategyId, regime, marketType, source) || null,
    setStreak: (row) =>
      streakSetStmt.run(
        row.strategy_id,
        row.regime,
        row.market_type,
        row.source,
        row.pass_streak,
        row.fail_streak,
        row.last_day,
        Date.now(),
      ),
    addPromotion: (row) =>
      promotionStmt.run(
        Date.now(),
        row.strategy_id,
        row.regime,
        row.market_type,
        row.from_state,
        row.to_state,
        row.score ?? null,
        row.rank_pct ?? null,
        JSON.stringify(row.reasons || []),
        row.actor || 'system',
      ),
    promotions: (limit = 50) => promotionsListStmt.all(limit),
    insertAllocations: (rows) => allocationTx(rows),
    latestAllocations: () => allocationsLatestStmt.all(),
    recordIdle: (wallet, active, reason, details) =>
      idleStmt.run(Date.now(), wallet, active ? 1 : 0, reason, JSON.stringify(details || {})),
    latestIdle: () =>
      idleLatestStmt.all().map((row) => ({
        ...row,
        active: Boolean(row.active),
        details: row.details_json ? JSON.parse(row.details_json) : {},
      })),
    idleHistory: (limit = 40) =>
      idleHistoryStmt.all(Math.max(1, Math.min(200, limit))).map((row) => ({
        ...row,
        active: Boolean(row.active),
        details: row.details_json ? JSON.parse(row.details_json) : {},
      })),
    history: (strategyId, regime, marketType, source, limit = 120) =>
      historyStmt.all(strategyId, regime, marketType, source, limit),
  };
}
