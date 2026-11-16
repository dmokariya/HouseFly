export function createBackupRepository(db) {
  const insertStmt = db.prepare(`
    INSERT INTO backups (ts, file, path, size_bytes, sha256, integrity_ok, status, trigger, error, manifest_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const listStmt = db.prepare('SELECT * FROM backups ORDER BY id DESC LIMIT ?');
  const latestStmt = db.prepare("SELECT * FROM backups WHERE status = 'complete' ORDER BY id DESC LIMIT 1");

  return {
    insert: (row) =>
      Number(
        insertStmt.run(
          Date.now(),
          row.file,
          row.path,
          row.sizeBytes ?? null,
          row.sha256 ?? null,
          row.integrityOk ? 1 : 0,
          row.status,
          row.trigger || null,
          row.error || null,
          row.manifest ? JSON.stringify(row.manifest) : null,
        ).lastInsertRowid,
      ),
    list: (limit = 30) =>
      listStmt.all(Math.max(1, Math.min(100, limit))).map((row) => ({
        ...row,
        integrity_ok: Boolean(row.integrity_ok),
        manifest: row.manifest_json ? JSON.parse(row.manifest_json) : null,
      })),
    latest: () => {
      const row = latestStmt.get();
      return row
        ? {
            ...row,
            integrity_ok: Boolean(row.integrity_ok),
            manifest: row.manifest_json ? JSON.parse(row.manifest_json) : null,
          }
        : null;
    },
  };
}
