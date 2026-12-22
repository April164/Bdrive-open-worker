import { Hono } from 'hono';
import { Env, first, getSetting, run } from '../lib';
import {
  authCookie,
  clearCookie,
  hashPassword,
  requireAuth,
  verifyPassword,
  issueToken,
} from '../auth';
import { getQuotaInfo, type UserRow } from '../files';

const app = new Hono<{ Bindings: Env }>();

// 首次部署空库时自动初始化默认管理员：admin / admin（最高权限，10240 MB 永久拉满）
async function ensureDefaultAdmin(db: D1Database): Promise<void> {
  const row = await first<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM users');
  if ((row?.n ?? 0) > 0) return;
  const hash = await hashPassword('admin');
  await run(
    db,
    "INSERT OR IGNORE INTO users (email, password, name, role, status) VALUES ('admin', ?, 'admin', 'admin', 'active')",
    [hash]
  );
  await run(
    db,
    `INSERT INTO settings (key, value) VALUES ('free_quota_mb', '10240'), ('free_max_file_mb', '10240')
     ON CONFLICT(key) DO NOTHING`
  );
}

async function publicMe(env: Env, userId: number) {
  const user = await first<UserRow>(env.DB, 'SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return null;
  const quota = await getQuotaInfo(env.DB, user);
  return {
    id: user.id,
    username: user.email,
    email: user.email,
    name: user.name || user.email,
    role: user.role,
    status: user.status,
    quota_mb: quota.quotaMb,
    max_file_mb: quota.maxFileMb,
    used_bytes: quota.usedBytes,
  };
}

// 个人网盘关闭公开注册
app.post('/register', (c) => {
  return c.json({ error: '个人网盘已关闭对外注册' }, 403);
});

app.post('/login', async (c) => {
  await ensureDefaultAdmin(c.env.DB);
  const body = await c.req.json().catch(() => ({}));
  const account = String(body.username || body.email || '').trim();
  const password = String(body.password || '');
  if (!account || !password) return c.json({ error: '请输入用户名和密码' }, 400);

  const user = await first<UserRow & { password: string }>(
    c.env.DB,
    'SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1',
    [account]
  );
  if (!user) return c.json({ error: '用户名或密码错误' }, 401);
  const ok = await verifyPassword(password, user.password);
  if (!ok) return c.json({ error: '用户名或密码错误' }, 401);
  if (user.status === 'banned') return c.json({ error: '账号已被禁用' }, 403);

  const token = await issueToken(c.env, { id: user.id, email: user.email, role: user.role, name: user.name });
  const res = c.json({ ok: true, user: await publicMe(c.env, user.id) });
  res.headers.append('Set-Cookie', authCookie(token));
  return res;
});

app.post('/logout', (c) => {
  const res = c.json({ ok: true });
  res.headers.append('Set-Cookie', clearCookie());
  return res;
});

app.get('/me', async (c) => {
  const token = await requireAuth(c);
  if (token instanceof Response) return token;
  const me = await publicMe(c.env, token.uid);
  if (!me) return c.json({ error: '账号不存在' }, 404);
  return c.json({ user: me });
});

// ---- 直接修改管理员用户名 / 密码（验证当前密码，无需邮箱验证码） ----
app.post('/account/update', async (c) => {
  const token = await requireAuth(c);
  if (token instanceof Response) return token;
  const body = await c.req.json().catch(() => ({}));
  const currentPassword = String(body.current_password || '');
  const newUsername = String(body.new_username || '').trim();
  const newPassword = String(body.new_password || '');

  if (!currentPassword) return c.json({ error: '请输入当前密码以验证身份' }, 400);

  const user = await first<UserRow & { password: string }>(
    c.env.DB,
    'SELECT * FROM users WHERE id = ?',
    [token.uid]
  );
  if (!user) return c.json({ error: '账号不存在' }, 404);
  const ok = await verifyPassword(currentPassword, user.password);
  if (!ok) return c.json({ error: '当前密码不正确' }, 401);

  const targetUsername = newUsername || user.email;
  if (targetUsername.length < 2 || targetUsername.length > 64 || /\s/.test(targetUsername)) {
    return c.json({ error: '用户名需为 2-64 位且不能包含空格' }, 400);
  }
  if (targetUsername.toLowerCase() !== user.email.toLowerCase()) {
    const dup = await first<{ id: number }>(
      c.env.DB,
      'SELECT id FROM users WHERE LOWER(email) = LOWER(?) AND id != ? LIMIT 1',
      [targetUsername, user.id]
    );
    if (dup) return c.json({ error: '该用户名已被占用' }, 409);
  }

  let nextHash = user.password;
  if (newPassword) {
    if (newPassword.length < 4 || newPassword.length > 100) {
      return c.json({ error: '新密码长度需为 4-100 位' }, 400);
    }
    nextHash = await hashPassword(newPassword);
  }

  await run(
    c.env.DB,
    "UPDATE users SET email = ?, name = ?, password = ?, updated_at = datetime('now') WHERE id = ?",
    [targetUsername, targetUsername, nextHash, user.id]
  );

  const freshToken = await issueToken(c.env, {
    id: user.id,
    email: targetUsername,
    role: user.role,
    name: targetUsername,
  });
  const res = c.json({ ok: true, user: await publicMe(c.env, user.id) });
  res.headers.append('Set-Cookie', authCookie(freshToken));
  return res;
});

app.get('/site', async (c) => {
  const keys = ['site_name', 'site_slogan', 'support_email'];
  const rows = await Promise.all(keys.map((k) => getSetting(c.env.DB, k, '')));
  return c.json({
    site_name: rows[0] || 'Sixteen网盘',
    site_slogan: rows[1],
    support_email: rows[2],
  });
});

export default app;
