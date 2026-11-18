export function createStrategyRepository(db) {
  const upsertStrategyStmt = db.prepare(`
    INSERT INTO strategies (id, name, version, state, regimes_json, market_types_json, params_json, updated_at)
    VALUES (@id, @name, @version, @state, @regimes_json, @market_types_json, @params_json, @updated_at)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      version = excluded.version,
      regimes_json = excluded.regimes_json,
      market_types_json = excluded.market_types_json,
      params_json = excluded.params_json,
      updated_at = excluded.updated_at
  `);
  const upsertStrategiesTx = db.transaction((rows) => {
    for (const row of rows) upsertStrategyStmt.run(row);
  });

  const listStrategiesStmt = db.prepare('SELECT * FROM strategies ORDER BY id');

  const bySignalStmt = db.prepare('SELECT * FROM signals WHERE id = ?');
  const insertSignalStmt = db.prepare(`
    INSERT OR IGNORE INTO signals (
      ts, bar_ts, strategy_id, version, symbol, market_type, regime, regime_confidence,
      eligible, side, entry, stop, target, rr, time_stop_hours, mode, status,
      reasons_json, features_json
    ) VALUES (
      @ts, @bar_ts, @strategy_id, @version, @symbol, @market_type, @regime, @regime_confidence,
      @eligible, @side, @entry, @stop, @target, @rr, @time_stop_hours, @mode, @status,
      @reasons_json, @features_json
    )
  `);
  const updateStatusStmt = db.prepare('UPDATE signals SET status = ? WHERE id = ?');
  const listSignalsStmt = db.prepare(`
    SELECT * FROM signals ORDER BY ts DESC LIMIT ?
  `);
  const listSignalsByStrategyStmt = db.prepare(`
    SELECT * FROM signals WHERE strategy_id = ? ORDER BY ts DESC LIMIT ?
  `);
  const listSignalsBySymbolStmt = db.prepare(`
    SELECT * FROM signals WHERE symbol = ? ORDER BY ts DESC LIMIT ?
  `);
  const signalCountsStmt = db.prepare(`
    SELECT strategy_id, COUNT(*) AS total,
      SUM(CASE WHEN status = 'shadow' THEN 1 ELSE 0 END) AS accepted,
      SUM(CASE WHEN status LIKE 'rejected%' THEN 1 ELSE 0 END) AS rejected
    FROM signals GROUP BY strategy_id
  `);

  const insertDecisionStmt = db.prepare(`
    INSERT INTO decisions (ts, strategy_id, symbol, action, reason, detail_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const insertDecisionTx = db.transaction((rows) => {
    for (const row of rows) {
      insertDecisionStmt.run(
        row.ts,
        row.strategy_id ?? null,
        row.symbol ?? null,
        row.action,
        row.reason ?? null,
        row.detail === undefined ? null : JSON.stringify(row.detail),
      );
    }
  });
  const listDecisionsStmt = db.prepare('SELECT * FROM decisions ORDER BY id DESC LIMIT ?');

  const syncGetStmt = db.prepare('SELECT value_json FROM sync_state WHERE key = ?');
  const syncSetStmt = db.prepare(`
    INSERT INTO sync_state (key, value_json, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `);

  const signalRow = (row) =>
    row
      ? {
          ...row,
          // Execution consumes camelCase; keep the DB column's snake_case name intact and
          // expose the value the paper broker expects. Missing this silently disables time
          // stops for every AutoTrader position.
          timeStopHours: row.time_stop_hours ?? null,
          reasons: row.reasons_json ? JSON.parse(row.reasons_json) : [],
          features: row.features_json ? JSON.parse(row.features_json) : {},
        }
      : null;

  return {
    upsertStrategies: (rows) => upsertStrategiesTx(rows),
    listStrategies: () =>
      listStrategiesStmt.all().map((row) => ({
        ...row,
        regimes: row.regimes_json ? JSON.parse(row.regimes_json) : [],
        marketTypes: row.market_types_json ? JSON.parse(row.market_types_json) : [],
        params: row.params_json ? JSON.parse(row.params_json) : {},
      })),
    insertSignal: (signal) => insertSignalStmt.run(signal),
    getSignal: (id) => signalRow(bySignalStmt.get(id)),
    updateSignalStatus: (id, status) => updateStatusStmt.run(status, id),
    listSignals: ({ limit = 100, strategy = null, symbol = null } = {}) => {
      const rows = strategy
        ? listSignalsByStrategyStmt.all(strategy, limit)
        : symbol
          ? listSignalsBySymbolStmt.all(symbol, limit)
          : listSignalsStmt.all(limit);
      return rows.map(signalRow);
    },
    signalCounts: () => {
      const map = new Map();
      for (const row of signalCountsStmt.all()) {
        map.set(row.strategy_id, { total: row.total, accepted: row.accepted || 0, rejected: row.rejected || 0 });
      }
      return map;
    },
    insertDecisions: (rows) => insertDecisionTx(rows),
    listDecisions: (limit = 100) =>
      listDecisionsStmt.all(limit).map((row) => ({
        ...row,
        detail: row.detail_json ? JSON.parse(row.detail_json) : null,
      })),
    getSyncState: (key) => {
      const row = syncGetStmt.get(key);
      return row ? JSON.parse(row.value_json) : null;
    },
    setSyncState: (key, value) => syncSetStmt.run(key, JSON.stringify(value), Date.now()),
  };
}
