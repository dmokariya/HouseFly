import crypto from 'node:crypto';

/**
 * Append-only audit log with a hash chain. Each row hashes the previous row's hash plus
 * its own content, so silently editing or deleting history is detectable.
 */
export function createAuditRepository(db) {
  const lastStmt = db.prepare('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1');
  const insertStmt = db.prepare(`
    INSERT INTO audit_log (ts, actor, action, subject, detail_json, prev_hash, hash)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const listStmt = db.prepare(`
    SELECT id, ts, actor, action, subject, detail_json, prev_hash, hash
    FROM audit_log ORDER BY id DESC LIMIT ?
  `);
  const allStmt = db.prepare('SELECT id, ts, actor, action, subject, detail_json, prev_hash, hash FROM audit_log ORDER BY id');

  const appendTx = db.transaction(({ actor, action, subject = null, detail = null, ts = Date.now() }) => {
    const prev = lastStmt.get()?.hash || null;
    const detailJson = detail === null ? null : JSON.stringify(detail);
    const content = JSON.stringify({ ts, actor, action, subject, detail: detailJson });
    const hash = crypto.createHash('sha256').update(`${prev || ''}|${content}`).digest('hex');
    insertStmt.run(ts, actor, action, subject, detailJson, prev, hash);
    return { ts, actor, action, subject, detail, prev_hash: prev, hash };
  });

  return {
    append(entry) {
      return appendTx(entry);
    },
    list(limit = 50) {
      return listStmt.all(Math.max(1, Math.min(1000, limit))).map((row) => ({
        ...row,
        detail: row.detail_json ? JSON.parse(row.detail_json) : null,
      }));
    },
    verifyChain() {
      let prev = null;
      for (const row of allStmt.all()) {
        const content = JSON.stringify({
          ts: row.ts,
          actor: row.actor,
          action: row.action,
          subject: row.subject,
          detail: row.detail_json,
        });
        const expected = crypto.createHash('sha256').update(`${prev || ''}|${content}`).digest('hex');
        if (row.prev_hash !== prev || row.hash !== expected) {
          return { ok: false, brokenAtId: row.id };
        }
        prev = row.hash;
      }
      return { ok: true, rows: prev ? allStmt.all().length : 0 };
    },
  };
}
