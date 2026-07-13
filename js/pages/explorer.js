import { api } from '../api.js';
import { store } from '../state.js';
import {
  icon,
  escapeHtml,
  formatBytes,
  formatDateTime,
  uid,
  getErrorMessage,
  joinPath,
} from '../utils.js';
import { router } from '../router.js';
import { openModal, closeModal, confirmModal } from '../components/modal.js';
import { toast } from '../components/toast.js';
import { t } from '../i18n.js';

const DEMO_LIBRARY = Object.freeze({
  'Team Drive': {
    '': [
      { Name: 'Projects', Path: 'Projects', IsDir: true, Size: -1, ModTime: '2026-07-11T08:20:00Z', MimeType: 'inode/directory' },
      { Name: 'Reports', Path: 'Reports', IsDir: true, Size: -1, ModTime: '2026-07-10T12:05:00Z', MimeType: 'inode/directory' },
      { Name: 'brand-guidelines.pdf', Path: 'brand-guidelines.pdf', IsDir: false, Size: 18_734_221, ModTime: '2026-07-09T03:42:00Z', MimeType: 'application/pdf' },
      { Name: 'launch-plan.docx', Path: 'launch-plan.docx', IsDir: false, Size: 2_486_304, ModTime: '2026-07-08T16:10:00Z', MimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
      { Name: 'team-photo.webp', Path: 'team-photo.webp', IsDir: false, Size: 6_913_240, ModTime: '2026-07-07T09:22:00Z', MimeType: 'image/webp' },
    ],
    Projects: [
      { Name: 'Aurora', Path: 'Projects/Aurora', IsDir: true, Size: -1, ModTime: '2026-07-11T08:20:00Z', MimeType: 'inode/directory' },
      { Name: 'Nimbus', Path: 'Projects/Nimbus', IsDir: true, Size: -1, ModTime: '2026-07-06T14:08:00Z', MimeType: 'inode/directory' },
      { Name: 'roadmap.xlsx', Path: 'Projects/roadmap.xlsx', IsDir: false, Size: 934_824, ModTime: '2026-07-10T07:12:00Z', MimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    ],
    Reports: [
      { Name: '2026-Q2.pdf', Path: 'Reports/2026-Q2.pdf', IsDir: false, Size: 8_241_901, ModTime: '2026-07-02T04:45:00Z', MimeType: 'application/pdf' },
      { Name: 'usage.csv', Path: 'Reports/usage.csv', IsDir: false, Size: 384_005, ModTime: '2026-07-02T04:43:00Z', MimeType: 'text/csv' },
    ],
  },
  'Archive S3': {
    '': [
      { Name: '2025', Path: '2025', IsDir: true, Size: -1, ModTime: '2026-01-05T10:30:00Z', MimeType: 'inode/directory' },
      { Name: 'Media', Path: 'Media', IsDir: true, Size: -1, ModTime: '2026-07-09T11:10:00Z', MimeType: 'inode/directory' },
      { Name: 'manifest.json', Path: 'manifest.json', IsDir: false, Size: 82_415, ModTime: '2026-07-11T02:15:00Z', MimeType: 'application/json' },
      { Name: 'legal-hold.txt', Path: 'legal-hold.txt', IsDir: false, Size: 12_804, ModTime: '2026-06-28T03:12:00Z', MimeType: 'text/plain' },
    ],
    Media: [
      { Name: 'Campaign', Path: 'Media/Campaign', IsDir: true, Size: -1, ModTime: '2026-07-08T09:10:00Z', MimeType: 'inode/directory' },
      { Name: 'product-reel.mp4', Path: 'Media/product-reel.mp4', IsDir: false, Size: 1_482_336_992, ModTime: '2026-07-09T11:10:00Z', MimeType: 'video/mp4' },
    ],
    '2025': [],
  },
});

const ownedModalIds = new Set();

function createPanel(id) {
  return {
    id,
    remote: '',
    path: '',
    items: [],
    loading: false,
    error: '',
    query: '',
    sort: 'name:asc',
    view: 'list',
    selectedPath: '',
    requestToken: 0,
  };
}

const state = {
  root: null,
  mode: 'loading',
  loading: true,
  refreshing: false,
  connectionError: '',
  remotes: [],
  panels: [createPanel('left'), createPanel('right')],
  activePanel: 0,
  context: null,
  busy: false,
  busyToken: 0,
  mountEpoch: 0,
  refreshToken: 0,
  initialToken: 0,
};

function tr(key, zh, en = zh) {
  try {
    const translated = t(key);
    if (translated && translated !== key) return translated;
    const language = store.getState?.()?.settings?.language || document.documentElement.lang || 'zh';
    return String(language).toLowerCase().startsWith('en') ? en : zh;
  } catch {
    return zh;
  }
}

function svg(name, size = 18) {
  try {
    return icon(name, size) || '';
  } catch {
    return '';
  }
}

function encode(value) {
  return escapeHtml(encodeURIComponent(String(value || '')));
}

function decode(value) {
  try {
    return decodeURIComponent(value || '');
  } catch {
    return value || '';
  }
}

function fsName(remote) {
  const name = String(remote || '').trim();
  return name.endsWith(':') ? name : `${name}:`;
}

function normalizePath(path) {
  return String(path || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

function itemPath(panel, item) {
  return normalizePath(item.Path || item.path || joinPath(panel.path, item.Name || item.name || ''));
}

function normalizeItem(panel, item = {}) {
  const path = itemPath(panel, item);
  const name = item.Name || item.name || path.split('/').pop() || path;
  return {
    ...item,
    name,
    path,
    isDir: Boolean(item.IsDir ?? item.isDir),
    size: Number(item.Size ?? item.size ?? 0),
    modTime: item.ModTime || item.modTime || item.modified || '',
    mimeType: item.MimeType || item.mimeType || '',
    hashes: item.Hashes || item.hashes || {},
    id: item.ID || item.Id || item.id || path,
  };
}

function demoItems(remote, path) {
  return (DEMO_LIBRARY[remote]?.[normalizePath(path)] || []).map((item) => ({ ...item }));
}

function getSeedRemote() {
  try {
    return store.getState?.()?.explorerSeed?.remote || '';
  } catch {
    return '';
  }
}

function setConnection(connected, detail = '') {
  try {
    store.set('connection', { connected, checkedAt: Date.now(), detail });
  } catch {
    // Explorer keeps its own visible connection state.
  }
}

function beginBusy(epoch = state.mountEpoch) {
  if (!state.root || epoch !== state.mountEpoch || state.busy) return 0;
  state.busy = true;
  state.busyToken += 1;
  renderIntoRoot();
  return state.busyToken;
}

function isBusyCurrent(token, epoch = state.mountEpoch) {
  return Boolean(state.root && token === state.busyToken && epoch === state.mountEpoch);
}

function endBusy(token) {
  if (!token || token !== state.busyToken) return;
  state.busy = false;
  renderIntoRoot();
}

function cancelBusy() {
  state.busyToken += 1;
  state.busy = false;
}

function closeOwnedModals() {
  [...ownedModalIds].forEach((id) => closeModal(id, false));
  ownedModalIds.clear();
}

async function confirmOwned(options) {
  const id = uid('explorer-confirm');
  ownedModalIds.add(id);
  try {
    return await confirmModal({ ...options, id });
  } finally {
    ownedModalIds.delete(id);
  }
}

function sortedItems(panel) {
  const query = panel.query.trim().toLowerCase();
  const [key, direction] = panel.sort.split(':');
  const factor = direction === 'desc' ? -1 : 1;
  return panel.items
    .map((item) => normalizeItem(panel, item))
    .filter((item) => !query || item.name.toLowerCase().includes(query))
    .sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      let comparison = 0;
      if (key === 'size') comparison = a.size - b.size;
      else if (key === 'modified') comparison = new Date(a.modTime || 0) - new Date(b.modTime || 0);
      else comparison = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      return comparison * factor;
    });
}

function selectedItem(panelIndex = state.activePanel) {
  const panel = state.panels[panelIndex];
  if (!panel?.selectedPath) return null;
  return panel.items.map((item) => normalizeItem(panel, item)).find((item) => item.path === panel.selectedPath) || null;
}

function fileIcon(item) {
  if (item.isDir) return 'folder';
  if (item.mimeType?.startsWith('image/')) return 'image';
  if (item.mimeType?.startsWith('text/') || /\.(md|txt|csv|json|xml|ya?ml)$/i.test(item.name)) return 'file-text';
  return 'file';
}

function breadcrumb(panel, panelIndex) {
  const segments = normalizePath(panel.path).split('/').filter(Boolean);
  const crumbs = [`<button type="button" data-action="breadcrumb" data-panel="${panelIndex}" data-path="" aria-label="${tr('explorer.remoteRoot', '远程根目录', 'Remote root')}">${svg('hard-drive', 15)}<span>${escapeHtml(panel.remote || tr('explorer.selectRemote', '选择网盘', 'Select remote'))}</span></button>`];
  let current = '';
  segments.forEach((segment) => {
    current = normalizePath(joinPath(current, segment));
    crumbs.push(`<span class="breadcrumb-separator" aria-hidden="true">${svg('chevron-right', 13)}</span><button type="button" data-action="breadcrumb" data-panel="${panelIndex}" data-path="${encode(current)}">${escapeHtml(segment)}</button>`);
  });
  return `<nav class="explorer-breadcrumb" aria-label="${tr('explorer.breadcrumb', '当前路径', 'Current path')}">${crumbs.join('')}</nav>`;
}

function panelEmpty(panel, panelIndex, visibleCount) {
  if (panel.query && panel.items.length && visibleCount === 0) {
    return `<div class="empty-state empty-state-compact"><span class="empty-state-icon">${svg('search', 24)}</span><h3>${tr('explorer.noMatches', '没有匹配的项目', 'No matching items')}</h3><button class="btn btn-secondary btn-sm" type="button" data-action="clear-search" data-panel="${panelIndex}">${tr('actions.clearSearch', '清除搜索', 'Clear search')}</button></div>`;
  }
  return `<div class="empty-state empty-state-compact"><span class="empty-state-icon">${svg('folder', 25)}</span><h3>${tr('explorer.emptyFolder', '此文件夹为空', 'This folder is empty')}</h3>${state.mode === 'live' ? `<div class="empty-state-actions"><button class="btn btn-secondary btn-sm" type="button" data-action="mkdir" data-panel="${panelIndex}" ${state.busy ? 'disabled' : ''}>${svg('folder-plus', 16)}<span>${tr('explorer.newFolder', '新建文件夹', 'New folder')}</span></button><button class="btn btn-primary btn-sm" type="button" data-action="upload" data-panel="${panelIndex}" ${state.busy ? 'disabled' : ''}>${svg('upload', 16)}<span>${tr('actions.upload', '上传', 'Upload')}</span></button></div>` : ''}</div>`;
}

function listView(panel, panelIndex, items) {
  if (!items.length) return panelEmpty(panel, panelIndex, items.length);
  return `<div class="table-wrap explorer-table-wrap"><table class="explorer-table"><thead><tr><th>${tr('common.name', '名称', 'Name')}</th><th>${tr('common.size', '大小', 'Size')}</th><th>${tr('common.modified', '修改时间', 'Modified')}</th><th><span class="sr-only">${tr('common.actions', '操作', 'Actions')}</span></th></tr></thead><tbody>${items.map((item) => {
    const selected = panel.selectedPath === item.path;
    return `<tr class="explorer-row ${selected ? 'is-selected' : ''}" tabindex="0" draggable="true" aria-selected="${selected}" data-item-path="${encode(item.path)}" data-panel="${panelIndex}">
      <td><span class="file-cell"><span class="file-icon ${item.isDir ? 'file-icon-folder' : ''}" aria-hidden="true">${svg(fileIcon(item), 18)}</span><span><strong title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong><small>${escapeHtml(item.mimeType || (item.isDir ? tr('common.folder', '文件夹', 'Folder') : tr('common.file', '文件', 'File')))}</small></span></span></td>
      <td class="tabular">${item.isDir ? '—' : formatBytes(item.size)}</td>
      <td><time datetime="${escapeHtml(item.modTime)}">${item.modTime ? formatDateTime(item.modTime) : '—'}</time></td>
      <td><button class="btn btn-ghost btn-icon" type="button" data-action="item-menu" data-panel="${panelIndex}" data-path="${encode(item.path)}" aria-label="${escapeHtml(`${tr('common.actions', '操作', 'Actions')} ${item.name}`)}" title="${tr('common.actions', '操作', 'Actions')}">${svg('ellipsis', 17)}</button></td>
    </tr>`;
  }).join('')}</tbody></table></div>`;
}

function gridView(panel, panelIndex, items) {
  if (!items.length) return panelEmpty(panel, panelIndex, items.length);
  return `<div class="explorer-file-grid">${items.map((item) => {
    const selected = panel.selectedPath === item.path;
    return `<article class="file-tile ${selected ? 'is-selected' : ''}" draggable="true" data-item-path="${encode(item.path)}" data-panel="${panelIndex}">
      <button class="file-tile-main" type="button" data-action="select-item" data-panel="${panelIndex}" data-path="${encode(item.path)}" aria-pressed="${selected}"><span class="file-tile-icon ${item.isDir ? 'file-icon-folder' : ''}" aria-hidden="true">${svg(fileIcon(item), 28)}</span><strong title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong><span>${item.isDir ? tr('common.folder', '文件夹', 'Folder') : formatBytes(item.size)}</span></button>
      <button class="btn btn-ghost btn-icon file-tile-menu" type="button" data-action="item-menu" data-panel="${panelIndex}" data-path="${encode(item.path)}" aria-label="${escapeHtml(`${tr('common.actions', '操作', 'Actions')} ${item.name}`)}">${svg('ellipsis', 16)}</button>
    </article>`;
  }).join('')}</div>`;
}

function panelContent(panel, panelIndex) {
  if (panel.loading) return `<div class="explorer-loading" aria-busy="true" aria-label="${tr('common.loading', '正在加载', 'Loading')}"><span class="skeleton skeleton-row"></span><span class="skeleton skeleton-row"></span><span class="skeleton skeleton-row"></span><span class="skeleton skeleton-row"></span></div>`;
  if (panel.error) return `<div class="empty-state empty-state-compact explorer-error" role="alert"><span class="empty-state-icon">${svg('circle-alert', 24)}</span><h3>${tr('explorer.folderLoadFailed', '无法读取此路径', 'Unable to read this path')}</h3><p>${escapeHtml(panel.error)}</p><button class="btn btn-secondary btn-sm" type="button" data-action="refresh-panel" data-panel="${panelIndex}">${svg('refresh-cw', 16)}<span>${tr('actions.retry', '重试', 'Retry')}</span></button></div>`;
  const items = sortedItems(panel);
  return panel.view === 'grid' ? gridView(panel, panelIndex, items) : listView(panel, panelIndex, items);
}

function panelView(panel, panelIndex) {
  const remoteOptions = state.remotes.map((remote) => `<option value="${escapeHtml(remote)}" ${remote === panel.remote ? 'selected' : ''}>${escapeHtml(remote)}</option>`).join('');
  return `<section class="explorer-pane ${state.activePanel === panelIndex ? 'is-active' : ''}" data-panel-pane="${panelIndex}" aria-label="${panelIndex === 0 ? tr('explorer.leftPanel', '左侧文件面板', 'Left file panel') : tr('explorer.rightPanel', '右侧文件面板', 'Right file panel')}">
    <div class="explorer-pane-header">
      <label class="remote-select"><span class="sr-only">${tr('explorer.remote', '远程存储', 'Remote')}</span>${svg('cloud', 17)}<select data-panel-remote data-panel="${panelIndex}">${remoteOptions}</select></label>
      ${breadcrumb(panel, panelIndex)}
    </div>

    <div class="explorer-toolbar">
      <label class="search-field explorer-search">${svg('search', 16)}<span class="sr-only">${tr('explorer.search', '搜索当前目录', 'Search current folder')}</span><input type="search" value="${escapeHtml(panel.query)}" placeholder="${tr('explorer.searchPlaceholder', '搜索当前目录', 'Search this folder')}" data-panel-search data-panel="${panelIndex}"></label>
      <select class="sort-select" data-panel-sort data-panel="${panelIndex}" aria-label="${tr('explorer.sort', '排序', 'Sort')}"><option value="name:asc" ${panel.sort === 'name:asc' ? 'selected' : ''}>${tr('explorer.nameAsc', '名称 A–Z', 'Name A–Z')}</option><option value="name:desc" ${panel.sort === 'name:desc' ? 'selected' : ''}>${tr('explorer.nameDesc', '名称 Z–A', 'Name Z–A')}</option><option value="size:desc" ${panel.sort === 'size:desc' ? 'selected' : ''}>${tr('explorer.sizeDesc', '大小：大到小', 'Size: largest')}</option><option value="modified:desc" ${panel.sort === 'modified:desc' ? 'selected' : ''}>${tr('explorer.newest', '修改时间：最新', 'Modified: newest')}</option></select>
      <div class="segmented-control" aria-label="${tr('explorer.viewMode', '视图模式', 'View mode')}"><button type="button" data-action="set-view" data-view="list" data-panel="${panelIndex}" aria-pressed="${panel.view === 'list'}" title="${tr('explorer.listView', '列表视图', 'List view')}">${svg('list', 17)}</button><button type="button" data-action="set-view" data-view="grid" data-panel="${panelIndex}" aria-pressed="${panel.view === 'grid'}" title="${tr('explorer.gridView', '网格视图', 'Grid view')}">${svg('grid-2x2', 17)}</button></div>
      <button class="btn btn-ghost btn-icon" type="button" data-action="refresh-panel" data-panel="${panelIndex}" title="${tr('actions.refresh', '刷新', 'Refresh')}" aria-label="${tr('actions.refresh', '刷新', 'Refresh')}">${svg('refresh-cw', 17)}</button>
      <button class="btn btn-secondary btn-icon" type="button" data-action="mkdir" data-panel="${panelIndex}" title="${tr('explorer.newFolder', '新建文件夹', 'New folder')}" aria-label="${tr('explorer.newFolder', '新建文件夹', 'New folder')}" ${state.mode !== 'live' || state.busy ? 'disabled' : ''}>${svg('folder-plus', 17)}</button>
      <button class="btn btn-primary btn-sm" type="button" data-action="upload" data-panel="${panelIndex}" ${state.mode !== 'live' || state.busy ? 'disabled' : ''}>${svg('upload', 16)}<span>${tr('actions.upload', '上传', 'Upload')}</span></button>
      <input class="sr-only" type="file" multiple data-upload-input data-panel="${panelIndex}" tabindex="-1">
    </div>

    <div class="explorer-dropzone" data-dropzone="${panelIndex}" data-panel="${panelIndex}">
      <div class="dropzone-overlay" aria-hidden="true">${svg('copy', 22)}<strong>${tr('explorer.dropHere', '放到此面板', 'Drop in this panel')}</strong></div>
      ${panelContent(panel, panelIndex)}
    </div>
    <footer class="explorer-pane-footer"><span>${panel.items.length} ${tr('explorer.items', '个项目', 'items')}</span><span>${panel.query ? `${sortedItems(panel).length} ${tr('explorer.matches', '个匹配', 'matches')}` : escapeHtml(panel.path || '/')}</span></footer>
  </section>`;
}

function contextMenu() {
  if (!state.context) return '';
  const panel = state.panels[state.context.panel];
  const item = panel?.items.map((entry) => normalizeItem(panel, entry)).find((entry) => entry.path === state.context.path);
  if (!item) return '';
  const disabled = state.mode !== 'live' || state.busy;
  return `<div class="context-menu" data-context-menu role="menu" style="left:${Math.max(8, state.context.x)}px;top:${Math.max(8, state.context.y)}px">
    ${item.isDir ? `<button type="button" role="menuitem" data-context-action="open">${svg('folder', 16)}<span>${tr('actions.open', '打开', 'Open')}</span></button>` : ''}
    <button type="button" role="menuitem" data-context-action="copy" ${disabled ? 'disabled' : ''}>${svg('copy', 16)}<span>${tr('actions.copyToOther', '复制到另一面板', 'Copy to other panel')}</span></button>
    <button type="button" role="menuitem" data-context-action="move" ${disabled ? 'disabled' : ''}>${svg('move-right', 16)}<span>${tr('actions.moveToOther', '移动到另一面板', 'Move to other panel')}</span></button>
    <span class="context-menu-separator" role="separator"></span>
    ${!item.isDir ? `<button type="button" role="menuitem" data-context-action="public-link" ${disabled ? 'disabled' : ''}>${svg('link', 16)}<span>${tr('explorer.publicLink', '复制公开链接', 'Copy public link')}</span></button><button type="button" role="menuitem" data-context-action="download" ${disabled ? 'disabled' : ''}>${svg('download', 16)}<span>${tr('actions.download', '下载', 'Download')}</span></button>` : ''}
    <button type="button" role="menuitem" data-context-action="rename" ${disabled || item.isDir ? 'disabled' : ''}>${svg('pencil', 16)}<span>${tr('actions.rename', '重命名', 'Rename')}</span></button>
    <button class="context-danger" type="button" role="menuitem" data-context-action="delete" ${disabled ? 'disabled' : ''}>${svg('trash-2', 16)}<span>${tr('actions.delete', '删除', 'Delete')}</span></button>
  </div>`;
}

function detailsPanel() {
  const panel = state.panels[state.activePanel];
  const item = selectedItem();
  if (!item) {
    return `<aside class="explorer-inspector explorer-inspector-empty"><span class="inspector-icon" aria-hidden="true">${svg('eye', 21)}</span><div><strong>${tr('explorer.details', '文件详情', 'File details')}</strong><span>${tr('explorer.noSelection', '未选择项目', 'No item selected')}</span></div></aside>`;
  }
  const disabled = state.mode !== 'live' || state.busy;
  return `<aside class="explorer-inspector">
    <span class="inspector-file-icon ${item.isDir ? 'file-icon-folder' : ''}" aria-hidden="true">${svg(fileIcon(item), 24)}</span>
    <div class="inspector-identity"><strong title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</strong><span>${escapeHtml(panel.remote)}:${escapeHtml(item.path)}</span></div>
    <dl class="inspector-meta"><div><dt>${tr('common.type', '类型', 'Type')}</dt><dd>${escapeHtml(item.mimeType || (item.isDir ? tr('common.folder', '文件夹', 'Folder') : tr('common.file', '文件', 'File')))}</dd></div><div><dt>${tr('common.size', '大小', 'Size')}</dt><dd>${item.isDir ? '—' : formatBytes(item.size)}</dd></div><div><dt>${tr('common.modified', '修改时间', 'Modified')}</dt><dd>${item.modTime ? formatDateTime(item.modTime) : '—'}</dd></div></dl>
    <div class="inspector-actions">
      ${item.isDir ? `<button class="btn btn-secondary btn-sm" type="button" data-action="open-selected">${svg('folder', 16)}<span>${tr('actions.open', '打开', 'Open')}</span></button><button class="btn btn-secondary btn-sm" type="button" data-action="copy-selected" ${disabled ? 'disabled' : ''}>${svg('copy', 16)}<span>${tr('actions.copy', '复制', 'Copy')}</span></button><button class="btn btn-secondary btn-sm" type="button" data-action="move-selected" ${disabled ? 'disabled' : ''}>${svg('move-right', 16)}<span>${tr('actions.move', '移动', 'Move')}</span></button>` : `<button class="btn btn-secondary btn-sm" type="button" data-action="copy-selected" ${disabled ? 'disabled' : ''}>${svg('copy', 16)}<span>${tr('actions.copy', '复制', 'Copy')}</span></button><button class="btn btn-secondary btn-sm" type="button" data-action="move-selected" ${disabled ? 'disabled' : ''}>${svg('move-right', 16)}<span>${tr('actions.move', '移动', 'Move')}</span></button><button class="btn btn-ghost btn-icon" type="button" data-action="download-selected" title="${tr('actions.download', '下载', 'Download')}" aria-label="${tr('actions.download', '下载', 'Download')}" ${disabled ? 'disabled' : ''}>${svg('download', 16)}</button><button class="btn btn-ghost btn-icon" type="button" data-action="link-selected" title="${tr('explorer.publicLink', '复制公开链接', 'Copy public link')}" aria-label="${tr('explorer.publicLink', '复制公开链接', 'Copy public link')}" ${disabled ? 'disabled' : ''}>${svg('link', 16)}</button>`}
      <button class="btn btn-danger-ghost btn-icon" type="button" data-action="delete-selected" title="${tr('actions.delete', '删除', 'Delete')}" aria-label="${tr('actions.delete', '删除', 'Delete')}" ${disabled ? 'disabled' : ''}>${svg('trash-2', 16)}</button>
    </div>
  </aside>`;
}

function skeletonView() {
  return `<section class="page-stack explorer-page" data-page="explorer" aria-busy="true"><div class="page-toolbar"><div><span class="skeleton skeleton-text"></span><span class="skeleton skeleton-heading"></span></div><span class="skeleton skeleton-button"></span></div><div class="explorer-layout"><span class="skeleton skeleton-panel"></span><span class="skeleton skeleton-panel"></span></div></section>`;
}

function renderView() {
  if (state.loading) return skeletonView();
  const offlineNotice = state.mode === 'demo' ? `<div class="alert alert-warning explorer-notice" role="status">${svg('info', 18)}<div><strong>${tr('common.demoMode', '演示模式', 'Demo mode')}</strong><p>${tr('explorer.demoNotice', '当前显示只读演示文件。浏览和筛选可用，上传、移动和删除不会发送到 Rclone。', 'Read-only demo files are shown. Browsing and filtering work; uploads, moves, and deletes are not sent to Rclone.')}</p></div><button class="btn btn-secondary btn-sm" type="button" data-action="reconnect">${svg('refresh-cw', 16)}<span>${tr('actions.reconnect', '重新连接', 'Reconnect')}</span></button></div>` : '';
  if (!state.remotes.length && state.mode === 'live') {
    return `<section class="page-stack explorer-page" data-page="explorer"><div class="page-toolbar"><div><p class="page-kicker">${tr('explorer.kicker', '双面板文件管理', 'Dual-pane file manager')}</p><h2>${tr('explorer.title', '文件浏览器', 'File explorer')}</h2></div></div><div class="empty-state"><span class="empty-state-icon">${svg('hard-drive', 28)}</span><h3>${tr('explorer.noRemotes', '没有可浏览的网盘', 'No remotes to browse')}</h3><p>${tr('explorer.noRemotesHint', '先添加一个 Rclone remote。', 'Add an Rclone remote first.')}</p><button class="btn btn-primary" type="button" data-action="manage-remotes">${svg('plus', 17)}<span>${tr('remotes.add', '添加网盘', 'Add remote')}</span></button></div></section>`;
  }

  return `<section class="page-stack explorer-page" data-page="explorer" data-mode="${state.mode}">
    <div class="page-toolbar">
      <div><p class="page-kicker">${tr('explorer.kicker', '双面板文件管理', 'Dual-pane file manager')}</p><h2>${tr('explorer.title', '文件浏览器', 'File explorer')}</h2></div>
      <div class="toolbar-actions"><span class="connection-pill ${state.mode === 'live' ? 'connected' : 'disconnected'}">${state.mode === 'live' ? svg('wifi', 15) : svg('wifi-off', 15)}<span>${state.mode === 'live' ? tr('common.connected', '已连接', 'Connected') : 'DEMO'}</span></span><button class="btn btn-secondary" type="button" data-action="refresh-all" ${state.refreshing ? 'disabled' : ''}>${svg('refresh-cw', 17)}<span>${state.refreshing ? tr('actions.refreshing', '刷新中', 'Refreshing') : tr('actions.refresh', '刷新', 'Refresh')}</span></button></div>
    </div>
    ${offlineNotice}
    <div class="explorer-layout">${panelView(state.panels[0], 0)}${panelView(state.panels[1], 1)}</div>
    ${detailsPanel()}
    ${contextMenu()}
  </section>`;
}

function renderIntoRoot() {
  if (state.root) state.root.innerHTML = renderView();
}

async function loadPanel(panelIndex, { renderLoading = true } = {}) {
  const panel = state.panels[panelIndex];
  const token = ++panel.requestToken;
  panel.loading = true;
  panel.error = '';
  if (renderLoading) renderIntoRoot();

  if (state.mode === 'demo') {
    panel.items = demoItems(panel.remote, panel.path);
    panel.loading = false;
    panel.selectedPath = '';
    if (token === panel.requestToken) renderIntoRoot();
    return;
  }

  if (!panel.remote) {
    panel.items = [];
    panel.loading = false;
    renderIntoRoot();
    return;
  }

  try {
    const response = await api.list(fsName(panel.remote), normalizePath(panel.path), {});
    if (token !== panel.requestToken) return;
    panel.items = Array.isArray(response) ? response : Array.isArray(response?.list) ? response.list : [];
    panel.error = '';
    panel.selectedPath = '';
  } catch (error) {
    if (token !== panel.requestToken) return;
    panel.items = [];
    panel.error = getErrorMessage(error);
  } finally {
    if (token === panel.requestToken) {
      panel.loading = false;
      renderIntoRoot();
    }
  }
}

async function loadExplorer() {
  const token = ++state.initialToken;
  state.loading = true;
  renderIntoRoot();
  try {
    const connection = await api.checkConnection({ persist: false });
    if (connection === false || connection?.connected === false || connection?.ok === false) throw new Error(tr('explorer.connectionRejected', 'Rclone RC 未响应连接检查', 'Rclone RC did not accept the connection check'));
    if (token !== state.initialToken) return;
    const response = await api.listRemotes({ persist: false });
    if (token !== state.initialToken) return;
    state.mode = 'live';
    state.connectionError = '';
    state.remotes = Array.isArray(response) ? response.map(String) : Array.isArray(response?.remotes) ? response.remotes.map(String) : [];
    store.set('version', connection);
    store.set('remotes', state.remotes);
    setConnection(true);
  } catch (error) {
    if (token !== state.initialToken) return;
    state.mode = 'demo';
    state.connectionError = getErrorMessage(error);
    state.remotes = Object.keys(DEMO_LIBRARY);
    setConnection(false, state.connectionError);
  }

  const seed = getSeedRemote();
  const leftRemote = state.remotes.includes(seed) ? seed : state.remotes[0] || '';
  const rightRemote = state.remotes.find((remote) => remote !== leftRemote) || leftRemote;
  state.panels = [createPanel('left'), createPanel('right')];
  state.panels[0].remote = leftRemote;
  state.panels[1].remote = rightRemote;
  state.loading = false;
  renderIntoRoot();
  await Promise.all([loadPanel(0), loadPanel(1)]);
}

function ensureLive() {
  if (state.mode === 'live') return true;
  toast.warning(tr('common.demoReadonly', '演示数据为只读，未向 Rclone 发送请求。', 'Demo data is read-only; no request was sent to Rclone.'));
  return false;
}

function findItem(panelIndex, path) {
  const panel = state.panels[panelIndex];
  return panel?.items.map((entry) => normalizeItem(panel, entry)).find((entry) => entry.path === path) || null;
}

function selectItem(panelIndex, path) {
  state.activePanel = panelIndex;
  state.panels[panelIndex].selectedPath = path;
  state.context = null;
  renderIntoRoot();
}

async function openFolder(panelIndex, item) {
  if (!item?.isDir) return;
  const panel = state.panels[panelIndex];
  panel.path = item.path;
  panel.query = '';
  panel.selectedPath = '';
  state.activePanel = panelIndex;
  state.context = null;
  await loadPanel(panelIndex);
}

async function createFolder(panelIndex) {
  if (!ensureLive() || state.busy) return;
  const panel = state.panels[panelIndex];
  const epoch = state.mountEpoch;
  const remote = panel.remote;
  const path = panel.path;
  const formId = uid('mkdir-form');
  const modalId = uid('explorer-modal');
  ownedModalIds.add(modalId);
  openModal({
    id: modalId,
    title: tr('explorer.newFolder', '新建文件夹', 'New folder'),
    content: `<form id="${formId}" class="form-stack"><label class="form-field"><span>${tr('explorer.folderName', '文件夹名称', 'Folder name')} <b class="required">*</b></span><input name="name" autocomplete="off" pattern="[^/\\\\]+" required autofocus><small>${escapeHtml(remote)}:${escapeHtml(path || '/')}</small></label></form>`,
    submitLabel: tr('actions.create', '创建', 'Create'),
    cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
    onOpen: () => document.querySelector(`#${formId} input`)?.focus(),
    onSubmit: async (...args) => {
      const form = [...args].find((value) => value instanceof HTMLFormElement) || document.getElementById(formId);
      if (!form || !form.reportValidity()) return false;
      const name = String(new FormData(form).get('name') || '').trim();
      if (!name) return false;
      const busyToken = beginBusy(epoch);
      if (!busyToken) return epoch !== state.mountEpoch;
      try {
        await api.mkdir(fsName(remote), normalizePath(joinPath(path, name)));
        store.addActivity?.({ title: tr('explorer.folderCreated', '文件夹已创建', 'Folder created'), detail: `${remote}:${joinPath(path, name)}`, status: 'success', at: Date.now() });
        toast.success(tr('explorer.folderCreated', '文件夹已创建', 'Folder created'));
        if (isBusyCurrent(busyToken, epoch)) await loadPanel(panelIndex, { renderLoading: false });
        return true;
      } catch (error) {
        toast.error(`${tr('explorer.createFolderFailed', '创建失败', 'Create failed')}：${getErrorMessage(error)}`);
        return false;
      } finally {
        endBusy(busyToken);
      }
    },
    onClose: () => ownedModalIds.delete(modalId),
  });
}

async function uploadFiles(panelIndex, files) {
  if (!ensureLive() || !files?.length || state.busy) return;
  const panel = state.panels[panelIndex];
  const epoch = state.mountEpoch;
  const remote = panel.remote;
  const path = panel.path;
  const busyToken = beginBusy(epoch);
  if (!busyToken) return;
  let completed = 0;
  try {
    for (const file of files) {
      await api.uploadFile(fsName(remote), normalizePath(path), file);
      completed += 1;
    }
    store.addActivity?.({ title: tr('explorer.uploadComplete', '上传完成', 'Upload complete'), detail: `${completed} ${tr('explorer.files', '个文件', 'files')} · ${remote}:${path || '/'}`, status: 'success', at: Date.now() });
    toast.success(`${completed} ${tr('explorer.filesUploaded', '个文件已上传', 'files uploaded')}`);
    if (isBusyCurrent(busyToken, epoch)) await loadPanel(panelIndex, { renderLoading: false });
  } catch (error) {
    toast.error(`${tr('explorer.uploadFailed', '上传失败', 'Upload failed')} (${completed}/${files.length})：${getErrorMessage(error)}`);
  } finally {
    endBusy(busyToken);
  }
}

async function transferItem(sourcePanelIndex, item, targetPanelIndex, move = false, requireConfirmation = false) {
  if (!ensureLive() || state.busy) return;
  if (!item) return;
  const source = state.panels[sourcePanelIndex];
  const target = state.panels[targetPanelIndex];
  if (!target?.remote) return;
  const epoch = state.mountEpoch;
  const sourceRemote = source.remote;
  const sourcePath = item.path;
  const targetRemote = target.remote;
  const targetPath = target.path;
  const destinationPath = normalizePath(joinPath(targetPath, item.name));
  if (sourceRemote === targetRemote && sourcePath === destinationPath) {
    toast.info(tr('explorer.sameDestination', '源文件与目标位置相同。', 'Source and destination are the same.'));
    return;
  }
  if (item.isDir && sourceRemote === targetRemote && destinationPath.startsWith(`${normalizePath(sourcePath)}/`)) {
    toast.error(tr('explorer.nestedDestination', '不能将目录复制或移动到其自身的子目录。', 'A folder cannot be copied or moved into one of its own subfolders.'));
    return;
  }
  if (item.isDir || move || requireConfirmation) {
    const accepted = await confirmOwned({
      title: move ? tr('explorer.moveFile', '移动文件', 'Move file') : tr('explorer.copyFile', '复制文件', 'Copy file'),
      message: `${item.name}\n${sourceRemote}:${sourcePath}\n→ ${targetRemote}:${destinationPath}`,
      confirmLabel: move ? tr('actions.move', '移动', 'Move') : tr('actions.copy', '复制', 'Copy'),
      cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
      danger: move,
    });
    if (!accepted || epoch !== state.mountEpoch) return;
  }
  const busyToken = beginBusy(epoch);
  if (!busyToken) return;
  try {
    if (item.isDir) {
      const mode = move ? 'move' : 'copy';
      const group = `rcc/explorer/${uid('group')}`;
      const response = await api.startSync(mode, {
        srcFs: fsName(sourceRemote),
        srcRemote: sourcePath,
        dstFs: fsName(targetRemote),
        dstRemote: destinationPath,
        createEmptySrcDirs: true,
        ...(move ? { deleteEmptySrcDirs: true } : {}),
        _group: group,
      });
      const jobId = response?.jobid ?? response?.jobId ?? response?.id;
      if (jobId === null || jobId === undefined || jobId === '') {
        throw new Error(tr('sync.noJobId', 'Rclone 未返回异步任务 ID', 'Rclone did not return an async job ID'));
      }
      const startedAt = new Date().toISOString();
      const task = {
        id: uid('sync'),
        kind: 'sync',
        name: `${move ? tr('explorer.folderMove', '目录移动', 'Folder move') : tr('explorer.folderCopy', '目录复制', 'Folder copy')} · ${item.name}`,
        mode,
        srcFs: fsName(sourceRemote),
        srcRemote: sourcePath,
        dstFs: fsName(targetRemote),
        dstRemote: destinationPath,
        filters: [],
        bwlimit: '',
        jobId: String(jobId),
        group,
        status: 'running',
        startedAt,
        finishedAt: null,
        progress: {},
        pollFailures: 0,
        error: '',
      };
      store.update('syncTasks', (tasks = []) => [task, ...tasks].slice(0, 120));
      store.persist();
      store.addActivity?.({ title: move ? tr('explorer.folderMoveStarted', '目录移动已启动', 'Folder move started') : tr('explorer.folderCopyStarted', '目录复制已启动', 'Folder copy started'), detail: `Rclone job #${jobId}`, status: 'info', at: Date.now() });
      store.addLog?.('info', task.name, { jobId: String(jobId), mode, source: `${sourceRemote}:${sourcePath}`, destination: `${targetRemote}:${destinationPath}` });
      toast.success(tr('explorer.folderJobStarted', '目录任务已在后台启动，可在同步任务中查看进度。', 'The folder job started in the background. Track it in Sync tasks.'));
      return;
    }
    if (move) await api.moveFile(fsName(sourceRemote), sourcePath, fsName(targetRemote), destinationPath);
    else await api.copyFile(fsName(sourceRemote), sourcePath, fsName(targetRemote), destinationPath);
    store.addActivity?.({ title: move ? tr('explorer.fileMoved', '文件已移动', 'File moved') : tr('explorer.fileCopied', '文件已复制', 'File copied'), detail: `${item.name} → ${targetRemote}:${targetPath || '/'}`, status: 'success', at: Date.now() });
    toast.success(move ? tr('explorer.fileMoved', '文件已移动', 'File moved') : tr('explorer.fileCopied', '文件已复制', 'File copied'));
    if (isBusyCurrent(busyToken, epoch)) {
      await Promise.all([loadPanel(sourcePanelIndex, { renderLoading: false }), loadPanel(targetPanelIndex, { renderLoading: false })]);
    }
  } catch (error) {
    const message = getErrorMessage(error);
    store.addLog?.('error', move ? tr('explorer.moveFailed', '移动失败', 'Move failed') : tr('explorer.copyFailed', '复制失败', 'Copy failed'), { mode: move ? 'move' : 'copy', source: `${sourceRemote}:${sourcePath}`, destination: `${targetRemote}:${destinationPath}`, error: message });
    toast.error(`${move ? tr('explorer.moveFailed', '移动失败', 'Move failed') : tr('explorer.copyFailed', '复制失败', 'Copy failed')}：${message}`);
  } finally {
    endBusy(busyToken);
  }
}

async function deleteItem(panelIndex, item) {
  if (!ensureLive() || !item || state.busy) return;
  const panel = state.panels[panelIndex];
  const epoch = state.mountEpoch;
  const remote = panel.remote;
  const itemPathSnapshot = item.path;
  const accepted = await confirmOwned({
    title: item.isDir ? tr('explorer.deleteFolder', '删除文件夹', 'Delete folder') : tr('explorer.deleteFile', '删除文件', 'Delete file'),
    message: `${tr('explorer.deletePermanent', '此操作会永久删除远程数据，无法撤销。', 'This permanently deletes remote data and cannot be undone.')}\n\n${item.name}`,
    confirmLabel: tr('actions.delete', '永久删除', 'Delete permanently'),
    cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
    danger: true,
  });
  if (!accepted || epoch !== state.mountEpoch) return;
  const busyToken = beginBusy(epoch);
  if (!busyToken) return;
  try {
    if (item.isDir) await api.purge(fsName(remote), itemPathSnapshot);
    else await api.deleteFile(fsName(remote), itemPathSnapshot);
    store.addActivity?.({ title: item.isDir ? tr('explorer.folderDeleted', '文件夹已删除', 'Folder deleted') : tr('explorer.fileDeleted', '文件已删除', 'File deleted'), detail: `${remote}:${itemPathSnapshot}`, status: 'warning', at: Date.now() });
    toast.success(item.isDir ? tr('explorer.folderDeleted', '文件夹已删除', 'Folder deleted') : tr('explorer.fileDeleted', '文件已删除', 'File deleted'));
    if (isBusyCurrent(busyToken, epoch)) {
      panel.selectedPath = '';
      await loadPanel(panelIndex, { renderLoading: false });
    }
  } catch (error) {
    toast.error(`${tr('explorer.deleteFailed', '删除失败', 'Delete failed')}：${getErrorMessage(error)}`);
  } finally {
    endBusy(busyToken);
  }
}

async function renameItem(panelIndex, item) {
  if (!ensureLive() || !item || state.busy) return;
  const panel = state.panels[panelIndex];
  const epoch = state.mountEpoch;
  const remote = panel.remote;
  const path = panel.path;
  const originalPath = item.path;
  const originalName = item.name;
  const formId = uid('rename-form');
  const modalId = uid('explorer-modal');
  ownedModalIds.add(modalId);
  openModal({
    id: modalId,
    title: tr('actions.rename', '重命名', 'Rename'),
    content: `<form id="${formId}" class="form-stack"><label class="form-field"><span>${tr('common.name', '名称', 'Name')} <b class="required">*</b></span><input name="name" value="${escapeHtml(item.name)}" pattern="[^/\\\\]+" autocomplete="off" required></label></form>`,
    submitLabel: tr('actions.rename', '重命名', 'Rename'),
    cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
    onOpen: () => {
      const input = document.querySelector(`#${formId} input`);
      input?.focus();
      input?.select();
    },
    onSubmit: async (...args) => {
      const form = [...args].find((value) => value instanceof HTMLFormElement) || document.getElementById(formId);
      if (!form || !form.reportValidity()) return false;
      const name = String(new FormData(form).get('name') || '').trim();
      if (!name || name === originalName) return true;
      const destination = normalizePath(joinPath(path, name));
      const busyToken = beginBusy(epoch);
      if (!busyToken) return epoch !== state.mountEpoch;
      try {
        await api.moveFile(fsName(remote), originalPath, fsName(remote), destination);
        store.addActivity?.({ title: tr('explorer.renamed', '项目已重命名', 'Item renamed'), detail: `${originalName} → ${name}`, status: 'success', at: Date.now() });
        toast.success(tr('explorer.renamed', '项目已重命名', 'Item renamed'));
        if (isBusyCurrent(busyToken, epoch)) await loadPanel(panelIndex, { renderLoading: false });
        return true;
      } catch (error) {
        toast.error(`${tr('explorer.renameFailed', '重命名失败', 'Rename failed')}：${getErrorMessage(error)}`);
        return false;
      } finally {
        endBusy(busyToken);
      }
    },
    onClose: () => ownedModalIds.delete(modalId),
  });
}

function publicUrl(response) {
  if (typeof response === 'string') return response;
  return response?.url || response?.link || response?.URL || '';
}

async function getPublicLink(panelIndex, item) {
  if (!ensureLive() || !item || item.isDir || state.busy) return;
  const panel = state.panels[panelIndex];
  const epoch = state.mountEpoch;
  const remote = panel.remote;
  const itemPathSnapshot = item.path;
  const busyToken = beginBusy(epoch);
  if (!busyToken) return;
  try {
    const url = publicUrl(await api.publicLink(fsName(remote), itemPathSnapshot));
    if (!isBusyCurrent(busyToken, epoch)) return;
    if (!url) throw new Error(tr('explorer.emptyPublicLink', 'Rclone 未返回公开链接。', 'Rclone returned no public link.'));
    try {
      await navigator.clipboard.writeText(url);
      if (!isBusyCurrent(busyToken, epoch)) return;
      toast.success(tr('explorer.linkCopied', '公开链接已复制', 'Public link copied'));
    } catch {
      if (!isBusyCurrent(busyToken, epoch)) return;
      window.open(url, '_blank', 'noopener,noreferrer');
      toast.info(tr('explorer.linkOpened', '公开链接已在新窗口打开', 'Public link opened in a new window'));
    }
  } catch (error) {
    if (!isBusyCurrent(busyToken, epoch)) return;
    toast.error(`${tr('explorer.linkFailed', '获取公开链接失败', 'Failed to get public link')}：${getErrorMessage(error)}`);
  } finally {
    endBusy(busyToken);
  }
}

async function downloadItem(panelIndex, item) {
  if (!ensureLive() || !item || item.isDir || state.busy) return;
  const panel = state.panels[panelIndex];
  const epoch = state.mountEpoch;
  const remote = panel.remote;
  const itemPathSnapshot = item.path;
  const itemName = item.name;
  const busyToken = beginBusy(epoch);
  if (!busyToken) return;
  try {
    const blob = await api.downloadFile(fsName(remote), itemPathSnapshot);
    if (!isBusyCurrent(busyToken, epoch)) return;
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = itemName || 'download';
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    toast.success(tr('explorer.downloadStarted', '下载已开始', 'Download started'));
  } catch (error) {
    if (!isBusyCurrent(busyToken, epoch)) return;
    toast.error(`${tr('explorer.downloadFailed', '下载失败', 'Download failed')}：${getErrorMessage(error)}`);
  } finally {
    endBusy(busyToken);
  }
}

async function runContextAction(action) {
  const context = state.context;
  if (!context) return;
  const item = findItem(context.panel, context.path);
  state.context = null;
  renderIntoRoot();
  if (!item) return;
  if (action === 'open') openFolder(context.panel, item);
  if (action === 'copy') transferItem(context.panel, item, context.panel === 0 ? 1 : 0, false);
  if (action === 'move') transferItem(context.panel, item, context.panel === 0 ? 1 : 0, true);
  if (action === 'public-link') getPublicLink(context.panel, item);
  if (action === 'download') downloadItem(context.panel, item);
  if (action === 'rename') renameItem(context.panel, item);
  if (action === 'delete') deleteItem(context.panel, item);
}

async function refreshAll() {
  const token = ++state.refreshToken;
  state.refreshing = true;
  renderIntoRoot();
  await Promise.all(state.panels.map((_, index) => loadPanel(index, { renderLoading: false })));
  if (token !== state.refreshToken) return;
  state.refreshing = false;
  renderIntoRoot();
}

function navigate(path) {
  try {
    router.navigate(path);
  } catch {
    window.location.hash = `#${path}`;
  }
}

function onClick(event) {
  const itemTarget = event.target.closest('[data-item-path]');
  if (itemTarget && !event.target.closest('[data-action]')) {
    selectItem(Number(itemTarget.dataset.panel), decode(itemTarget.dataset.itemPath));
    return;
  }
  const contextAction = event.target.closest('[data-context-action]');
  if (contextAction) {
    runContextAction(contextAction.dataset.contextAction);
    return;
  }
  const target = event.target.closest('[data-action]');
  if (!target) {
    if (state.context && !event.target.closest('[data-context-menu]')) {
      state.context = null;
      renderIntoRoot();
    }
    return;
  }
  const action = target.dataset.action;
  const panelIndex = Number(target.dataset.panel ?? state.activePanel);
  const panel = state.panels[panelIndex];
  const path = decode(target.dataset.path);
  const item = path ? findItem(panelIndex, path) : selectedItem(panelIndex);

  if (action === 'reconnect') loadExplorer();
  if (action === 'refresh-all') refreshAll();
  if (action === 'refresh-panel') loadPanel(panelIndex);
  if (action === 'manage-remotes') navigate('/remotes');
  if (action === 'upload') state.root?.querySelector(`[data-upload-input][data-panel="${panelIndex}"]`)?.click();
  if (action === 'mkdir') createFolder(panelIndex);
  if (action === 'breadcrumb') {
    panel.path = path;
    panel.query = '';
    panel.selectedPath = '';
    state.activePanel = panelIndex;
    loadPanel(panelIndex);
  }
  if (action === 'clear-search') {
    panel.query = '';
    renderIntoRoot();
  }
  if (action === 'set-view') {
    panel.view = target.dataset.view === 'grid' ? 'grid' : 'list';
    state.activePanel = panelIndex;
    renderIntoRoot();
  }
  if (action === 'select-item') selectItem(panelIndex, path);
  if (action === 'item-menu') {
    const rect = target.getBoundingClientRect();
    panel.selectedPath = path;
    state.activePanel = panelIndex;
    state.context = { panel: panelIndex, path, x: Math.min(rect.left, window.innerWidth - 230), y: Math.min(rect.bottom + 4, window.innerHeight - 330) };
    renderIntoRoot();
  }
  if (action === 'open-selected' && item) openFolder(panelIndex, item);
  if (action === 'copy-selected' && item) transferItem(panelIndex, item, panelIndex === 0 ? 1 : 0, false);
  if (action === 'move-selected' && item) transferItem(panelIndex, item, panelIndex === 0 ? 1 : 0, true);
  if (action === 'download-selected' && item) downloadItem(panelIndex, item);
  if (action === 'link-selected' && item) getPublicLink(panelIndex, item);
  if (action === 'delete-selected' && item) deleteItem(panelIndex, item);
}

function onDoubleClick(event) {
  const target = event.target.closest('[data-item-path]');
  if (!target || event.target.closest('[data-action="item-menu"]')) return;
  const panelIndex = Number(target.dataset.panel);
  const item = findItem(panelIndex, decode(target.dataset.itemPath));
  if (item?.isDir) openFolder(panelIndex, item);
}

function onContextMenu(event) {
  const target = event.target.closest('[data-item-path]');
  if (!target) return;
  event.preventDefault();
  const panelIndex = Number(target.dataset.panel);
  const path = decode(target.dataset.itemPath);
  state.panels[panelIndex].selectedPath = path;
  state.activePanel = panelIndex;
  state.context = { panel: panelIndex, path, x: Math.min(event.clientX, window.innerWidth - 230), y: Math.min(event.clientY, window.innerHeight - 330) };
  renderIntoRoot();
}

function onInput(event) {
  if (!event.target.matches('[data-panel-search]')) return;
  const panelIndex = Number(event.target.dataset.panel);
  const value = event.target.value;
  state.panels[panelIndex].query = value;
  state.activePanel = panelIndex;
  renderIntoRoot();
  const input = state.root?.querySelector(`[data-panel-search][data-panel="${panelIndex}"]`);
  if (input) {
    input.focus();
    input.setSelectionRange(value.length, value.length);
  }
}

function onChange(event) {
  const panelIndex = Number(event.target.dataset.panel);
  const panel = state.panels[panelIndex];
  if (!panel) return;
  if (event.target.matches('[data-panel-remote]')) {
    panel.remote = event.target.value;
    panel.path = '';
    panel.query = '';
    panel.selectedPath = '';
    state.activePanel = panelIndex;
    loadPanel(panelIndex);
  }
  if (event.target.matches('[data-panel-sort]')) {
    panel.sort = event.target.value;
    state.activePanel = panelIndex;
    renderIntoRoot();
  }
  if (event.target.matches('[data-upload-input]')) {
    uploadFiles(panelIndex, [...event.target.files]);
    event.target.value = '';
  }
}

function onKeyDown(event) {
  const target = event.target.closest('[data-item-path]');
  if (target && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    const panelIndex = Number(target.dataset.panel);
    const path = decode(target.dataset.itemPath);
    const item = findItem(panelIndex, path);
    if (event.key === 'Enter' && item?.isDir) openFolder(panelIndex, item);
    else selectItem(panelIndex, path);
  }
  if (event.key === 'Escape' && state.context) {
    state.context = null;
    renderIntoRoot();
  }
}

function onDragStart(event) {
  const target = event.target.closest('[data-item-path]');
  if (!target || !event.dataTransfer) return;
  const payload = { panel: Number(target.dataset.panel), path: decode(target.dataset.itemPath) };
  event.dataTransfer.effectAllowed = 'copyMove';
  event.dataTransfer.setData('application/x-rclone-item', JSON.stringify(payload));
  event.dataTransfer.setData('text/plain', payload.path);
}

function onDragOver(event) {
  const dropzone = event.target.closest('[data-dropzone]');
  if (!dropzone) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = event.shiftKey ? 'move' : 'copy';
  dropzone.closest('.explorer-pane')?.classList.add('is-dragover');
}

function onDragLeave(event) {
  const pane = event.target.closest('.explorer-pane');
  if (!pane || pane.contains(event.relatedTarget)) return;
  pane.classList.remove('is-dragover');
}

async function onDrop(event) {
  const dropzone = event.target.closest('[data-dropzone]');
  if (!dropzone) return;
  event.preventDefault();
  dropzone.closest('.explorer-pane')?.classList.remove('is-dragover');
  const targetPanel = Number(dropzone.dataset.panel);
  const files = [...(event.dataTransfer?.files || [])];
  if (files.length) {
    await uploadFiles(targetPanel, files);
    return;
  }
  const raw = event.dataTransfer?.getData('application/x-rclone-item');
  if (!raw) return;
  try {
    const payload = JSON.parse(raw);
    if (Number(payload.panel) === targetPanel) return;
    const item = findItem(Number(payload.panel), payload.path);
    await transferItem(Number(payload.panel), item, targetPanel, event.shiftKey, true);
  } catch (error) {
    toast.error(getErrorMessage(error));
  }
}

function closeContextOnResize() {
  if (!state.context) return;
  state.context = null;
  renderIntoRoot();
}

const explorerPage = {
  titleKey: 'nav.explorer',

  async render() {
    return renderView();
  },

  mount(root) {
    state.mountEpoch += 1;
    state.root = root;
    root.addEventListener('click', onClick);
    root.addEventListener('dblclick', onDoubleClick);
    root.addEventListener('contextmenu', onContextMenu);
    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('dragstart', onDragStart);
    root.addEventListener('dragover', onDragOver);
    root.addEventListener('dragleave', onDragLeave);
    root.addEventListener('drop', onDrop);
    window.addEventListener('resize', closeContextOnResize);
    loadExplorer();
  },

  unmount() {
    state.mountEpoch += 1;
    state.refreshToken += 1;
    state.refreshing = false;
    state.initialToken += 1;
    state.panels.forEach((panel) => { panel.requestToken += 1; });
    if (state.root) {
      state.root.removeEventListener('click', onClick);
      state.root.removeEventListener('dblclick', onDoubleClick);
      state.root.removeEventListener('contextmenu', onContextMenu);
      state.root.removeEventListener('input', onInput);
      state.root.removeEventListener('change', onChange);
      state.root.removeEventListener('keydown', onKeyDown);
      state.root.removeEventListener('dragstart', onDragStart);
      state.root.removeEventListener('dragover', onDragOver);
      state.root.removeEventListener('dragleave', onDragLeave);
      state.root.removeEventListener('drop', onDrop);
    }
    window.removeEventListener('resize', closeContextOnResize);
    closeOwnedModals();
    state.root = null;
    state.context = null;
    cancelBusy();
  },
};

export default explorerPage;
