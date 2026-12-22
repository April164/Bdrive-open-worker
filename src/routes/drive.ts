import { Hono } from 'hono';
import { Env, first, json, query, run, randHex } from '../lib';
import { requireAuth } from '../auth';
import { inferPreviewMime } from './share';
import {
  FileRow,
  UserRow,
  collectDescendants,
  genPasscode,
  genShareToken,
  getQuotaInfo,
  getUserFile,
  nameExists,
  sanitizeFileName,
} from '../files';

const app = new Hono<{ Bindings: Env }>();

type ShareRow = {
  id: number;
  token: string;
  user_id: number;
  file_id: number;
  passcode: string | null;
  expires_at: string | null;
  direct_expires_at: string | null;
  share_enabled: number;
  direct_enabled: number;
  views: number;
  downloads: number;
  max_downloads: number | null;
  status: string;
  created_at: string;
};

type VersionRow = {
  id: number;
  file_id: number;
  user_id: number;
  version_no: number;
  name: string;
  size: number;
  mime: string;
  r2_key: string;
  created_at: string;
};

const CATEGORY_EXTS: Record<string, string[]> = {
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'heic', 'avif'],
  video: ['mp4', 'mov', 'avi', 'mkv', 'webm', 'flv', 'm4v', 'wmv', 'ts', 'rmvb'],
  audio: ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'wma', 'opus'],
  doc: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv', 'rtf', 'json', 'xml'],
};

function matchesCategory(name: string, mime: string, cat: string): boolean {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  const ext = m ? m[1].toLowerCase() : '';
  const list = CATEGORY_EXTS[cat];
  if (!list) return true;
  if (list.includes(ext)) return true;
  if (cat === 'image' && mime.startsWith('image/')) return true;
  if (cat === 'video' && mime.startsWith('video/')) return true;
  if (cat === 'audio' && mime.startsWith('audio/')) return true;
  if (cat === 'doc' && (mime.startsWith('text/') || mime === 'application/pdf')) return true;
  return false;
}

async function loadUser(c: any): Promise<UserRow | Response> {
  const token = await requireAuth(c);
  if (token instanceof Response) return token;
  const user = await first<UserRow>(c.env.DB, 'SELECT * FROM users WHERE id = ?', [token.uid]);
  if (!user) return json({ error: '账号不存在' }, 401);
  return user;
}

async function breadcrumbs(db: D1Database, parentId: number | null): Promise<{ id: number; name: string }[]> {
  if (parentId == null) return [];
  const rows = await query<{ id: number; name: string; depth: number }>(
    db,
    `WITH RECURSIVE chain(id, name, parent_id, depth) AS (
       SELECT id, name, parent_id, 0 FROM files WHERE id = ? AND deleted_at IS NULL
       UNION ALL
       SELECT f.id, f.name, f.parent_id, ch.depth + 1
       FROM files f JOIN chain ch ON ch.parent_id = f.id
       WHERE f.deleted_at IS NULL
     )
     SELECT id, name, depth FROM chain ORDER BY depth DESC`,
    [parentId]
  );
  return rows.map((r) => ({ id: r.id, name: r.name }));
}

function serializeFile(
  f: FileRow & {
    share_token?: string | null;
    share_enabled?: number | null;
    direct_enabled?: number | null;
    version_count?: number | null;
  }
) {
  return {
    id: f.id,
    parent_id: f.parent_id,
    name: f.name,
    kind: f.kind,
    size: f.size,
    mime: f.mime,
    downloads: f.downloads ?? 0,
    version_count: f.version_count ?? 0,
    created_at: f.created_at,
    updated_at: f.updated_at,
    deleted_at: f.deleted_at ?? null,
    share_token: f.share_token ?? null,
    share_enabled: f.share_enabled ?? null,
    direct_enabled: f.direct_enabled ?? null,
  };
}

// 查找同目录同名活跃项
async function findSameNameActive(
  db: D1Database,
  userId: number,
  parentId: number | null,
  name: string
): Promise<FileRow | null> {
  if (parentId == null) {
    return await first<FileRow>(
      db,
      'SELECT * FROM files WHERE user_id = ? AND parent_id IS NULL AND deleted_at IS NULL AND name = ? LIMIT 1',
      [userId, name]
    );
  }
  return await first<FileRow>(
    db,
    'SELECT * FROM files WHERE user_id = ? AND parent_id = ? AND deleted_at IS NULL AND name = ? LIMIT 1',
    [userId, parentId, name]
  );
}

// 同名文件覆盖时，自动归档旧版本到 file_versions
async function saveOrUpdateUploadedFile(
  db: D1Database,
  userId: number,
  parentId: number | null,
  name: string,
  actualSize: number,
  mime: string,
  r2Key: string
): Promise<FileRow | null> {
  const existing = await findSameNameActive(db, userId, parentId, name);
  if (existing && existing.kind === 'file' && existing.r2_key) {
    const vRow = await first<{ m: number }>(
      db,
      'SELECT COALESCE(MAX(version_no), 0) AS m FROM file_versions WHERE file_id = ?',
      [existing.id]
    );
    const nextVer = (vRow?.m ?? 0) + 1;
    await run(
      db,
      'INSERT INTO file_versions (file_id, user_id, version_no, name, size, mime, r2_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [existing.id, userId, nextVer, existing.name, existing.size, existing.mime, existing.r2_key, existing.updated_at || existing.created_at]
    );
    await run(
      db,
      "UPDATE files SET size = ?, mime = ?, r2_key = ?, updated_at = datetime('now') WHERE id = ?",
      [actualSize, mime, r2Key, existing.id]
    );
    return await first<FileRow>(db, 'SELECT * FROM files WHERE id = ?', [existing.id]);
  }
  const result = await run(
    db,
    'INSERT INTO files (user_id, parent_id, name, kind, size, mime, r2_key) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [userId, parentId, name, 'file', actualSize, mime, r2Key]
  );
  return await first<FileRow>(db, 'SELECT * FROM files WHERE id = ?', [Number(result.meta.last_row_id)]);
}

// ---- 列表（支持目录与分类筛选：image/video/audio/doc） ----
app.get('/list', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;

  const category = String(c.req.query('category') || '').trim().toLowerCase();
  const quota = await getQuotaInfo(c.env.DB, user);

  if (category && CATEGORY_EXTS[category]) {
    const rows = await query<
      FileRow & { share_token: string | null; share_enabled: number | null; direct_enabled: number | null; version_count: number }
    >(
      c.env.DB,
      `SELECT f.*,
              sh.token AS share_token, sh.share_enabled, sh.direct_enabled,
              (SELECT COUNT(*) FROM file_versions fv WHERE fv.file_id = f.id) AS version_count
       FROM files f
       LEFT JOIN shares sh ON sh.file_id = f.id AND sh.status = 'active'
       WHERE f.user_id = ? AND f.kind = 'file' AND f.deleted_at IS NULL
       ORDER BY f.updated_at DESC, f.id DESC`,
      [user.id]
    );
    const filtered = rows.filter((r) => matchesCategory(r.name, r.mime, category));
    return c.json({
      parent_id: null,
      category,
      breadcrumbs: [],
      folders: [],
      files: filtered.map(serializeFile),
      quota: {
        tier: quota.tier,
        tier_name: quota.tierName,
        expires_at: quota.expiresAt,
        quota_mb: quota.quotaMb,
        max_file_mb: quota.maxFileMb,
        used_bytes: quota.usedBytes,
      },
    });
  }

  const pidParam = c.req.query('parent_id');
  let parentId: number | null = null;
  if (pidParam !== undefined && pidParam !== '' && pidParam !== '0') {
    parentId = parseInt(pidParam, 10);
    if (!Number.isInteger(parentId)) return c.json({ error: '目录参数无效' }, 400);
    const parent = await getUserFile(c.env.DB, user.id, parentId);
    if (!parent || parent.kind !== 'folder') return c.json({ error: '目录不存在' }, 404);
  }

  const crumbs = await breadcrumbs(c.env.DB, parentId);
  const rows = await query<
    FileRow & { share_token: string | null; share_enabled: number | null; direct_enabled: number | null; version_count: number }
  >(
    c.env.DB,
    `SELECT f.*,
            sh.token AS share_token, sh.share_enabled, sh.direct_enabled,
            (SELECT COUNT(*) FROM file_versions fv WHERE fv.file_id = f.id) AS version_count
     FROM files f
     LEFT JOIN shares sh ON sh.file_id = f.id AND sh.status = 'active'
     WHERE f.user_id = ? AND f.deleted_at IS NULL AND ${parentId == null ? 'f.parent_id IS NULL' : 'f.parent_id = ?'}
     ORDER BY f.kind DESC, f.id DESC`,
    parentId == null ? [user.id] : [user.id, parentId]
  );

  return c.json({
    parent_id: parentId,
    breadcrumbs: crumbs,
    folders: rows.filter((r) => r.kind === 'folder').map(serializeFile),
    files: rows.filter((r) => r.kind === 'file').map(serializeFile),
    quota: {
      tier: quota.tier,
      tier_name: quota.tierName,
      expires_at: quota.expiresAt,
      quota_mb: quota.quotaMb,
      max_file_mb: quota.maxFileMb,
      used_bytes: quota.usedBytes,
    },
  });
});

// ---- 搜索 ----
app.get('/search', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const q = String(c.req.query('q') || '').trim().slice(0, 100);
  if (!q) return c.json({ files: [] });
  const like = '%' + q.replace(/[%_]/g, (m) => '\\' + m) + '%';
  const rows = await query<
    FileRow & { share_token: string | null; share_enabled: number | null; direct_enabled: number | null; version_count: number }
  >(
    c.env.DB,
    `SELECT f.*,
            sh.token AS share_token, sh.share_enabled, sh.direct_enabled,
            (SELECT COUNT(*) FROM file_versions fv WHERE fv.file_id = f.id) AS version_count
     FROM files f
     LEFT JOIN shares sh ON sh.file_id = f.id AND sh.status = 'active'
     WHERE f.user_id = ? AND f.deleted_at IS NULL AND f.name LIKE ? ESCAPE '\\'
     ORDER BY f.id DESC LIMIT 50`,
    [user.id, like]
  );
  return c.json({ files: rows.map(serializeFile) });
});

// ---- 新建文件夹 ----
app.post('/folder', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const body = await c.req.json().catch(() => ({}));
  const name = sanitizeFileName(String(body.name || ''));
  if (!name) return c.json({ error: '文件夹名称不能为空' }, 400);
  let parentId: number | null = body.parent_id ? parseInt(body.parent_id, 10) : null;
  if (parentId != null) {
    if (!Number.isInteger(parentId)) return c.json({ error: '目录参数无效' }, 400);
    const parent = await getUserFile(c.env.DB, user.id, parentId);
    if (!parent || parent.kind !== 'folder') return c.json({ error: '目标目录不存在' }, 404);
  }
  if (await nameExists(c.env.DB, user.id, parentId, name))
    return c.json({ error: '同名文件夹/文件已存在' }, 409);

  const result = await run(
    c.env.DB,
    'INSERT INTO files (user_id, parent_id, name, kind) VALUES (?, ?, ?, ?)',
    [user.id, parentId, name, 'folder']
  );
  return c.json({ ok: true, id: Number(result.meta.last_row_id) });
});

// ---- 新建文本文档（在线创建后可直接编辑与分享） ----
app.post('/text', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const body = await c.req.json().catch(() => ({}));
  const rawName = sanitizeFileName(String(body.name || ''));
  if (!rawName) return c.json({ error: '文档名称不能为空' }, 400);
  const name = /\.[a-z0-9]+$/i.test(rawName) ? rawName : `${rawName}.txt`;
  let parentId: number | null = body.parent_id ? parseInt(body.parent_id, 10) : null;
  if (parentId != null) {
    if (!Number.isInteger(parentId)) return c.json({ error: '目录参数无效' }, 400);
    const parent = await getUserFile(c.env.DB, user.id, parentId);
    if (!parent || parent.kind !== 'folder') return c.json({ error: '目标目录不存在' }, 404);
  }
  if (await nameExists(c.env.DB, user.id, parentId, name))
    return c.json({ error: '同名文件/文件夹已存在' }, 409);

  const content = String(body.content ?? '');
  const bytes = new TextEncoder().encode(content);
  const quota = await getQuotaInfo(c.env.DB, user);
  if (quota.usedBytes + bytes.byteLength > quota.quotaMb * 1024 * 1024)
    return c.json({ error: '存储空间不足' }, 507);

  const mime = inferPreviewMime(name, 'text/plain; charset=utf-8');
  const r2Key = `u${user.id}/${randHex(16)}/${name}`;
  await c.env.BUCKET.put(r2Key, bytes, { httpMetadata: { contentType: mime } });
  const created = await saveOrUpdateUploadedFile(c.env.DB, user.id, parentId, name, bytes.byteLength, mime, r2Key);
  return c.json({ ok: true, file: created ? serializeFile(created) : null });
});

// ---- 上传文件（小文件直传 R2，同名文件自动保留历史版本） ----
app.put('/upload', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;

  const qParent = c.req.query('parent_id');
  let parentId: number | null = qParent && qParent !== '0' ? parseInt(qParent, 10) : null;
  if (parentId != null && !Number.isInteger(parentId))
    return c.json({ error: '目录参数无效' }, 400);
  if (parentId != null) {
    const parent = await getUserFile(c.env.DB, user.id, parentId);
    if (!parent || parent.kind !== 'folder') return c.json({ error: '目标目录不存在' }, 404);
  }

  const rawName = c.req.query('name') || '未命名文件';
  const name = sanitizeFileName(decodeURIComponent(rawName));
  const declaredSize = parseInt(c.req.query('size') || '0', 10);
  if (!Number.isFinite(declaredSize) || declaredSize <= 0)
    return c.json({ error: '缺少文件大小参数' }, 400);

  const quota = await getQuotaInfo(c.env.DB, user);
  const maxBytes = quota.maxFileMb * 1024 * 1024;
  const quotaBytes = quota.quotaMb * 1024 * 1024;
  if (declaredSize > maxBytes)
    return c.json({ error: `单文件不能超过 ${quota.maxFileMb} MB` }, 413);
  if (quota.usedBytes + declaredSize > quotaBytes)
    return c.json({ error: '存储空间不足，请清理文件或回收站' }, 507);

  const existing = await findSameNameActive(c.env.DB, user.id, parentId, name);
  if (existing && existing.kind === 'folder')
    return c.json({ error: '同名文件夹已存在' }, 409);

  const mime = (c.req.query('mime') || 'application/octet-stream').slice(0, 200);
  const r2Key = `u${user.id}/${randHex(16)}/${name}`;

  const obj = await c.env.BUCKET.put(r2Key, c.req.raw.body, {
    httpMetadata: { contentType: mime },
  });
  const actualSize = obj.size;
  if (actualSize !== declaredSize) {
    await c.env.BUCKET.delete(r2Key);
    return c.json({ error: '上传大小与声明不一致，请重试' }, 400);
  }
  if (quota.usedBytes + actualSize > quotaBytes) {
    await c.env.BUCKET.delete(r2Key);
    return c.json({ error: '存储空间不足，请清理文件或回收站' }, 507);
  }

  const created = await saveOrUpdateUploadedFile(c.env.DB, user.id, parentId, name, actualSize, mime, r2Key);
  return c.json({ ok: true, file: created ? serializeFile(created) : null });
});

// ---- 大文件分片上传（R2 Multipart，每片 10 MB，支持暂停/继续与多 GB 上传） ----
const MULTIPART_CHUNK_BYTES = 10 * 1024 * 1024;

app.post('/upload/multipart/init', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;

  const body = await c.req.json().catch(() => ({}));
  let parentId: number | null =
    body.parent_id === null || body.parent_id === undefined || body.parent_id === '' || body.parent_id === 0
      ? null
      : parseInt(String(body.parent_id), 10);
  if (parentId != null) {
    if (!Number.isInteger(parentId)) return c.json({ error: '目录参数无效' }, 400);
    const parent = await getUserFile(c.env.DB, user.id, parentId);
    if (!parent || parent.kind !== 'folder') return c.json({ error: '目标目录不存在' }, 404);
  }

  const name = sanitizeFileName(String(body.name || '未命名文件'));
  const declaredSize = parseInt(String(body.size || '0'), 10);
  if (!Number.isFinite(declaredSize) || declaredSize <= 0)
    return c.json({ error: '缺少文件大小参数' }, 400);

  const quota = await getQuotaInfo(c.env.DB, user);
  const maxBytes = quota.maxFileMb * 1024 * 1024;
  const quotaBytes = quota.quotaMb * 1024 * 1024;
  if (declaredSize > maxBytes)
    return c.json({ error: `单文件不能超过 ${quota.maxFileMb} MB` }, 413);
  if (quota.usedBytes + declaredSize > quotaBytes)
    return c.json({ error: '存储空间不足，请清理文件或回收站' }, 507);

  const existing = await findSameNameActive(c.env.DB, user.id, parentId, name);
  if (existing && existing.kind === 'folder')
    return c.json({ error: '同名文件夹已存在' }, 409);

  const mime = String(body.mime || 'application/octet-stream').slice(0, 200);
  const r2Key = `u${user.id}/${randHex(16)}/${name}`;
  const mpu = await c.env.BUCKET.createMultipartUpload(r2Key, {
    httpMetadata: { contentType: mime },
  });

  return c.json({
    ok: true,
    upload_id: mpu.uploadId,
    key: mpu.key,
    chunk_size: MULTIPART_CHUNK_BYTES,
  });
});

app.put('/upload/multipart/part', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;

  const uploadId = c.req.query('upload_id') || '';
  const key = c.req.query('key') || '';
  const partNumber = parseInt(c.req.query('part_number') || '0', 10);
  if (!uploadId || !key || !key.startsWith(`u${user.id}/`))
    return c.json({ error: '无效的分片上传凭证' }, 400);
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000)
    return c.json({ error: '分片序号无效' }, 400);
  if (!c.req.raw.body)
    return c.json({ error: '缺少分片内容' }, 400);

  try {
    const mpu = c.env.BUCKET.resumeMultipartUpload(key, uploadId);
    const part = await mpu.uploadPart(partNumber, c.req.raw.body);
    return c.json({ ok: true, partNumber: part.partNumber, etag: part.etag });
  } catch (e: any) {
    return c.json({ error: '分片写入失败：' + (e?.message || '请重试') }, 500);
  }
});

app.post('/upload/multipart/complete', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;

  const body = await c.req.json().catch(() => ({}));
  const uploadId = String(body.upload_id || '');
  const key = String(body.key || '');
  if (!uploadId || !key || !key.startsWith(`u${user.id}/`))
    return c.json({ error: '无效的分片上传凭证' }, 400);

  let parentId: number | null =
    body.parent_id === null || body.parent_id === undefined || body.parent_id === '' || body.parent_id === 0
      ? null
      : parseInt(String(body.parent_id), 10);
  if (parentId != null) {
    if (!Number.isInteger(parentId)) return c.json({ error: '目录参数无效' }, 400);
    const parent = await getUserFile(c.env.DB, user.id, parentId);
    if (!parent || parent.kind !== 'folder') return c.json({ error: '目标目录不存在' }, 404);
  }

  const name = sanitizeFileName(String(body.name || '未命名文件'));
  const declaredSize = parseInt(String(body.size || '0'), 10);
  const mime = String(body.mime || 'application/octet-stream').slice(0, 200);
  const rawParts = Array.isArray(body.parts) ? body.parts : [];
  if (!rawParts.length) return c.json({ error: '缺少分片列表' }, 400);

  const parts: R2UploadedPart[] = rawParts
    .map((p: any) => ({ partNumber: Number(p.partNumber), etag: String(p.etag || '') }))
    .filter((p: R2UploadedPart) => Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.etag)
    .sort((a: R2UploadedPart, b: R2UploadedPart) => a.partNumber - b.partNumber);
  if (!parts.length) return c.json({ error: '分片信息无效' }, 400);

  const quota = await getQuotaInfo(c.env.DB, user);
  const quotaBytes = quota.quotaMb * 1024 * 1024;
  const existing = await findSameNameActive(c.env.DB, user.id, parentId, name);
  if (existing && existing.kind === 'folder') {
    try { await c.env.BUCKET.resumeMultipartUpload(key, uploadId).abort(); } catch {}
    return c.json({ error: '同名文件夹已存在' }, 409);
  }

  let obj: R2Object;
  try {
    const mpu = c.env.BUCKET.resumeMultipartUpload(key, uploadId);
    obj = await mpu.complete(parts);
  } catch (e: any) {
    return c.json({ error: '合并分片失败：' + (e?.message || '请重试') }, 500);
  }

  const actualSize = obj.size;
  if (declaredSize > 0 && actualSize !== declaredSize) {
    await c.env.BUCKET.delete(key);
    return c.json({ error: '上传大小与声明不一致，请重试' }, 400);
  }
  if (quota.usedBytes + actualSize > quotaBytes) {
    await c.env.BUCKET.delete(key);
    return c.json({ error: '存储空间不足，请清理文件或回收站' }, 507);
  }

  const created = await saveOrUpdateUploadedFile(c.env.DB, user.id, parentId, name, actualSize, mime, key);
  return c.json({ ok: true, file: created ? serializeFile(created) : null });
});

app.post('/upload/multipart/abort', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const body = await c.req.json().catch(() => ({}));
  const uploadId = String(body.upload_id || '');
  const key = String(body.key || '');
  if (!uploadId || !key || !key.startsWith(`u${user.id}/`))
    return c.json({ error: '无效参数' }, 400);
  try {
    await c.env.BUCKET.resumeMultipartUpload(key, uploadId).abort();
  } catch { /* ignore */ }
  return c.json({ ok: true });
});

// ---- 回收站（必须在 /:id 动态路由之前注册） ----
app.get('/trash', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const rows = await query<FileRow>(
    c.env.DB,
    `SELECT f.* FROM files f
     WHERE f.user_id = ? AND f.deleted_at IS NOT NULL
       AND (f.parent_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM files p WHERE p.id = f.parent_id AND p.deleted_at IS NOT NULL
       ))
     ORDER BY f.deleted_at DESC, f.id DESC`,
    [user.id]
  );
  return c.json({ items: rows.map(serializeFile) });
});

app.post('/trash/empty', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const deletedFiles = await query<FileRow>(
    c.env.DB,
    'SELECT * FROM files WHERE user_id = ? AND deleted_at IS NOT NULL',
    [user.id]
  );
  if (!deletedFiles.length) return c.json({ ok: true, purged: 0 });
  const ids = deletedFiles.map((f) => f.id);
  const r2Keys: string[] = deletedFiles.filter((f) => f.kind === 'file' && f.r2_key).map((f) => f.r2_key!);

  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const ph = chunk.map(() => '?').join(',');
    const vers = await query<{ r2_key: string }>(
      c.env.DB,
      `SELECT r2_key FROM file_versions WHERE file_id IN (${ph})`,
      chunk
    );
    vers.forEach((v) => { if (v.r2_key) r2Keys.push(v.r2_key); });
    await run(c.env.DB, `DELETE FROM file_versions WHERE file_id IN (${ph})`, chunk);
    await run(c.env.DB, `DELETE FROM shares WHERE file_id IN (${ph})`, chunk);
    await run(c.env.DB, `DELETE FROM files WHERE id IN (${ph})`, chunk);
  }
  for (let i = 0; i < r2Keys.length; i += 100) {
    await c.env.BUCKET.delete(r2Keys.slice(i, i + 100));
  }
  return c.json({ ok: true, purged: ids.length });
});

app.post('/trash/:id/restore', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id, true);
  if (!file || !file.deleted_at) return c.json({ error: '回收站中找不到该项目' }, 404);

  let targetParent = file.parent_id;
  if (targetParent != null) {
    const parent = await getUserFile(c.env.DB, user.id, targetParent, false);
    if (!parent || parent.kind !== 'folder') targetParent = null;
  }

  let restoreName = file.name;
  if (await nameExists(c.env.DB, user.id, targetParent, restoreName)) {
    const dot = restoreName.lastIndexOf('.');
    const stamp = Math.floor(Date.now() / 1000) % 10000;
    restoreName =
      file.kind === 'file' && dot > 0
        ? `${restoreName.slice(0, dot)}_恢复${stamp}${restoreName.slice(dot)}`
        : `${restoreName}_恢复${stamp}`;
  }

  const all = file.kind === 'folder' ? await collectDescendants(c.env.DB, user.id, id) : [file];
  const ids = all.map((x) => x.id);
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const ph = chunk.map(() => '?').join(',');
    await run(c.env.DB, `UPDATE files SET deleted_at = NULL WHERE id IN (${ph})`, chunk);
  }
  await run(c.env.DB, "UPDATE files SET parent_id = ?, name = ?, updated_at = datetime('now') WHERE id = ?", [
    targetParent,
    restoreName,
    id,
  ]);
  return c.json({ ok: true, restored: ids.length, name: restoreName });
});

app.delete('/trash/:id', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id, true);
  if (!file || !file.deleted_at) return c.json({ error: '回收站中找不到该项目' }, 404);

  const all = file.kind === 'folder' ? await collectDescendants(c.env.DB, user.id, id) : [file];
  const ids = all.map((x) => x.id);
  const r2Keys: string[] = all.filter((f) => f.kind === 'file' && f.r2_key).map((f) => f.r2_key!);

  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const ph = chunk.map(() => '?').join(',');
    const vers = await query<{ r2_key: string }>(
      c.env.DB,
      `SELECT r2_key FROM file_versions WHERE file_id IN (${ph})`,
      chunk
    );
    vers.forEach((v) => { if (v.r2_key) r2Keys.push(v.r2_key); });
    await run(c.env.DB, `DELETE FROM file_versions WHERE file_id IN (${ph})`, chunk);
    await run(c.env.DB, `DELETE FROM shares WHERE file_id IN (${ph})`, chunk);
    await run(c.env.DB, `DELETE FROM files WHERE id IN (${ph})`, chunk);
  }
  for (let i = 0; i < r2Keys.length; i += 100) {
    await c.env.BUCKET.delete(r2Keys.slice(i, i + 100));
  }
  return c.json({ ok: true, purged: ids.length });
});

// ---- 历史文件 / 历史版本 ----
app.get('/versions', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const rows = await query<VersionRow & { current_name: string | null }>(
    c.env.DB,
    `SELECT fv.*, f.name AS current_name
     FROM file_versions fv
     LEFT JOIN files f ON f.id = fv.file_id AND f.deleted_at IS NULL
     WHERE fv.user_id = ?
     ORDER BY fv.created_at DESC, fv.id DESC LIMIT 200`,
    [user.id]
  );
  return c.json({ versions: rows });
});

app.get('/versions/:vid/download', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const vid = parseInt(c.req.param('vid'), 10);
  const ver = await first<VersionRow>(
    c.env.DB,
    'SELECT * FROM file_versions WHERE id = ? AND user_id = ?',
    [vid, user.id]
  );
  if (!ver || !ver.r2_key) return c.json({ error: '历史版本不存在' }, 404);
  const obj = await c.env.BUCKET.get(ver.r2_key);
  if (!obj) return c.json({ error: '文件对象丢失' }, 410);
  const filenameStar = encodeURIComponent(ver.name).replace(/['()]/g, '');
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('content-disposition', `attachment; filename*=UTF-8''${filenameStar}`);
  headers.set('content-length', String(obj.size));
  headers.set('cache-control', 'no-store');
  return new Response(obj.body, { status: 200, headers });
});

app.post('/versions/:vid/restore', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const vid = parseInt(c.req.param('vid'), 10);
  const ver = await first<VersionRow>(
    c.env.DB,
    'SELECT * FROM file_versions WHERE id = ? AND user_id = ?',
    [vid, user.id]
  );
  if (!ver) return c.json({ error: '历史版本不存在' }, 404);
  const cur = await getUserFile(c.env.DB, user.id, ver.file_id, false);
  if (!cur || cur.kind !== 'file' || !cur.r2_key)
    return c.json({ error: '原文件已删除，无法恢复此版本' }, 404);

  const vRow = await first<{ m: number }>(
    c.env.DB,
    'SELECT COALESCE(MAX(version_no), 0) AS m FROM file_versions WHERE file_id = ?',
    [cur.id]
  );
  const nextVer = (vRow?.m ?? 0) + 1;
  await run(
    c.env.DB,
    'INSERT INTO file_versions (file_id, user_id, version_no, name, size, mime, r2_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [cur.id, user.id, nextVer, cur.name, cur.size, cur.mime, cur.r2_key, cur.updated_at || cur.created_at]
  );
  await run(
    c.env.DB,
    "UPDATE files SET size = ?, mime = ?, r2_key = ?, updated_at = datetime('now') WHERE id = ?",
    [ver.size, ver.mime, ver.r2_key, cur.id]
  );
  await run(c.env.DB, 'DELETE FROM file_versions WHERE id = ?', [ver.id]);
  return c.json({ ok: true });
});

app.delete('/versions/:vid', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const vid = parseInt(c.req.param('vid'), 10);
  const ver = await first<VersionRow>(
    c.env.DB,
    'SELECT * FROM file_versions WHERE id = ? AND user_id = ?',
    [vid, user.id]
  );
  if (!ver) return c.json({ error: '历史版本不存在' }, 404);
  if (ver.r2_key) await c.env.BUCKET.delete(ver.r2_key);
  await run(c.env.DB, 'DELETE FROM file_versions WHERE id = ?', [vid]);
  return c.json({ ok: true });
});

// ---- 分享列表与链接管理（静态路由在 /:id 前） ----
app.get('/shares/list', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const rows = await query<ShareRow & { file_name: string; file_kind: string; file_size: number }>(
    c.env.DB,
    `SELECT s.*, f.name AS file_name, f.kind AS file_kind, f.size AS file_size
     FROM shares s JOIN files f ON f.id = s.file_id
     WHERE s.user_id = ? AND s.status = 'active' AND f.deleted_at IS NULL
     ORDER BY s.id DESC LIMIT 200`,
    [user.id]
  );
  return c.json({ shares: rows });
});

app.put('/shares/:sid', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const sid = parseInt(c.req.param('sid'), 10);
  const existing = await first<ShareRow>(
    c.env.DB,
    "SELECT * FROM shares WHERE id = ? AND user_id = ? AND status = 'active'",
    [sid, user.id]
  );
  if (!existing) return c.json({ error: '分享记录不存在' }, 404);

  const body = await c.req.json().catch(() => ({}));
  const passcodeRaw = body.passcode === undefined ? existing.passcode : String(body.passcode || '').trim();
  const passcode = passcodeRaw ? passcodeRaw.slice(0, 16) : null;
  const shareEnabled = body.share_enabled === undefined ? (existing.share_enabled ?? 1) : (body.share_enabled ? 1 : 0);
  const directEnabled = body.direct_enabled === undefined ? (existing.direct_enabled ?? 1) : (body.direct_enabled ? 1 : 0);

  const normDate = (v: any, fallback: string | null): string | null => {
    if (v === undefined) return fallback;
    const s = String(v || '').trim();
    if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s} 23:59:59`;
    return s.slice(0, 19);
  };
  const expiresAt = normDate(body.expires_at, existing.expires_at);
  const directExpiresAt = normDate(body.direct_expires_at, existing.direct_expires_at ?? null);

  await run(
    c.env.DB,
    'UPDATE shares SET passcode = ?, share_enabled = ?, direct_enabled = ?, expires_at = ?, direct_expires_at = ? WHERE id = ? AND user_id = ?',
    [passcode, shareEnabled, directEnabled, expiresAt, directExpiresAt, sid, user.id]
  );
  const updated = await first<ShareRow>(c.env.DB, 'SELECT * FROM shares WHERE id = ?', [sid]);
  return c.json({ ok: true, share: updated });
});

app.delete('/shares/:sid', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const sid = parseInt(c.req.param('sid'), 10);
  await run(c.env.DB, "UPDATE shares SET status = 'revoked' WHERE id = ? AND user_id = ?", [sid, user.id]);
  return c.json({ ok: true });
});

// ---- 单文件版本列表 ----
app.get('/:id/versions', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file) return c.json({ error: '文件不存在' }, 404);
  const rows = await query<VersionRow>(
    c.env.DB,
    'SELECT * FROM file_versions WHERE file_id = ? AND user_id = ? ORDER BY version_no DESC',
    [id, user.id]
  );
  return c.json({ file: serializeFile(file), versions: rows });
});

// ---- 站内在线预览（图片 / PDF / 文本 inline） ----
app.get('/:id/preview', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file || file.kind !== 'file' || !file.r2_key) return c.json({ error: '文件不存在' }, 404);

  const obj = await c.env.BUCKET.get(file.r2_key);
  if (!obj) return c.json({ error: '文件对象丢失' }, 410);
  const mime = inferPreviewMime(file.name, file.mime);
  const filenameStar = encodeURIComponent(file.name).replace(/['()]/g, '');
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('content-type', mime);
  headers.set('content-disposition', `inline; filename*=UTF-8''${filenameStar}`);
  headers.set('content-length', String(obj.size));
  headers.set('cache-control', 'no-store');
  if (mime === 'image/svg+xml') headers.set('content-security-policy', 'sandbox');
  return new Response(obj.body, { status: 200, headers });
});

// ---- 在线文档读取（UTF-8，限制 5 MB 以内） ----
const MAX_EDIT_BYTES = 5 * 1024 * 1024;

app.get('/:id/content', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file || file.kind !== 'file' || !file.r2_key) return c.json({ error: '文件不存在' }, 404);
  if (file.size > MAX_EDIT_BYTES) return c.json({ error: '文件超过 5 MB，请下载后本地编辑' }, 413);

  const obj = await c.env.BUCKET.get(file.r2_key);
  if (!obj) return c.json({ error: '文件对象丢失' }, 410);
  const content = await obj.text();
  return c.json({ ok: true, file: serializeFile(file), content });
});

// ---- 在线文档保存（原文件 ID 与分享/直连链接保持不变，旧内容自动归档历史版本） ----
app.put('/:id/content', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file || file.kind !== 'file' || !file.r2_key) return c.json({ error: '文件不存在' }, 404);

  const body = await c.req.json().catch(() => ({}));
  if (typeof body.content !== 'string') return c.json({ error: '缺少文档内容' }, 400);
  const bytes = new TextEncoder().encode(body.content);
  if (bytes.byteLength > MAX_EDIT_BYTES) return c.json({ error: '单次在线保存不能超过 5 MB' }, 413);

  const quota = await getQuotaInfo(c.env.DB, user);
  if (quota.usedBytes + bytes.byteLength > quota.quotaMb * 1024 * 1024)
    return c.json({ error: '存储空间不足，请清理文件或回收站' }, 507);

  const mime = inferPreviewMime(file.name, file.mime);
  const newKey = `u${user.id}/${randHex(16)}/${file.name}`;
  await c.env.BUCKET.put(newKey, bytes, { httpMetadata: { contentType: mime } });

  // 归档旧版本，同时原地更新同一条 files 记录 → 分享链接 /s/:token 和直连链接 /d/:token/:filename 均保持不变
  const vRow = await first<{ m: number }>(
    c.env.DB,
    'SELECT COALESCE(MAX(version_no), 0) AS m FROM file_versions WHERE file_id = ?',
    [file.id]
  );
  const nextVer = (vRow?.m ?? 0) + 1;
  await run(
    c.env.DB,
    'INSERT INTO file_versions (file_id, user_id, version_no, name, size, mime, r2_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [file.id, user.id, nextVer, file.name, file.size, file.mime, file.r2_key, file.updated_at || file.created_at]
  );
  await run(
    c.env.DB,
    "UPDATE files SET size = ?, mime = ?, r2_key = ?, updated_at = datetime('now') WHERE id = ?",
    [bytes.byteLength, mime, newKey, file.id]
  );

  const updated = await first<FileRow>(c.env.DB, 'SELECT * FROM files WHERE id = ?', [file.id]);
  return c.json({ ok: true, file: updated ? serializeFile(updated) : null });
});

// ---- 下载（支持 Range 与下载计数） ----
app.get('/:id/download', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file || file.kind !== 'file' || !file.r2_key) return c.json({ error: '文件不存在' }, 404);

  const range = c.req.header('range') || c.req.header('Range');
  const filenameStar = encodeURIComponent(file.name).replace(/['()]/g, '');
  const disposition = `attachment; filename*=UTF-8''${filenameStar}`;

  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      const total = file.size;
      let s: number;
      let e: number;
      if (m[1] !== '') {
        s = parseInt(m[1], 10);
        e = m[2] !== '' ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
      } else {
        const suffix = Math.max(0, parseInt(m[2], 10) || 0);
        s = Math.max(0, total - suffix);
        e = total - 1;
      }
      if (s >= total || s > e) {
        return new Response(null, {
          status: 416,
          headers: { 'content-range': `bytes */${total}` },
        });
      }
      if (s === 0) {
        await run(c.env.DB, 'UPDATE files SET downloads = COALESCE(downloads, 0) + 1 WHERE id = ?', [id]).catch(() => {});
      }
      const length = e - s + 1;
      const obj = await c.env.BUCKET.get(file.r2_key, { range: { offset: s, length } });
      if (!obj) return c.json({ error: '文件对象丢失' }, 410);
      const headers = new Headers();
      obj.writeHttpMetadata(headers);
      headers.set('etag', obj.httpEtag);
      headers.set('content-disposition', disposition);
      headers.set('accept-ranges', 'bytes');
      headers.set('content-range', `bytes ${s}-${e}/${total}`);
      headers.set('content-length', String(length));
      return new Response(obj.body, { status: 206, headers });
    }
  }

  await run(c.env.DB, 'UPDATE files SET downloads = COALESCE(downloads, 0) + 1 WHERE id = ?', [id]).catch(() => {});
  const obj = await c.env.BUCKET.get(file.r2_key);
  if (!obj) return c.json({ error: '文件对象丢失' }, 410);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('content-disposition', disposition);
  headers.set('accept-ranges', 'bytes');
  headers.set('content-length', String(obj.size));
  headers.set('cache-control', 'no-store');
  return new Response(obj.body, { status: 200, headers });
});

// ---- 重命名 ----
app.post('/:id/rename', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file) return c.json({ error: '文件不存在' }, 404);
  const body = await c.req.json().catch(() => ({}));
  const name = sanitizeFileName(String(body.name || ''));
  if (!name) return c.json({ error: '名称不能为空' }, 400);
  if (await nameExists(c.env.DB, user.id, file.parent_id, name, id))
    return c.json({ error: '同名文件/文件夹已存在' }, 409);
  await run(c.env.DB, "UPDATE files SET name = ?, updated_at = datetime('now') WHERE id = ?", [name, id]);
  return c.json({ ok: true });
});

// ---- 移动 ----
app.post('/:id/move', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file) return c.json({ error: '文件不存在' }, 404);

  const body = await c.req.json().catch(() => ({}));
  let targetParent: number | null =
    body.parent_id === null || body.parent_id === 0 || body.parent_id === undefined
      ? null
      : parseInt(body.parent_id, 10);

  if ((targetParent ?? id) === id) return c.json({ error: '不能移动到自身' }, 400);
  if (targetParent != null) {
    if (!Number.isInteger(targetParent)) return c.json({ error: '目标目录无效' }, 400);
    const target = await getUserFile(c.env.DB, user.id, targetParent);
    if (!target || target.kind !== 'folder') return c.json({ error: '目标目录不存在' }, 404);
    if (file.kind === 'folder') {
      const descendants = await collectDescendants(c.env.DB, user.id, id);
      if (descendants.some((d) => d.id === targetParent))
        return c.json({ error: '不能移动到其子目录内' }, 400);
    }
  }
  if (file.parent_id === targetParent) return c.json({ ok: true, changed: false });
  if (await nameExists(c.env.DB, user.id, targetParent, file.name, id))
    return c.json({ error: '目标目录已存在同名项目' }, 409);

  await run(c.env.DB, "UPDATE files SET parent_id = ?, updated_at = datetime('now') WHERE id = ?", [
    targetParent,
    id,
  ]);
  return c.json({ ok: true, changed: true });
});

// ---- 软删除（移入回收站，可在回收站还原或彻底删除） ----
app.delete('/:id', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file) return c.json({ error: '文件不存在' }, 404);

  const all = file.kind === 'folder' ? await collectDescendants(c.env.DB, user.id, id) : [file];
  const ids = all.map((f) => f.id);

  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const ph = chunk.map(() => '?').join(',');
    await run(c.env.DB, `UPDATE shares SET status = 'revoked' WHERE file_id IN (${ph})`, chunk);
    await run(c.env.DB, `UPDATE files SET deleted_at = datetime('now') WHERE id IN (${ph})`, chunk);
  }
  return c.json({ ok: true, deleted: ids.length, trashed: true });
});

// ---- 获取或按需创建分享（供「链接管理」使用） ----
app.get('/:id/share', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file) return c.json({ error: '文件不存在' }, 404);

  let share = await first<ShareRow>(
    c.env.DB,
    "SELECT * FROM shares WHERE file_id = ? AND user_id = ? AND status = 'active' LIMIT 1",
    [id, user.id]
  );
  if (!share && c.req.query('ensure') === '1') {
    const token = genShareToken();
    const res = await run(
      c.env.DB,
      'INSERT INTO shares (token, user_id, file_id, passcode, expires_at, direct_expires_at, share_enabled, direct_enabled) VALUES (?, ?, ?, NULL, NULL, NULL, 1, 1)',
      [token, user.id, id]
    );
    share = await first<ShareRow>(c.env.DB, 'SELECT * FROM shares WHERE id = ?', [Number(res.meta.last_row_id)]);
  }
  return c.json({ ok: true, share: share || null });
});

// ---- 创建 / 更新分享（支持分享链接与直连链接独立控制） ----
app.post('/:id/share', async (c) => {
  const user = await loadUser(c);
  if (user instanceof Response) return user;
  const id = parseInt(c.req.param('id'), 10);
  const file = await getUserFile(c.env.DB, user.id, id);
  if (!file) return c.json({ error: '文件不存在' }, 404);

  const body = await c.req.json().catch(() => ({}));
  const mode = body.mode === 'direct' ? 'direct' : 'share';

  let passcode: string | null = null;
  if (typeof body.passcode === 'string' && body.passcode.trim()) {
    passcode = body.passcode.trim().slice(0, 16);
  } else if (body.with_passcode) {
    passcode = genPasscode();
  }

  let expiresAt: string | null = null;
  const days = parseInt(body.expires_days, 10);
  if (Number.isInteger(days) && days > 0 && days <= 3650) {
    const d = new Date(Date.now() + days * 86400_000);
    expiresAt = d.toISOString().replace('T', ' ').slice(0, 19);
  }
  let maxDownloads: number | null = null;
  if (Number.isInteger(body.max_downloads) && body.max_downloads > 0) {
    maxDownloads = Math.min(body.max_downloads, 1_000_000);
  }

  const existing = await first<ShareRow>(
    c.env.DB,
    "SELECT * FROM shares WHERE file_id = ? AND user_id = ? AND status = 'active' LIMIT 1",
    [id, user.id]
  );
  if (existing) {
    if (mode === 'direct') {
      await run(
        c.env.DB,
        'UPDATE shares SET direct_enabled = 1, direct_expires_at = ? WHERE id = ?',
        [expiresAt, existing.id]
      );
    } else {
      await run(
        c.env.DB,
        'UPDATE shares SET share_enabled = 1, passcode = ?, expires_at = ? WHERE id = ?',
        [passcode, expiresAt, existing.id]
      );
    }
    const updated = await first<ShareRow>(c.env.DB, 'SELECT * FROM shares WHERE id = ?', [existing.id]);
    return c.json({ ok: true, share: updated, reused: true });
  }

  const token = genShareToken();
  const result = await run(
    c.env.DB,
    'INSERT INTO shares (token, user_id, file_id, passcode, expires_at, direct_expires_at, max_downloads, share_enabled, direct_enabled) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1)',
    [token, user.id, id, passcode, mode === 'share' ? expiresAt : null, mode === 'direct' ? expiresAt : null, maxDownloads]
  );
  const share = await first<ShareRow>(c.env.DB, 'SELECT * FROM shares WHERE id = ?', [
    Number(result.meta.last_row_id),
  ]);
  return c.json({ ok: true, share, reused: false });
});

export default app;
