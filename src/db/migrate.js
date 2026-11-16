import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MIGRATION_FILE = /^\d{3,}_.+\.sql$/;

/**
 * Applies numbered .sql migrations exactly once, in filename order. A previously applied
 * migration whose bytes changed is an error: schema history is append-only.
 */
export function migrate(db, migrationsDir, logger = null) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL,
      sha256     TEXT NOT NULL
    )
  `);

  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`migrations directory not found: ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((name) => MIGRATION_FILE.test(name))
    .sort();

  const applied = new Map(
    db.prepare('SELECT version, sha256 FROM schema_migrations').all().map((r) => [r.version, r.sha256]),
  );

  const result = { applied: [], skipped: [] };

  for (const file of files) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const hash = crypto.createHash('sha256').update(sql).digest('hex');
    if (applied.has(file)) {
      if (applied.get(file) !== hash) {
        throw new Error(
          `migration ${file} was modified after being applied (${applied.get(file)} != ${hash}). ` +
            'Never edit an applied migration; add a new numbered file instead.',
        );
      }
      result.skipped.push(file);
      continue;
    }

    const apply = db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version, applied_at, sha256) VALUES (?, ?, ?)').run(
        file,
        Date.now(),
        hash,
      );
    });
    apply();
    applied.set(file, hash);
    result.applied.push(file);
    logger?.info('migration applied', { file });
  }

  return result;
}

export function migrationState(db) {
  return db
    .prepare('SELECT version, applied_at FROM schema_migrations ORDER BY version')
    .all();
}
