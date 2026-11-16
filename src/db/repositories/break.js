export function createBreakRepository(db) {
  const startStmt = db.prepare("INSERT INTO break_sessions (started_at, status, note) VALUES (?, 'active', ?)");
  const activeStmt = db.prepare("SELECT * FROM break_sessions WHERE status = 'active' ORDER BY id DESC LIMIT 1");
  const getStmt = db.prepare('SELECT * FROM break_sessions WHERE id = ?');
  const endStmt = db.prepare("UPDATE break_sessions SET status = 'ended', ended_at = ? WHERE id = ?");
  const dispositionInsertStmt = db.prepare(`
    INSERT INTO break_dispositions (session_id, position_id, action, decided_at, note)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(session_id, position_id) DO UPDATE SET
      action = excluded.action, decided_at = excluded.decided_at, note = excluded.note
  `);
  const dispositionsStmt = db.prepare(
    'SELECT * FROM break_dispositions WHERE session_id = ? ORDER BY position_id',
  );
  const sessionsStmt = db.prepare('SELECT * FROM break_sessions ORDER BY id DESC LIMIT ?');

  return {
    start: (note = null) => Number(startStmt.run(Date.now(), note).lastInsertRowid),
    active: () => activeStmt.get() || null,
    get: (id) => getStmt.get(id) || null,
    end: (id) => endStmt.run(Date.now(), id),
    addDisposition: (sessionId, positionId, action, note = null) =>
      dispositionInsertStmt.run(sessionId, positionId, action, Date.now(), note),
    dispositions: (sessionId) => dispositionsStmt.all(sessionId),
    history: (limit = 20) =>
      sessionsStmt.all(Math.max(1, Math.min(100, limit))).map((session) => ({
        ...session,
        dispositions: dispositionsStmt.all(session.id),
      })),
  };
}
