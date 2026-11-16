export function createPositionsRepository(db) {
  const openCountStmt = db.prepare("SELECT COUNT(*) AS n FROM positions WHERE status = 'open'");
  const openCountByModeStmt = db.prepare(
    "SELECT COUNT(*) AS n FROM positions WHERE status = 'open' AND mode = ?",
  );

  return {
    openCount(mode = null) {
      return mode ? openCountByModeStmt.get(mode).n : openCountStmt.get().n;
    },
  };
}
