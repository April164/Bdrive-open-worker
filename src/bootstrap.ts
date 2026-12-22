import { first } from './lib';
import { hashPassword } from './auth';

let schemaReady = false;
let initPromise: Promise<void> | null = null;

const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL DEFAULT '',
    updated_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS users (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_users_role ON users(role)`,
  `CREATE INDEX IF NOT EXISTS idx_users_status ON users(status)`,
  `CREATE TABLE IF NOT EXISTS membership_plans (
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
  )`,
  `CREATE TABLE IF NOT EXISTS files (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_files_user_parent ON files(user_id, parent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_files_parent ON files(parent_id)`,
  `CREATE INDEX IF NOT EXISTS idx_files_user_name ON files(user_id, name)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uniq_files_root ON files(user_id, name) WHERE parent_id IS NULL AND deleted_at IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uniq_files_nested ON files(user_id, parent_id, name) WHERE parent_id IS NOT NULL AND deleted_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS file_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    version_no INTEGER NOT NULL DEFAULT 1,
    name TEXT NOT NULL,
    size INTEGER NOT NULL DEFAULT 0,
    mime TEXT NOT NULL DEFAULT 'application/octet-stream',
    r2_key TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_file_versions_file ON file_versions(file_id, version_no DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_file_versions_user ON file_versions(user_id, id DESC)`,
  `CREATE TABLE IF NOT EXISTS shares (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_shares_file ON shares(file_id)`,
  `CREATE TABLE IF NOT EXISTS orders (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id, id DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status)`,
  `CREATE TABLE IF NOT EXISTS email_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'change_password',
    code_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    ip TEXT NOT NULL DEFAULT '',
    created_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_codes(email, purpose, consumed, expires_at)`,
  `CREATE TABLE IF NOT EXISTS mail_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    mail_key TEXT NOT NULL,
    to_email TEXT NOT NULL,
    subject TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'sent',
    error TEXT NOT NULL DEFAULT '',
    created_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uniq_mail_key ON mail_log(mail_key)`,
  `INSERT OR IGNORE INTO settings (key, value) VALUES
    ('site_name', 'Sixteen网盘'),
    ('site_slogan', '纯净、高速的私人云存储与免登录直链分享空间'),
    ('free_quota_mb', '10240'),
    ('free_max_file_mb', '10240'),
    ('support_email', ''),
    ('smtp_enabled', '0'),
    ('smtp_from_name', 'Sixteen网盘')`,
];

/**
 * 全自动免 SQL 初始化：
 * - 已有数据库：1 次极速探测发现 file_versions 表存在即直接跳过（零开销）；
 * - 新账号空 D1 库：首次请求自动建全套表结构、写入 10240 MB 个人配额与默认 admin / admin 账号。
 */
export async function ensureSchema(db: D1Database): Promise<void> {
  if (schemaReady) return;
  if (!initPromise) {
    initPromise = (async () => {
      try {
        const exists = await first<{ name: string }>(
          db,
          "SELECT name FROM sqlite_master WHERE type='table' AND name='file_versions'"
        );
        if (exists) {
          schemaReady = true;
          return;
        }
        await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
        const uCount = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM users');
        if ((uCount?.n ?? 0) === 0) {
          const hash = await hashPassword('admin');
          await db
            .prepare(
              "INSERT OR IGNORE INTO users (email, password, name, role, status) VALUES ('admin', ?, 'admin', 'admin', 'active')"
            )
            .bind(hash)
            .run();
        }
        schemaReady = true;
      } finally {
        initPromise = null;
      }
    })();
  }
  await initPromise;
}
