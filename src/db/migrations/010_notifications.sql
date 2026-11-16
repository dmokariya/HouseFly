-- 010_notifications: notification centre, delivery status, order-position link.

ALTER TABLE orders ADD COLUMN position_id INTEGER;

CREATE TABLE IF NOT EXISTS notifications (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ts            INTEGER NOT NULL,
  severity      TEXT NOT NULL,
  category      TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT,
  data_json     TEXT,
  read          INTEGER NOT NULL DEFAULT 0,
  delivered_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_notifications_ts ON notifications(ts);
CREATE INDEX IF NOT EXISTS idx_notifications_read ON notifications(read);
