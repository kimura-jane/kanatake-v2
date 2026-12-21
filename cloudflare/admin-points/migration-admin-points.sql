-- 既存の来店・残高・特典のテーブルに変更を加えない。
CREATE TABLE IF NOT EXISTS admin_point_adjustments_v1 (
  request_id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL,
  delta INTEGER NOT NULL CHECK(delta IN (-1,1)),
  reason TEXT NOT NULL CHECK(length(trim(reason)) BETWEEN 1 AND 200),
  attempt_id TEXT NOT NULL,
  points_before INTEGER NOT NULL CHECK(points_before >= 0),
  points_after INTEGER NOT NULL CHECK(points_after >= 0 AND points_after = points_before+delta),
  created_at TEXT NOT NULL DEFAULT(datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_admin_point_adjustments_v1_created
ON admin_point_adjustments_v1(created_at);
