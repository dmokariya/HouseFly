export function createRiskRepository(db) {
  const getStateStmt = db.prepare('SELECT * FROM risk_state WHERE wallet = ?');
  const allStatesStmt = db.prepare('SELECT * FROM risk_state ORDER BY wallet');
  const upsertStateStmt = db.prepare(`
    INSERT INTO risk_state (wallet, hwm, day_start, day, halted, suspended, reason, updated_at)
    VALUES (@wallet, @hwm, @day_start, @day, @halted, @suspended, @reason, @updated_at)
    ON CONFLICT(wallet) DO UPDATE SET
      hwm = excluded.hwm,
      day_start = excluded.day_start,
      day = excluded.day,
      halted = excluded.halted,
      suspended = excluded.suspended,
      reason = excluded.reason,
      updated_at = excluded.updated_at
  `);
  const getDayStmt = db.prepare('SELECT * FROM risk_daily WHERE day = ? AND wallet = ?');
  const setDayStmt = db.prepare(`
    INSERT INTO risk_daily (day, wallet, equity_start, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(day, wallet) DO UPDATE SET
      equity_start = excluded.equity_start, updated_at = excluded.updated_at
  `);
  const insertBreachStmt = db.prepare(`
    INSERT INTO risk_breaches (ts, wallet, kind, value, limit_value, details_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const breachesStmt = db.prepare('SELECT * FROM risk_breaches ORDER BY id DESC LIMIT ?');
  const unresolvedStmt = db.prepare('SELECT * FROM risk_breaches WHERE resolved_at IS NULL ORDER BY id DESC');
  const resolveStmt = db.prepare('UPDATE risk_breaches SET resolved_at = ?, resolved_by = ? WHERE resolved_at IS NULL');
  const insertResetStmt = db.prepare('INSERT INTO risk_resets (ts, wallet, actor, reason) VALUES (?, ?, ?, ?)');
  const resetsStmt = db.prepare('SELECT * FROM risk_resets ORDER BY id DESC LIMIT ?');
  const openedTodayStmt = db.prepare('SELECT COUNT(*) AS n FROM positions WHERE opened_at >= ?');
  const openedTodayByModeStmt = db.prepare('SELECT COUNT(*) AS n FROM positions WHERE opened_at >= ? AND mode = ?');

  return {
    getState: (wallet) => getStateStmt.get(wallet) || null,
    allStates: () => allStatesStmt.all(),
    setState: (row) => upsertStateStmt.run({ ...row, updated_at: Date.now() }),
    getDay: (day, wallet) => getDayStmt.get(day, wallet) || null,
    setDay: (day, wallet, equity) => setDayStmt.run(day, wallet, equity, Date.now()),
    addBreach: (row) =>
      insertBreachStmt.run(
        Date.now(),
        row.wallet,
        row.kind,
        row.value ?? null,
        row.limit ?? null,
        JSON.stringify(row.details || {}),
      ),
    breaches: (limit = 50) =>
      breachesStmt.all(limit).map((row) => ({
        ...row,
        details: row.details_json ? JSON.parse(row.details_json) : {},
      })),
    unresolvedBreaches: () => unresolvedStmt.all(),
    resolveBreaches: (actor = 'user') => resolveStmt.run(Date.now(), actor),
    addReset: (wallet, actor, reason) => insertResetStmt.run(Date.now(), wallet, actor, reason),
    resets: (limit = 30) => resetsStmt.all(Math.max(1, Math.min(200, limit))),
    openedToday: (dayStartMs, mode = null) =>
      mode ? openedTodayByModeStmt.get(dayStartMs, mode).n : openedTodayStmt.get(dayStartMs).n,
  };
}
