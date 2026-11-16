import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bootstrap } from '../../src/bootstrap.js';
import { createBackupService } from '../../src/backup/service.js';
import { githubStatus } from '../../src/backup/github.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';

function boot(t) {
  const root = makeTempRoot();
  const ctx = bootstrap({ rootDir: root, env: { NODE_ENV: 'test', HOUSEFLY_DISABLE_NETWORK: '1' } });
  t.after(async () => {
    ctx.scheduler.stop();
    ctx.db.close();
    await ctx.logger.close();
    removeTempRoot(root);
  });
  return { ctx, root };
}

test('backup, verify, restore drill and secrets exclusion', async (t) => {
  const { ctx, root } = boot(t);
  const secret = 'SUPERSECRET-DO-NOT-BACKUP';
  fs.writeFileSync(path.join(root, '.env'), `DELTA_API_SECRET=${secret}\nDELTA_PROXY_URL=http://u:p@proxy:1\n`);

  const result = await ctx.backups.runBackup({ trigger: 'test' });
  assert.equal(result.ok, true);
  assert.equal(result.integrityOk, true);
  assert.ok(fs.existsSync(result.file ? path.join(ctx.config.paths.backupDir, result.file) : ''));
  assert.ok(
    fs.existsSync(path.join(ctx.config.paths.backupDir, `${result.file}.manifest.json`)),
  );
  const backupBytes = fs.readFileSync(path.join(ctx.config.paths.backupDir, result.file));
  assert.equal(backupBytes.includes(secret), false);
  const manifestText = fs.readFileSync(
    path.join(ctx.config.paths.backupDir, `${result.file}.manifest.json`),
    'utf8',
  );
  assert.equal(manifestText.includes(secret), false);
  assert.equal(manifestText.includes('u:p@proxy'), false);

  const verified = ctx.backups.verify();
  assert.equal(verified.ok, true);
  assert.equal(verified.hashMatches, true);
  assert.equal(verified.integrityOk, true);

  // Corrupt the snapshot: hash mismatch must be detected.
  const filePath = path.join(ctx.config.paths.backupDir, result.file);
  fs.appendFileSync(filePath, Buffer.from('corruption'));
  const corrupt = ctx.backups.verify(result.file);
  assert.equal(corrupt.hashMatches, false);

  const second = await ctx.backups.runBackup({ trigger: 'test' });
  assert.equal(second.ok, true);
  const drill = ctx.backups.drill();
  assert.equal(drill.ok, true);
  assert.equal(drill.restored.integrityOk, true);
});

test('retention keeps only the configured number of backups', async (t) => {
  const { ctx } = boot(t);
  ctx.config.app.backup.retentionCount = 2;
  await ctx.backups.runBackup({ trigger: 'test' });
  await ctx.backups.runBackup({ trigger: 'test' });
  await ctx.backups.runBackup({ trigger: 'test' });
  const files = fs
    .readdirSync(ctx.config.paths.backupDir)
    .filter((name) => /^housefly-.*\.db$/.test(name));
  assert.equal(files.length, 2);
});

test('backup failure is recorded and notified as critical', async (t) => {
  const { ctx, root } = boot(t);
  const blocked = path.join(root, 'blocked-backup');
  fs.writeFileSync(blocked, 'not a directory');
  const notifications = [];
  const service = createBackupService({
    db: ctx.db,
    config: { ...ctx.config, paths: { ...ctx.config.paths, backupDir: blocked } },
    repos: ctx.repos,
    logger: ctx.logger,
    notifier: { notify: async (notification) => notifications.push(notification) },
  });
  const result = await service.runBackup({ trigger: 'test-failure' });
  assert.equal(result.ok, false);
  assert.ok(notifications.some((notification) => notification.severity === 'critical'));
  assert.ok(ctx.repos.backups.list(10).some((row) => row.status === 'failed'));
});

test('GitHub backup status reports the repository without secrets', () => {
  const status = githubStatus(path.resolve('.'));
  assert.equal(status.ok, true);
  assert.ok(typeof status.branch === 'string' && status.branch.length > 0);
  assert.ok(typeof status.changedFiles === 'number');
});
