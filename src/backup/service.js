import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';

/**
 * SQLite backups use VACUUM INTO for a consistent snapshot while WAL is active.
 * A manifest + sha256 + integrity check accompany every backup. Restore drills copy the
 * snapshot to a temporary file and verify it; they never overwrite the live database.
 */
export function createBackupService({ db, config, repos, logger, notifier = null }) {
  let running = false;
  let lastRun = null;

  function backupDir() {
    return config.paths.backupDir;
  }

  function ensureDir() {
    fs.mkdirSync(backupDir(), { recursive: true });
  }

  function timestampName() {
    const iso = new Date().toISOString().replace(/[:.]/g, '-');
    return `housefly-${iso}.db`;
  }

  function sha256(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  }

  function inspect(file) {
    const snapshot = new Database(file, { readonly: true });
    try {
      const check = snapshot.pragma('quick_check');
      const integrityOk = check.map((row) => row.quick_check).join(',') === 'ok';
      const migrations = snapshot.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n;
      const tables = snapshot
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all()
        .map((row) => row.name);
      const counts = {};
      for (const table of ['positions', 'orders', 'signals', 'backtest_trades', 'audit_log']) {
        if (!tables.includes(table)) continue;
        counts[table] = snapshot.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
      }
      return { integrityOk, migrations, tables: tables.length, counts };
    } finally {
      snapshot.close();
    }
  }

  function prune() {
    const keep = config.app.backup.retentionCount;
    const dir = backupDir();
    const files = fs
      .readdirSync(dir)
      .filter((name) => /^housefly-.*\.db$/.test(name))
      .map((name) => ({ name, ts: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.ts - a.ts);
    let removed = 0;
    for (const file of files.slice(keep)) {
      fs.rmSync(path.join(dir, file.name), { force: true });
      fs.rmSync(path.join(dir, `${file.name}.manifest.json`), { force: true });
      removed += 1;
    }
    return { removed, kept: Math.min(files.length, keep) };
  }

  async function runBackup({ trigger = 'manual' } = {}) {
    if (running) return { ok: false, reason: 'already_running' };
    running = true;
    const startedAt = Date.now();
    lastRun = { startedAt, trigger, status: 'running' };
    try {
      ensureDir();
      const fileName = timestampName();
      const filePath = path.join(backupDir(), fileName);
      const escaped = filePath.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escaped}'`);
      const stats = fs.statSync(filePath);
      const digest = sha256(filePath);
      const inspection = inspect(filePath);
      const manifest = {
        file: fileName,
        createdAt: new Date().toISOString(),
        sha256: digest,
        sizeBytes: stats.size,
        integrityOk: inspection.integrityOk,
        migrations: inspection.migrations,
        tableCount: inspection.tables,
        counts: inspection.counts,
        appVersion: config.app.version,
        trigger,
        note: 'Paper/live state only. No .env, keys or proxy credentials are included.',
      };
      fs.writeFileSync(`${filePath}.manifest.json`, JSON.stringify(manifest, null, 2));
      repos.backups.insert({
        file: fileName,
        path: filePath,
        sizeBytes: stats.size,
        sha256: digest,
        integrityOk: inspection.integrityOk,
        status: 'complete',
        trigger,
        manifest,
      });
      const pruned = prune();
      lastRun = {
        startedAt,
        finishedAt: Date.now(),
        status: 'complete',
        file: fileName,
        sizeBytes: stats.size,
        sha256: digest,
        integrityOk: inspection.integrityOk,
        pruned,
      };
      logger.info('database backup complete', lastRun);
      void notifier?.notify({
        severity: inspection.integrityOk ? 'info' : 'critical',
        category: 'backup',
        title: inspection.integrityOk ? 'Database backup complete' : 'Backup integrity failed',
        body: `${fileName} · ${(stats.size / 1024 / 1024).toFixed(1)} MB · ${digest.slice(0, 12)}…`,
        data: lastRun,
        macos: false,
      });
      return { ok: true, ...lastRun };
    } catch (err) {
      const message = err.message;
      repos.backups.insert({
        file: 'backup-failed',
        path: backupDir(),
        status: 'failed',
        trigger,
        error: message,
      });
      lastRun = { startedAt, finishedAt: Date.now(), status: 'failed', error: message };
      logger.error('database backup failed', { error: message });
      void notifier?.notify({
        severity: 'critical',
        category: 'backup',
        title: 'Database backup failed',
        body: message,
        data: { trigger },
      });
      return { ok: false, error: message };
    } finally {
      running = false;
    }
  }

  function verify(file) {
    const fileName = file ? path.basename(file) : null;
    const dir = backupDir();
    const resolved = fileName ? path.join(dir, fileName) : null;
    if (fileName && !resolved.startsWith(dir)) throw new Error('invalid backup path');
    const target = resolved || repos.backups.latest()?.path;
    if (!target || !fs.existsSync(target)) throw new Error('backup file not found');
    const stats = fs.statSync(target);
    const digest = sha256(target);
    const inspection = inspect(target);
    const record = repos.backups.list(100).find((row) => row.path === target);
    const hashMatches = record?.sha256 ? record.sha256 === digest : null;
    return {
      ok: inspection.integrityOk && (hashMatches !== false),
      file: path.basename(target),
      sizeBytes: stats.size,
      sha256: digest,
      hashMatches,
      integrityOk: inspection.integrityOk,
      migrations: inspection.migrations,
      counts: inspection.counts,
    };
  }

  function drill() {
    const latest = repos.backups.latest();
    if (!latest) throw new Error('no backup available for a restore drill');
    const verification = verify(latest.file);
    const target = path.join(config.paths.dataDir, `restore-drill-${Date.now()}.db`);
    fs.copyFileSync(latest.path, target);
    const restored = inspect(target);
    fs.rmSync(target, { force: true });
    const report = {
      at: Date.now(),
      source: latest.file,
      verification,
      restored,
      ok: verification.ok && restored.integrityOk,
      targetRemoved: true,
    };
    repos.audit.append({ actor: 'user', action: 'restore_drill', detail: report });
    logger.info('restore drill', { ok: report.ok, source: latest.file });
    return report;
  }

  return {
    runBackup,
    verify,
    drill,
    status: () => ({
      running,
      lastRun,
      latest: repos.backups.latest(),
      list: repos.backups.list(30),
      dir: backupDir(),
    }),
  };
}
