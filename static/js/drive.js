// Sixteen网盘 Pro 前后台一体化主应用
let ME = null;
let STATE = { parentId: null, category: null, data: null };
let ACTIVE_TAB = 'files';

// 视图、排序、多选与分页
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
let SORT = { key: 'name', dir: 'asc' }; // name | size | updated_at | downloads
const SELECTED_IDS = new Set();

const CAT_LABELS = {
  image: '照片',
  video: '视频',
  audio: '音频',
  doc: '文档',
};

const VALID_TABS = ['files', 'cat-image', 'cat-video', 'cat-audio', 'cat-doc', 'shares', 'versions', 'trash', 'overview', 'settings'];

async function init() {
  ME = await renderNav('drive', switchTab);
  if (!ME) return;
  bindToolbar();
  bindUnifiedPanels();
  bindUploadDrawer();
  document.addEventListener('click', () => { closeCtxMenu(); closeAllCardMenus(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCtxMenu(); });
  await loadFolder(null);
  const initialTab = (location.hash || '').replace('#', '');
  switchTab(VALID_TABS.includes(initialTab) ? initialTab : 'files', false);
  window.addEventListener('hashchange', () => {
    const h = (location.hash || '').replace('#', '');
    if (VALID_TABS.includes(h) && h !== ACTIVE_TAB) switchTab(h, false);
  });
}

function switchTab(tab, updateHash = true) {
  if (!VALID_TABS.includes(tab)) tab = 'files';
  ACTIVE_TAB = tab;
  closeCtxMenu();
  if (updateHash && location.hash !== '#' + tab) {
    history.replaceState(null, '', '#' + tab);
  }
  document.querySelectorAll('#side-nav .side-item').forEach((b) =>
    b.classList.toggle('active', b.dataset.tab === tab)
  );
  const isFileTab = tab === 'files' || tab.startsWith('cat-');
  const panelMap = {
    files: isFileTab,
    shares: tab === 'shares',
    versions: tab === 'versions',
    trash: tab === 'trash',
    overview: tab === 'overview',
    settings: tab === 'settings',
  };
  Object.entries(panelMap).forEach(([k, show]) => {
    const el = document.getElementById('panel-' + k);
    if (el) el.hidden = !show;
  });

  if (tab === 'files') {
    STATE.category = null;
    loadFolder(STATE.parentId);
  } else if (tab.startsWith('cat-')) {
    STATE.category = tab.slice(4);
    loadCategory(STATE.category);
  } else if (tab === 'shares') {
    loadSharesPanel();
  } else if (tab === 'versions') {
    loadVersionsPanel();
  } else if (tab === 'trash') {
    loadTrashPanel();
  } else if (tab === 'overview') {
    loadOverviewPanel();
  } else if (tab === 'settings') {
    loadSettingsPanel();
  }
}

function bindToolbar() {
  document.getElementById('btn-upload').addEventListener('click', () =>
    document.getElementById('file-input').click()
  );
  document.getElementById('file-input').addEventListener('change', onPickFiles);
  document.getElementById('btn-folder').addEventListener('click', newFolder);
  document.getElementById('btn-new-doc')?.addEventListener('click', newTextDocument);
  document.getElementById('btn-refresh').addEventListener('click', refreshCurrentFiles);
  document.getElementById('btn-up').addEventListener('click', goUp);
  document.getElementById('btn-batch-del').addEventListener('click', batchDeleteSelected);
  document.getElementById('btn-batch-move').addEventListener('click', batchMoveSelected);
  document.querySelectorAll('#view-toggle .vt-btn').forEach((b) =>
    b.addEventListener('click', () => setView(b.dataset.view))
  );
  updateViewToggle();
  let searchTimer;
  const searchInput = document.getElementById('search');
  searchInput.addEventListener('input', (e) => {
    if (e.target.readOnly) { e.target.value = ''; return; }
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    searchTimer = setTimeout(() => (q ? doSearch(q) : refreshCurrentFiles()), 280);
  });
}

function refreshCurrentFiles() {
  if (STATE.category) return loadCategory(STATE.category);
  return loadFolder(STATE.parentId);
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

async function goUp() {
  if (STATE.data && STATE.data.searched) {
    document.getElementById('search').value = '';
    return refreshCurrentFiles();
  }
  const crumbs = (STATE.data && STATE.data.breadcrumbs) || [];
  if (STATE.parentId == null && crumbs.length === 0) return;
  const target = crumbs.length >= 2 ? Number(crumbs[crumbs.length - 2].id) : null;
  loadFolder(target);
}

function updateUpState() {
  const subhead = document.getElementById('drive-subhead');
  const searching = !!(STATE.data && STATE.data.searched);
  const inSubfolder = !STATE.category && (STATE.parentId != null || ((STATE.data && STATE.data.breadcrumbs) || []).length > 0);
  if (subhead) subhead.hidden = !(searching || inSubfolder);
  const btnFolder = document.getElementById('btn-folder');
  if (btnFolder) btnFolder.hidden = !!STATE.category;
  const btnDoc = document.getElementById('btn-new-doc');
  if (btnDoc) btnDoc.hidden = !!STATE.category;
}

async function loadFolder(parentId) {
  STATE.parentId = parentId == null ? null : parentId;
  STATE.category = null;
  SELECTED_IDS.clear();
  PAGE = 1;
  document.getElementById('search').value = '';
  try {
    STATE.data = await api('/drive/list', { query: { parent_id: parentId ?? '' } });
    renderAll();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function loadCategory(cat) {
  STATE.category = cat;
  SELECTED_IDS.clear();
  PAGE = 1;
  document.getElementById('search').value = '';
  try {
    STATE.data = await api('/drive/list', { query: { category: cat } });
    renderAll();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function doSearch(q) {
  SELECTED_IDS.clear();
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

function sortedItems() {
  const d = STATE.data || {};
  const cmp = (a, b) => {
    let r = 0;
    if (SORT.key === 'name') r = String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
    else if (SORT.key === 'size') r = (a.size || 0) - (b.size || 0);
    else if (SORT.key === 'downloads') r = (a.downloads || 0) - (b.downloads || 0);
    else r = String(a.updated_at || a.created_at || '').localeCompare(String(b.updated_at || b.created_at || ''));
    return SORT.dir === 'asc' ? r : -r;
  };
  const folders = [...(d.folders || [])].sort(cmp);
  const files = [...(d.files || [])].sort(cmp);
  return [...folders, ...files];
}

function renderQuota() {
  const q = STATE.data && STATE.data.quota;
  if (!q) return;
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
  const box = document.getElementById('breadcrumb');
  if (STATE.category) {
    box.innerHTML = `<span>${esc(CAT_LABELS[STATE.category] || '分类')}</span>` +
      (STATE.data && STATE.data.searched ? `<span class="sep">/</span><span>搜索“${esc(STATE.data.searched)}”</span>` : '');
    updateUpState();
    return;
  }
  const crumbs = (STATE.data && STATE.data.breadcrumbs) || [];
  let html = `<a href="javascript:void(0)" data-pid="">全部文件</a>`;
  crumbs.forEach((c) => {
    html += `<span class="sep">/</span><a href="javascript:void(0)" data-pid="${c.id}">${esc(c.name)}</a>`;
  });
  if (STATE.data && STATE.data.searched) {
    html += `<span class="sep">/</span><span>搜索“${esc(STATE.data.searched)}”</span>`;
  }
  box.innerHTML = html;
  box.querySelectorAll('a').forEach((a) =>
    a.addEventListener('click', () => loadFolder(a.dataset.pid ? Number(a.dataset.pid) : null))
  );
  updateUpState();
}

function fmtShortTime(s) {
  if (!s) return '-';
  const dt = new Date(String(s).replace(' ', 'T') + 'Z');
  if (isNaN(dt.getTime())) return fmtDate(s);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = `${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  if (dt.getFullYear() === now.getFullYear() && dt.getMonth() === now.getMonth() && dt.getDate() === now.getDate()) {
    return '今日 ' + hhmm;
  }
  return `${dt.getFullYear()}/${pad(dt.getMonth() + 1)}/${pad(dt.getDate())} ${hhmm}`;
}

function updateBatchBar() {
  const bar = document.getElementById('batch-bar');
  const cnt = document.getElementById('batch-count');
  if (!bar) return;
  const n = SELECTED_IDS.size;
  bar.hidden = n === 0;
  if (cnt) cnt.textContent = `已选 ${n} 项`;
}

function toggleSort(key) {
  if (SORT.key === key) SORT.dir = SORT.dir === 'asc' ? 'desc' : 'asc';
  else { SORT.key = key; SORT.dir = key === 'name' ? 'asc' : 'desc'; }
  renderList();
}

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
  const total = sortedItems().length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  PAGE = Math.min(Math.max(1, p), pages);
  renderList();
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
  const items = sortedItems();
  const statEl = document.getElementById('files-stat');
  if (statEl) statEl.textContent = `${items.length} 项 · 下载不限速`;
  updateBatchBar();

  const isSearch = !!(STATE.data && STATE.data.searched);
  box.classList.toggle('is-grid', VIEW === 'grid');
  if (!items.length) {
    const emptyText = isSearch
      ? '没有找到匹配的文件'
      : STATE.category
        ? `暂无${CAT_LABELS[STATE.category] || ''}文件`
        : '这个目录还是空的，点击上方上传文件或新建文件夹';
    box.innerHTML = `<div class="empty"><div class="big">📂</div>${emptyText}</div>`;
    renderPager(0);
    return;
  }

  const slice = items.slice((PAGE - 1) * PAGE_SIZE, PAGE * PAGE_SIZE);

  if (VIEW === 'grid') {
    box.innerHTML = slice
      .map((f) => {
        const fi = fileIcon(f.name, f.kind);
        const meta = f.kind === 'folder' ? '文件夹' : fmtBytes(f.size) + ' · ' + (f.downloads || 0) + ' 次下载';
        return `<div class="file-card" data-id="${f.id}" data-kind="${f.kind}">
          <button type="button" class="fc-more" data-ctx aria-label="操作菜单">⋯</button>
          <div class="fc-open" data-act="open">
            <div class="ficon big ${fi.cls}">${fi.icon}</div>
            <div class="fc-name" title="${esc(f.name)}">${esc(f.name)}</div>
            <div class="fc-meta">${meta}</div>
          </div>
        </div>`;
      })
      .join('');
    box.querySelectorAll('.file-card').forEach((el) => {
      const f = items.find((x) => x.id === Number(el.dataset.id));
      if (!f) return;
      el.querySelector('[data-act=open]').addEventListener('click', () => {
        if (f.kind === 'folder') loadFolder(f.id);
        else openSmartFileAction(f);
      });
      el.querySelector('[data-ctx]').addEventListener('click', (ev) => {
        ev.stopPropagation();
        const r = ev.currentTarget.getBoundingClientRect();
        openCtxMenu(f, r.left - 180, r.bottom + 4);
      });
      el.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        openCtxMenu(f, ev.clientX, ev.clientY);
      });
    });
  } else {
    const arrow = (k) => (SORT.key === k ? (SORT.dir === 'asc' ? ' ↑' : ' ↓') : '');
    const allChecked = slice.length > 0 && slice.every((f) => SELECTED_IDS.has(f.id));
    box.innerHTML = `<div class="table-wrap"><table class="ft-table">
      <thead><tr>
        <th class="ft-chk"><input type="checkbox" id="ft-chk-all" ${allChecked ? 'checked' : ''} aria-label="全选" /></th>
        <th class="sortable ${SORT.key === 'name' ? 'sorted' : ''}" data-sort="name">名称${arrow('name')}</th>
        <th class="sortable ${SORT.key === 'size' ? 'sorted' : ''}" data-sort="size">大小${arrow('size')}</th>
        <th class="sortable ${SORT.key === 'updated_at' ? 'sorted' : ''}" data-sort="updated_at">修改时间${arrow('updated_at')}</th>
        <th class="sortable ${SORT.key === 'downloads' ? 'sorted' : ''}" data-sort="downloads">下载${arrow('downloads')}</th>
        <th class="ft-act-cell"></th>
      </tr></thead>
      <tbody>${slice.map((f) => {
        const fi = fileIcon(f.name, f.kind);
        const sel = SELECTED_IDS.has(f.id);
        return `<tr data-id="${f.id}" class="${sel ? 'is-selected' : ''}">
          <td class="ft-chk"><input type="checkbox" class="ft-row-chk" data-id="${f.id}" ${sel ? 'checked' : ''} aria-label="选择" /></td>
          <td>
            <div class="ft-name-cell" data-act="open">
              <span class="ft-ico ${fi.cls}">${fi.icon}</span>
              <span class="ft-title" title="${esc(f.name)}">${esc(f.name)}</span>
              ${f.share_token ? '<span class="ft-share-dot">已分享</span>' : ''}
            </div>
          </td>
          <td class="ft-meta">${f.kind === 'folder' ? '-' : fmtBytes(f.size)}</td>
          <td class="ft-meta">${fmtShortTime(f.updated_at || f.created_at)}</td>
          <td class="ft-meta">${f.kind === 'folder' ? '-' : (f.downloads || 0) + ' 次'}</td>
          <td class="ft-act-cell"><button type="button" class="ft-more-btn" data-ctx title="更多操作">⋯</button></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>`;

    box.querySelectorAll('th[data-sort]').forEach((th) =>
      th.addEventListener('click', () => toggleSort(th.dataset.sort))
    );
    const chkAll = box.querySelector('#ft-chk-all');
    if (chkAll) {
      chkAll.addEventListener('change', () => {
        slice.forEach((f) => { if (chkAll.checked) SELECTED_IDS.add(f.id); else SELECTED_IDS.delete(f.id); });
        renderList();
      });
    }
    box.querySelectorAll('.ft-row-chk').forEach((c) => {
      c.addEventListener('click', (ev) => ev.stopPropagation());
      c.addEventListener('change', () => {
        const id = Number(c.dataset.id);
        if (c.checked) SELECTED_IDS.add(id); else SELECTED_IDS.delete(id);
        c.closest('tr')?.classList.toggle('is-selected', c.checked);
        updateBatchBar();
      });
    });
    box.querySelectorAll('tbody tr').forEach((tr) => {
      const f = items.find((x) => x.id === Number(tr.dataset.id));
      if (!f) return;
      tr.querySelector('[data-act=open]').addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (f.kind === 'folder') { loadFolder(f.id); return; }
        // 点击文件名打开快捷操作菜单（双击直接下载）
        const rect = ev.currentTarget.getBoundingClientRect();
        openCtxMenu(f, Math.min(ev.clientX, rect.left + 220), rect.bottom + 2);
      });
      tr.querySelector('[data-act=open]').addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        closeCtxMenu();
        if (f.kind === 'file') openSmartFileAction(f);
      });
      tr.querySelector('[data-ctx]').addEventListener('click', (ev) => {
        ev.stopPropagation();
        const r = ev.currentTarget.getBoundingClientRect();
        openCtxMenu(f, r.left - 190, r.bottom + 4);
      });
      tr.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        openCtxMenu(f, ev.clientX, ev.clientY);
      });
    });
  }

  renderPager(items.length);
}

function closeAllCardMenus() {
  document.querySelectorAll('.file-list .fc-menu').forEach((m) => { m.hidden = true; });
}

const EDITABLE_TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'xml', 'yaml', 'yml', 'toml',
  'log', 'ini', 'conf', 'cfg', 'env', 'js', 'ts', 'css', 'html', 'htm', 'py', 'sh', 'sql',
]);
const PREVIEW_IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif']);

function isEditableText(name) { return EDITABLE_TEXT_EXTS.has(extOf(name)); }
function isPreviewImage(name) { return PREVIEW_IMAGE_EXTS.has(extOf(name)); }
function isPreviewPdf(name) { return extOf(name) === 'pdf'; }

function openSmartFileAction(f) {
  if (isEditableText(f.name)) return openTextEditorModal(f);
  if (isPreviewImage(f.name) || isPreviewPdf(f.name)) return openMediaPreviewModal(f);
  return doDownload(f);
}

// ---------- 右键 / 点击浮层上下文菜单 ----------
function openCtxMenu(f, x, y) {
  const menu = document.getElementById('ctx-menu');
  if (!menu) return;
  const isFile = f.kind === 'file';
  const canEdit = isFile && isEditableText(f.name);
  const canPreview = isFile && (isPreviewImage(f.name) || isPreviewPdf(f.name));
  menu.innerHTML = `
    <div class="ctx-head">
      <span class="ctx-head-name" title="${esc(f.name)}">${esc(f.name)}</span>
      <button type="button" class="ctx-close" data-close>✕</button>
    </div>
    ${canEdit ? '<button type="button" class="ctx-item" data-act="edit"><span>📝</span><span>在线编辑</span></button>' : ''}
    ${canPreview ? '<button type="button" class="ctx-item" data-act="preview"><span>👁️</span><span>在线预览</span></button>' : ''}
    <button type="button" class="ctx-item" data-act="rename"><span>✏️</span><span>重命名</span></button>
    ${isFile ? '<button type="button" class="ctx-item" data-act="dl"><span>⬇</span><span>下载</span></button>' : ''}
    ${isFile ? '<button type="button" class="ctx-item" data-act="versions"><span>🗂️</span><span>历史版本</span></button>' : ''}
    <button type="button" class="ctx-item" data-act="move"><span>→</span><span>移动到</span></button>
    <button type="button" class="ctx-item" data-act="detail"><span>ℹ️</span><span>详情</span></button>
    <button type="button" class="ctx-item" data-act="share"><span>🔗</span><span>分享文件</span></button>
    <button type="button" class="ctx-item" data-act="links"><span>⛓️</span><span>链接管理</span></button>
    <div class="ctx-sep"></div>
    <button type="button" class="ctx-item danger" data-act="del"><span>🗑</span><span>删除</span></button>`;
  menu.hidden = false;
  menu.style.left = '0px';
  menu.style.top = '0px';
  const mw = menu.offsetWidth || 220;
  const mh = menu.offsetHeight || 340;
  const left = Math.max(10, Math.min(x, window.innerWidth - mw - 12));
  const top = Math.max(10, Math.min(y, window.innerHeight - mh - 12));
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';

  menu.querySelector('[data-close]').addEventListener('click', (e) => { e.stopPropagation(); closeCtxMenu(); });
  menu.querySelectorAll('[data-act]').forEach((b) => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = b.dataset.act;
      closeCtxMenu();
      if (act === 'edit') openTextEditorModal(f);
      else if (act === 'preview') openMediaPreviewModal(f);
      else if (act === 'dl') doDownload(f);
      else if (act === 'rename') renameItem(f);
      else if (act === 'move') moveItem(f);
      else if (act === 'detail') openDetailModal(f);
      else if (act === 'versions') openFileVersionsModal(f);
      else if (act === 'share') openShareCreateModal(f);
      else if (act === 'links') openLinkManageModal(f);
      else if (act === 'del') deleteItem(f);
    });
  });
}

// ---------- 在线文档编辑器（保存后原分享/直连链接保持不变） ----------
async function openTextEditorModal(f) {
  const m = openModal(`
    <div class="editor-head">
      <h3 style="margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📝 在线编辑 · ${esc(f.name)}</h3>
      <span class="small muted" id="ed-meta">加载中…</span>
    </div>
    <div class="editor-tip">保存后原分享链接与直连链接保持不变，旧内容自动归档至「历史版本」（快捷键 Ctrl + S 保存）</div>
    <textarea id="ed-area" class="editor-textarea" spellcheck="false" placeholder="加载文档内容…" disabled></textarea>
    <div class="modal-foot">
      ${f.share_token ? `<button type="button" class="btn" id="ed-copy-direct">复制直链</button>` : ''}
      <button type="button" class="btn" id="ed-close">关闭</button>
      <button type="button" class="btn" id="ed-save" disabled>保存</button>
      <button type="button" class="btn btn-primary" id="ed-save-close" disabled>保存并关闭</button>
    </div>`, true);
  m.classList.add('modal-xl');

  const ta = m.querySelector('#ed-area');
  const meta = m.querySelector('#ed-meta');
  const btnSave = m.querySelector('#ed-save');
  const btnSaveClose = m.querySelector('#ed-save-close');
  const btnCopy = m.querySelector('#ed-copy-direct');
  if (btnCopy && f.share_token) {
    btnCopy.onclick = () => copyText(`${location.origin}/d/${f.share_token}/${encodeURIComponent(f.name)}`);
  }
  m.querySelector('#ed-close').onclick = closeModal;

  const updateStats = () => {
    const val = ta.value;
    const lines = val ? val.split('\n').length : 0;
    const bytes = new TextEncoder().encode(val).byteLength;
    meta.textContent = `UTF-8 · ${lines} 行 · ${fmtBytes(bytes)}`;
  };

  let saving = false;
  const doSave = async (closeAfter) => {
    if (saving) return;
    saving = true;
    btnSave.disabled = true;
    btnSaveClose.disabled = true;
    try {
      await api(`/drive/${f.id}/content`, { method: 'PUT', body: { content: ta.value } });
      toast('已保存（原分享链接与直连链接不变）', 'success');
      await refreshCurrentFiles();
      if (closeAfter) closeModal();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      saving = false;
      if (document.body.contains(btnSave)) {
        btnSave.disabled = false;
        btnSaveClose.disabled = false;
      }
    }
  };

  btnSave.onclick = () => doSave(false);
  btnSaveClose.onclick = () => doSave(true);

  ta.addEventListener('input', updateStats);
  ta.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      doSave(false);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const s = ta.selectionStart, end = ta.selectionEnd;
      ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(end);
      ta.selectionStart = ta.selectionEnd = s + 2;
      updateStats();
    }
  });

  try {
    const r = await api(`/drive/${f.id}/content`);
    ta.value = r.content ?? '';
    ta.disabled = false;
    btnSave.disabled = false;
    btnSaveClose.disabled = false;
    updateStats();
    ta.focus();
  } catch (e) {
    meta.textContent = '加载失败';
    ta.placeholder = e.message;
    toast(e.message, 'error');
  }
}

// ---------- 站内图片 / PDF 在线预览弹窗 ----------
function openMediaPreviewModal(f) {
  const url = `${API}/drive/${f.id}/preview?t=${Date.now()}`;
  const isPdf = isPreviewPdf(f.name);
  const m = openModal(`
    <h3>👁️ 在线预览 · ${esc(f.name)}</h3>
    <div class="preview-stage">
      ${isPdf
        ? `<iframe src="${esc(url)}" class="preview-pdf" title="${esc(f.name)}"></iframe>`
        : `<img src="${esc(url)}" alt="${esc(f.name)}" class="preview-img" />`}
    </div>
    <div class="modal-foot">
      <a class="btn" href="${esc(url)}" target="_blank">新窗口打开</a>
      <button type="button" class="btn" id="pv-dl">⬇ 下载</button>
      <button type="button" class="btn btn-primary" id="pv-close">关闭</button>
    </div>`, true);
  m.classList.add('modal-xl');
  m.querySelector('#pv-dl').onclick = () => doDownload(f);
  m.querySelector('#pv-close').onclick = closeModal;
}

// ---------- 新建文本文档 ----------
function newTextDocument() {
  const m = openModal(`
    <h3>📝 新建文档</h3>
    <label>文档名称（默认 .txt，可填 .md / .json / .ini 等）</label>
    <input type="text" id="doc-name" placeholder="例如：说明.txt 或 笔记.md" autofocus />
    <label>初始内容（选填）</label>
    <textarea id="doc-content" rows="6" placeholder="创建后也可随时在线编辑"></textarea>
    <div class="modal-foot">
      <button class="btn" id="m-cancel" type="button">取消</button>
      <button class="btn btn-primary" id="m-ok" type="button">创建并编辑</button>
    </div>`);
  m.querySelector('#m-cancel').onclick = closeModal;
  const nameIn = m.querySelector('#doc-name');
  const submit = async () => {
    const name = nameIn.value.trim();
    if (!name) return toast('文档名称不能为空', 'error');
    const content = m.querySelector('#doc-content').value;
    try {
      const r = await api('/drive/text', {
        method: 'POST',
        body: { name, parent_id: STATE.parentId, content },
      });
      closeModal();
      toast('文档已创建', 'success');
      await loadFolder(STATE.parentId);
      if (r.file) openTextEditorModal(r.file);
    } catch (e) { toast(e.message, 'error'); }
  };
  m.querySelector('#m-ok').onclick = submit;
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  setTimeout(() => nameIn.focus(), 50);
}
function closeCtxMenu() {
  const menu = document.getElementById('ctx-menu');
  if (menu) menu.hidden = true;
}

function doDownload(f) {
  authenticatedDownload(`${API}/drive/${f.id}/download`, f.name);
}

// ---------- 文件详情弹窗 ----------
function openDetailModal(f) {
  const isFile = f.kind === 'file';
  const hexId = String(f.id).padStart(12, '0');
  const fmtFull = (s) => (s ? fmtDate(s).replace(/-/g, '/') : '-');
  const m = openModal(`
    <h3>文件详情</h3>
    <div class="detail-table">
      <div class="detail-row"><span class="dk">名称</span><span class="dv">${esc(f.name)}</span></div>
      <div class="detail-row"><span class="dk">类型</span><span class="dv">${isFile ? '文件' : '文件夹'}</span></div>
      <div class="detail-row"><span class="dk">大小</span><span class="dv">${isFile ? fmtBytes(f.size) : '-'}</span></div>
      <div class="detail-row"><span class="dk">修改时间</span><span class="dv">${fmtFull(f.updated_at || f.created_at)}</span></div>
      <div class="detail-row"><span class="dk">创建时间</span><span class="dv">${fmtFull(f.created_at)}</span></div>
      <div class="detail-row"><span class="dk">分享</span><span class="dv">${f.share_token ? '已分享' : '未分享'}</span></div>
      <div class="detail-row"><span class="dk">下载次数</span><span class="dv">${f.downloads || 0}</span></div>
      <div class="detail-row"><span class="dk">历史版本</span><span class="dv">${f.version_count || 0} 个</span></div>
      <div class="detail-row"><span class="dk">文件 ID</span><span class="dv" style="font-family:monospace">${hexId}</span></div>
    </div>
    <div class="modal-foot">
      <button class="btn btn-primary" id="m-ok">关闭</button>
    </div>`);
  m.querySelector('#m-ok').onclick = closeModal;
}

// ---------- 单文件历史版本弹窗 ----------
async function openFileVersionsModal(f) {
  const m = openModal(`
    <h3>历史版本 · ${esc(f.name)}</h3>
    <div id="fv-body"><div class="empty" style="padding:26px">加载中…</div></div>
    <div class="modal-foot"><button class="btn btn-primary" id="m-ok">关闭</button></div>`, true);
  m.querySelector('#m-ok').onclick = closeModal;
  const load = async () => {
    const body = m.querySelector('#fv-body');
    try {
      const r = await api(`/drive/${f.id}/versions`);
      const list = r.versions || [];
      if (!list.length) {
        body.innerHTML = '<div class="empty" style="padding:32px">暂无历史版本<br><span class="small muted">同目录上传同名文件时会自动归档旧版本</span></div>';
        return;
      }
      body.innerHTML = `<div class="table-wrap"><table class="data">
        <thead><tr><th>版本</th><th>大小</th><th>归档时间</th><th>操作</th></tr></thead>
        <tbody>${list.map((v) => `<tr>
          <td><strong>v${v.version_no}</strong></td>
          <td>${fmtBytes(v.size)}</td>
          <td>${fmtDate(v.created_at)}</td>
          <td>
            <button type="button" class="btn-link" data-vdl="${v.id}" data-vname="${esc(v.name)}">下载</button>
            <button type="button" class="btn-link" data-vrest="${v.id}">还原</button>
            <button type="button" class="btn-link danger" data-vdel="${v.id}">删除</button>
          </td>
        </tr>`).join('')}</tbody></table></div>`;
      body.querySelectorAll('[data-vdl]').forEach((b) =>
        b.addEventListener('click', () => authenticatedDownload(`${API}/drive/versions/${b.dataset.vdl}/download`, b.dataset.vname))
      );
      body.querySelectorAll('[data-vrest]').forEach((b) =>
        b.addEventListener('click', async () => {
          try {
            await api(`/drive/versions/${b.dataset.vrest}/restore`, { method: 'POST' });
            toast('已还原为该版本', 'success');
            await load();
            await refreshCurrentFiles();
          } catch (e) { toast(e.message, 'error'); }
        })
      );
      body.querySelectorAll('[data-vdel]').forEach((b) =>
        b.addEventListener('click', async () => {
          try {
            await api(`/drive/versions/${b.dataset.vdel}`, { method: 'DELETE' });
            toast('已删除历史版本', 'success');
            await load();
            await refreshCurrentFiles();
          } catch (e) { toast(e.message, 'error'); }
        })
      );
    } catch (e) { body.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  };
  await load();
}

// ---------- 双模式分享弹窗（分享链接 / 直连链接） + 二维码结果页 ----------
function openShareCreateModal(f) {
  let mode = 'share';
  const isFolder = f.kind === 'folder';
  const m = openModal(`
    <h3>分享「${esc(f.name)}」</h3>
    <div class="small muted">选择要复制的链接类型</div>
    <div class="mode-cards">
      <div class="mode-card active" data-mode="share">
        <div class="mode-card-title"><span>🔗</span><span>分享链接</span></div>
        <div class="mode-card-desc">打开分享页面，访客可在线预览与下载</div>
      </div>
      <div class="mode-card ${isFolder ? 'disabled' : ''}" data-mode="direct" style="${isFolder ? 'opacity:.45;cursor:not-allowed' : ''}">
        <div class="mode-card-title"><span>⬇</span><span>直连链接</span></div>
        <div class="mode-card-desc">${isFolder ? '仅单文件支持直连访问' : '图片/文档浏览器直接打开浏览，复制到下载工具直接下载'}</div>
      </div>
    </div>
    <div class="grid-2">
      <div id="sh-code-wrap">
        <label style="margin-top:0">提取码</label>
        <input type="text" id="sh-passcode" maxlength="16" autocomplete="off" placeholder="留空则无密码" />
      </div>
      <div>
        <label style="margin-top:0">链接有效期</label>
        <select id="sh-expire">
          <option value="" selected>永久有效</option>
          <option value="1">1 天</option>
          <option value="7">7 天</option>
          <option value="30">30 天</option>
          <option value="90">90 天</option>
          <option value="365">1 年</option>
        </select>
      </div>
    </div>
    <div class="modal-foot">
      <button class="btn" id="m-cancel" type="button">取消</button>
      <button class="btn btn-primary" id="m-ok" type="button">确认分享</button>
    </div>`);

  const codeWrap = m.querySelector('#sh-code-wrap');
  m.querySelectorAll('.mode-card').forEach((card) => {
    card.addEventListener('click', () => {
      if (card.dataset.mode === 'direct' && isFolder) return;
      mode = card.dataset.mode;
      m.querySelectorAll('.mode-card').forEach((c) => c.classList.toggle('active', c.dataset.mode === mode));
      if (codeWrap) codeWrap.style.opacity = mode === 'direct' ? '0.45' : '1';
      const codeInput = m.querySelector('#sh-passcode');
      if (codeInput) codeInput.disabled = mode === 'direct';
    });
  });

  m.querySelector('#m-cancel').onclick = closeModal;
  m.querySelector('#m-ok').onclick = async () => {
    const btn = m.querySelector('#m-ok');
    btn.disabled = true;
    try {
      const r = await api(`/drive/${f.id}/share`, {
        method: 'POST',
        body: {
          mode,
          passcode: mode === 'share' ? m.querySelector('#sh-passcode').value.trim() : '',
          expires_days: m.querySelector('#sh-expire').value,
        },
      });
      await refreshCurrentFiles();
      openShareResultModal(f, r.share, mode);
    } catch (e) {
      toast(e.message, 'error');
      btn.disabled = false;
    }
  };
}

function openShareResultModal(f, share, mode) {
  const isDirect = mode === 'direct';
  const url = isDirect
    ? `${location.origin}/d/${share.token}/${encodeURIComponent(f.name)}`
    : `${location.origin}/s/${share.token}`;
  const owner = (ME && (ME.username || ME.name || ME.email)) || 'admin';
  const m = openModal(`
    <h3>${isDirect ? '直连链接' : '分享链接'}</h3>
    <div class="qr-result-box">
      <div>分享人：${esc(owner)}</div>
      <div>文件：${esc(f.name)}</div>
      <div>${isDirect ? '直连链接' : '分享链接'}：<br><a href="${esc(url)}" target="_blank">${esc(url)}</a></div>
      ${!isDirect && share.passcode ? `<div>提取码：<strong>${esc(share.passcode)}</strong></div>` : ''}
    </div>
    <div class="qr-wrap">
      <div class="qr-card">
        <canvas id="qr-canvas"></canvas>
        <span class="small muted">${isDirect ? '扫码直接下载' : '扫码打开分享'}</span>
      </div>
      <div class="flex">
        <button type="button" class="btn" id="qr-copy">🔗 复制链接</button>
        <button type="button" class="btn btn-primary" id="qr-done">完成</button>
      </div>
    </div>`);
  const canvas = m.querySelector('#qr-canvas');
  if (canvas && typeof drawQrCanvas === 'function') {
    try { drawQrCanvas(canvas, url, 152); } catch {}
  }
  m.querySelector('#qr-copy').onclick = () => copyText(url);
  m.querySelector('#qr-done').onclick = closeModal;
}

// ---------- 链接管理弹窗（分享链接 / 直连链接独立开关与有效期） ----------
async function openLinkManageModal(f, initialTab = 'share') {
  const isFolder = f.kind === 'folder';
  const m = openModal(`
    <h3>链接管理 · ${esc(f.name)}</h3>
    <div id="lm-body"><div class="empty" style="padding:32px">加载中…</div></div>`);
  let share = null;
  try {
    const r = await api(`/drive/${f.id}/share`, { query: { ensure: '1' } });
    share = r.share;
  } catch (e) {
    m.querySelector('#lm-body').innerHTML = `<div class="empty">${esc(e.message)}</div>`;
    return;
  }
  let tab = !isFolder && initialTab === 'direct' ? 'direct' : 'share';
  const state = {
    passcode: share.passcode || '',
    share_enabled: share.share_enabled !== 0,
    direct_enabled: share.direct_enabled !== 0,
    expires_at: share.expires_at ? String(share.expires_at).slice(0, 10) : '',
    direct_expires_at: share.direct_expires_at ? String(share.direct_expires_at).slice(0, 10) : '',
  };
  const shareUrl = `${location.origin}/s/${share.token}`;
  const directUrl = `${location.origin}/d/${share.token}/${encodeURIComponent(f.name)}`;

  const render = () => {
    const expShareTxt = state.expires_at ? `分享至 ${state.expires_at}` : '分享永久有效';
    const expDirectTxt = state.direct_expires_at ? `直连至 ${state.direct_expires_at}` : '直连永久有效';
    const body = m.querySelector('#lm-body');
    body.innerHTML = `
      <div class="seg-tabs">
        <button type="button" class="seg-tab ${tab === 'share' ? 'active' : ''}" data-lmtab="share">分享链接</button>
        <button type="button" class="seg-tab ${tab === 'direct' ? 'active' : ''}" data-lmtab="direct" ${isFolder ? 'disabled style="opacity:.45;cursor:not-allowed"' : ''}>直连链接</button>
      </div>
      ${tab === 'share' ? `
        <label style="margin-top:0">分享链接</label>
        <div class="copy-input-row">
          <input type="text" value="${esc(shareUrl)}" readonly />
          <button type="button" class="btn" id="lm-copy-url">复制</button>
        </div>
        <label>提取码</label>
        <div class="copy-input-row">
          <input type="text" id="lm-code" value="${esc(state.passcode)}" placeholder="留空表示无提取码" maxlength="16" autocomplete="off" />
          <button type="button" class="btn" id="lm-copy-code">复制</button>
        </div>
        <div class="toggle-card">
          <div>
            <div class="toggle-card-title">分享链接</div>
            <div class="toggle-card-sub">关闭后访客无法打开该分享</div>
          </div>
          <div class="toggle-right">
            <span class="badge ${state.share_enabled ? 'badge-green' : 'badge-gray'}" id="lm-share-badge">${state.share_enabled ? '启用' : '关闭'}</span>
            <label class="ios-switch" style="margin:0"><input type="checkbox" id="lm-share-sw" ${state.share_enabled ? 'checked' : ''} /><span class="ios-slider"></span></label>
          </div>
        </div>
        <label>分享到期时间</label>
        <input type="date" id="lm-share-exp" value="${esc(state.expires_at)}" />
        <div class="field-hint">留空表示永久有效</div>
      ` : `
        <label style="margin-top:0">直连下载</label>
        <div class="copy-input-row">
          <input type="text" value="${esc(directUrl)}" readonly />
          <button type="button" class="btn" id="lm-copy-url">复制</button>
        </div>
        <div class="toggle-card">
          <div>
            <div class="toggle-card-title">直连链接</div>
            <div class="toggle-card-sub">关闭后直连地址立即失效</div>
          </div>
          <div class="toggle-right">
            <span class="badge ${state.direct_enabled ? 'badge-green' : 'badge-gray'}" id="lm-direct-badge">${state.direct_enabled ? '启用' : '关闭'}</span>
            <label class="ios-switch" style="margin:0"><input type="checkbox" id="lm-direct-sw" ${state.direct_enabled ? 'checked' : ''} /><span class="ios-slider"></span></label>
          </div>
        </div>
        <label>直连到期时间</label>
        <input type="date" id="lm-direct-exp" value="${esc(state.direct_expires_at)}" />
        <div class="field-hint">留空表示永久有效</div>
      `}
      <div class="small muted mt16">${expShareTxt} · ${expDirectTxt} · 访问 ${share.views || 0} 次 · 下载 ${share.downloads || 0} 次</div>
      <div class="modal-foot">
        <button type="button" class="btn btn-danger" id="lm-revoke">删除链接</button>
        <button type="button" class="btn" id="lm-qr">二维码</button>
        <button type="button" class="btn btn-primary" id="lm-save">完成</button>
      </div>`;

    body.querySelectorAll('[data-lmtab]').forEach((b) => {
      b.addEventListener('click', () => {
        if (b.disabled) return;
        syncInputs();
        tab = b.dataset.lmtab;
        render();
      });
    });
    body.querySelector('#lm-copy-url').onclick = () => copyText(tab === 'share' ? shareUrl : directUrl);
    const cpCode = body.querySelector('#lm-copy-code');
    if (cpCode) cpCode.onclick = () => {
      const v = body.querySelector('#lm-code').value.trim();
      if (!v) return toast('当前未设置提取码');
      copyText(v);
    };
    const swS = body.querySelector('#lm-share-sw');
    if (swS) swS.onchange = () => {
      state.share_enabled = swS.checked;
      const bg = body.querySelector('#lm-share-badge');
      bg.textContent = state.share_enabled ? '启用' : '关闭';
      bg.className = 'badge ' + (state.share_enabled ? 'badge-green' : 'badge-gray');
    };
    const swD = body.querySelector('#lm-direct-sw');
    if (swD) swD.onchange = () => {
      state.direct_enabled = swD.checked;
      const bg = body.querySelector('#lm-direct-badge');
      bg.textContent = state.direct_enabled ? '启用' : '关闭';
      bg.className = 'badge ' + (state.direct_enabled ? 'badge-green' : 'badge-gray');
    };
    body.querySelector('#lm-qr').onclick = () => {
      syncInputs();
      openShareResultModal(f, { ...share, passcode: state.passcode || null }, tab);
    };
    body.querySelector('#lm-revoke').onclick = async () => {
      try {
        await api(`/drive/shares/${share.id}`, { method: 'DELETE' });
        closeModal(); toast('已删除链接', 'success');
        await refreshCurrentFiles();
        if (ACTIVE_TAB === 'shares') await loadSharesPanel();
      } catch (e) { toast(e.message, 'error'); }
    };
    body.querySelector('#lm-save').onclick = async () => {
      syncInputs();
      const saveBtn = body.querySelector('#lm-save');
      saveBtn.disabled = true;
      try {
        await api(`/drive/shares/${share.id}`, {
          method: 'PUT',
          body: {
            passcode: state.passcode,
            share_enabled: state.share_enabled ? 1 : 0,
            direct_enabled: state.direct_enabled ? 1 : 0,
            expires_at: state.expires_at,
            direct_expires_at: state.direct_expires_at,
          },
        });
        closeModal();
        toast('链接设置已保存', 'success');
        await refreshCurrentFiles();
        if (ACTIVE_TAB === 'shares') await loadSharesPanel();
      } catch (e) {
        toast(e.message, 'error');
        saveBtn.disabled = false;
      }
    };
  };

  function syncInputs() {
    const c = m.querySelector('#lm-code');
    if (c) state.passcode = c.value.trim();
    const es = m.querySelector('#lm-share-exp');
    if (es) state.expires_at = es.value;
    const ed = m.querySelector('#lm-direct-exp');
    if (ed) state.direct_expires_at = ed.value;
  }

  render();
}

// ---------- 悬浮可拖拽上传任务管理器（支持分片、暂停、继续、筛选与批量操作） ----------
const UPLOAD_TASKS = [];
let UPLOAD_RUNNING = false;
let UPLOAD_FILTER = 'all';
let UPLOAD_SEQ = 1;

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

function bindUploadDrawer() {
  const drawer = document.getElementById('upload-drawer');
  const handle = document.getElementById('ud-drag-handle');
  const openBtn = document.getElementById('btn-open-uploads');
  const closeBtn = document.getElementById('ud-close');
  const filterSel = document.getElementById('ud-filter');
  const chkAll = document.getElementById('ud-select-all');

  if (closeBtn) closeBtn.onclick = () => { drawer.hidden = true; updateUploadBadge(); };
  if (openBtn) openBtn.onclick = () => { drawer.hidden = false; renderUploadDrawer(); };
  if (filterSel) filterSel.onchange = () => { UPLOAD_FILTER = filterSel.value; renderUploadDrawer(); };
  if (chkAll) chkAll.onchange = () => {
    filteredUploadTasks().forEach((t) => { t.checked = chkAll.checked; });
    renderUploadDrawer();
  };

  document.getElementById('ud-pause-all').onclick = () => {
    const targets = selectedOrAllTasks();
    targets.forEach((t) => pauseUploadTask(t));
    renderUploadDrawer();
  };
  document.getElementById('ud-start-all').onclick = () => {
    const targets = selectedOrAllTasks();
    targets.forEach((t) => {
      if (t.status === 'paused' || t.status === 'error') {
        t.status = 'waiting';
        t.error = '';
      }
    });
    renderUploadDrawer();
    pumpUploadQueue();
  };
  document.getElementById('ud-clear-all').onclick = () => {
    const targets = selectedOrAllTasks();
    targets.forEach((t) => removeUploadTask(t));
    renderUploadDrawer();
    if (!UPLOAD_TASKS.length) drawer.hidden = true;
  };

  // 拖拽悬浮窗
  if (handle && drawer) {
    let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      const r = drawer.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      drawer.style.right = 'auto';
      drawer.style.bottom = 'auto';
      drawer.style.left = ox + 'px';
      drawer.style.top = oy + 'px';
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const nx = Math.max(8, Math.min(window.innerWidth - drawer.offsetWidth - 8, ox + e.clientX - sx));
      const ny = Math.max(8, Math.min(window.innerHeight - 60, oy + e.clientY - sy));
      drawer.style.left = nx + 'px';
      drawer.style.top = ny + 'px';
    });
    document.addEventListener('mouseup', () => { dragging = false; });
  }
}

function filteredUploadTasks() {
  if (UPLOAD_FILTER === 'all') return UPLOAD_TASKS;
  if (UPLOAD_FILTER === 'uploading') return UPLOAD_TASKS.filter((t) => t.status === 'uploading' || t.status === 'waiting');
  return UPLOAD_TASKS.filter((t) => t.status === UPLOAD_FILTER);
}

function selectedOrAllTasks() {
  const list = filteredUploadTasks();
  const checked = list.filter((t) => t.checked);
  return checked.length ? checked : list;
}

function updateUploadBadge() {
  const doneCnt = UPLOAD_TASKS.filter((t) => t.status === 'done').length;
  const total = UPLOAD_TASKS.length;
  const counter = document.getElementById('ud-counter');
  if (counter) counter.textContent = `${doneCnt}/${total}`;
  const btn = document.getElementById('btn-open-uploads');
  const badge = document.getElementById('uploads-badge');
  if (badge) badge.textContent = `${doneCnt}/${total}`;
  if (btn) btn.hidden = total === 0;
}

function onPickFiles(e) {
  const list = Array.from(e.target.files || []);
  e.target.value = '';
  if (!list.length) return;
  const quota = STATE.data && STATE.data.quota;
  if (quota) {
    for (const file of list) {
      if (file.size > quota.max_file_mb * 1024 * 1024) {
        toast(`「${file.name}」超过单文件上限 ${fmtBytes(quota.max_file_mb * 1024 * 1024)}`, 'error');
        return;
      }
    }
  }
  const targetParent = STATE.category ? null : STATE.parentId;
  for (const file of list) {
    const totalParts = file.size > MULTIPART_THRESHOLD ? Math.ceil(file.size / MULTIPART_THRESHOLD) : 1;
    UPLOAD_TASKS.unshift({
      id: UPLOAD_SEQ++,
      file,
      parentId: targetParent,
      status: 'waiting', // waiting | uploading | paused | done | error
      loaded: 0,
      total: file.size,
      pct: 0,
      speed: 0,
      eta: '',
      chunkIdx: 0,
      chunkTotal: totalParts,
      checked: false,
      error: '',
      session: {},
      controller: null,
    });
  }
  document.getElementById('upload-drawer').hidden = false;
  renderUploadDrawer();
  pumpUploadQueue();
}

function pauseUploadTask(t) {
  if (t.status === 'waiting') {
    t.status = 'paused';
    t.speed = 0;
    t.eta = '';
  } else if (t.status === 'uploading' && t.controller) {
    t.controller.signal._paused = true;
    t.controller.abort();
  }
}

function removeUploadTask(t) {
  if (t.status === 'uploading' && t.controller) {
    t.controller.signal._paused = false;
    t.controller.abort();
  }
  abortMultipartSession(t.session);
  const idx = UPLOAD_TASKS.indexOf(t);
  if (idx >= 0) UPLOAD_TASKS.splice(idx, 1);
  updateUploadBadge();
}

async function pumpUploadQueue() {
  if (UPLOAD_RUNNING) return;
  UPLOAD_RUNNING = true;
  let anyDone = false;
  try {
    while (true) {
      const next = UPLOAD_TASKS.find((t) => t.status === 'waiting');
      if (!next) break;
      const ok = await executeUploadTask(next);
      if (ok) anyDone = true;
    }
  } finally {
    UPLOAD_RUNNING = false;
    if (anyDone) await refreshCurrentFiles();
  }
}

async function executeUploadTask(t) {
  t.status = 'uploading';
  t.error = '';
  const controller = new AbortController();
  t.controller = controller;
  const startTime = performance.now();
  let lastTime = startTime;
  let lastLoaded = t.loaded || 0;
  let smoothSpeed = 0;
  renderUploadDrawer();

  try {
    await uploadFile({
      file: t.file,
      parentId: t.parentId,
      signal: controller.signal,
      session: t.session,
      onChunk: (part, total) => {
        t.chunkIdx = part;
        t.chunkTotal = total;
        renderTaskDom(t);
      },
      onProgress: (loaded, total) => {
        if (t.status !== 'uploading') return;
        const now = performance.now();
        const dt = (now - lastTime) / 1000;
        if (dt >= 0.25 || loaded >= total) {
          const delta = Math.max(0, loaded - lastLoaded);
          if (dt > 0 && delta > 0) {
            const inst = delta / dt;
            smoothSpeed = smoothSpeed > 0 ? smoothSpeed * 0.65 + inst * 0.35 : inst;
          }
          lastTime = now;
          lastLoaded = loaded;
        }
        t.loaded = loaded;
        t.total = total;
        t.pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
        t.speed = smoothSpeed;
        t.eta = loaded >= total ? '处理中…' : (smoothSpeed > 0 ? fmtEta((total - loaded) / smoothSpeed) : '—');
        renderTaskDom(t);
      },
    });
    t.status = 'done';
    t.loaded = t.total;
    t.pct = 100;
    t.speed = 0;
    t.eta = '—';
    t.chunkIdx = t.chunkTotal;
    t.controller = null;
    renderUploadDrawer();
    return true;
  } catch (e) {
    t.controller = null;
    if (e && e.paused) {
      t.status = 'paused';
      t.speed = 0;
      t.eta = '—';
    } else if (e && e.aborted) {
      // 已被删除，不再处理
    } else {
      t.status = 'error';
      t.error = e.message || '上传失败';
      t.speed = 0;
      t.eta = '—';
      toast(`「${t.file.name}」${t.error}`, 'error');
    }
    renderUploadDrawer();
    return false;
  }
}

function statusPillInfo(t) {
  if (t.status === 'done') return { cls: 'done', text: '上传完成' };
  if (t.status === 'uploading') return { cls: 'uploading', text: '上传中' };
  if (t.status === 'paused') return { cls: 'paused', text: '已暂停' };
  if (t.status === 'error') return { cls: 'error', text: '失败：' + t.error };
  return { cls: 'waiting', text: '等待上传' };
}

function renderTaskDom(t) {
  const el = document.querySelector(`.ud-task[data-tid="${t.id}"]`);
  if (!el) return;
  const pill = statusPillInfo(t);
  el.querySelector('.ud-pill').className = 'ud-pill ' + pill.cls;
  el.querySelector('.ud-pill').textContent = pill.text;
  el.querySelector('.ud-chunk').textContent = `上传分片 ${Math.max(1, t.chunkIdx)}/${Math.max(1, t.chunkTotal)}`;
  el.querySelector('.ud-track').className = 'ud-track ' + t.status;
  el.querySelector('.ud-track > i').style.width = t.pct + '%';
  el.querySelector('.ud-pct').textContent = t.pct + '%';
  const speedTxt = t.status === 'uploading' && t.speed > 0 ? fmtBytes(t.speed) + '/s' : '—';
  const etaTxt = t.status === 'uploading' && t.eta ? t.eta : '—';
  el.querySelector('.ud-stats').innerHTML = `
    <span>已传 ${fmtBytes(t.loaded)} / ${fmtBytes(t.total)}</span>
    <span>速度 ${speedTxt}</span>
    <span>预计剩余 ${etaTxt}</span>`;
}

function renderUploadDrawer() {
  updateUploadBadge();
  const listEl = document.getElementById('ud-list');
  const chkAll = document.getElementById('ud-select-all');
  if (!listEl) return;
  const rows = filteredUploadTasks();
  if (chkAll) chkAll.checked = rows.length > 0 && rows.every((t) => t.checked);

  if (!rows.length) {
    listEl.innerHTML = '<div class="ud-empty">当前筛选条件下暂无上传任务</div>';
    return;
  }

  listEl.innerHTML = rows.map((t) => {
    const pill = statusPillInfo(t);
    const speedTxt = t.status === 'uploading' && t.speed > 0 ? fmtBytes(t.speed) + '/s' : '—';
    const etaTxt = t.status === 'uploading' && t.eta ? t.eta : '—';
    const canPause = t.status === 'uploading' || t.status === 'waiting';
    const canResume = t.status === 'paused' || t.status === 'error';
    return `<div class="ud-task" data-tid="${t.id}">
      <input type="checkbox" class="ud-task-chk" data-tid="${t.id}" ${t.checked ? 'checked' : ''} />
      <div class="ud-task-main">
        <div class="ud-task-top">
          <span class="ud-task-name" title="${esc(t.file.name)}">${esc(t.file.name)}</span>
          <div class="ud-task-btns">
            ${canPause ? `<button type="button" class="ud-icon-btn" data-tact="pause" title="暂停">⏸</button>` : ''}
            ${canResume ? `<button type="button" class="ud-icon-btn" data-tact="resume" title="继续">▶</button>` : ''}
            <button type="button" class="ud-icon-btn danger" data-tact="remove" title="删除任务">✕</button>
          </div>
        </div>
        <div class="ud-task-sub">
          <span class="ud-pill ${pill.cls}">${esc(pill.text)}</span>
          <span>${fmtBytes(t.total)}</span>
          <span class="ud-chunk">上传分片 ${Math.max(1, t.chunkIdx)}/${Math.max(1, t.chunkTotal)}</span>
        </div>
        <div class="ud-bar-row">
          <div class="ud-track ${t.status}"><i style="width:${t.pct}%"></i></div>
          <span class="ud-pct">${t.pct}%</span>
        </div>
        <div class="ud-stats">
          <span>已传 ${fmtBytes(t.loaded)} / ${fmtBytes(t.total)}</span>
          <span>速度 ${speedTxt}</span>
          <span>预计剩余 ${etaTxt}</span>
        </div>
      </div>
    </div>`;
  }).join('');

  listEl.querySelectorAll('.ud-task-chk').forEach((c) => {
    c.onchange = () => {
      const t = UPLOAD_TASKS.find((x) => x.id === Number(c.dataset.tid));
      if (t) t.checked = c.checked;
      if (chkAll) chkAll.checked = rows.every((x) => x.checked);
    };
  });
  listEl.querySelectorAll('[data-tact]').forEach((b) => {
    b.onclick = () => {
      const tid = Number(b.closest('.ud-task').dataset.tid);
      const t = UPLOAD_TASKS.find((x) => x.id === tid);
      if (!t) return;
      const act = b.dataset.tact;
      if (act === 'pause') { pauseUploadTask(t); renderUploadDrawer(); }
      else if (act === 'resume') { t.status = 'waiting'; t.error = ''; renderUploadDrawer(); pumpUploadQueue(); }
      else if (act === 'remove') {
        removeUploadTask(t);
        renderUploadDrawer();
        if (!UPLOAD_TASKS.length) document.getElementById('upload-drawer').hidden = true;
      }
    };
  });
}

// ---------- 文件常规操作（新建文件夹 / 重命名 / 删除 / 移动 / 批量操作） ----------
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
      closeModal(); toast('已重命名', 'success'); await refreshCurrentFiles();
    } catch (e) { toast(e.message, 'error'); }
  };
}

function deleteItem(f) {
  const m = openModal(`
    <h3>移入回收站</h3>
    <p>确定将 <strong>${esc(f.name)}</strong> 移入回收站吗？${
      f.kind === 'folder' ? '文件夹内的内容将一并移入，' : ''}随时可在「回收站」中还原或彻底删除。</p>
    <div class="modal-foot">
      <button class="btn" id="m-cancel">取消</button>
      <button class="btn btn-danger" id="m-ok">移入回收站</button>
    </div>`);
  m.querySelector('#m-cancel').onclick = closeModal;
  m.querySelector('#m-ok').onclick = async () => {
    try {
      const r = await api(`/drive/${f.id}`, { method: 'DELETE' });
      closeModal(); toast(`已移入回收站（${r.deleted} 项）`, 'success'); await refreshCurrentFiles();
    } catch (e) { toast(e.message, 'error'); }
  };
}

async function batchDeleteSelected() {
  const ids = [...SELECTED_IDS];
  if (!ids.length) return;
  const m = openModal(`
    <h3>批量移入回收站</h3>
    <p>确定将选中的 <strong>${ids.length}</strong> 个项目移入回收站吗？</p>
    <div class="modal-foot">
      <button class="btn" id="m-cancel">取消</button>
      <button class="btn btn-danger" id="m-ok">确认移入</button>
    </div>`);
  m.querySelector('#m-cancel').onclick = closeModal;
  m.querySelector('#m-ok').onclick = async () => {
    closeModal();
    for (const id of ids) {
      try { await api(`/drive/${id}`, { method: 'DELETE' }); } catch {}
    }
    SELECTED_IDS.clear();
    toast('已移入回收站', 'success');
    await refreshCurrentFiles();
  };
}

function batchMoveSelected() {
  const ids = [...SELECTED_IDS];
  if (!ids.length) return;
  openFolderPicker(`移动 ${ids.length} 个项目`, ids, async (targetParent) => {
    for (const id of ids) {
      try { await api(`/drive/${id}/move`, { method: 'POST', body: { parent_id: targetParent } }); } catch (e) { toast(e.message, 'error'); }
    }
    SELECTED_IDS.clear();
    toast('已移动', 'success');
    await refreshCurrentFiles();
  });
}

function moveItem(f) {
  openFolderPicker(`移动「${f.name}」`, [f.id], async (targetParent) => {
    await api(`/drive/${f.id}/move`, { method: 'POST', body: { parent_id: targetParent } });
    toast('已移动', 'success');
    await refreshCurrentFiles();
  });
}

function openFolderPicker(title, excludeIds, onConfirm) {
  let target = STATE.category ? null : STATE.parentId;
  const m = openModal(`
    <h3>${esc(title)}</h3>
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
    const folders = (r.folders || []).filter((x) => !excludeIds.includes(x.id));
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
    try { await onConfirm(target); closeModal(); }
    catch (e) { toast(e.message, 'error'); }
  };
  renderPicker(target);
}

// ---------- 一体化侧边面板：我的分享 / 历史文件 / 回收站 / 存储概览 / 账号与设置 ----------
function bindUnifiedPanels() {
  document.querySelectorAll('#side-nav .side-item').forEach((b) =>
    b.addEventListener('click', () => switchTab(b.dataset.tab))
  );
  document.getElementById('btn-refresh-shares')?.addEventListener('click', loadSharesPanel);
  document.getElementById('btn-refresh-versions')?.addEventListener('click', loadVersionsPanel);
  document.getElementById('btn-refresh-trash')?.addEventListener('click', loadTrashPanel);
  document.getElementById('btn-empty-trash')?.addEventListener('click', emptyTrash);
  document.getElementById('btn-refresh-overview')?.addEventListener('click', loadOverviewPanel);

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
          body: { current_password: curPwd, new_username: newUser, new_password: newPwd },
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
      } catch (err) { toast(err.message, 'error'); }
      finally { btn.disabled = false; }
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
        await refreshCurrentFiles();
        toast('系统配置已保存', 'success');
      } catch (err) { toast(err.message, 'error'); }
      finally { btn.disabled = false; }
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
      box.innerHTML = '<div class="empty"><div class="big">🔗</div>暂无分享记录，可在「全部文件」中点击文件选择分享或链接管理</div>';
      return;
    }
    box.innerHTML = `<div class="table-wrap"><table class="data">
      <thead><tr><th>文件 / 文件夹</th><th>分享状态</th><th>直连状态</th><th>访问 / 下载</th><th>操作</th></tr></thead>
      <tbody>${shares.map((s) => {
        const isFile = s.file_kind !== 'folder';
        const shareUrl = location.origin + '/s/' + s.token;
        const directUrl = `${location.origin}/d/${s.token}/${encodeURIComponent(s.file_name)}`;
        return `<tr>
          <td class="wrap"><strong>${esc(s.file_name)}</strong>${s.passcode ? ` <span class="badge badge-gray">码 ${esc(s.passcode)}</span>` : ''}</td>
          <td><span class="badge ${s.share_enabled !== 0 ? 'badge-green' : 'badge-gray'}">${s.share_enabled !== 0 ? '启用' : '关闭'}</span></td>
          <td>${isFile ? `<span class="badge ${s.direct_enabled !== 0 ? 'badge-green' : 'badge-gray'}">${s.direct_enabled !== 0 ? '启用' : '关闭'}</span>` : '<span class="muted">-</span>'}</td>
          <td>${s.views || 0} 次访问 · ${s.downloads || 0} 次下载</td>
          <td>
            <button type="button" class="btn-link" data-copy="${esc(shareUrl)}">复制分享链</button>
            ${isFile ? `<button type="button" class="btn-link" data-copy="${esc(directUrl)}">复制直链</button>` : ''}
            <button type="button" class="btn-link" data-manage="${s.file_id}" data-fname="${esc(s.file_name)}" data-fkind="${esc(s.file_kind)}">链接管理</button>
            <button type="button" class="btn-link danger" data-revoke="${s.id}">删除</button>
          </td>
        </tr>`;
      }).join('')}</tbody></table></div>`;

    box.querySelectorAll('[data-copy]').forEach((b) =>
      b.addEventListener('click', () => copyText(b.dataset.copy))
    );
    box.querySelectorAll('[data-manage]').forEach((b) =>
      b.addEventListener('click', () =>
        openLinkManageModal({ id: Number(b.dataset.manage), name: b.dataset.fname, kind: b.dataset.fkind })
      )
    );
    box.querySelectorAll('[data-revoke]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          await api(`/drive/shares/${b.dataset.revoke}`, { method: 'DELETE' });
          toast('已删除链接', 'success');
          await loadSharesPanel();
        } catch (err) { toast(err.message, 'error'); }
      })
    );
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

async function loadVersionsPanel() {
  const box = document.getElementById('versions-box');
  if (!box) return;
  box.innerHTML = '<div class="empty">加载中…</div>';
  try {
    const r = await api('/drive/versions');
    const list = r.versions || [];
    if (!list.length) {
      box.innerHTML = '<div class="empty"><div class="big">🗂️</div>暂无历史文件版本<br><span class="small muted">同目录上传同名文件时会自动保留旧版本</span></div>';
      return;
    }
    box.innerHTML = `<div class="table-wrap"><table class="data">
      <thead><tr><th>文件名</th><th>版本</th><th>大小</th><th>归档时间</th><th>操作</th></tr></thead>
      <tbody>${list.map((v) => `<tr>
        <td class="wrap"><strong>${esc(v.name)}</strong></td>
        <td><span class="badge badge-blue">v${v.version_no}</span></td>
        <td>${fmtBytes(v.size)}</td>
        <td>${fmtDate(v.created_at)}</td>
        <td>
          <button type="button" class="btn-link" data-vdl="${v.id}" data-vname="${esc(v.name)}">下载</button>
          ${v.current_name ? `<button type="button" class="btn-link" data-vrest="${v.id}">还原</button>` : ''}
          <button type="button" class="btn-link danger" data-vdel="${v.id}">彻底删除</button>
        </td>
      </tr>`).join('')}</tbody></table></div>`;

    box.querySelectorAll('[data-vdl]').forEach((b) =>
      b.addEventListener('click', () => authenticatedDownload(`${API}/drive/versions/${b.dataset.vdl}/download`, b.dataset.vname))
    );
    box.querySelectorAll('[data-vrest]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          await api(`/drive/versions/${b.dataset.vrest}/restore`, { method: 'POST' });
          toast('已还原历史版本', 'success');
          await loadVersionsPanel();
        } catch (e) { toast(e.message, 'error'); }
      })
    );
    box.querySelectorAll('[data-vdel]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          await api(`/drive/versions/${b.dataset.vdel}`, { method: 'DELETE' });
          toast('已彻底删除', 'success');
          await loadVersionsPanel();
          await refreshCurrentFiles();
        } catch (e) { toast(e.message, 'error'); }
      })
    );
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

async function loadTrashPanel() {
  const box = document.getElementById('trash-box');
  if (!box) return;
  box.innerHTML = '<div class="empty">加载中…</div>';
  try {
    const r = await api('/drive/trash');
    const items = r.items || [];
    if (!items.length) {
      box.innerHTML = '<div class="empty"><div class="big">🗑</div>回收站是空的</div>';
      return;
    }
    box.innerHTML = `<div class="table-wrap"><table class="data">
      <thead><tr><th>名称</th><th>大小</th><th>删除时间</th><th>操作</th></tr></thead>
      <tbody>${items.map((f) => {
        const fi = fileIcon(f.name, f.kind);
        return `<tr>
          <td class="wrap"><span style="margin-right:6px">${fi.icon}</span><strong>${esc(f.name)}</strong></td>
          <td>${f.kind === 'folder' ? '文件夹' : fmtBytes(f.size)}</td>
          <td>${fmtDate(f.deleted_at)}</td>
          <td>
            <button type="button" class="btn-link" data-rest="${f.id}">还原</button>
            <button type="button" class="btn-link danger" data-purge="${f.id}" data-name="${esc(f.name)}">彻底删除</button>
          </td>
        </tr>`;
      }).join('')}</tbody></table></div>`;

    box.querySelectorAll('[data-rest]').forEach((b) =>
      b.addEventListener('click', async () => {
        try {
          const res = await api(`/drive/trash/${b.dataset.rest}/restore`, { method: 'POST' });
          toast(`已还原「${res.name}」`, 'success');
          await loadTrashPanel();
          await refreshCurrentFiles();
        } catch (e) { toast(e.message, 'error'); }
      })
    );
    box.querySelectorAll('[data-purge]').forEach((b) =>
      b.addEventListener('click', async () => {
        const m = openModal(`
          <h3>彻底删除确认</h3>
          <p>确定彻底删除 <strong>${esc(b.dataset.name)}</strong> 吗？文件将从 R2 永久移除，不可恢复。</p>
          <div class="modal-foot">
            <button class="btn" id="m-cancel">取消</button>
            <button class="btn btn-danger" id="m-ok">彻底删除</button>
          </div>`);
        m.querySelector('#m-cancel').onclick = closeModal;
        m.querySelector('#m-ok').onclick = async () => {
          try {
            await api(`/drive/trash/${b.dataset.purge}`, { method: 'DELETE' });
            closeModal(); toast('已彻底删除', 'success');
            await loadTrashPanel();
            await refreshCurrentFiles();
          } catch (e) { toast(e.message, 'error'); }
        };
      })
    );
  } catch (e) {
    box.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

async function emptyTrash() {
  const m = openModal(`
    <h3>清空回收站</h3>
    <p>确定彻底清空回收站中的所有文件与文件夹吗？操作不可恢复。</p>
    <div class="modal-foot">
      <button class="btn" id="m-cancel">取消</button>
      <button class="btn btn-danger" id="m-ok">确认清空</button>
    </div>`);
  m.querySelector('#m-cancel').onclick = closeModal;
  m.querySelector('#m-ok').onclick = async () => {
    try {
      const r = await api('/drive/trash/empty', { method: 'POST' });
      closeModal(); toast(`已清空 ${r.purged} 项`, 'success');
      await loadTrashPanel();
      await refreshCurrentFiles();
    } catch (e) { toast(e.message, 'error'); }
  };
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
          <div class="label">单文件上传上限</div>
          <div class="value">${fmtBytes(q.max_file_mb * 1024 * 1024)}</div>
          <div class="sub">&gt; 10 MB 自动 R2 分片直传</div>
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
