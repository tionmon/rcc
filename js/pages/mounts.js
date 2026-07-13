import { api } from '../api.js';
import { store } from '../state.js';
import { t } from '../i18n.js';
import { escapeHtml, formatDateTime, getErrorMessage, icon, uid } from '../utils.js';
import { toast } from '../components/toast.js';

let pageRoot = null;
let disposed = false;
let loading = false;
let mountItems = [];
let remoteNames = [];
const dialogId = `mount-dialog-${uid('mount')}`;

function isChinese() {
  const language = store.getState()?.settings?.language || document.documentElement.lang || navigator.language;
  return String(language).toLowerCase().startsWith('zh');
}

function tr(key, zh, en) {
  const translated = t(key);
  return translated && translated !== key ? translated : (isChinese() ? zh : en);
}

function notify(type, message) {
  if (typeof toast?.[type] === 'function') toast[type](message);
  else if (typeof toast?.show === 'function') toast.show(message, { type });
  else if (typeof toast === 'function') toast(message, type);
}

function normalizeMounts(payload) {
  const source = payload?.mountPoints ?? payload?.mountpoints ?? payload?.mounts ?? payload;
  if (Array.isArray(source)) {
    return source
      .map((item) => typeof item === 'string' ? { MountPoint: item } : item)
      .filter((item) => item && typeof item === 'object');
  }
  if (source && typeof source === 'object') {
    return Object.entries(source).map(([mountPoint, value]) => ({ MountPoint: mountPoint, ...value }));
  }
  return [];
}

function mountPointOf(item) {
  return String(item?.MountPoint ?? item?.mountPoint ?? item?.mountedOn ?? item?.MountedOn ?? '');
}

function normalizeRemotes(payload) {
  const source = payload?.remotes ?? payload;
  return Array.isArray(source)
    ? source.map((item) => typeof item === 'string' ? item : item?.name).filter(Boolean)
    : [];
}

function remoteOf(item) {
  return String(item?.Fs ?? item?.fs ?? item?.remote ?? '—');
}

function mountTypeOf(item) {
  return String(item?.MountType ?? item?.mountType ?? item?.type ?? 'mount');
}

function cacheModeOf(item) {
  return String(item?.VfsOpt?.CacheMode ?? item?.vfsOpt?.cacheMode ?? item?.cacheMode ?? '—');
}

function setAvailability(available, detail = '') {
  const badge = pageRoot?.querySelector('[data-mount-availability]');
  const message = pageRoot?.querySelector('[data-mount-capability]');
  const createButton = pageRoot?.querySelector('[data-create-mount]');
  if (badge) {
    badge.className = `badge ${available ? 'badge-success' : 'badge-danger'}`;
    badge.textContent = available
      ? tr('mounts.apiAvailable', 'Mount API 可用', 'Mount API available')
      : tr('mounts.apiUnavailable', 'Mount API 不可用', 'Mount API unavailable');
  }
  if (message) {
    message.textContent = detail || (available
      ? tr(
        'mounts.hostRequirement',
        'VFS 挂载仍依赖主机已安装 WinFsp、FUSE 或对应系统驱动。',
        'VFS mounts still require WinFsp, FUSE, or the appropriate host driver.',
      )
      : tr(
        'mounts.connectionRequired',
        '无法访问挂载端点，请检查 Rclone RC 连接和 mount 支持。',
        'The mount endpoint is unavailable. Check the Rclone RC connection and mount support.',
      ));
  }
  if (createButton) createButton.disabled = !available;
}

function updateMetrics(items) {
  const cacheEnabled = items.filter((item) => !['—', 'off', '0', ''].includes(cacheModeOf(item).toLowerCase())).length;
  const values = { mounted: items.length, cached: cacheEnabled };
  Object.entries(values).forEach(([key, value]) => {
    const element = pageRoot?.querySelector(`[data-metric="${key}"]`);
    if (element) element.textContent = String(value);
  });
  const unmountAll = pageRoot?.querySelector('[data-unmount-all]');
  if (unmountAll) unmountAll.disabled = items.length === 0;
}

function renderMounts(items) {
  const body = pageRoot?.querySelector('[data-mounts-body]');
  if (!body) return;

  if (!items.length) {
    body.innerHTML = `<tr><td colspan="6"><div class="empty-state">
      <span class="empty-state-icon" aria-hidden="true">${icon('hard-drive')}</span>
      <h3>${tr('mounts.emptyTitle', '暂无活动挂载', 'No active mounts')}</h3>
      <p>${tr('mounts.emptyBody', '连接可用的远程存储后即可创建挂载。', 'Connect an available remote to create a mount.')}</p>
    </div></td></tr>`;
    return;
  }

  body.innerHTML = items.map((item) => {
    const mountPoint = mountPointOf(item);
    const encodedPoint = encodeURIComponent(mountPoint);
    const mountedAt = item.MountedAt ?? item.mountedAt ?? item.time;
    return `<tr>
      <td><span class="file-name-cell">${icon('cloud')}<strong>${escapeHtml(remoteOf(item))}</strong></span></td>
      <td><code>${escapeHtml(mountPoint || '—')}</code></td>
      <td><span class="badge badge-neutral">${escapeHtml(mountTypeOf(item))}</span></td>
      <td>${escapeHtml(cacheModeOf(item))}</td>
      <td>${mountedAt ? formatDateTime(mountedAt) : '—'}</td>
      <td class="table-actions"><button class="btn btn-danger btn-sm" type="button" data-unmount="${encodedPoint}" ${mountPoint ? '' : 'disabled'}>${icon('unplug')}<span>${tr('actions.unmount', '卸载', 'Unmount')}</span></button></td>
    </tr>`;
  }).join('');
}

async function refreshMounts({ announce = false } = {}) {
  if (loading || disposed || !pageRoot) return;
  loading = true;
  const refreshButton = pageRoot.querySelector('[data-refresh-mounts]');
  if (refreshButton) {
    refreshButton.disabled = true;
    refreshButton.setAttribute('aria-busy', 'true');
  }

  try {
    const [response, remotePayload] = await Promise.all([
      api.listMounts(),
      api.listRemotes().catch(() => store.getState()?.remotes || []),
    ]);
    if (disposed || !pageRoot) return;
    mountItems = normalizeMounts(response);
    remoteNames = normalizeRemotes(remotePayload);
    const remoteList = pageRoot.querySelector('[data-mount-remotes]');
    if (remoteList) {
      remoteList.innerHTML = remoteNames.map((name) => `<option value="${escapeHtml(name.replace(/:$/, ''))}:"></option>`).join('');
    }
    renderMounts(mountItems);
    updateMetrics(mountItems);
    setAvailability(true);
    if (announce) notify('success', tr('messages.refreshed', '数据已刷新', 'Data refreshed'));
  } catch (error) {
    if (disposed || !pageRoot) return;
    mountItems = [];
    renderMounts(mountItems);
    updateMetrics(mountItems);
    setAvailability(false, getErrorMessage(error));
    if (announce) notify('error', getErrorMessage(error));
  } finally {
    loading = false;
    if (refreshButton) {
      refreshButton.disabled = false;
      refreshButton.removeAttribute('aria-busy');
    }
  }
}

function openCreateDialog() {
  const dialog = pageRoot?.querySelector(`#${dialogId}`);
  if (!dialog) return;
  const form = dialog.querySelector('form');
  form?.reset();
  const cache = form?.elements.namedItem('cacheMode');
  if (cache) cache.value = 'writes';
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  requestAnimationFrame(() => form?.elements.namedItem('remote')?.focus());
}

function closeCreateDialog() {
  const dialog = pageRoot?.querySelector(`#${dialogId}`);
  if (!dialog) return;
  if (typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
}

async function createMount(form) {
  if (!form.reportValidity()) return;
  const data = new FormData(form);
  const remote = String(data.get('remote') || '').trim();
  const mountPoint = String(data.get('mountPoint') || '').trim();
  const mountType = String(data.get('mountType') || 'mount');
  const cacheMode = String(data.get('cacheMode') || 'writes');
  const readOnly = data.get('readOnly') === 'on';
  const submit = form.querySelector('[type="submit"]');
  if (submit) {
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
  }

  try {
    await api.mount(remote, mountPoint, {
      mountType,
      mountOpt: { ReadOnly: readOnly },
      vfsOpt: { CacheMode: cacheMode },
    });
    store.addActivity({ type: 'mount', action: 'create', remote, mountPoint, timestamp: new Date().toISOString() });
    notify('success', tr('mounts.created', '挂载已创建', 'Mount created'));
    closeCreateDialog();
    await refreshMounts();
  } catch (error) {
    notify('error', getErrorMessage(error));
    const formError = form.querySelector('[data-form-error]');
    if (formError) {
      formError.hidden = false;
      formError.textContent = getErrorMessage(error);
    }
  } finally {
    if (submit) {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
    }
  }
}

async function unmountOne(button) {
  const mountPoint = decodeURIComponent(button.dataset.unmount || '');
  if (!mountPoint) return;
  if (!window.confirm(tr('mounts.confirmUnmount', `卸载 ${mountPoint}？`, `Unmount ${mountPoint}?`))) return;
  button.disabled = true;
  try {
    await api.unmount(mountPoint);
    store.addActivity({ type: 'mount', action: 'unmount', mountPoint, timestamp: new Date().toISOString() });
    notify('success', tr('mounts.unmounted', '挂载已卸载', 'Mount removed'));
    await refreshMounts();
  } catch (error) {
    notify('error', getErrorMessage(error));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

async function unmountAll(button) {
  if (!mountItems.length) return;
  if (!window.confirm(tr(
    'mounts.confirmUnmountAll',
    `确定卸载全部 ${mountItems.length} 个挂载？`,
    `Unmount all ${mountItems.length} mounts?`,
  ))) return;
  button.disabled = true;
  try {
    await api.unmountAll();
    store.addActivity({ type: 'mount', action: 'unmountAll', count: mountItems.length, timestamp: new Date().toISOString() });
    notify('success', tr('mounts.allUnmounted', '全部挂载已卸载', 'All mounts removed'));
    await refreshMounts();
  } catch (error) {
    notify('error', getErrorMessage(error));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

function onClick(event) {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.matches('[data-refresh-mounts]')) refreshMounts({ announce: true });
  else if (button.matches('[data-create-mount]')) openCreateDialog();
  else if (button.matches('[data-close-mount-dialog]')) closeCreateDialog();
  else if (button.matches('[data-unmount]')) unmountOne(button);
  else if (button.matches('[data-unmount-all]')) unmountAll(button);
}

function onSubmit(event) {
  if (!event.target.matches('[data-mount-form]')) return;
  event.preventDefault();
  createMount(event.target);
}

function onDialogClick(event) {
  if (event.target.matches('dialog')) closeCreateDialog();
}

const mountsPage = {
  titleKey: 'nav.mounts',

  async render() {
    return `<section class="page-stack mounts-page" data-page="mounts">
      <div class="page-toolbar">
        <div><p class="page-kicker">${tr('mounts.kicker', '本地访问', 'Local access')}</p><h2>${tr('mounts.title', '挂载管理', 'Mount manager')}</h2></div>
        <div class="toolbar-actions">
          <button class="btn btn-secondary" type="button" data-refresh-mounts>${icon('refresh-cw')}<span>${tr('actions.refresh', '刷新', 'Refresh')}</span></button>
          <button class="btn btn-danger" type="button" data-unmount-all disabled>${icon('unplug')}<span>${tr('mounts.unmountAll', '全部卸载', 'Unmount all')}</span></button>
          <button class="btn btn-primary" type="button" data-create-mount disabled>${icon('plus')}<span>${tr('mounts.create', '创建挂载', 'Create mount')}</span></button>
        </div>
      </div>

      <div class="metrics-grid metrics-grid-compact">
        <article class="metric-card"><span class="metric-icon tone-blue">${icon('hard-drive')}</span><div><span>${tr('mounts.active', '活动挂载', 'Active mounts')}</span><strong data-metric="mounted">—</strong></div></article>
        <article class="metric-card"><span class="metric-icon tone-green">${icon('database')}</span><div><span>${tr('mounts.cacheEnabled', '启用缓存', 'Cache enabled')}</span><strong data-metric="cached">—</strong></div></article>
      </div>

      <section class="status-band" aria-live="polite">
        <span class="badge badge-neutral" data-mount-availability>${tr('status.checking', '正在检查', 'Checking')}</span>
        <p data-mount-capability>${tr('mounts.checkingCapability', '正在检查 Rclone Mount/VFS 能力…', 'Checking Rclone Mount/VFS capability…')}</p>
      </section>

      <section class="card">
        <div class="card-header"><div><h3>${tr('mounts.list', '当前挂载', 'Current mounts')}</h3><p>${tr('mounts.listSubtitle', '由 Rclone RC 管理的本地挂载点', 'Local mount points managed by Rclone RC')}</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>${tr('mounts.remote', '远程', 'Remote')}</th><th>${tr('mounts.mountPoint', '挂载点', 'Mount point')}</th><th>${tr('mounts.type', '类型', 'Type')}</th><th>${tr('mounts.cache', 'VFS 缓存', 'VFS cache')}</th><th>${tr('common.time', '时间', 'Time')}</th><th><span class="sr-only">${tr('common.actions', '操作', 'Actions')}</span></th></tr></thead><tbody data-mounts-body><tr><td colspan="6"><div class="skeleton skeleton-row"></div></td></tr></tbody></table></div>
      </section>

      <dialog class="modal-dialog" id="${dialogId}" aria-labelledby="${dialogId}-title">
        <form class="modal-panel" data-mount-form>
          <div class="modal-header"><div><p class="page-kicker">${tr('mounts.newMount', '新挂载', 'New mount')}</p><h2 id="${dialogId}-title">${tr('mounts.create', '创建挂载', 'Create mount')}</h2></div><button class="btn btn-ghost btn-icon" type="button" data-close-mount-dialog aria-label="${tr('actions.close', '关闭', 'Close')}">${icon('x')}</button></div>
          <div class="modal-body form-stack">
            <div class="alert alert-danger" data-form-error role="alert" hidden></div>
            <label class="form-field"><span>${tr('mounts.remotePath', '远程路径', 'Remote path')}</span><input class="input mono" name="remote" list="mount-remotes" placeholder="remote:path" autocomplete="off" required><small>${tr('mounts.remoteExample', '例如 drive:media', 'For example, drive:media')}</small></label>
            <datalist id="mount-remotes" data-mount-remotes></datalist>
            <label class="form-field"><span>${tr('mounts.localPoint', '本地挂载点', 'Local mount point')}</span><input class="input mono" name="mountPoint" placeholder="X:\\ or /mnt/cloud" autocomplete="off" required></label>
            <div class="form-grid form-grid-2">
              <label class="form-field"><span>${tr('mounts.implementation', '挂载实现', 'Mount implementation')}</span><select class="select" name="mountType"><option value="mount">mount</option><option value="cmount">cmount</option><option value="mount2">mount2</option></select></label>
              <label class="form-field"><span>${tr('mounts.cacheMode', 'VFS 缓存模式', 'VFS cache mode')}</span><select class="select" name="cacheMode"><option value="off">off</option><option value="minimal">minimal</option><option value="writes" selected>writes</option><option value="full">full</option></select></label>
            </div>
            <label class="check-field"><input type="checkbox" name="readOnly"><span>${tr('mounts.readOnly', '只读挂载', 'Read-only mount')}</span></label>
          </div>
          <div class="modal-footer"><button class="btn btn-secondary" type="button" data-close-mount-dialog>${tr('actions.cancel', '取消', 'Cancel')}</button><button class="btn btn-primary" type="submit">${icon('hard-drive')}<span>${tr('mounts.mount', '挂载', 'Mount')}</span></button></div>
        </form>
      </dialog>
    </section>`;
  },

  mount(root) {
    pageRoot = root.querySelector?.('[data-page="mounts"]') || root;
    disposed = false;
    pageRoot.addEventListener('click', onClick);
    pageRoot.addEventListener('submit', onSubmit);
    pageRoot.querySelector(`#${dialogId}`)?.addEventListener('click', onDialogClick);
    refreshMounts();
  },

  unmount() {
    disposed = true;
    pageRoot?.removeEventListener('click', onClick);
    pageRoot?.removeEventListener('submit', onSubmit);
    pageRoot?.querySelector(`#${dialogId}`)?.removeEventListener('click', onDialogClick);
    pageRoot = null;
    mountItems = [];
    remoteNames = [];
    loading = false;
  },
};

export default mountsPage;
