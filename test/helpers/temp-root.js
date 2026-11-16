import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_ROOT } from '../../src/config.js';

const CONFIG_FILES = [
  'app.json',
  'risk-limits.json',
  'risk-limits.approved.json',
  'universe.json',
  'costs.json',
  'strategies.json',
];

/**
 * Builds an isolated project root: real config copies, symlinked src/web and package.json,
 * and a private data directory. Used by every test that boots the app or the DB.
 */
export function makeTempRoot({ tamperRisk = false, appOverrides = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'housefly-test-'));
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  for (const file of CONFIG_FILES) {
    fs.copyFileSync(path.join(DEFAULT_ROOT, 'config', file), path.join(dir, 'config', file));
  }
  if (appOverrides) {
    const appFile = path.join(dir, 'config', 'app.json');
    const app = JSON.parse(fs.readFileSync(appFile, 'utf8'));
    fs.writeFileSync(appFile, JSON.stringify({ ...app, ...appOverrides }, null, 2));
  } else {
    // Keep test backups inside the sandbox, never in the real tradingbackups folder.
    const appFile = path.join(dir, 'config', 'app.json');
    const app = JSON.parse(fs.readFileSync(appFile, 'utf8'));
    fs.writeFileSync(
      appFile,
      JSON.stringify({ ...app, backup: { ...app.backup, dir: path.join(dir, 'backups') } }, null, 2),
    );
  }
  if (tamperRisk) fs.appendFileSync(path.join(dir, 'config', 'risk-limits.json'), '\n');
  fs.symlinkSync(path.join(DEFAULT_ROOT, 'src'), path.join(dir, 'src'), 'dir');
  fs.symlinkSync(path.join(DEFAULT_ROOT, 'web'), path.join(dir, 'web'), 'dir');
  fs.copyFileSync(path.join(DEFAULT_ROOT, 'package.json'), path.join(dir, 'package.json'));
  return dir;
}

export function removeTempRoot(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}
