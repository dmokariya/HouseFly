export function createAppStateRepository(db) {
  const getStmt = db.prepare('SELECT value FROM app_state WHERE key = ?');
  const setStmt = db.prepare(`
    INSERT INTO app_state (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
  `);
  const allStmt = db.prepare('SELECT key, value, updated_at FROM app_state ORDER BY key');

  return {
    get(key, fallback = null) {
      const row = getStmt.get(key);
      return row ? row.value : fallback;
    },
    set(key, value, ts = Date.now()) {
      setStmt.run(key, String(value), ts);
    },
    all() {
      return allStmt.all();
    },
  };
}
