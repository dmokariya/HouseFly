#!/usr/bin/env node
/** On-demand database backup. Usage: npm run backup-now */
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/index.js';
import { createBackupRepository } from '../src/db/repositories/backups.js';
import { createBackupService } from '../src/backup/service.js';
import { createLogger } from '../src/logger.js';

const config = loadConfig();
const logger = createLogger({
  dir: config.paths.logDir,
  level: 'info',
  retentionDays: config.app.retention.logDays,
});
const db = openDatabase(config.paths.dbFile);
const repos = { backups: createBackupRepository(db) };
const service = createBackupService({ db, config, repos, logger });
const result = await service.runBackup({ trigger: 'manual-script' });
console.log(JSON.stringify(result, null, 2));
db.close();
await logger.close();
process.exitCode = result.ok ? 0 : 1;
