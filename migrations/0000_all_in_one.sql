-- ============================================================================
-- Sixteen网盘 Pro — 全量一体化初始化 SQL（0000_all_in_one.sql）
-- 包含：完整用户表、文件表（含回收站与下载统计）、历史版本表、
--       分享/直连独立控制表、系统设置（默认 10240 MB 个人永久拉满）。
--
-- 说明：
--   1. 新版本代码已内置自动建表（src/bootstrap.ts），空 D1 库首次访问会自动建表
--      并创建默认管理员 admin / admin，通常无需手动执行 SQL。
--   2. 如需手动在 Cloudflare D1 控制台或 wrangler CLI 初始化，直接执行本文件即可。
-- ============================================================================

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  quota_override_mb INTEGER,
  membership_tier TEXT NOT NULL DEFAULT 'free',
  membership_expires_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);

CREATE TABLE IF NOT EXISTS membership_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  duration_type TEXT NOT NULL DEFAULT 'month',
  duration_value INTEGER NOT NULL DEFAULT 1,
  price REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'CNY',
  storage_quota_mb INTEGER NOT NULL DEFAULT 10240,
  max_file_mb INTEGER NOT NULL DEFAULT 10240,
  benefits TEXT DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  parent_id INTEGER,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file',
  size INTEGER NOT NULL DEFAULT 0,
  mime TEXT NOT NULL DEFAULT 'application/octet-stream',
  r2_key TEXT,
  downloads INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_files_user_parent ON files(user_id, parent_id);
CREATE INDEX IF NOT EXISTS idx_files_parent ON files(parent_id);
CREATE INDEX IF NOT EXISTS idx_files_user_name ON files(user_id, name);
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

CREATE TABLE IF NOT EXISTS shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL,
  file_id INTEGER NOT NULL,
  passcode TEXT,
  expires_at TEXT,
  direct_expires_at TEXT,
  share_enabled INTEGER NOT NULL DEFAULT 1,
  direct_enabled INTEGER NOT NULL DEFAULT 1,
  views INTEGER NOT NULL DEFAULT 0,
  downloads INTEGER NOT NULL DEFAULT 0,
  max_downloads INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (file_id) REFERENCES files(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id);
CREATE INDEX IF NOT EXISTS idx_shares_file ON shares(file_id);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL,
  plan_id INTEGER NOT NULL,
  plan_key TEXT NOT NULL,
  plan_name TEXT NOT NULL DEFAULT '',
  amount REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  method TEXT NOT NULL,
  gateway_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  trade_no TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  paid_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

CREATE TABLE IF NOT EXISTS email_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'change_password',
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  ip TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_codes_lookup
  ON email_codes(email, purpose, consumed, expires_at);

CREATE TABLE IF NOT EXISTS mail_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mail_key TEXT NOT NULL,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'sent',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_mail_key ON mail_log(mail_key);

-- 默认个人版配置（总空间与单文件上限均拉满 10240 MB = 10 GB）
INSERT OR IGNORE INTO settings (key, value) VALUES
  ('site_name', 'Sixteen网盘'),
  ('site_slogan', '纯净、高速的私人云存储与免登录直链分享空间'),
  ('free_quota_mb', '10240'),
  ('free_max_file_mb', '10240'),
  ('support_email', ''),
  ('smtp_enabled', '0'),
  ('smtp_from_name', 'Sixteen网盘');
