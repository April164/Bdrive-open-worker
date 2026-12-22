#!/usr/bin/env node
/**
 * Sixteen网盘 Pro 一键初始化脚本（支持个人新账号傻瓜式部署）：
 *   1. 检查 Cloudflare 登录态（wrangler whoami）
 *   2. 自动创建/复用 D1 数据库 bdrive-db 并获取 database_id
 *   3. 自动创建/复用 R2 存储桶 bdrive-files
 *   4. 复制 wrangler.jsonc.example → wrangler.jsonc 并回填 database_id
 *   5. 执行全量初始化 SQL（migrations/0000_all_in_one.sql）
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DB_NAME = 'bdrive-db';
const BUCKET_NAME = 'bdrive-files';
const WRANGLER_CFG = join(ROOT, 'wrangler.jsonc');
const WRANGLER_EXAMPLE = join(ROOT, 'wrangler.jsonc.example');
const ALL_IN_ONE_SQL = join(ROOT, 'migrations', '0000_all_in_one.sql');
const PLACEHOLDER = 'REPLACE_WITH_YOUR_D1_DATABASE_ID';

function sh(args, opts = {}) {
  const cmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

console.log('== Sixteen网盘 Pro 一键初始化 ==\n');

// 1. 检查登录
try {
  sh(['wrangler', 'whoami']);
  console.log('[1/5] Cloudflare 登录确认：OK');
} catch {
  console.error('[1/5] 未登录 Cloudflare，请先执行: npx wrangler login');
  process.exit(1);
}

// 2. 创建/复用 D1
let databaseId = null;
try {
  const out = sh(['wrangler', 'd1', 'create', DB_NAME]);
  const m = out.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
  if (m) databaseId = m[1];
} catch {
  console.log('[2/5] D1 数据库可能已存在，自动查找已有 database_id…');
}
if (!databaseId) {
  try {
    const rows = JSON.parse(sh(['wrangler', 'd1', 'list', '--json']));
    const hit = (rows || []).find((r) => r.name === DB_NAME || r.database_name === DB_NAME);
    if (hit) databaseId = hit.uuid || hit.database_id;
  } catch {}
}
if (!databaseId) {
  console.error('[2/5] 无法获取 D1 database_id，请检查账号权限。');
  process.exit(1);
}
console.log(`[2/5] D1 就绪：${DB_NAME} → ${databaseId}`);

// 3. 创建/复用 R2 存储桶
try {
  sh(['wrangler', 'r2', 'bucket', 'create', BUCKET_NAME]);
  console.log(`[3/5] R2 存储桶已创建：${BUCKET_NAME}`);
} catch (e) {
  const msg = String(e.stderr || e.message || '');
  if (/already exists/i.test(msg)) {
    console.log(`[3/5] R2 存储桶已存在，直接复用：${BUCKET_NAME}`);
  } else {
    console.warn(`[3/5] 创建 R2 返回提示（请确认账号已开通 R2）：${msg.split('\n')[0]}`);
  }
}

// 4. 回填 wrangler.jsonc
if (!existsSync(WRANGLER_CFG) && existsSync(WRANGLER_EXAMPLE)) {
  writeFileSync(WRANGLER_CFG, readFileSync(WRANGLER_EXAMPLE, 'utf8'));
}
let raw = readFileSync(WRANGLER_CFG, 'utf8');
if (raw.includes(PLACEHOLDER)) {
  raw = raw.split(PLACEHOLDER).join(databaseId);
  writeFileSync(WRANGLER_CFG, raw);
  console.log('[4/5] wrangler.jsonc 已自动写入 database_id');
} else {
  console.log('[4/5] wrangler.jsonc 已包含 database_id，跳过回填');
}

// 5. 执行一体化初始化 SQL
if (existsSync(ALL_IN_ONE_SQL)) {
  try {
    sh(['wrangler', 'd1', 'execute', DB_NAME, '--remote', '--file=' + ALL_IN_ONE_SQL]);
    console.log('[5/5] 数据库表结构初始化完成（0000_all_in_one.sql）');
  } catch (e) {
    console.log('[5/5] SQL 提示（若表已存在可忽略）：' + String(e.stderr || e.message).split('\n')[0]);
  }
}

console.log('\n✅ 初始化完成！接下来执行部署即可，首次打开默认账号 admin / 密码 admin。');
