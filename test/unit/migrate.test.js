import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { migrate, migrationState } from '../../src/db/migrate.js';

function tempMigrations(sqlByName) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'housefly-mig-'));
  for (const [name, sql] of Object.entries(sqlByName)) {
    fs.writeFileSync(path.join(dir, name), sql);
  }
  return dir;
}

test('applies migrations once and skips them on rerun', (t) => {
  const dir = tempMigrations({ '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);' });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new Database(':memory:');
  t.after(() => db.close());

  const first = migrate(db, dir);
  assert.deepEqual(first.applied, ['001_a.sql']);
  const second = migrate(db, dir);
  assert.deepEqual(second.applied, []);
  assert.deepEqual(second.skipped, ['001_a.sql']);
  assert.equal(migrationState(db).length, 1);
});

test('rejects a migration whose bytes changed after being applied', (t) => {
  const dir = tempMigrations({ '001_a.sql': 'CREATE TABLE a (id INTEGER PRIMARY KEY);' });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new Database(':memory:');
  t.after(() => db.close());
  migrate(db, dir);
  fs.appendFileSync(path.join(dir, '001_a.sql'), '\n-- edited\n');
  assert.throws(() => migrate(db, dir), /was modified after being applied/);
});

test('rolls back a failing migration and records nothing', (t) => {
  const dir = tempMigrations({
    '001_bad.sql': 'CREATE TABLE ok (id INTEGER); CREATE TABLE broken (;',
  });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = new Database(':memory:');
  t.after(() => db.close());
  assert.throws(() => migrate(db, dir));
  assert.equal(migrationState(db).length, 0);
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ok'")
    .get();
  assert.equal(table, undefined);
});

test('requires the migrations directory to exist', () => {
  const db = new Database(':memory:');
  assert.throws(() => migrate(db, '/nonexistent/migrations'), /not found/);
  db.close();
});
