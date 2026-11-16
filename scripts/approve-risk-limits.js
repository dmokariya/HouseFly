#!/usr/bin/env node
/**
 * Human approval for a risk-limit change.
 *
 *   1. edit config/risk-limits.json
 *   2. review the diff
 *   3. npm run approve-risk -- --reason "why this change is approved"
 *
 * Writes config/risk-limits.approved.json with the new hash, appends an audit row and
 * prints the active limits. The engine cannot run this script or approve itself.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { DEFAULT_ROOT, loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/index.js';
import { createAuditRepository } from '../src/db/repositories/audit.js';

const args = process.argv.slice(2);
const reasonIndex = args.indexOf('--reason');
const reason = reasonIndex >= 0 ? args[reasonIndex + 1] : null;

if (!reason || !reason.trim()) {
  console.error('Usage: npm run approve-risk -- --reason "why this change is approved"');
  process.exit(2);
}

const rootDir = DEFAULT_ROOT;
const riskFile = path.join(rootDir, 'config', 'risk-limits.json');
const approvedFile = path.join(rootDir, 'config', 'risk-limits.approved.json');

const raw = fs.readFileSync(riskFile);
const hash = crypto.createHash('sha256').update(raw).digest('hex');

// loadConfig validates the file; a malformed risk file must never be approved.
const config = loadConfig({ rootDir, env: {} });

let previous = null;
if (fs.existsSync(approvedFile)) {
  try {
    previous = JSON.parse(fs.readFileSync(approvedFile, 'utf8'));
  } catch {
    previous = null;
  }
}

if (previous && previous.sha256 === hash) {
  console.log(`No change. risk-limits.json already matches approved version ${previous.version}.`);
  console.log(`sha256 ${hash}`);
  process.exit(0);
}

const approvedBy = os.userInfo().username;
const approved = {
  version: (previous?.version ?? 0) + 1,
  sha256: hash,
  file: 'risk-limits.json',
  approved_at: new Date().toISOString(),
  approved_by: approvedBy,
  reason: reason.trim(),
  profile: config.riskLimits.profile,
};

fs.writeFileSync(approvedFile, `${JSON.stringify(approved, null, 2)}\n`);

if (fs.existsSync(config.paths.dbFile)) {
  const db = openDatabase(config.paths.dbFile);
  try {
    const audit = createAuditRepository(db);
    audit.append({
      actor: approvedBy,
      action: 'risk_limits_approved',
      subject: 'config/risk-limits.json',
      detail: {
        previousHash: previous?.sha256 ?? null,
        newHash: hash,
        version: approved.version,
        reason: approved.reason,
      },
    });
  } finally {
    db.close();
  }
}

console.log(`Approved risk-limits version ${approved.version} by ${approvedBy}`);
console.log(`previous sha256 ${previous?.sha256 ?? '(none)'}`);
console.log(`new      sha256 ${hash}`);
console.log('');
console.log('Active hard limits:');
for (const [key, value] of Object.entries(config.riskLimits)) {
  console.log(`  ${key.padEnd(32)} ${JSON.stringify(value)}`);
}
console.log('');
console.log('Restart the app (PowerStation → stop → start) so the new hash is verified.');
