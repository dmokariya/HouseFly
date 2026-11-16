export function createBacktestRepository(db) {
  const insertRunStmt = db.prepare(`
    INSERT INTO backtest_runs (started_at, status, options_json)
    VALUES (?, 'running', ?)
  `);
  const updateRunStmt = db.prepare(`
    UPDATE backtest_runs SET finished_at = ?, status = ?, summary_json = ?, report_md = ?, error = ?
    WHERE id = ?
  `);
  const updateStatusStmt = db.prepare('UPDATE backtest_runs SET status = ?, error = ? WHERE id = ?');
  const getRunStmt = db.prepare('SELECT * FROM backtest_runs WHERE id = ?');
  const listRunsStmt = db.prepare(`
    SELECT id, started_at, finished_at, status, options_json, summary_json, error
    FROM backtest_runs ORDER BY id DESC LIMIT ?
  `);

  const insertCellStmt = db.prepare(`
    INSERT INTO backtest_cells (
      run_id, strategy_id, version, params_json, market_type, regime, trades, wins, losses, win_rate,
      gross_pnl, fees, spread_cost, slippage_cost, funding_cost, net_pnl,
      profit_factor, expectancy, avg_win, avg_loss, payoff, max_dd_pct,
      consistency, friction_multiple, sharpe, lcb, stability, gated,
      gate_reasons_json, wf_json, symbols_json, funding_excluded
    ) VALUES (
      @run_id, @strategy_id, @version, @params_json, @market_type, @regime, @trades, @wins, @losses, @win_rate,
      @gross_pnl, @fees, @spread_cost, @slippage_cost, @funding_cost, @net_pnl,
      @profit_factor, @expectancy, @avg_win, @avg_loss, @payoff, @max_dd_pct,
      @consistency, @friction_multiple, @sharpe, @lcb, @stability, @gated,
      @gate_reasons_json, @wf_json, @symbols_json, @funding_excluded
    )
  `);
  const insertCellsTx = db.transaction((cells) => {
    for (const cell of cells) insertCellStmt.run(cell);
  });

  const insertTradeStmt = db.prepare(`
    INSERT INTO backtest_trades (
      run_id, strategy_id, symbol, market_type, regime, side, entry_ts, exit_ts,
      entry, exit, qty, gross_pnl, fees, spread_cost, slippage_cost, funding_cost,
      net_pnl, exit_reason, mfe_pct, mae_pct, partial, liquidation
    ) VALUES (
      @run_id, @strategy_id, @symbol, @market_type, @regime, @side, @entry_ts, @exit_ts,
      @entry, @exit, @qty, @gross_pnl, @fees, @spread_cost, @slippage_cost, @funding_cost,
      @net_pnl, @exit_reason, @mfe_pct, @mae_pct, @partial, @liquidation
    )
  `);
  const insertTradesTx = db.transaction((trades) => {
    for (const trade of trades) insertTradeStmt.run(trade);
  });

  const listCellsStmt = db.prepare(
    'SELECT * FROM backtest_cells WHERE run_id = ? ORDER BY strategy_id, market_type, regime',
  );
  const tradesCellStmt = db.prepare(`
    SELECT * FROM backtest_trades
    WHERE run_id = ? AND strategy_id = ? AND regime = ? AND market_type = ?
    ORDER BY entry_ts DESC LIMIT ?
  `);
  const listTradesStmt = db.prepare(
    'SELECT * FROM backtest_trades WHERE run_id = ? ORDER BY entry_ts DESC LIMIT ?',
  );
  const failRunningStmt = db.prepare(
    "UPDATE backtest_runs SET status = 'failed', error = ?, finished_at = ? WHERE status = 'running'",
  );
  const latestCompletedStmt = db.prepare(
    "SELECT id, finished_at FROM backtest_runs WHERE status = 'complete' ORDER BY id DESC LIMIT 1",
  );
  const symbolPerformanceStmt = db.prepare(`
    SELECT symbol, market_type, COUNT(*) AS trades, SUM(net_pnl) AS net_pnl, AVG(net_pnl) AS expectancy
    FROM backtest_trades WHERE run_id = ? GROUP BY symbol, market_type
  `);

  return {
    createRun: (options) => {
      const info = insertRunStmt.run(Date.now(), JSON.stringify(options || {}));
      return Number(info.lastInsertRowid);
    },
    finishRun: (id, { status, summary = null, report = null, error = null }) =>
      updateRunStmt.run(Date.now(), status, summary === null ? null : JSON.stringify(summary), report, error, id),
    setStatus: (id, status, error = null) => updateStatusStmt.run(status, error, id),
    getRun: (id) => {
      const row = getRunStmt.get(id);
      if (!row) return null;
      return {
        ...row,
        options: row.options_json ? JSON.parse(row.options_json) : {},
        summary: row.summary_json ? JSON.parse(row.summary_json) : null,
      };
    },
    listRuns: (limit = 20) =>
      listRunsStmt.all(limit).map((row) => ({
        ...row,
        options: row.options_json ? JSON.parse(row.options_json) : {},
        summary: row.summary_json ? JSON.parse(row.summary_json) : null,
      })),
    insertCells: (cells) => insertCellsTx(cells),
    insertTrades: (trades) => insertTradesTx(trades),
    listCells: (runId) =>
      listCellsStmt.all(runId).map((row) => ({
        ...row,
        params: row.params_json ? JSON.parse(row.params_json) : {},
        gateReasons: row.gate_reasons_json ? JSON.parse(row.gate_reasons_json) : [],
        wf: row.wf_json ? JSON.parse(row.wf_json) : null,
        symbols: row.symbols_json ? JSON.parse(row.symbols_json) : {},
      })),
    listTrades: (runId, limit = 2000) => listTradesStmt.all(runId, limit),
    tradesForCell: (runId, strategyId, regime, marketType, limit = 300) =>
      tradesCellStmt.all(runId, strategyId, regime, marketType, Math.max(1, Math.min(1000, limit))),
    latestCompleted: () => latestCompletedStmt.get() || null,
    symbolPerformance: (runId) => symbolPerformanceStmt.all(runId),
    failRunning: (error) => failRunningStmt.run(error, Date.now()),
  };
}
