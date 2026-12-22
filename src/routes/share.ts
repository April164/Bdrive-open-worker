import { Hono, type Context } from 'hono';
import { Env, first, query, run } from '../lib';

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
};
type Row = {
  id: number;
  parent_id: number | null;
  name: string;
  kind: string;
  size: number;
  mime: string;
  r2_key: string | null;
  deleted_at: string | null;
  created_at: string;
};

const app = new Hono<{ Bindings: Env }>();

function isExpired(ts: string | null | undefined): boolean {
  if (!ts) return false;
  const iso = ts.includes('T') ? ts : ts.replace(' ', 'T') + (ts.length <= 10 ? 'T23:59:59Z' : 'Z');
  const ms = new Date(iso).getTime();
  return Number.isFinite(ms) && ms <= Date.now();
}

// 读取有效分享（channel = 'share' 校验分享页开关与提取码；channel = 'direct' 校验直链开关与直链有效期）
async function loadShare(
  db: D1Database,
  token: string,
  code: string,
  channel: 'share' | 'direct' = 'share'
): Promise<{ share: ShareRow; file: Row } | { error: string; status: 403 | 404 | 410; needPasscode?: boolean }> {
  const row = await first<ShareRow & Row>(
    db,
    `SELECT s.*, f.name, f.parent_id, f.kind, f.size, f.mime, f.r2_key, f.deleted_at, f.created_at
     FROM shares s JOIN files f ON f.id = s.file_id
     WHERE s.token = ? AND s.status = 'active' AND f.deleted_at IS NULL`,
    [token]
  );
  if (!row) return { error: '链接不存在或已被取消', status: 404 };

  const shareEnabled = row.share_enabled ?? 1;
  const directEnabled = row.direct_enabled ?? 1;

  if (channel === 'share') {
    if (!shareEnabled) return { error: '该分享链接已关闭', status: 410 };
    if (isExpired(row.expires_at)) return { error: '分享链接已过期', status: 410 };
    if (row.passcode && row.passcode !== code)
      return { error: '提取码不正确', status: 403, needPasscode: true };
  } else {
    if (!directEnabled) return { error: '该直连链接已关闭', status: 410 };
    if (isExpired(row.direct_expires_at)) return { error: '直连链接已过期', status: 410 };
  }

  return {
    share: {
      id: row.id,
      token: row.token,
      user_id: row.user_id,
      file_id: row.file_id,
      passcode: row.passcode,
      expires_at: row.expires_at,
      direct_expires_at: row.direct_expires_at ?? null,
      share_enabled: shareEnabled,
      direct_enabled: directEnabled,
      views: row.views ?? 0,
      downloads: row.downloads ?? 0,
      max_downloads: row.max_downloads,
      status: row.status,
    },
    file: {
      id: row.file_id,
      parent_id: row.parent_id,
      name: row.name,
      kind: row.kind,
      size: row.size,
      mime: row.mime,
      r2_key: row.r2_key,
      deleted_at: row.deleted_at,
      created_at: row.created_at,
    },
  };
}

// 校验某文件是否在分享根目录的子树内
async function inSubtree(db: D1Database, rootId: number, rootKind: string, fileId: number): Promise<boolean> {
  if (rootKind === 'file') return fileId === rootId;
  const row = await first<{ n: number }>(
    db,
    `WITH RECURSIVE subtree(id) AS (
       SELECT id FROM files WHERE id = ? AND deleted_at IS NULL
       UNION ALL
       SELECT f.id FROM files f JOIN subtree s ON f.parent_id = s.id WHERE f.deleted_at IS NULL
     )
     SELECT COUNT(*) AS n FROM subtree WHERE id = ?`,
    [rootId, fileId]
  );
  return (row?.n ?? 0) > 0;
}

const EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  markdown: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  csv: 'text/plain; charset=utf-8',
  ini: 'text/plain; charset=utf-8',
  conf: 'text/plain; charset=utf-8',
  cfg: 'text/plain; charset=utf-8',
  env: 'text/plain; charset=utf-8',
  yaml: 'text/plain; charset=utf-8',
  yml: 'text/plain; charset=utf-8',
  toml: 'text/plain; charset=utf-8',
  xml: 'text/plain; charset=utf-8',
  html: 'text/plain; charset=utf-8',
  htm: 'text/plain; charset=utf-8',
  css: 'text/plain; charset=utf-8',
  js: 'text/plain; charset=utf-8',
  ts: 'text/plain; charset=utf-8',
  py: 'text/plain; charset=utf-8',
  sh: 'text/plain; charset=utf-8',
  sql: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

export function inferPreviewMime(name: string, storedMime?: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  const ext = m ? m[1].toLowerCase() : '';
  if (ext && EXT_MIME[ext]) return EXT_MIME[ext];
  const sm = (storedMime || '').trim();
  if (sm && sm !== 'application/octet-stream') {
    if (sm.startsWith('text/') && !/charset=/i.test(sm)) return `${sm}; charset=utf-8`;
    return sm;
  }
  return 'application/octet-stream';
}

function dispositionFor(mime: string, name: string, forceDownload: boolean): string {
  const filenameStar = encodeURIComponent(name).replace(/['()]/g, '');
  const inlineable = /^(video\/|audio\/|image\/|application\/pdf|application\/json|text\/)/i.test(mime);
  const kind = !forceDownload && inlineable ? 'inline' : 'attachment';
  return `${kind}; filename*=UTF-8''${filenameStar}`;
}

// 分享元信息（GET：无码直出；有码仅返回 need_passcode）
app.get('/share/:token', async (c) => {
  const code = String(c.req.query('code') || '');
  const result = await loadShare(c.env.DB, c.req.param('token'), code, 'share');
  if ('error' in result) {
    return c.json({ error: result.error, need_passcode: result.needPasscode }, result.status);
  }
  const { share, file } = result;
  // 记录访问次数（跳过后台 peek）
  if (c.req.query('peek') !== '1') {
    await run(c.env.DB, 'UPDATE shares SET views = COALESCE(views, 0) + 1 WHERE id = ?', [share.id]).catch(() => {});
  }
  return c.json({
    ok: true,
    need_passcode: false,
    file: { id: file.id, name: file.name, kind: file.kind, size: file.size, mime: file.mime },
    share: {
      expires_at: share.expires_at,
      views: share.views + (c.req.query('peek') === '1' ? 0 : 1),
      downloads: share.downloads,
      max_downloads: share.max_downloads,
    },
  });
});

// 文件夹分享：列目录
app.get('/share/:token/list', async (c) => {
  const code = String(c.req.query('code') || '');
  const result = await loadShare(c.env.DB, c.req.param('token'), code, 'share');
  if ('error' in result) return c.json({ error: result.error }, result.status);
  const { share, file: root } = result;
  if (root.kind !== 'file' && root.kind !== 'folder') return c.json({ error: '链接无效' }, 400);

  let folderId = root.id;
  const fParam = c.req.query('folder');
  if (fParam) {
    folderId = parseInt(fParam, 10);
    if (!Number.isInteger(folderId) || !(await inSubtree(c.env.DB, root.id, root.kind, folderId)))
      return c.json({ error: '目录不可访问' }, 403);
  } else if (root.kind === 'file') {
    return c.json({ root_kind: 'file', folders: [], files: [root] });
  }

  const rows = await query<Row>(
    c.env.DB,
    `SELECT f.* FROM files f
     JOIN shares s ON s.id = ?
     WHERE f.user_id = s.user_id AND f.parent_id = ? AND f.deleted_at IS NULL
     ORDER BY f.kind DESC, f.id DESC`,
    [share.id, folderId]
  );
  return c.json({
    root_kind: root.kind,
    root_name: root.name,
    folder_id: folderId,
    folders: rows.filter((r) => r.kind === 'folder').map((r) => ({ id: r.id, name: r.name })),
    files: rows
      .filter((r) => r.kind === 'file')
      .map((r) => ({ id: r.id, name: r.name, size: r.size, mime: r.mime })),
  });
});

// 分享页内下载
app.get('/share/:token/download/:fileId', async (c) => {
  const code = String(c.req.query('code') || '');
  const forceDownload = c.req.query('dl') === '1';
  const result = await loadShare(c.env.DB, c.req.param('token'), code, 'share');
  if ('error' in result) return c.json({ error: result.error }, result.status);
  const { share, file: root } = result;

  const fileId = parseInt(c.req.param('fileId'), 10);
  if (!Number.isInteger(fileId) || !(await inSubtree(c.env.DB, root.id, root.kind, fileId)))
    return c.json({ error: '文件不可访问' }, 403);
  const target =
    root.kind === 'file' && root.id === fileId
      ? root
      : await first<Row>(
          c.env.DB,
          `SELECT f.* FROM files f JOIN shares s ON s.id = ? WHERE f.id = ? AND f.user_id = s.user_id AND f.deleted_at IS NULL`,
          [share.id, fileId]
        );
  if (!target || target.kind !== 'file' || !target.r2_key)
    return c.json({ error: '文件不存在' }, 404);

  return streamR2File(c, share, target, forceDownload);
});

// 直连访问（/d/:token 与 /d/:token/:filename）
// 图片、文档（txt/md/json/pdf 等）与音视频默认 inline：浏览器直接打开预览，下载工具（IDM/curl/wget）直接下载；
// 二进制文件（exe/zip 等）或带 ?dl=1 时强制 attachment 下载。
export async function serveDirectShare(
  c: Context<{ Bindings: Env }>,
  token: string
): Promise<Response> {
  const code = String(c.req.query('code') || '');
  const forceDownload = c.req.query('dl') === '1';
  const result = await loadShare(c.env.DB, token, code, 'direct');
  if ('error' in result) return c.text(result.error, result.status);

  const { share, file: target } = result;
  if (target.kind !== 'file' || !target.r2_key) {
    return c.text('文件夹分享不支持直连下载，请使用分享链接浏览', 400);
  }
  return streamR2File(c, share, target, forceDownload);
}

async function streamR2File(
  c: Context<{ Bindings: Env }>,
  share: ShareRow,
  target: Row,
  forceDownload: boolean
): Promise<Response> {
  const effectiveMime = inferPreviewMime(target.name, target.mime);
  const disposition = dispositionFor(effectiveMime, target.name, forceDownload);
  const applyCommonHeaders = (headers: Headers) => {
    headers.set('content-type', effectiveMime);
    headers.set('content-disposition', disposition);
    headers.set('accept-ranges', 'bytes');
    headers.set('cache-control', 'no-store');
    if (effectiveMime === 'image/svg+xml') {
      headers.set('content-security-policy', 'sandbox');
    }
  };

  if (c.req.method === 'HEAD') {
    const head = await c.env.BUCKET.head(target.r2_key!);
    if (!head) return c.text('文件对象丢失', 410);
    const headers = new Headers();
    head.writeHttpMetadata(headers);
    headers.set('etag', head.httpEtag);
    applyCommonHeaders(headers);
    headers.set('content-length', String(head.size));
    return new Response(null, { status: 200, headers });
  }

  const range = c.req.header('range') || c.req.header('Range');
  let rangeStart: number | null = null;
  let rangeEnd: number | null = null;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    if (m) {
      const total = target.size;
      if (m[1] !== '') {
        rangeStart = parseInt(m[1], 10);
        rangeEnd = m[2] !== '' ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
      } else {
        const suffix = Math.max(0, parseInt(m[2], 10) || 0);
        rangeStart = Math.max(0, total - suffix);
        rangeEnd = total - 1;
      }
      if (rangeStart >= total || rangeStart > rangeEnd) {
        return new Response(null, {
          status: 416,
          headers: { 'content-range': `bytes */${total}` },
        });
      }
    }
  }

  const shouldCount = rangeStart === null || rangeStart === 0;
  if (shouldCount) {
    if (share.max_downloads != null) {
      const upd = await run(
        c.env.DB,
        'UPDATE shares SET downloads = downloads + 1 WHERE id = ? AND status = ? AND (max_downloads IS NULL OR downloads < max_downloads)',
        [share.id, share.status]
      );
      if (!upd.meta.changes) return c.text('该分享下载次数已达上限', 410);
    } else {
      await run(c.env.DB, 'UPDATE shares SET downloads = downloads + 1 WHERE id = ?', [share.id]);
    }
    await run(c.env.DB, 'UPDATE files SET downloads = COALESCE(downloads, 0) + 1 WHERE id = ?', [target.id]).catch(() => {});
  } else if (share.max_downloads != null && share.downloads > share.max_downloads) {
    return c.text('该分享下载次数已达上限', 410);
  }

  if (rangeStart !== null && rangeEnd !== null) {
    const length = rangeEnd - rangeStart + 1;
    const obj = await c.env.BUCKET.get(target.r2_key!, { range: { offset: rangeStart, length } });
    if (!obj) return c.text('文件对象丢失', 410);
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('etag', obj.httpEtag);
    applyCommonHeaders(headers);
    headers.set('content-range', `bytes ${rangeStart}-${rangeEnd}/${target.size}`);
    headers.set('content-length', String(length));
    return new Response(obj.body, { status: 206, headers });
  }

  const obj = await c.env.BUCKET.get(target.r2_key!);
  if (!obj) return c.text('文件对象丢失', 410);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  applyCommonHeaders(headers);
  headers.set('content-length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
}

export default app;
