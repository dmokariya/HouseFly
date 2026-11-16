export function createOrdersRepository(db) {
  const insertStmt = db.prepare(`
    INSERT INTO orders (
      client_order_id, ts, updated_at, mode, market_type, symbol, side, order_type,
      qty, filled_qty, price, avg_fill_price, state, fee, reason, strategy_id, signal_id,
      intent_json, position_id
    ) VALUES (
      @client_order_id, @ts, @updated_at, @mode, @market_type, @symbol, @side, @order_type,
      @qty, @filled_qty, @price, @avg_fill_price, @state, @fee, @reason, @strategy_id, @signal_id,
      @intent_json, @position_id
    )
  `);
  const updateStmt = db.prepare(`
    UPDATE orders SET updated_at = ?, state = ?, filled_qty = ?, avg_fill_price = ?, fee = ?, reason = ?
    WHERE id = ?
  `);
  const getStmt = db.prepare('SELECT * FROM orders WHERE id = ?');
  const byClientStmt = db.prepare('SELECT * FROM orders WHERE client_order_id = ?');
  const listStmt = db.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT ?');
  const openCountStmt = db.prepare("SELECT COUNT(*) AS n FROM orders WHERE state IN ('pending','open','partially_filled')");
  const bySignalStmt = db.prepare('SELECT * FROM orders WHERE signal_id = ?');
  const byPositionStmt = db.prepare('SELECT * FROM orders WHERE position_id = ? ORDER BY id');
  const setPositionStmt = db.prepare('UPDATE orders SET position_id = ? WHERE id = ?');
  const fillsByOrderStmt = db.prepare('SELECT * FROM fills WHERE order_id = ? ORDER BY id');
  const insertFillStmt = db.prepare('INSERT INTO fills (order_id, ts, qty, price, fee) VALUES (?, ?, ?, ?, ?)');

  return {
    insert: (order) => Number(insertStmt.run({ position_id: null, ...order }).lastInsertRowid),
    update: (id, { state, filledQty, avgFillPrice, fee, reason = null }) =>
      updateStmt.run(Date.now(), state, filledQty, avgFillPrice, fee, reason, id),
    get: (id) => getStmt.get(id) || null,
    byClientId: (clientOrderId) => byClientStmt.get(clientOrderId) || null,
    bySignal: (signalId) => bySignalStmt.get(signalId) || null,
    list: (limit = 100) => listStmt.all(Math.max(1, Math.min(1000, limit))),
    openCount: () => openCountStmt.get().n,
    byPosition: (positionId) => byPositionStmt.all(positionId),
    setPosition: (orderId, positionId) => setPositionStmt.run(positionId, orderId),
    fills: (orderId) => fillsByOrderStmt.all(orderId),
    addFill: (orderId, { qty, price, fee, ts = Date.now() }) =>
      insertFillStmt.run(orderId, ts, qty, price, fee),
  };
}
