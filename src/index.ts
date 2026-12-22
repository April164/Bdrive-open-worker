import { Hono } from 'hono';
import type { Env } from './lib';
import authRoutes from './routes/auth';
import driveRoutes from './routes/drive';
import shareRoutes, { serveDirectShare } from './routes/share';
import payRoutes from './routes/pay';
import adminRoutes from './routes/admin';
import scheduledHandler from './cron';
import { supportRoutes } from './support-proxy';

type AppEnv = { Bindings: Env };

const app = new Hono<AppEnv>();

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'SAMEORIGIN');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
});

app.get('/health', (c) => c.json({ ok: true, service: 'bdrive', time: new Date().toISOString() }));

app.route('/api/auth', authRoutes);
app.route('/api', payRoutes);
app.route('/api/drive', driveRoutes);
app.route('/api/public', shareRoutes);
app.route('/api/admin', adminRoutes);

// 在线客服同源反向代理（/support/* → https://chat.example.com/*），解决第三方 iframe 被拦截
app.route('/support', supportRoutes);
app.get('/support', (c) => c.redirect('/support/', 302));

// 短链直达：无提取码的单文件直接流式下载；文件夹或带提取码则跳转分享页
app.get('/s/:token', (c) => serveDirectShare(c, c.req.param('token'), { fallbackToPage: true }));
app.on('HEAD', '/s/:token', (c) => serveDirectShare(c, c.req.param('token'), { fallbackToPage: true }));

// 纯直链下载（永不跳转 HTML，适合浏览器直下 / IDM / curl / wget）
app.get('/d/:token', (c) => serveDirectShare(c, c.req.param('token'), { fallbackToPage: false }));
app.on('HEAD', '/d/:token', (c) => serveDirectShare(c, c.req.param('token'), { fallbackToPage: false }));
app.get('/d/:token/:filename', (c) => serveDirectShare(c, c.req.param('token'), { fallbackToPage: false }));
app.on('HEAD', '/d/:token/:filename', (c) => serveDirectShare(c, c.req.param('token'), { fallbackToPage: false }));

app.all('*', async (c) => {
  if (c.req.path.startsWith('/api/')) return c.json({ error: '接口不存在' }, 404);
  const asset = await c.env.ASSETS.fetch(c.req.raw.clone()).catch(() => null);
  if (asset && asset.status !== 404) return asset;
  return c.redirect('/login.html', 302);
});

app.onError((err, c) => {
  console.error('Unhandled error:', err);
  if (c.req.path.startsWith('/api/')) {
    return c.json({ error: '服务器内部错误' }, 500);
  }
  return c.text('服务器内部错误', 500);
});

// 所有非 API 页面交给静态资源
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw.clone()));

export default {
  fetch: app.fetch,
  scheduled: scheduledHandler.scheduled,
};
