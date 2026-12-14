-- Existing production D1 additions, as confirmed by the user. No token columns required.
CREATE TABLE IF NOT EXISTS nfc_tags (
 uid TEXT PRIMARY KEY NOT NULL CHECK(length(uid)=14 AND uid NOT GLOB '*[^0-9a-f]*'),
 label TEXT NOT NULL DEFAULT '', enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)),
 created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS qr_allowed_devices (
 device_id TEXT PRIMARY KEY NOT NULL REFERENCES devices(device_id),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN(0,1)), note TEXT NOT NULL DEFAULT '',
 created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS checkin_audit_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, device_id TEXT, request_id TEXT, method TEXT NOT NULL,
 result TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS checkin_pending_reviews (
 request_id TEXT PRIMARY KEY NOT NULL, device_id TEXT NOT NULL, scanned_at TEXT NOT NULL,
 scanned_date_jst TEXT NOT NULL, spot_name TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending','approved','rejected')),
 created_at TEXT NOT NULL DEFAULT (datetime('now')), reviewed_at TEXT, review_note TEXT NOT NULL DEFAULT ''
);
