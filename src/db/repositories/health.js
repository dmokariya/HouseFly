export function createHealthRepository(db) {
  const insertStmt = db.prepare('INSERT INTO system_health (ts, data_json) VALUES (?, ?)');
  const latestStmt = db.prepare('SELECT ts, data_json FROM system_health ORDER BY id DESC LIMIT 1');
  const listStmt = db.prepare('SELECT ts, data_json FROM system_health ORDER BY id DESC LIMIT ?');
  const pruneStmt = db.prepare('DELETE FROM system_health WHERE ts < ?');
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM system_health');

  return {
    insert(ts, data) {
      insertStmt.run(ts, JSON.stringify(data));
    },
    latest() {
      const row = latestStmt.get();
      return row ? { ts: row.ts, data: JSON.parse(row.data_json) } : null;
    },
    list(limit = 120) {
      return listStmt.all(Math.max(1, Math.min(2000, limit))).map((row) => ({
        ts: row.ts,
        data: JSON.parse(row.data_json),
      }));
    },
    prune(olderThanMs) {
      return pruneStmt.run(olderThanMs).changes;
    },
    count() {
      return countStmt.get().n;
    },
  };
}
