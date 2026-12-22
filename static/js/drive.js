// 网盘主应用
let ME = null;
let STATE = { parentId: null, data: null };

// 视图与分页（偏好本地记忆）
const VIEW_KEY = 'bdrive_view';
const SIZE_KEY = 'bdrive_page_size';
const PAGE_SIZE_OPTIONS = [15, 30, 60];
let VIEW = localStorage.getItem(VIEW_KEY);
if (VIEW !== 'list' && VIEW !== 'grid') {
  VIEW = typeof window !== 'undefined' && window.innerWidth <= 760 ? 'grid' : 'list';
}
let PAGE_SIZE = Number(localStorage.getItem(SIZE_KEY));
if (!PAGE_SIZE_OPTIONS.includes(PAGE_SIZE)) PAGE_SIZE = 15;
let PAGE = 1;

let ACTIVE_TAB = 'files';

async function init() {
  ME = await renderNav('drive', switchTab);
  if (!ME) return;
  bindToolbar();
  bindUnifiedPanels();
  document.addEventListener('click', closeAllCardMenus);
  await loadFolder(null);
  const initialTab = (location.hash || '').replace('#', '');
  switchTab(['files', 'shares', 'overview', 'settings'].includes(initialTab) ? initialTab : 'files', false);
  window.addEventListener('hashchange', () => {
    const h = (location.hash || '').replace('#', '');
    if (['files', 'shares', 'overview', 'settings'].includes(h) && h !== ACTIVE_TAB) {
      switchTab(h, false);
    }
  });
}

function switchTab(tab, updateHash = true) {
  if (!['files', 'shares', 'overview', 'settings'].includes(tab)) tab = 'files';
  ACTIVE_TAB = tab;
  if (updateHash && location.hash !== '#' + tab) {
    history.replaceState(null, '', '#' + tab);
  }
  document.querySelectorAll('#side-nav .side-item').forEach((b) =>
    b.classList.toggle('active', b.dataset.tab === tab)
  );
  ['files', 'shares', 'overview', 'settings'].forEach((t) => {
    const el = document.getElementById('panel-' + t);
    if (el) el.hidden = t !== tab;
  });
  if (tab === 'shares') loadSharesPanel();
  else if (tab === 'overview') loadOverviewPanel();
  else if (tab === 'settings') loadSettingsPanel();
}

function bindToolbar() {
  document.getElementById('btn-upload').addEventListener('click', () =>
    document.getElementById('file-input').click()
  );
  document.getElementById('file-input').addEventListener('change', onPickFiles);
  document.getElementById('btn-folder').addEventListener('click', newFolder);
  document.getElementById('btn-refresh').addEventListener('click', () => loadFolder(STATE.parentId));
  document.getElementById('btn-up').addEventListener('click', goUp);
  document.querySelectorAll('#view-toggle .vt-btn').forEach((b) =>
    b.addEventListener('click', () => setView(b.dataset.view))
  );
  updateViewToggle();
  let searchTimer;
  const searchInput = document.getElementById('search');
  searchInput.addEventListener('input', (e) => {
    // 防止浏览器密码管理器自动填充账号触发误搜索
    if (e.target.readOnly) { e.target.value = ''; return; }
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    searchTimer = setTimeout(() => (q ? doSearch(q) : loadFolder(STATE.parentId)), 280);
  });
}

function setView(v) {
  if (v !== 'list' && v !== 'grid') return;
  VIEW = v;
  localStorage.setItem(VIEW_KEY, v);
  PAGE = 1;
  updateViewToggle();
  renderList();
}
function updateViewToggle() {
  document.querySelectorAll('#view-toggle .vt-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.view === VIEW)
  );
}
function setPageSize(n) {
  if (!PAGE_SIZE_OPTIONS.includes(n)) return;
  PAGE_SIZE = n;
  localStorage.setItem(SIZE_KEY, String(n));
  PAGE = 1;
  renderList();
}

// 返回上一级：搜索态先退出搜索回到当前目录；否则按面包屑上溯一层
async function goUp() {
  if (STATE.data && STATE.data.searched) {
    document.getElementById('search').value = '';
    return loadFolder(STATE.parentId);
  }
  const crumbs = (STATE.data && STATE.data.breadcrumbs) || [];
  if (STATE.parentId == null && crumbs.length === 0) return; // 已在根目录
  const target = crumbs.length >= 2 ? Number(crumbs[crumbs.length - 2].id) : null;
  loadFolder(target);
}

function updateUpState() {
  const btn = document.getElementById('btn-up');
  if (!btn) return;
  const searching = !!(STATE.data && STATE.data.searched);
  const atRoot = STATE.parentId == null && ((STATE.data && STATE.data.breadcrumbs) || []).length === 0;
  btn.disabled = !searching && atRoot;
}

async function loadFolder(parentId) {
  STATE.parentId = parentId == null ? null : parentId;
  PAGE = 1;
  document.getElementById('search').value = '';
  try {
    STATE.data = await api('/drive/list', { query: { parent_id: parentId ?? '' } });
    renderAll();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function doSearch(q) {
  try {
    const r = await api('/drive/search', { query: { q } });
    STATE.data = { ...(STATE.data || {}), folders: [], files: r.files, breadcrumbs: [], parent_id: STATE.parentId, searched: q };
    PAGE = 1;
    renderBreadcrumbs();
    renderList();
  } catch (e) { toast(e.message, 'error'); }
}

function renderAll() {
  renderQuota();
  renderBreadcrumbs();
  renderList();
}

function allItems() {
  const d = STATE.data || {};
  return [...(d.folders || []), ...(d.files || [])];
}

function renderQuota() {
  const q = STATE.data.quota;
  const usedMb = q.used_bytes / 1024 / 1024;
  const pct = q.quota_mb > 0 ? Math.min(100, (usedMb / q.quota_mb) * 100) : 0;
  const cls = pct >= 98 ? 'full' : pct >= 80 ? 'warn' : '';
  document.getElementById('quota-card').innerHTML = `
    <div class="side-quota-head">
      <strong>存储空间</strong>
      <span class="muted">${pct.toFixed(1)}%</span>
    </div>
    <div class="quota-bar ${cls}"><i style="width:${pct.toFixed(1)}%"></i></div>
    <div class="small muted">${fmtBytes(q.used_bytes)} / ${fmtBytes(q.quota_mb * 1024 * 1024)}</div>
    <div class="small muted">单文件上限 ${fmtBytes(q.max_file_mb * 1024 * 1024)}</div>`;
}

function renderBreadcrumbs() {
  const crumbs = STATE.data.breadcrumbs || [];
  const box = document.getElementById('breadcrumb');
  let html = `<a href="javascript:void(0)" data-pid="">全部文件</a>`;
  crumbs.forEach((c) => {
    html += `<span class="sep">/</span><a href="javascript:void(0)" data-pid="${c.id}">${esc(c.name)}</a>`;
  });
  if (STATE.data.searched) html += `<span class="sep">/</span><span>搜索“${esc(STATE.data.searched)}”</span>`;
  box.innerHTML = html;
  box.querySelectorAll('a').forEach((a) =>
    a.addEventListener('click', () => loadFolder(a.dataset.pid ? Number(a.dataset.pid) : null))
  );
  updateUpState();
}

// 统一的操作按钮
function actionsHtml(f) {
  return `
    ${f.kind === 'file' ? `<button class="btn-link" data-a="dl">下载</button>` : ''}
    <button class="btn-link" data-a="share">${f.share_token ? '分享管理' : '分享'}</button>
    <button class="btn-link" data-a="move">移动</button>
    <button class="btn-link" data-a="rename">重命名</button>
    <button class="btn-link danger" data-a="del">删除</button>`;
}

function handleItemAction(act, f) {
  if (act === 'dl') doDownload(f);
  else if (act === 'rename') renameItem(f);
  else if (act === 'move') moveItem(f);
  else if (act === 'share') shareItem(f);
  else if (act === 'del') deleteItem(f);
}

function wireItem(el, f) {
  const kind = f.kind;
  el.querySelector('[data-act=open]').addEventListener('click', () => {
    if (kind === 'folder') loadFolder(f.id);
    else doDownload(f);
  });
  const more = el.querySelector('[data-more]');
  const menu = el.querySelector('.fc-menu');
  if (more && menu) {
    more.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const willOpen = menu.hidden;
      closeAllCardMenus();
      menu.hidden = !willOpen;
    });
  }
  el.querySelectorAll('.file-actions button, .fc-menu button').forEach((b) =>
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (menu) menu.hidden = true;
      handleItemAction(b.dataset.a, f);
    })
  );
}

function closeAllCardMenus() {
  document.querySelectorAll('.file-list .fc-menu').forEach((m) => { m.hidden = true; });
}

// 生成带省略的页码：[1, '…', p-1, p, p+1, '…', last]
function pageNumbers(cur, last) {
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);
  const set = new Set([1, 2, cur - 1, cur, cur + 1, last - 1, last]);
  const nums = [...set].filter((n) => n >= 1 && n <= last).sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < nums.length; i += 1) {
    if (i > 0 && nums[i] - nums[i - 1] > 1) out.push('…');
    out.push(nums[i]);
  }
  return out;
}

function goPage(p) {
  const total = allItems().length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  PAGE = Math.min(Math.max(1, p), pages);
  renderList();
  document.getElementById('list-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderPager(total) {
  const box = document.getElementById('pager');
  if (!box) return;
  if (total === 0) { box.innerHTML = ''; return; }
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (PAGE > pages) PAGE = pages;
  const nums = pageNumbers(PAGE, pages);
  const btns = nums
    .map((n) =>
      n === '…'
        ? `<span class="pg-ellipsis">…</span>`
        : `<button type="button" class="pg ${n === PAGE ? 'active' : ''}" data-pg="${n}">${n}</button>`
    )
    .join('');
  const start = (PAGE - 1) * PAGE_SIZE + 1;
  const end = Math.min(total, PAGE * PAGE_SIZE);
  box.innerHTML = `
    <div class="pg-info small muted">共 ${total} 项 · ${start}-${end}</div>
    <div class="pg-btns">
      <button type="button" class="pg pg-prev" data-pg="${PAGE - 1}" ${PAGE <= 1 ? 'disabled' : ''}>上一页</button>
      ${btns}
      <button type="button" class="pg pg-next" data-pg="${PAGE + 1}" ${PAGE >= pages ? 'disabled' : ''}>下一页</button>
    </div>
    <select id="pg-size" class="pg-size" aria-label="每页数量">
      ${PAGE_SIZE_OPTIONS.map((n) => `<option value="${n}" ${n === PAGE_SIZE ? 'selected' : ''}>${n} 条/页</option>`).join('')}
    </select>`;
  box.querySelectorAll('[data-pg]').forEach((b) =>
    b.addEventListener('click', () => { if (!b.disabled) goPage(Number(b.dataset.pg)); })
  );
  box.querySelector('#pg-size').addEventListener('change', (e) => setPageSize(Number(e.target.value)));
}

function renderList() {
  const box = document.getElementById('file-list');
  const items = allItems();
  const isSearch = !!(STATE.data && STATE.data.searched);
  box.classList.toggle('is-grid', VIEW === 'grid');
  if (!items.length) {
    box.innerHTML = `<div class="empty"><div class="big">📂</div>${
      isSearch ? '没有找到匹配的文件' : '这个目录还是空的，点击上方上传文件或新建文件夹'}</div>`;
    renderPager(0);
    return;
  }

  const slice = items.slice((PAGE - 1) * PAGE_SIZE, PAGE * PAGE_SIZE);

  if (VIEW === 'grid') {
    box.innerHTML = slice
      .map((f) => {
        const fi = fileIcon(f.name, f.kind);
        const meta = f.kind === 'folder' ? '文件夹' : fmtBytes(f.size) + ' · ' + fmtDate(f.updated_at || f.created_at);
        return `<div class="file-card" data-id="${f.id}" data-kind="${f.kind}">
          <button type="button" class="fc-more" data-more aria-label="更多操作">⋯</button>
          <div class="fc-open" data-act="open">
            <div class="ficon big ${fi.cls}">${fi.icon}</div>
            <div class="fc-name" title="${esc(f.name)}">${esc(f.name)}</div>
            <div class="fc-meta">${meta}</div>
          </div>
          <div class="fc-menu" hidden>${actionsHtml(f)}</div>
        </div>`;
      })
      .join('');
  } else {
    box.innerHTML = slice
      .map((f) => {
        const fi = fileIcon(f.name, f.kind);
        return `<div class="file-row" data-id="${f.id}" data-kind="${f.kind}">
          <div class="ficon ${fi.cls}">${fi.icon}</div>
          <div class="file-main" data-act="open">
            <div class="file-name ${f.kind === 'folder' ? 'link' : ''}">${esc(f.name)}</div>
            <div class="file-meta">${f.kind === 'folder' ? '文件夹' : fmtBytes(f.size) + ' · ' + fmtDate(f.updated_at || f.created_at)}</div>
          </div>
          <div class="file-actions">${actionsHtml(f)}</div>
        </div>`;
      })
      .join('');
  }

  box.querySelectorAll('.file-row, .file-card').forEach((el) => {
    const id = Number(el.dataset.id);
    const f = items.find((x) => x.id === id);
    if (f) wireItem(el, f);
  });
  renderPager(items.length);
}

function doDownload(f) {
  authenticatedDownload(`${API}/drive/${f.id}/download`, f.name);
}

function fmtEta(sec) {
  sec = Math.max(1, Math.round(sec));
  if (sec < 60) return `${sec}秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return s ? `${m}分${s}秒` : `${m}分`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h}小时${rm}分` : `${h}小时`;
}

function cleanupUploadBox(box) {
  if (box && !box.children.length) box.remove();
}

async function onPickFiles(e) {
  const list = Array.from(e.target.files || []);
  e.target.value = '';
  if (!list.length) return;
  const quota = STATE.data.quota;
  for (const file of list) {
    if (file.size > quota.max_file_mb * 1024 * 1024) {
      toast(`「${file.name}」超过单文件上限 ${fmtBytes(quota.max_file_mb * 1024 * 1024)}`, 'error');
      return;
    }
  }
  let box = document.getElementById('upload-box');
  if (!box) {
    box = document.createElement('div');
    box.id = 'upload-box';
    box.className = 'card progress-box';
    const slot = document.getElementById('upload-slot');
    if (slot) slot.appendChild(box);
    else document.getElementById('panel-files').insertBefore(box, document.getElementById('list-card'));
  }
  const tasks = list.map((file) => createUploadTask(file, box));
  let uploadedCount = 0;
  for (const task of tasks) {
    if (task.cancelled) continue;
    const ok = await runUploadTask(task, box);
    if (ok) uploadedCount += 1;
  }
  if (uploadedCount > 0) await loadFolder(STATE.parentId);
  setTimeout(() => cleanupUploadBox(box), 2000);
}

function createUploadTask(file, box) {
  const controller = new AbortController();
  const item = document.createElement('div');
  item.className = 'progress-item';
  item.innerHTML = `<div class="pi-head">
      <span class="name" title="${esc(file.name)}">${esc(file.name)}</span>
      <div class="pi-right">
        <span class="pi-meta">等待上传 · ${fmtBytes(file.size)}</span>
        <span class="pct">0%</span>
        <button type="button" class="btn btn-sm btn-danger pi-cancel">取消</button>
      </div>
    </div>
    <div class="progress-track"><i style="width:0%"></i></div>`;
  box.appendChild(item);

  const task = {
    file,
    controller,
    cancelled: false,
    started: false,
    item,
    metaEl: item.querySelector('.pi-meta'),
    pctEl: item.querySelector('.pct'),
    bar: item.querySelector('.progress-track > i'),
    cancelBtn: item.querySelector('.pi-cancel'),
  };

  task.cancelBtn.addEventListener('click', () => {
    if (task.cancelled) return;
    task.cancelled = true;
    task.cancelBtn.disabled = true;
    task.cancelBtn.remove();
    if (task.started) {
      task.metaEl.textContent = '正在取消…';
      controller.abort();
    } else {
      task.metaEl.textContent = '';
      task.pctEl.textContent = '已取消';
      task.pctEl.style.color = 'var(--text-3)';
      task.bar.style.background = 'var(--text-3)';
      toast(`已取消上传「${file.name}」`);
      setTimeout(() => { task.item.remove(); cleanupUploadBox(box); }, 1500);
    }
  });

  return task;
}

async function runUploadTask(task, box) {
  const { file, controller, metaEl, pctEl, bar, cancelBtn } = task;
  task.started = true;
  metaEl.textContent = `0 B / ${fmtBytes(file.size)} · 计算速度中…`;

  const startTime = performance.now();
  let lastTime = startTime;
  let lastLoaded = 0;
  let smoothSpeed = 0;

  try {
    await uploadFile({
      file,
      parentId: STATE.parentId,
      signal: controller.signal,
      onProgress: (loaded, total) => {
        if (task.cancelled) return;
        const now = performance.now();
        const dt = (now - lastTime) / 1000;
        if (dt >= 0.25 || loaded >= total) {
          const delta = Math.max(0, loaded - lastLoaded);
          if (dt > 0 && delta > 0) {
            const inst = delta / dt;
            smoothSpeed = smoothSpeed > 0 ? smoothSpeed * 0.65 + inst * 0.35 : inst;
          } else if (smoothSpeed <= 0) {
            const elapsed = (now - startTime) / 1000;
            if (elapsed > 0.1 && loaded > 0) smoothSpeed = loaded / elapsed;
          }
          lastTime = now;
          lastLoaded = loaded;
        }
        const p = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
        pctEl.textContent = p + '%';
        bar.style.width = p + '%';
        if (loaded >= total) {
          metaEl.textContent = `${fmtBytes(total)} · 服务器处理中…`;
        } else if (smoothSpeed > 0) {
          const eta = fmtEta((total - loaded) / smoothSpeed);
          metaEl.textContent = `${fmtBytes(loaded)} / ${fmtBytes(total)} · ${fmtBytes(smoothSpeed)}/s · 剩余 ${eta}`;
        } else {
          metaEl.textContent = `${fmtBytes(loaded)} / ${fmtBytes(total)}`;
        }
      },
    });
    cancelBtn.remove();
    const totalSec = Math.max(0.05, (performance.now() - startTime) / 1000);
    const avgSpeed = file.size / totalSec;
    metaEl.textContent = `${fmtBytes(file.size)} · 平均 ${fmtBytes(avgSpeed)}/s`;
    pctEl.textContent = '完成 ✓';
    pctEl.style.color = 'var(--success)';
    bar.style.width = '100%';
    bar.style.background = 'var(--success)';
    setTimeout(() => { task.item.remove(); cleanupUploadBox(box); }, 2500);
    return true;
  } catch (e) {
    cancelBtn.remove();
    if (e && e.aborted) {
      metaEl.textContent = '';
      pctEl.textContent = '已取消';
      pctEl.style.color = 'var(--text-3)';
      bar.style.background = 'var(--text-3)';
      toast(`已取消上传「${file.name}」`);
      setTimeout(() => { task.item.remove(); cleanupUploadBox(box); }, 1800);
    } else {
      metaEl.textContent = '';
      pctEl.textContent = '失败：' + e.message;
      pctEl.style.color = 'var(--danger)';
      bar.style.background = 'var(--danger)';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'btn btn-sm pi-cancel';
      closeBtn.textContent = '关闭';
      closeBtn.addEventListener('click', () => { task.item.remove(); cleanupUploadBox(box); });
      task.item.querySelector('.pi-right').appendChild(closeBtn);
      toast(`「${file.name}」${e.message}`, 'error');
    }
    return false;
  }
}

async function newFolder() {
  const m = openModal(`
    <h3>新建文件夹</h3>
    <label>文件夹名称</label>
    <input type="text" id="f-name" placeholder="请输入名称" autofocus />
    <div class="modal-foot">
      <button class="btn" id="m-cancel">取消</button>
      <button class="btn btn-primary" id="m-ok">创建</button>
    </div>`);
  m.querySelector('#m-cancel').onclick = closeModal;
  const input = m.querySelector('#f-name');
  const submit = async () => {
    const name = input.value.trim();
    if (!name) return toast('名称不能为空', 'error');
    try {
      await api('/drive/folder', { method: 'POST', body: { name, parent_id: STATE.parentId } });
      closeModal(); toast('已创建', 'success'); await loadFolder(STATE.parentId);
    } catch (e) { toast(e.message, 'error'); }
  };
  m.querySelector('#m-ok').onclick = submit;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  setTimeout(() => input.focus(), 50);
}

function renameItem(f) {
  const m = openModal(`
    <h3>重命名</h3>
    <input type="text" id="r-name" value="${esc(f.name)}" />
    <div class="modal-foot">
      <button class="btn" id="m-cancel">取消</button>
      <button class="btn btn-primary" id="m-ok">保存</button>
    </div>`);
  m.querySelector('#m-cancel').onclick = closeModal;
  m.querySelector('#m-ok').onclick = async () => {
    try {
      await api(`/drive/${f.id}/rename`, { method: 'POST', body: { name: m.querySelector('#r-name').value } });
      closeModal(); toast('已重命名', 'success'); await loadFolder(STATE.parentId);
    } catch (e) { toast(e.message, 'error'); }
  };
}

function deleteItem(f) {
  const m = openModal(`
    <h3>删除确认</h3>
    <p>确定删除 <strong>${esc(f.name)}</strong> 吗？${
      f.kind === 'folder' ? '文件夹内的全部内容将一并删除，' : ''}且不可恢复。</p>
    <div class="modal-foot">
      <button class="btn" id="m-cancel">取消</button>
      <button class="btn btn-danger" id="m-ok">确认删除</button>
    </div>`);
  m.querySelector('#m-cancel').onclick = closeModal;
  m.querySelector('#m-ok').onclick = async () => {
    try {
      const r = await api(`/drive/${f.id}`, { method: 'DELETE' });
      closeModal(); toast(`已删除 ${r.deleted} 项`, 'success'); await loadFolder(STATE.parentId);
    } catch (e) { toast(e.message, 'error'); }
  };
}

// 目录选择器（移动）
function moveItem(f) {
  let target = STATE.parentId;
  const m = openModal(`
    <h3>移动「${esc(f.name)}」</h3>
    <div id="mv-crumb" class="breadcrumb" style="margin-bottom:8px"></div>
    <div id="mv-list" class="file-list" style="max-height:340px;overflow:auto;border:1px solid var(--border);border-radius:8px"></div>
    <div class="modal-foot">
      <button class="btn" id="m-cancel">取消</button>
      <button class="btn btn-primary" id="m-ok">移动到当前目录</button>
    </div>`);
  m.querySelector('#m-cancel').onclick = closeModal;

  async function renderPicker(dirId) {
    target = dirId;
    const r = await api('/drive/list', { query: { parent_id: dirId ?? '' } });
    const crumb = m.querySelector('#mv-crumb');
    let h = `<a href="javascript:void(0)" data-p="">全部文件</a>`;
    (r.breadcrumbs || []).forEach((c) => { h += `<span class="sep">/</span><a data-p="${c.id}">${esc(c.name)}</a>`; });
    crumb.innerHTML = h;
    crumb.querySelectorAll('a').forEach((a) => a.onclick = () => renderPicker(a.dataset.p ? Number(a.dataset.p) : null));

    const list = m.querySelector('#mv-list');
    const folders = r.folders.filter((x) => x.id !== f.id);
    list.innerHTML = folders.length
      ? folders.map((x) => {
          const fi = fileIcon(x.name, 'folder');
          return `<div class="file-row" data-id="${x.id}">
            <div class="ficon ${fi.cls}">${fi.icon}</div>
            <div class="file-main"><div class="file-name">${esc(x.name)}</div></div>
            <button class="btn-link">进入 →</button></div>`;
        }).join('')
      : `<div class="empty" style="padding:30px">该目录下没有子文件夹</div>`;
    list.querySelectorAll('.file-row').forEach((el) =>
      el.onclick = () => renderPicker(Number(el.dataset.id))
    );
  }
  m.querySelector('#m-ok').onclick = async () => {
    try {
      await api(`/drive/${f.id}/move`, { method: 'POST', body: { parent_id: target } });
      closeModal(); toast('已移动', 'success'); await loadFolder(STATE.parentId);
    } catch (e) { toast(e.message, 'error'); }
  };
  renderPicker(STATE.parentId);
}

// 分享
async function shareItem(f) {
  let existing = null;
  try {
    // 先尝试创建/复用；若已存在接口直接返回已有分享
  } catch {}
  const m = openModal(`
    <h3>分享「${esc(f.name)}」</h3>
    <div id="share-existing"></div>
    <div id="share-form">
      <label class="switch-row" style="margin-top:4px">
        <input type="checkbox" id="sh-code" style="width:auto" /> 设置提取码
      </label>
      <input type="text" id="sh-passcode" maxlength="4" inputmode="numeric" autocomplete="off" placeholder="留空则随机生成 4 位数字" style="display:none" />
      <label>有效期</label>
      <select id="sh-expire">
        <option value="">永久有效</option>
        <option value="1">1 天</option>
        <option value="7" selected>7 天</option>
        <option value="30">30 天</option>
        <option value="90">90 天</option>
        <option value="365">1 年</option>
      </select>
      <label>下载次数限制（选填）</label>
      <input type="number" id="sh-max" min="1" placeholder="不限制" />
    </div>
    <div class="modal-foot">
      <button class="btn" id="m-cancel">取消</button>
      <button class="btn btn-primary" id="m-ok">${f.share_token ? '查看分享' : '创建分享'}</button>
    </div>`);

  const codeCk = m.querySelector('#sh-code');
  const codeIn = m.querySelector('#sh-passcode');
  // 密码框已被小眼睛脚本包裹进 .pwd-wrap；显隐需同时作用于外层包裹和输入框本身
  const syncCodeView = () => {
    const show = codeCk.checked;
    const wrap = codeIn.closest('.pwd-wrap') || codeIn;
    wrap.style.display = show ? 'block' : 'none';
    wrap.style.marginTop = show ? '8px' : '';
    if (show) codeIn.style.display = 'block';
  };
  codeCk.addEventListener('change', syncCodeView);
  m.querySelector('#m-cancel').onclick = closeModal;

  // 已有分享 → 展示
  if (f.share_token) {
    showShareInfo(f.share_token, m, true, null, f);
    return;
  }
  m.querySelector('#m-ok').onclick = async () => {
    const body = {
      with_passcode: codeCk.checked,
      passcode: codeIn.value.trim(),
      expires_days: m.querySelector('#sh-expire').value,
      max_downloads: m.querySelector('#sh-max').value,
    };
    try {
      const r = await api(`/drive/${f.id}/share`, { method: 'POST', body });
      showShareInfo(r.share.token, m, false, r.share.passcode, f);
      await loadFolder(STATE.parentId);
    } catch (e) { toast(e.message, 'error'); }
  };
}

function showShareInfo(token, m, loadDetail, knownCode, file) {
  const shortUrl = location.origin + '/s/' + token;
  const isFile = !file || file.kind !== 'folder';
  const fileName = file && file.name ? encodeURIComponent(file.name) : '';
  const directUrl = isFile && fileName
    ? `${location.origin}/d/${token}/${fileName}`
    : `${location.origin}/d/${token}`;
  m.querySelector('#share-form')?.style.setProperty('display', 'none');
  // 隐藏外层弹窗底部按钮，避免出现重复的“取消”按钮
  const outerFoot = m.querySelector(':scope > .modal-foot');
  if (outerFoot) outerFoot.style.display = 'none';
  const box = m.querySelector('#share-existing');
  box.innerHTML = `<div id="share-detail" class="small muted">加载中…</div>`;
  (async () => {
    let detail = '';
    let codeVal = knownCode || '';
    let downloads = null;
    try {
      const r = await api('/drive/shares/list');
      const sh = (r.shares || []).find((x) => x.token === token);
      if (sh) {
        if (!codeVal && sh.passcode) codeVal = sh.passcode;
        downloads = sh.downloads;
      }
    } catch {}
    if (downloads != null) {
      detail = `提取码：${codeVal ? '<strong>' + esc(codeVal) + '</strong>' : '无'} · 下载 ${downloads} 次`;
    } else if (loadDetail) {
      try {
        const r = await api(`/public/share/${token}`);
        detail = `提取码：${r.need_passcode ? '<strong>见下方</strong>' : '无'} · 下载 ${r.share.downloads} 次`;
      } catch {}
    }
    const finalShort = codeVal && isFile ? shortUrl + '?code=' + codeVal : shortUrl;
    const finalDirect = codeVal && isFile ? directUrl + '?code=' + codeVal : directUrl;
    box.innerHTML = `
      <label>${isFile ? '直链下载（复制到新标签页/下载器直接下载）' : '文件夹分享链接'}</label>
      <div class="copy-box"><span style="flex:1">${esc(finalShort)}</span>
        <button class="btn btn-sm" id="cp-link">复制</button></div>
      ${isFile ? `
        <label>带文件名直链（推荐：IDM / curl / 外部引用）</label>
        <div class="copy-box"><span style="flex:1">${esc(finalDirect)}</span>
          <button class="btn btn-sm" id="cp-direct">复制</button></div>` : ''}
      <div id="code-area" class="mt8"></div>
      <div class="small muted mt8">${detail}</div>
      <div class="modal-foot">
        <button class="btn btn-danger" id="sh-revoke">取消分享</button>
        <a class="btn" href="/share.html?token=${token}" target="_blank">分享预览页</a>
        ${isFile ? `<a class="btn btn-primary" href="${esc(finalDirect)}">立即下载</a>` : ''}
        <button class="btn" id="sh-close">关闭</button>
      </div>`;
    box.querySelector('#cp-link').onclick = () => copyText(finalShort);
    const cpDirect = box.querySelector('#cp-direct');
    if (cpDirect) cpDirect.onclick = () => copyText(finalDirect);
    box.querySelector('#sh-close').onclick = closeModal;
    box.querySelector('#sh-revoke').onclick = async () => {
      try {
        const r = await api('/drive/shares/list');
        const sh = r.shares.find((x) => x.token === token);
        if (sh) await api(`/drive/shares/${sh.id}`, { method: 'DELETE' });
        closeModal(); toast('已取消分享', 'success'); await loadFolder(STATE.parentId);
      } catch (e) { toast(e.message, 'error'); }
    };
    const codeArea = box.querySelector('#code-area');
    if (codeVal) {
      codeArea.innerHTML = `<label>提取码</label>
        <div class="copy-box"><span style="flex:1">${esc(codeVal)}</span>
        <button class="btn btn-sm" id="cp-code">复制</button></div>`;
      codeArea.querySelector('#cp-code').onclick = () => copyText(codeVal);
    }
  })();
}

async function myShares() {
  let r;
  try { r = await api('/drive/shares/list'); } catch (e) { return toast(e.message, 'error'); }
  const m = openModal(`
    <h3>我的分享</h3>
    <div class="table-wrap"><table class="data">
      <thead><tr><th>文件</th><th>链接/提取码</th><th>有效期</th><th>次数</th><th></th></tr></thead>
      <tbody>${
        r.shares.length
          ? r.shares.map((s) => `<tr>
              <td class="wrap">${esc(s.file_name)}</td>
              <td><a href="/s/${s.token}" target="_blank">/s/${s.token.slice(0, 8)}…</a>${
                s.passcode ? `<div class="small muted">码 ${esc(s.passcode)}</div>` : ''}</td>
              <td>${s.expires_at ? fmtDate(s.expires_at) : '永久'}</td>
              <td>${s.downloads}${s.max_downloads != null ? '/' + s.max_downloads : ''}</td>
              <td><button class="btn-link danger" data-id="${s.id}">取消</button></td>
            </tr>`).join('')
          : `<tr><td colspan="5" class="empty" style="padding:30px">暂无分享</td></tr>`
      }</tbody></table></div>
    <div class="modal-foot"><button class="btn" id="m-cancel">关闭</button></div>`, true);
  m.querySelector('#m-cancel').onclick = closeModal;
  m.querySelectorAll('button[data-id]').forEach((b) =>
    b.onclick = async () => {
      try {
        await api(`/drive/shares/${b.dataset.id}`, { method: 'DELETE' });
        closeModal(); toast('已取消分享', 'success'); await loadFolder(STATE.parentId);
      } catch (e) { toast(e.message, 'error'); }
    }
  );
}

// ---------- 前后台一体化面板：分享管理 / 存储概览 / 账号与设置 ----------
function bindUnifiedPanels() {
  document.querySelectorAll('#side-nav .side-item').forEach((b) =>
    b.addEventListener('click', () => switchTab(b.dataset.tab))
  );
  const rs = document.getElementById('btn-refresh-shares');
  if (rs) rs.addEventListener('click', loadSharesPanel);
  const ro = document.getElementById('btn-refresh-overview');
  if (ro) ro.addEventListener('click', loadOverviewPanel);

  const accForm = document.getElementById('account-form');
  if (accForm) {
    accForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const curPwd = document.getElementById('acc-cur-pwd').value;
      const newUser = document.getElementById('acc-username').value.trim();
      const newPwd = document.getElementById('acc-new-pwd').value;
      const newPwd2 = document.getElementById('acc-new-pwd2').value;
      if (!curPwd) return toast('请输入当前密码', 'error');
      if (newUser.length < 2 || newUser.length > 64 || /\s/.test(newUser)) {
        return toast('用户名需为 2-64 位且不含空格', 'error');
      }
      if (newPwd && newPwd !== newPwd2) return toast('两次输入的新密码不一致', 'error');
      if (newPwd && (newPwd.length < 4 || newPwd.length > 100)) {
        return toast('新密码长度需为 4-100 位', 'error');
      }
      const btn = document.getElementById('btn-save-account');
      btn.disabled = true;
      try {
        const r = await api('/auth/account/update', {
          method: 'POST',
          body: {
            current_password: curPwd,
            new_username: newUser,
            new_password: newPwd,
          },
        });
        if (r.user) {
          ME = r.user;
          const acctEl = document.getElementById('nav-acct-text');
          if (acctEl) acctEl.textContent = r.user.username || r.user.email;
        }
        document.getElementById('acc-cur-pwd').value = '';
        document.getElementById('acc-new-pwd').value = '';
        document.getElementById('acc-new-pwd2').value = '';
        toast('账号密码已更新', 'success');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  const siteForm = document.getElementById('site-form');
  if (siteForm) {
    siteForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const siteName = document.getElementById('cfg-site-name').value.trim();
      const quotaMb = parseInt(document.getElementById('cfg-quota-mb').value, 10);
      const maxFileMb = parseInt(document.getElementById('cfg-max-file-mb').value, 10);
      if (!siteName) return toast('网盘名称不能为空', 'error');
      if (!Number.isFinite(quotaMb) || quotaMb < 1) return toast('总空间上限无效', 'error');
      if (!Number.isFinite(maxFileMb) || maxFileMb < 1) return toast('单文件上限无效', 'error');
      const btn = document.getElementById('btn-save-site');
      btn.disabled = true;
      try {
        await api('/admin/settings', {
          method: 'PUT',
          body: {
            settings: {
              site_name: siteName,
              smtp_from_name: siteName,
              free_quota_mb: String(quotaMb),
              free_max_file_mb: String(maxFileMb),
            },
          },
        });
        document.title = siteName;
        const brandEl = document.getElementById('nav-brand-name');
        if (brandEl) brandEl.textContent = siteName;
        await loadFolder(STATE.parentId);
        toast('系统配置已保存', 'success');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }
}

async function loadSharesPanel() {
  const box = document.getElementById('shares-box');
  if (!box) return;
  box.innerHTML = '<div class="empty">加载中…</div>';
  try {
    const r = await api('/drive/shares/list');
    const shares = r.shares || [];
    if (!shares.length) {
      box.innerHTML = '<div class="empty"><div class="big">🔗</div>暂无分享记录，可在「我的文件」中对任意文件或文件夹点击分享</div>';
      return;
    }
    box.innerHTML = `<div class="table-wrap"><table class="data">
      <thead><tr><th>文件 / 文件夹</th><th>直链地址</th><th>提取码</th><th>有效期</th><th>下载次数</th><th>操作</th></tr></thead>
      <tbody>${shares.map((s) => {
        const isFile = s.file_kind !== 'folder';
        const shortUrl = location.origin + '/s/' + s.token;
        const directUrl = isFile
          ? `${location.origin}/d/${s.token}/${encodeURIComponent(s.file_name)}${s.passcode ? '?code=' + s.passcode : ''}`
          : shortUrl;
        return `<tr>
          <td class="wrap"><strong>${esc(s.file_name)}</strong></td>
          <td><a href="${esc(shortUrl)}" target="_blank">${esc(shortUrl)}</a></td>
          <td>${s.passcode ? `<code>${esc(s.passcode)}</code>` : '<span class="muted">无</span>'}</td>
          <td>${s.expires_at ? fmtDate(s.expires_at) : '永久有效'}</td>
          <td>${s.downloads}${s.max_downloads != null ? ' / ' + s.max_downloads : ' 次'}</td>
          <td>
            <button type="button" class="btn-link" data-copy="${esc(shortUrl)}">复制短直链</button>
            ${isFile ? `<button type="button" class="btn-link" data-copy="${esc(directUrl)}">带文件名直链</button>` : ''}
            ${s.passcode ? `<button type="button" class="btn-link" data-copy="${esc(s.passcode)}">复制提取码</button>` : ''}
            <button type="button" class="btn-link danger" data-revoke="${s.id}">撤销</button>
          </td>
        </tr>`;
      }).join('')}</tbody></table></div>`;

    box.querySelectorAll('[data-copy]').forEach((b) =>
      b.addEventListener('click', () => copyText(b.dataset.copy))
    );
    box.querySelectorAll('[data-revoke]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          await api(`/drive/shares/${b.dataset.revoke}`, { method: 'DELETE' });
          toast('已撤销分享', 'success');
          await loadSharesPanel();
          await loadFolder(STATE.parentId);
        } catch (err) { toast(err.message, 'error'); }
      })
    );
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

async function loadOverviewPanel() {
  const box = document.getElementById('overview-box');
  if (!box) return;
  box.innerHTML = '<div class="card"><div class="empty">加载中…</div></div>';
  try {
    const [stats, list] = await Promise.all([
      api('/admin/stats'),
      api('/drive/list', { query: { parent_id: '' } }),
    ]);
    const q = list.quota || (STATE.data && STATE.data.quota) || { quota_mb: 10240, max_file_mb: 10240, used_bytes: stats.storage_bytes || 0 };
    const pct = q.quota_mb > 0 ? Math.min(100, ((stats.storage_bytes || 0) / (q.quota_mb * 1024 * 1024)) * 100) : 0;
    box.innerHTML = `
      <div class="stat-grid">
        <div class="stat-card">
          <div class="label">已用空间</div>
          <div class="value">${fmtBytes(stats.storage_bytes || 0)}</div>
          <div class="sub">上限 ${fmtBytes(q.quota_mb * 1024 * 1024)}（已用 ${pct.toFixed(1)}%）</div>
        </div>
        <div class="stat-card">
          <div class="label">单文件上限</div>
          <div class="value">${fmtBytes(q.max_file_mb * 1024 * 1024)}</div>
          <div class="sub">&gt; 50 MB 自动 R2 分片直传</div>
        </div>
        <div class="stat-card">
          <div class="label">文件总数</div>
          <div class="value">${stats.files || 0}</div>
          <div class="sub">含 ${stats.folders || 0} 个文件夹</div>
        </div>
        <div class="stat-card">
          <div class="label">有效分享</div>
          <div class="value">${stats.active_shares || 0}</div>
          <div class="sub">累计下载 ${stats.total_downloads || 0} 次</div>
        </div>
      </div>`;
  } catch (e) {
    box.innerHTML = `<div class="card"><div class="empty">${esc(e.message)}</div></div>`;
  }
}

async function loadSettingsPanel() {
  const userInput = document.getElementById('acc-username');
  if (userInput && ME) userInput.value = ME.username || ME.email || 'admin';
  try {
    const r = await api('/admin/settings');
    const s = r.settings || {};
    const nameEl = document.getElementById('cfg-site-name');
    const quotaEl = document.getElementById('cfg-quota-mb');
    const maxEl = document.getElementById('cfg-max-file-mb');
    if (nameEl) nameEl.value = s.site_name || 'Sixteen网盘';
    if (quotaEl) quotaEl.value = s.free_quota_mb || '10240';
    if (maxEl) maxEl.value = s.free_max_file_mb || '10240';
  } catch (e) {
    toast(e.message, 'error');
  }
}

init();
