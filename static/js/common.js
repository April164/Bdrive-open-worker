// Sixteen网盘 前端公共库
const API = '/api';

async function api(path, opts = {}) {
  const init = {
    method: opts.method || 'GET',
    headers: {},
    credentials: 'same-origin',
  };
  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  if (opts.query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined && v !== null) qs.set(k, v);
    }
    const s = qs.toString();
    if (s) path += (path.includes('?') ? '&' : '?') + s;
  }
  const res = await fetch(API + path, init);
  let data = {};
  try { data = await res.json(); } catch { /* non-json */ }
  if (!res.ok) {
    const err = new Error(data.error || `请求失败 (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2) + ' ' + units[i];
}

function fmtDate(s) {
  if (!s) return '-';
  return String(s).replace('T', ' ').slice(0, 19);
}

function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

function fileIcon(name, kind) {
  if (kind === 'folder') return { icon: '📁', cls: 'folder' };
  const e = extOf(name);
  const map = {
    jpg: '🖼️', jpeg: '🖼️', png: '🖼️', gif: '🖼️', webp: '🖼️', bmp: '🖼️', svg: '🖼️',
    mp4: '🎬', mov: '🎬', avi: '🎬', mkv: '🎬', webm: '🎬',
    mp3: '🎵', wav: '🎵', flac: '🎵', m4a: '🎵',
    zip: '🗜️', rar: '🗜️', '7z': '🗜️', tar: '🗜️', gz: '🗜️',
    pdf: '📕', doc: '📘', docx: '📘', xls: '📗', xlsx: '📗', ppt: '📙', pptx: '📙',
    txt: '📄', md: '📝',
  };
  return { icon: map[e] || '📄', cls: 'file' };
}

/* ---------- Toast ---------- */
function toast(msg, type = '') {
  let box = document.getElementById('toast');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toast';
    document.body.appendChild(box);
  }
  const el = document.createElement('div');
  el.className = 'toast-item ' + type;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

/* ---------- Modal ---------- */
function openModal(html, large = false) {
  let mask = document.getElementById('modal-mask');
  if (!mask) {
    mask = document.createElement('div');
    mask.id = 'modal-mask';
    mask.className = 'modal-mask';
    mask.addEventListener('click', (e) => { if (e.target === mask) closeModal(); });
    document.body.appendChild(mask);
  }
  mask.innerHTML = `<div class="modal ${large ? 'modal-lg' : ''}">${html}</div>`;
  mask.classList.add('show');
  return mask.querySelector('.modal');
}
function closeModal() {
  const mask = document.getElementById('modal-mask');
  if (mask) { mask.classList.remove('show'); mask.innerHTML = ''; }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制', 'success');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
    toast('已复制', 'success');
  }
}

function qparam(k) {
  return new URLSearchParams(location.search).get(k);
}

/* ---------- 鉴权与导航 ---------- */
let _me = null;
async function getMe(force = false) {
  if (_me && !force) return _me;
  try {
    const r = await api('/auth/me');
    _me = r.user;
    return _me;
  } catch (e) {
    return null;
  }
}
function clearMe() { _me = null; }

async function requireLogin() {
  const me = await getMe();
  if (!me) { location.replace('/login.html?redirect=' + encodeURIComponent(location.pathname + location.search)); return null; }
  return me;
}

const NAV_EYE = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 5c-5 0-8.6 4.1-9.7 6.3-.2.4-.2.9 0 1.3C3.4 14.9 7 19 12 19s8.6-4.1 9.7-6.4c.2-.4.2-.9 0-1.3C20.6 9.1 17 5 12 5zm0 11.5a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9zm0-2a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z"/></svg>';
const NAV_EYE_OFF = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 6.5c.8 0 1.6.2 2.3.5l-1.9 1.9a2.5 2.5 0 0 0-3.1 3.1l-2.4 2.4C4.9 15 3.7 13.6 3 12.6c-.2-.4-.2-.9 0-1.3C4.1 9.1 7.6 6.5 12 6.5zm8.3-4.1 1 .9L4.4 20.7l-1-.9 2.5-2.5C4.4 16.6 3.4 15.6 2.6 14.6l-.3-.4c-.2-.4-.2-.9 0-1.3C3.4 10.6 7 6.7 12 6.7c1.2 0 2.4.2 3.5.6l2.3-2.3c.8-.7 1.7-1.5 2.5-2.6zm-4.2 5.9 1.4-1.4c.5.7.8 1.5.8 2.4a4.5 4.5 0 0 1-4.5 4.5c-.9 0-1.7-.3-2.4-.8l1.3-1.3a2.5 2.5 0 0 0 3.4-3.4zm-3.2.5 2.6 2.6a2.5 2.5 0 0 0-2.6-2.6z"/></svg>';

// 账号脱敏：邮箱保留前两位与域名，普通昵称仅留首字符；默认在导航中打码
function maskAccount(v) {
  v = String(v || '');
  const at = v.indexOf('@');
  if (at > 0) {
    const name = v.slice(0, at);
    const dom = v.slice(at);
    return (name.length <= 2 ? name[0] : name.slice(0, 2)) + '***' + dom;
  }
  if (v.length <= 2) return '****';
  return v[0] + '***';
}

async function renderNav(active, onNavigateTab) {
  const me = await getMe();
  if (!me) { location.replace('/login.html'); return null; }
  let siteName = 'Sixteen网盘';
  try {
    const s = await api('/auth/site');
    if (s && s.site_name) siteName = s.site_name;
  } catch {}
  document.title = siteName;

  const nav = document.createElement('div');
  nav.className = 'nav';
  nav.innerHTML = `
    <a class="nav-brand" href="/drive.html#files" id="nav-brand-link">
      <img class="logo" src="/icons/logo.svg" alt="${esc(siteName)}" />
      <span id="nav-brand-name">${esc(siteName)}</span>
    </a>
    <div style="flex:1"></div>
    <div class="nav-user">
      <span class="nav-acct-simple">当前账号：<strong id="nav-acct-text">${esc(me.username || me.email || 'admin')}</strong></span>
      <button class="btn btn-sm" id="nav-pwd" type="button">修改账密</button>
      <button class="btn btn-sm" id="nav-logout" type="button">退出</button>
    </div>`;
  document.body.prepend(nav);

  nav.querySelector('#nav-brand-link').addEventListener('click', (e) => {
    if (typeof onNavigateTab === 'function') {
      e.preventDefault();
      onNavigateTab('files');
    }
  });
  nav.querySelector('#nav-pwd').addEventListener('click', () => {
    if (typeof onNavigateTab === 'function') onNavigateTab('settings');
    else location.href = '/drive.html#settings';
  });
  nav.querySelector('#nav-logout').addEventListener('click', async () => {
    try { await api('/auth/logout', { method: 'POST' }); } catch {}
    clearMe();
    location.href = '/login.html';
  });
  return me;
}

/* ---------- 分片/直传上传（>10MB 自动 R2 分片，支持暂停/续传、实时分片进度与取消） ---------- */
const MULTIPART_THRESHOLD = 10 * 1024 * 1024; // 10 MB 以上走 R2 分片上传，支持暂停/继续与多 GB 文件

function makeAbortError(paused = false) {
  const err = new Error(paused ? '已暂停上传' : '已取消上传');
  err.aborted = !paused;
  err.paused = paused;
  return err;
}

function xhrPut(url, body, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(makeAbortError(!!signal._paused));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.withCredentials = true;
    const onAbort = () => xhr.abort();
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded, e.total);
    };
    xhr.onload = () => {
      cleanup();
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `上传失败 (${xhr.status})`));
    };
    xhr.onerror = () => {
      cleanup();
      reject(new Error('网络错误，上传中断'));
    };
    xhr.onabort = () => {
      cleanup();
      reject(makeAbortError(!!(signal && signal._paused)));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    xhr.send(body);
  });
}

function abortMultipartSession(session) {
  if (!session || !session.uploadId || !session.key || session.completed) return;
  const { uploadId, key } = session;
  session.uploadId = null;
  api('/drive/upload/multipart/abort', {
    method: 'POST',
    body: { upload_id: uploadId, key },
  }).catch(() => {});
}

async function uploadFile({ file, parentId, onProgress, onChunk, signal, session }) {
  if (signal && signal.aborted) throw makeAbortError(!!signal._paused);
  const mime = file.type || 'application/octet-stream';

  // 小文件（<= 10MB）直接单次 PUT（显示分片 1/1）
  if (file.size <= MULTIPART_THRESHOLD) {
    if (onChunk) onChunk(1, 1);
    const qs = new URLSearchParams({ name: file.name, size: String(file.size), mime });
    if (parentId) qs.set('parent_id', parentId);
    return xhrPut(`${API}/drive/upload?${qs.toString()}`, file, { onProgress, signal });
  }

  // 大文件（> 10MB）走 R2 Multipart 分片上传，复用 session 支持暂停与续传
  const st = session || {};
  if (!st.uploadId) {
    const initRes = await api('/drive/upload/multipart/init', {
      method: 'POST',
      body: { parent_id: parentId ?? null, name: file.name, size: file.size, mime },
    });
    st.uploadId = initRes.upload_id;
    st.key = initRes.key;
    st.chunkSize = Number(initRes.chunk_size) || (10 * 1024 * 1024);
    st.totalParts = Math.ceil(file.size / st.chunkSize);
    st.nextPart = 1;
    st.parts = [];
  }

  try {
    for (let partNumber = st.nextPart; partNumber <= st.totalParts; partNumber += 1) {
      if (signal && signal.aborted) throw makeAbortError(!!signal._paused);
      if (onChunk) onChunk(partNumber, st.totalParts);
      const start = (partNumber - 1) * st.chunkSize;
      const end = Math.min(file.size, start + st.chunkSize);
      const blob = file.slice(start, end);
      const qs = new URLSearchParams({
        upload_id: st.uploadId,
        key: st.key,
        part_number: String(partNumber),
      });
      const url = `${API}/drive/upload/multipart/part?${qs.toString()}`;

      let partRes = null;
      let lastErr = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          partRes = await xhrPut(url, blob, {
            signal,
            onProgress: (loaded) => {
              if (onProgress) onProgress(Math.min(file.size, start + loaded), file.size);
            },
          });
          lastErr = null;
          break;
        } catch (err) {
          if (err && (err.aborted || err.paused)) throw err;
          lastErr = err;
          if (attempt < 3) await new Promise((r) => setTimeout(r, 800 * attempt));
        }
      }
      if (lastErr) throw lastErr;
      st.parts.push({ partNumber: partRes.partNumber, etag: partRes.etag });
      st.nextPart = partNumber + 1;
      if (onProgress) onProgress(end, file.size);
    }

    if (signal && signal.aborted) throw makeAbortError(!!signal._paused);
    if (onProgress) onProgress(file.size, file.size);

    const done = await api('/drive/upload/multipart/complete', {
      method: 'POST',
      body: {
        upload_id: st.uploadId,
        key: st.key,
        parent_id: parentId ?? null,
        name: file.name,
        size: file.size,
        mime,
        parts: st.parts,
      },
    });
    st.completed = true;
    return done;
  } catch (err) {
    // 仅在真正取消/失败时销毁 R2 分片；暂停时保留 session 以便继续上传！
    if (!(err && err.paused)) {
      abortMultipartSession(st);
    }
    throw err;
  }
}

// 带登录态原生流式下载（自动携带 HttpOnly Cookie，不缓冲内存，点击立刻弹出浏览器下载）
function authenticatedDownload(url, fallbackName) {
  const a = document.createElement('a');
  a.href = url;
  if (fallbackName) a.download = fallbackName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast(fallbackName ? `开始下载「${fallbackName}」` : '开始下载', 'success');
}

function payLabel(key) {
  return { wxpay: '微信支付', alipay: '支付宝', ecny: '数字人民币', usdt: 'USDT' }[key] || key;
}
function payIcon(key) {
  return { wxpay: '💚', alipay: '💙', ecny: '¥', usdt: '₮' }[key] || '💰';
}
function statusBadge(s) {
  if (s === 'paid') return '<span class="badge badge-green">已支付</span>';
  if (s === 'pending') return '<span class="badge badge-amber">待支付</span>';
  if (s === 'closed') return '<span class="badge badge-gray">已关闭</span>';
  if (s === 'active') return '<span class="badge badge-green">正常</span>';
  if (s === 'banned') return '<span class="badge badge-red">已封禁</span>';
  if (s === 'revoked') return '<span class="badge badge-gray">已取消</span>';
  return esc(s);
}

/* ---------- 修改密码（邮箱验证码） ---------- */
async function openPasswordModal() {
  const me = await getMe();
  if (!me) return;
  const box = openModal(`
    <div style="margin-bottom:16px;">
      <h3 style="margin:0 0 6px;">修改登录密码</h3>
      <p class="small muted" style="margin:0;">验证码将发送至账号绑定邮箱：<b>${esc(me.email)}</b></p>
    </div>
    <label>邮箱验证码</label>
    <div style="display:flex;gap:10px;">
      <input id="pwd-code" inputmode="numeric" maxlength="6" placeholder="6 位验证码" style="flex:1;" />
      <button class="btn" id="pwd-send" type="button" style="white-space:nowrap;">发送验证码</button>
    </div>
    <label>新密码</label>
    <input id="pwd-new" type="password" autocomplete="new-password" placeholder="6-100 位" />
    <label>确认新密码</label>
    <input id="pwd-confirm" type="password" autocomplete="new-password" placeholder="再次输入新密码" />
    <div class="flex-end mt16" style="gap:10px;">
      <button class="btn" id="pwd-cancel" type="button">取消</button>
      <button class="btn btn-primary" id="pwd-ok" type="button">确认修改</button>
    </div>`);

  const sendBtn = box.querySelector('#pwd-send');
  let left = 0, timer = null;
  const startCountdown = () => {
    left = 60; sendBtn.disabled = true;
    sendBtn.textContent = left + 's 后重发';
    timer = setInterval(() => {
      left -= 1;
      if (left <= 0) { clearInterval(timer); sendBtn.disabled = false; sendBtn.textContent = '发送验证码'; }
      else sendBtn.textContent = left + 's 后重发';
    }, 1000);
  };

  sendBtn.addEventListener('click', async () => {
    sendBtn.disabled = true;
    try {
      await api('/auth/password/code', { method: 'POST' });
      toast('验证码已发送至绑定邮箱', 'success');
      startCountdown();
    } catch (e) {
      sendBtn.disabled = false;
      toast(e.message, 'error');
    }
  });

  box.querySelector('#pwd-cancel').addEventListener('click', closeModal);
  box.querySelector('#pwd-ok').addEventListener('click', async () => {
    const code = box.querySelector('#pwd-code').value.trim();
    const np = box.querySelector('#pwd-new').value;
    const cp = box.querySelector('#pwd-confirm').value;
    if (!/^\d{6}$/.test(code)) return toast('请输入 6 位验证码', 'error');
    if (np.length < 6 || np.length > 100) return toast('新密码需 6-100 位', 'error');
    if (np !== cp) return toast('两次输入的新密码不一致', 'error');
    const okBtn = box.querySelector('#pwd-ok');
    okBtn.disabled = true;
    try {
      await api('/auth/password/change', { method: 'POST', body: { code, new_password: np } });
      toast('密码修改成功', 'success');
      closeModal();
    } catch (e) {
      toast(e.message, 'error');
      okBtn.disabled = false;
    }
  });
}
