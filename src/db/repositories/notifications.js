export function createNotificationRepository(db) {
  const insertStmt = db.prepare(`
    INSERT INTO notifications (ts, severity, category, title, body, data_json, read, delivered_json)
    VALUES (?, ?, ?, ?, ?, ?, 0, NULL)
  `);
  const updateDeliveryStmt = db.prepare('UPDATE notifications SET delivered_json = ? WHERE id = ?');
  const listStmt = db.prepare(`
    SELECT * FROM notifications ORDER BY id DESC LIMIT ?
  `);
  const unreadStmt = db.prepare('SELECT * FROM notifications WHERE read = 0 ORDER BY id DESC LIMIT ?');
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE read = 0');
  const markStmt = db.prepare('UPDATE notifications SET read = 1 WHERE id = ?');
  const markAllStmt = db.prepare('UPDATE notifications SET read = 1 WHERE read = 0');
  const getStmt = db.prepare('SELECT * FROM notifications WHERE id = ?');

  return {
    insert: (row) =>
      Number(
        insertStmt.run(
          Date.now(),
          row.severity,
          row.category,
          row.title,
          row.body || null,
          JSON.stringify(row.data || {}),
        ).lastInsertRowid,
      ),
    updateDelivery: (id, delivered) => updateDeliveryStmt.run(JSON.stringify(delivered), id),
    list: (limit = 100) =>
      listStmt.all(Math.max(1, Math.min(500, limit))).map((row) => ({
        ...row,
        data: row.data_json ? JSON.parse(row.data_json) : {},
        delivered: row.delivered_json ? JSON.parse(row.delivered_json) : null,
        read: Boolean(row.read),
      })),
    unread: (limit = 50) =>
      unreadStmt.all(Math.max(1, Math.min(200, limit))).map((row) => ({
        ...row,
        data: row.data_json ? JSON.parse(row.data_json) : {},
        delivered: row.delivered_json ? JSON.parse(row.delivered_json) : null,
        read: false,
      })),
    unreadCount: () => countStmt.get().n,
    markRead: (id) => markStmt.run(id),
    markAllRead: () => markAllStmt.run(),
    get: (id) => getStmt.get(id) || null,
  };
}
