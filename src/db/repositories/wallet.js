export function createWalletRepository(db) {
  const getStmt = db.prepare('SELECT * FROM wallets WHERE asset = ?');
  const allStmt = db.prepare('SELECT * FROM wallets ORDER BY asset');
  const upsertStmt = db.prepare(`
    INSERT INTO wallets (asset, available, reserved, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(asset) DO UPDATE SET
      available = excluded.available,
      reserved = excluded.reserved,
      updated_at = excluded.updated_at
  `);
  const ledgerInsertStmt = db.prepare(`
    INSERT INTO ledger (ts, mode, asset, type, amount, balance_after, ref_type, ref_id, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const ledgerListStmt = db.prepare('SELECT * FROM ledger ORDER BY id DESC LIMIT ?');

  return {
    get: (asset) => getStmt.get(asset) || null,
    all: () => allStmt.all(),
    set: (asset, available, reserved) =>
      upsertStmt.run(asset, available, Math.max(0, reserved), Date.now()),
    ensure: (asset, available) => {
      if (!getStmt.get(asset)) upsertStmt.run(asset, available, 0, Date.now());
    },
    ledger: ({ asset, type, amount, balanceAfter, refType = null, refId = null, note = null, mode = 'paper' }) =>
      ledgerInsertStmt.run(Date.now(), mode, asset, type, amount, balanceAfter, refType, refId, note),
    ledgerRows: (limit = 100) => ledgerListStmt.all(Math.max(1, Math.min(1000, limit))),
    credit: (asset, amount, meta = {}) => {
      const row = getStmt.get(asset) || { available: 0, reserved: 0 };
      const available = row.available + amount;
      upsertStmt.run(asset, available, row.reserved, Date.now());
      ledgerInsertStmt.run(Date.now(), 'paper', asset, meta.type || 'adjustment', amount, available, meta.refType || null, meta.refId || null, meta.note || null);
      return available;
    },
    debit: (asset, amount, meta = {}, { allowNegative = false } = {}) => {
      const row = getStmt.get(asset) || { available: 0, reserved: 0 };
      const canGoNegative = allowNegative || meta.allowNegative;
      if (!canGoNegative && amount > row.available + 1e-9) return null;
      const available = row.available - amount;
      upsertStmt.run(asset, available, row.reserved, Date.now());
      ledgerInsertStmt.run(Date.now(), 'paper', asset, meta.type || 'adjustment', -amount, available, meta.refType || null, meta.refId || null, meta.note || null);
      return available;
    },
    reserve: (asset, amount, meta = {}) => {
      const row = getStmt.get(asset) || { available: 0, reserved: 0 };
      if (amount > row.available + 1e-9) return null;
      const available = row.available - amount;
      const reserved = row.reserved + amount;
      upsertStmt.run(asset, available, reserved, Date.now());
      ledgerInsertStmt.run(Date.now(), 'paper', asset, meta.type || 'reserve', -amount, available, meta.refType || null, meta.refId || null, meta.note || null);
      return { available, reserved };
    },
    release: (asset, amount, meta = {}) => {
      const row = getStmt.get(asset) || { available: 0, reserved: 0 };
      const released = Math.min(amount, row.reserved);
      const available = row.available + released;
      const reserved = row.reserved - released;
      upsertStmt.run(asset, available, reserved, Date.now());
      ledgerInsertStmt.run(Date.now(), 'paper', asset, meta.type || 'release', released, available, meta.refType || null, meta.refId || null, meta.note || null);
      return { available, reserved };
    },
  };
}
