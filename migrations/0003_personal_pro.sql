-- Sixteen网盘 Pro 升级：回收站、历史版本、分享/直链独立控制与访问统计
-- 0003_personal_pro.sql

ALTER TABLE files ADD COLUMN deleted_at TEXT;
ALTER TABLE files ADD COLUMN downloads INTEGER NOT NULL DEFAULT 0;

DROP INDEX IF EXISTS uniq_files_root;
DROP INDEX IF EXISTS uniq_files_nested;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_files_root
  ON files(user_id, name) WHERE parent_id IS NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uniq_files_nested
  ON files(user_id, parent_id, name) WHERE parent_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS file_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  version_no INTEGER NOT NULL DEFAULT 1,
  name TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  r2_key TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_file_versions_file ON file_versions(file_id, version_no DESC);
CREATE INDEX IF NOT EXISTS idx_file_versions_user ON file_versions(user_id, id DESC);

ALTER TABLE shares ADD COLUMN share_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE shares ADD COLUMN direct_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE shares ADD COLUMN direct_expires_at TEXT;
ALTER TABLE shares ADD COLUMN views INTEGER NOT NULL DEFAULT 0;
