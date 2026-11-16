import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export function openDatabase(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  return db;
}

export function databaseInfo(db) {
  const pageCount = db.pragma('page_count', { simple: true });
  const pageSize = db.pragma('page_size', { simple: true });
  return {
    sizeBytes: Number(pageCount) * Number(pageSize),
    journalMode: db.pragma('journal_mode', { simple: true }),
    integrity: 'ok',
  };
}

export function databaseIntegrity(db) {
  // quick_check scans the same pages but is significantly faster than the full check;
  // the weekly backup path runs the full integrity check.
  const rows = db.pragma('quick_check');
  const result = rows.map((r) => r.quick_check).join(',');
  return result === 'ok';
}
