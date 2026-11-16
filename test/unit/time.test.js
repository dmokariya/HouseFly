import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../../src/config.js';
import { makeTempRoot, removeTempRoot } from '../helpers/temp-root.js';
import { istDayKey, istString } from '../../src/lib/time.js';

test('IST day key differs from UTC near midnight', () => {
  // 2026-11-16T19:00:00Z is 2026-11-17 00:30 IST.
  const ms = Date.parse('2026-11-16T19:00:00.000Z');
  assert.equal(istDayKey(ms), '2026-11-17');
  assert.equal(istString(ms), '2026-11-17 00:30:00');
});

test('displayed time is IST for a known UTC instant', () => {
  const ms = Date.parse('2026-11-16T06:00:00.000Z');
  assert.equal(istString(ms), '2026-11-16 11:30:00');
});

test('config keeps storage paths inside the project data directory', (t) => {
  const root = makeTempRoot();
  t.after(() => removeTempRoot(root));
  const config = loadConfig({ rootDir: root, env: {} });
  assert.ok(config.paths.dbFile.startsWith(path.join(root, 'data')));
  assert.ok(fs.existsSync(path.join(root, 'config', 'app.json')));
});
