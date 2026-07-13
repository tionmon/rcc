import { api } from '../api.js';
import { store } from '../state.js';
import {
  icon,
  escapeHtml,
  formatBytes,
  relativeTime,
  uid,
  debounce,
  getErrorMessage,
} from '../utils.js';
import { router } from '../router.js';
import { openModal, confirmModal, closeModal } from '../components/modal.js';
import { toast } from '../components/toast.js';
import { t } from '../i18n.js';

const DEMO_REMOTES = Object.freeze([
  { name: 'Team Drive', type: 'drive', used: 824_633_720_832, total: 2_199_023_255_552, status: 'demo' },
  { name: 'Archive S3', type: 's3', used: 1_597_117_456_384, total: 5_497_558_138_880, status: 'demo' },
  { name: 'Design Dropbox', type: 'dropbox', used: 256_624_295_936, total: 549_755_813_888, status: 'demo' },
]);

const DEMO_PROVIDERS = Object.freeze([
  { Name: 'drive', Description: 'Google Drive', Prefix: 'drive', Options: [] },
  { Name: 'onedrive', Description: 'Microsoft OneDrive', Prefix: 'onedrive', Options: [] },
  { Name: 's3', Description: 'Amazon S3 compatible storage', Prefix: 's3', Options: [] },
  { Name: 'dropbox', Description: 'Dropbox', Prefix: 'dropbox', Options: [] },
]);

const state = {
  root: null,
  mode: 'loading',
  loading: true,
  refreshing: false,
  error: '',
  warning: '',
  remotes: [],
  providers: [],
  search: '',
  typeFilter: 'all',
  testedAt: new Map(),
  testing: new Set(),
  requestToken: 0,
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

function fsName(name) {
  const value = String(name || '').trim();
  return value.endsWith(':') ? value : `${value}:`;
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

function normalizeProvider(provider = {}) {
  return {
    ...provider,
    name: provider.Name || provider.name || provider.Prefix || provider.prefix || '',
    prefix: provider.Prefix || provider.prefix || provider.Name || provider.name || '',
    description: provider.Description || provider.description || provider.Name || provider.name || '',
    options: Array.isArray(provider.Options) ? provider.Options : Array.isArray(provider.options) ? provider.options : [],
  };
}

function normalizeProviders(response) {
  const source = Array.isArray(response) ? response : response?.providers;
  if (!Array.isArray(source)) return [];
  return source.map(normalizeProvider).filter((provider) => provider.name).sort((a, b) => a.description.localeCompare(b.description));
}

function normalizeRemoteNames(response) {
  if (Array.isArray(response)) return response.map(String);
  if (Array.isArray(response?.remotes)) return response.remotes.map(String);
  return [];
}

function providerFor(type) {
  return state.providers.find((provider) => provider.name === type || provider.prefix === type);
}

function remoteConfig(response = {}) {
  const source = response?.parameters || response?.config || response || {};
  const config = {};
  Object.entries(source).forEach(([key, value]) => {
    if (!['type', 'Type', 'name', 'Name'].includes(key)) config[key] = value;
  });
  return {
    type: response?.type || response?.Type || response?.provider || source?.type || '',
    parameters: config,
  };
}

function updateConnection(connected, detail = '') {
  try {
    store.set('connection', { connected, checkedAt: Date.now(), detail });
  } catch {
    // Page-local state still communicates the connection result.
  }
}

function progress(value) {
  const percent = Math.min(100, Math.max(0, Number(value) || 0));
  return `<div class="progress progress-sm" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent.toFixed(0)}"><span class="progress-bar" style="width:${percent.toFixed(2)}%"></span></div>`;
}

function statusNotice() {
  if (state.mode === 'demo') {
    return `<div class="alert alert-warning remote-notice" role="status">${svg('info', 18)}<div><strong>${tr('common.demoMode', '演示模式', 'Demo mode')}</strong><p>${tr('remotes.demoNotice', 'Rclone 未连接。以下网盘是只读演示数据，不会执行创建、编辑或删除请求。', 'Rclone is disconnected. The remotes below are read-only demo data; no mutations will be sent.')}</p></div><button class="btn btn-secondary btn-sm" type="button" data-action="retry">${svg('refresh-cw', 16)}<span>${tr('actions.reconnect', '重新连接', 'Reconnect')}</span></button></div>`;
  }
  if (state.mode === 'error') {
    return `<div class="alert alert-danger remote-notice" role="alert">${svg('circle-alert', 18)}<div><strong>${tr('common.loadFailed', '加载失败', 'Load failed')}</strong><p>${escapeHtml(state.error)}</p></div><button class="btn btn-secondary btn-sm" type="button" data-action="retry">${svg('refresh-cw', 16)}<span>${tr('actions.retry', '重试', 'Retry')}</span></button></div>`;
  }
  if (state.warning) {
    return `<div class="alert alert-warning remote-notice" role="status">${svg('triangle-alert', 18)}<div><strong>${tr('common.partialData', '部分数据不可用', 'Some data is unavailable')}</strong><p>${escapeHtml(state.warning)}</p></div></div>`;
  }
  return '';
}

function filteredRemotes() {
  const query = state.search.trim().toLowerCase();
  return state.remotes.filter((remote) => {
    const matchesType = state.typeFilter === 'all' || remote.type === state.typeFilter;
    const matchesSearch = !query || `${remote.name} ${remote.type} ${providerFor(remote.type)?.description || ''}`.toLowerCase().includes(query);
    return matchesType && matchesSearch;
  });
}

function remoteCard(remote) {
  const total = Number(remote.total) || 0;
  const used = Number(remote.used) || 0;
  const percent = total > 0 ? (used / total) * 100 : 0;
  const provider = providerFor(remote.type);
  const testedAt = state.testedAt.get(remote.name);
  const isTesting = state.testing.has(remote.name);
  const isDemo = state.mode === 'demo';
  const encodedName = encode(remote.name);

  return `<article class="card remote-card" data-remote-card="${encodedName}">
    <div class="remote-card-main">
      <span class="provider-icon" aria-hidden="true">${svg('cloud', 22)}</span>
      <div class="remote-card-identity">
        <div class="remote-card-title"><h3 title="${escapeHtml(remote.name)}">${escapeHtml(remote.name)}</h3><span class="badge badge-neutral">${escapeHtml(remote.type || tr('common.unknown', '未知', 'Unknown'))}</span></div>
        <p>${escapeHtml(provider?.description || remote.type || tr('remotes.remoteStorage', '远程存储', 'Remote storage'))}</p>
      </div>
      <span class="status-dot ${remote.status === 'error' ? 'status-error' : isDemo ? 'status-demo' : 'status-success'}"><span aria-hidden="true"></span>${remote.status === 'error' ? tr('common.unavailable', '不可用', 'Unavailable') : isDemo ? 'DEMO' : tr('common.available', '可用', 'Available')}</span>
    </div>

    <div class="remote-capacity">
      <div><span>${tr('remotes.storageUsage', '存储用量', 'Storage usage')}</span><strong>${total ? `${percent.toFixed(0)}%` : '—'}</strong></div>
      ${progress(percent)}
      <p>${total ? `${formatBytes(used)} / ${formatBytes(total)}` : escapeHtml(remote.capacityError || tr('remotes.capacityUnavailable', '该后端未提供容量信息', 'Capacity is unavailable for this backend'))}</p>
    </div>

    <div class="remote-card-meta">
      <span>${svg('hard-drive', 15)}${total ? formatBytes(Math.max(0, total - used)) : '—'} ${tr('common.availableSpace', '可用', 'free')}</span>
      <span>${svg('clock', 15)}${testedAt ? `${tr('remotes.tested', '测试于', 'Tested')} ${relativeTime(testedAt)}` : tr('remotes.notTested', '尚未手动测试', 'Not manually tested')}</span>
    </div>

    <div class="remote-card-actions">
      <button class="btn btn-primary btn-sm" type="button" data-action="browse" data-remote="${encodedName}">${svg('eye', 16)}<span>${tr('actions.browse', '浏览', 'Browse')}</span></button>
      <button class="btn btn-secondary btn-sm" type="button" data-action="test" data-remote="${encodedName}" ${isTesting || isDemo ? 'disabled' : ''}>${svg(isTesting ? 'refresh-cw' : 'zap', 16)}<span>${isTesting ? tr('remotes.testing', '测试中', 'Testing') : tr('actions.test', '测试', 'Test')}</span></button>
      <button class="btn btn-ghost btn-sm" type="button" data-action="edit" data-remote="${encodedName}" ${isDemo ? 'disabled' : ''}>${svg('pencil', 16)}<span>${tr('actions.edit', '编辑', 'Edit')}</span></button>
      <button class="btn btn-danger-ghost btn-icon" type="button" data-action="delete" data-remote="${encodedName}" aria-label="${escapeHtml(`${tr('actions.delete', '删除', 'Delete')} ${remote.name}`)}" title="${tr('actions.delete', '删除', 'Delete')}" ${isDemo ? 'disabled' : ''}>${svg('trash-2', 17)}</button>
    </div>
  </article>`;
}

function skeletonView() {
  return `<section class="page-stack remotes-page" data-page="remotes" aria-busy="true"><div class="page-toolbar"><div><span class="skeleton skeleton-text"></span><span class="skeleton skeleton-heading"></span></div><span class="skeleton skeleton-button"></span></div><div class="remote-grid">${Array.from({ length: 6 }, () => '<span class="skeleton skeleton-card"></span>').join('')}</div></section>`;
}

function renderView() {
  if (state.loading) return skeletonView();
  const visible = filteredRemotes();
  const types = [...new Set(state.remotes.map((remote) => remote.type).filter(Boolean))].sort();

  return `<section class="page-stack remotes-page" data-page="remotes" data-mode="${state.mode}">
    <div class="page-toolbar">
      <div>
        <p class="page-kicker">${tr('remotes.kicker', '连接管理', 'Connection management')}</p>
        <h2>${tr('remotes.title', '网盘管理', 'Remotes')}</h2>
        <p class="page-subtitle">${state.remotes.length} ${tr('remotes.configured', '个已配置远程存储', 'configured remotes')}</p>
      </div>
      <div class="toolbar-actions">
        <button class="btn btn-secondary" type="button" data-action="providers">${svg('database', 17)}<span>${tr('remotes.providers', '存储类型', 'Providers')}</span></button>
        <button class="btn btn-secondary" type="button" data-action="refresh" ${state.refreshing ? 'disabled' : ''}>${svg('refresh-cw', 17)}<span>${state.refreshing ? tr('actions.refreshing', '刷新中', 'Refreshing') : tr('actions.refresh', '刷新', 'Refresh')}</span></button>
        <button class="btn btn-primary" type="button" data-action="create" ${state.mode !== 'live' ? 'disabled' : ''}>${svg('plus', 17)}<span>${tr('remotes.add', '添加网盘', 'Add remote')}</span></button>
      </div>
    </div>

    ${statusNotice()}

    <div class="remote-filterbar" role="search">
      <label class="search-field"><span class="sr-only">${tr('remotes.search', '搜索网盘', 'Search remotes')}</span>${svg('search', 17)}<input type="search" value="${escapeHtml(state.search)}" placeholder="${tr('remotes.searchPlaceholder', '搜索名称或类型', 'Search by name or type')}" data-remote-search></label>
      <label class="filter-field"><span>${tr('common.type', '类型', 'Type')}</span><select data-type-filter><option value="all">${tr('common.all', '全部', 'All')}</option>${types.map((type) => `<option value="${escapeHtml(type)}" ${state.typeFilter === type ? 'selected' : ''}>${escapeHtml(type)}</option>`).join('')}</select></label>
      <span class="filter-count" aria-live="polite">${visible.length} / ${state.remotes.length}</span>
    </div>

    ${visible.length ? `<div class="remote-grid">${visible.map(remoteCard).join('')}</div>` : state.remotes.length ? `<div class="empty-state"><span class="empty-state-icon">${svg('search', 24)}</span><h3>${tr('remotes.noMatches', '没有匹配的网盘', 'No matching remotes')}</h3><p>${tr('remotes.adjustFilters', '调整搜索词或类型筛选。', 'Adjust the search query or type filter.')}</p><button class="btn btn-secondary" type="button" data-action="clear-filters">${tr('actions.clearFilters', '清除筛选', 'Clear filters')}</button></div>` : `<div class="empty-state"><span class="empty-state-icon">${svg('cloud', 28)}</span><h3>${tr('remotes.empty', '尚未配置网盘', 'No remotes configured')}</h3><p>${tr('remotes.emptyHint', '添加远程存储后即可浏览、同步和迁移文件。', 'Add a remote to browse, sync, and migrate files.')}</p><button class="btn btn-primary" type="button" data-action="providers" ${state.mode !== 'live' ? 'disabled' : ''}>${svg('plus', 17)}<span>${tr('remotes.chooseProvider', '选择存储类型', 'Choose a provider')}</span></button></div>`}
  </section>`;
}

function renderIntoRoot() {
  if (state.root) state.root.innerHTML = renderView();
}

async function loadRemote(name) {
  const [configResult, aboutResult] = await Promise.allSettled([
    api.getRemote(name),
    api.about(fsName(name)),
  ]);
  const config = configResult.status === 'fulfilled' ? remoteConfig(configResult.value) : { type: '', parameters: {} };
  const about = aboutResult.status === 'fulfilled' ? aboutResult.value || {} : {};
  return {
    name,
    type: config.type,
    parameters: config.parameters,
    used: Number(about.used) || 0,
    total: Number(about.total) || 0,
    status: configResult.status === 'rejected' ? 'error' : 'available',
    capacityError: aboutResult.status === 'rejected' ? getErrorMessage(aboutResult.reason) : '',
  };
}

async function loadRemotes({ background = false } = {}) {
  const token = ++state.requestToken;
  state.loading = !background;
  state.refreshing = background;
  if (!background) renderIntoRoot();

  try {
    const connection = await api.checkConnection();
    if (connection === false || connection?.connected === false || connection?.ok === false) throw new Error(tr('remotes.connectionRejected', 'Rclone RC 未响应连接检查', 'Rclone RC did not accept the connection check'));
  } catch (error) {
    if (token !== state.requestToken) return;
    state.mode = 'demo';
    state.loading = false;
    state.refreshing = false;
    state.error = getErrorMessage(error);
    state.warning = '';
    state.remotes = DEMO_REMOTES.map((remote) => ({ ...remote }));
    state.providers = DEMO_PROVIDERS.map(normalizeProvider);
    updateConnection(false, state.error);
    renderIntoRoot();
    return;
  }

  const [namesResult, providersResult] = await Promise.allSettled([api.listRemotes(), api.listProviders()]);
  if (token !== state.requestToken) return;
  if (namesResult.status === 'rejected') {
    state.mode = 'error';
    state.loading = false;
    state.refreshing = false;
    state.error = getErrorMessage(namesResult.reason);
    state.warning = '';
    state.remotes = [];
    updateConnection(true);
    renderIntoRoot();
    return;
  }

  const names = normalizeRemoteNames(namesResult.value);
  const remoteResults = await Promise.allSettled(names.map(loadRemote));
  if (token !== state.requestToken) return;
  state.mode = 'live';
  state.loading = false;
  state.refreshing = false;
  state.error = '';
  state.warning = providersResult.status === 'rejected' ? `${tr('remotes.providersUnavailable', '存储类型列表不可用', 'Provider list unavailable')}：${getErrorMessage(providersResult.reason)}` : '';
  state.providers = providersResult.status === 'fulfilled' ? normalizeProviders(providersResult.value) : state.providers;
  state.remotes = remoteResults.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  updateConnection(true);
  renderIntoRoot();
}

function optionValue(option = {}) {
  if (option.Default !== undefined && option.Default !== null) return option.Default;
  if (option.DefaultStr !== undefined && option.DefaultStr !== null) return option.DefaultStr;
  return '';
}

function optionField(option, values = {}) {
  const name = option.Name || option.name;
  if (!name || option.Hide === true) return '';
  const label = option.FieldName || option.Help?.split('\n')[0] || name;
  const help = String(option.Help || '').split('\n').slice(0, 2).join(' ').trim();
  const value = values[name] ?? optionValue(option);
  const required = option.Required === true;
  const type = String(option.Type || option.type || '').toLowerCase();
  const examples = Array.isArray(option.Examples) ? option.Examples : [];
  const id = `provider-${name.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  let control = '';

  if (type === 'bool' || typeof value === 'boolean') {
    control = `<select id="${id}" name="param:${escapeHtml(name)}"><option value="">${tr('common.useDefault', '使用默认值', 'Use default')}</option><option value="true" ${String(value) === 'true' ? 'selected' : ''}>${tr('common.yes', '是', 'Yes')}</option><option value="false" ${String(value) === 'false' ? 'selected' : ''}>${tr('common.no', '否', 'No')}</option></select>`;
  } else if (examples.length && examples.length <= 30) {
    control = `<select id="${id}" name="param:${escapeHtml(name)}" ${required ? 'required' : ''}><option value="">${tr('common.select', '请选择', 'Select')}</option>${examples.map((example) => {
      const exampleValue = example.Value ?? example.value ?? '';
      const exampleLabel = example.Help || example.help || exampleValue;
      return `<option value="${escapeHtml(exampleValue)}" ${String(value) === String(exampleValue) ? 'selected' : ''}>${escapeHtml(exampleLabel)}</option>`;
    }).join('')}</select>`;
  } else {
    control = `<input id="${id}" type="${option.IsPassword ? 'password' : type === 'int' || type === 'int64' || type === 'size' ? 'text' : 'text'}" name="param:${escapeHtml(name)}" value="${escapeHtml(value)}" autocomplete="${option.IsPassword ? 'new-password' : 'off'}" ${required ? 'required' : ''}>`;
  }

  return `<label class="form-field"><span>${escapeHtml(label)}${required ? ' <b class="required">*</b>' : ''}</span>${control}${help ? `<small>${escapeHtml(help)}</small>` : ''}</label>`;
}

function providerFields(type, values = {}) {
  const provider = providerFor(type);
  if (!provider) return `<div class="alert alert-info">${svg('info', 16)}<span>${tr('remotes.selectProvider', '选择存储类型后显示配置项。', 'Select a provider to show configuration fields.')}</span></div>`;
  const visible = provider.options.filter((option) => option.Advanced !== true);
  const advanced = provider.options.filter((option) => option.Advanced === true);
  return `<div class="provider-form-heading"><span class="provider-icon" aria-hidden="true">${svg('cloud', 20)}</span><div><strong>${escapeHtml(provider.description)}</strong><small>${escapeHtml(provider.name)}</small></div></div><div class="form-grid">${visible.map((option) => optionField(option, values)).join('') || `<p class="form-empty">${tr('remotes.noProviderFields', '此类型没有必填配置项。', 'This provider has no required configuration fields.')}</p>`}</div>${advanced.length ? `<details class="advanced-options"><summary>${svg('sliders-horizontal', 16)}${tr('remotes.advancedOptions', '高级选项', 'Advanced options')} <span>${advanced.length}</span></summary><div class="form-grid">${advanced.map((option) => optionField(option, values)).join('')}</div></details>` : ''}`;
}

function readFormElement(formId, args) {
  const explicit = [...args].find((value) => value instanceof HTMLFormElement);
  return explicit || document.getElementById(formId);
}

async function openRemoteEditor(remote = null, preferredType = '') {
  if (state.mode !== 'live') {
    toast.warning(tr('common.demoReadonly', '演示模式为只读，请先连接 Rclone。', 'Demo mode is read-only. Connect to Rclone first.'));
    return;
  }
  let current = remote;
  if (remote && !remote.parameters) {
    try {
      const response = await api.getRemote(remote.name);
      const config = remoteConfig(response);
      current = { ...remote, ...config };
    } catch (error) {
      toast.error(`${tr('remotes.configLoadFailed', '读取配置失败', 'Failed to load configuration')}：${getErrorMessage(error)}`);
      return;
    }
  }

  const formId = uid('remote-form');
  const initialType = current?.type || preferredType || state.providers[0]?.name || '';
  const typeOptions = state.providers.map((provider) => `<option value="${escapeHtml(provider.name)}" ${provider.name === initialType ? 'selected' : ''}>${escapeHtml(provider.description)} (${escapeHtml(provider.name)})</option>`).join('');
  const content = `<form id="${formId}" class="form-stack remote-editor" novalidate>
    <div class="form-grid">
      <label class="form-field"><span>${tr('remotes.name', '网盘名称', 'Remote name')} <b class="required">*</b></span><input name="name" value="${escapeHtml(current?.name || '')}" pattern="[^:]+" autocomplete="off" required ${current ? 'readonly' : ''}><small>${current ? tr('remotes.nameImmutable', '现有网盘名称不可在此修改。', 'Existing remote names cannot be changed here.') : tr('remotes.nameHelp', '名称中不能包含冒号。', 'Names cannot contain a colon.')}</small></label>
      <label class="form-field"><span>${tr('remotes.provider', '存储类型', 'Provider')} <b class="required">*</b></span><select name="type" data-provider-select required ${current ? 'disabled' : ''}><option value="">${tr('common.select', '请选择', 'Select')}</option>${typeOptions}</select>${current ? `<input type="hidden" name="type" value="${escapeHtml(initialType)}">` : ''}<small>${tr('remotes.providerHelp', '配置项由 Rclone provider 元数据生成。', 'Fields are generated from Rclone provider metadata.')}</small></label>
    </div>
    <div data-provider-fields>${providerFields(initialType, current?.parameters || {})}</div>
  </form>`;

  openModal({
    title: current ? `${tr('actions.edit', '编辑', 'Edit')} ${current.name}` : tr('remotes.add', '添加网盘', 'Add remote'),
    content,
    size: 'lg',
    submitLabel: current ? tr('actions.save', '保存更改', 'Save changes') : tr('actions.create', '创建网盘', 'Create remote'),
    cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
    onOpen: () => {
      const form = document.getElementById(formId);
      const select = form?.querySelector('[data-provider-select]');
      select?.addEventListener('change', () => {
        const container = form.querySelector('[data-provider-fields]');
        if (container) container.innerHTML = providerFields(select.value);
      });
    },
    onSubmit: async (...args) => {
      const form = readFormElement(formId, args);
      if (!form || !form.reportValidity()) return false;
      const formData = new FormData(form);
      const name = String(formData.get('name') || '').trim().replace(/:+$/, '');
      const type = String(formData.get('type') || '').trim();
      const parameters = {};
      for (const [key, value] of formData.entries()) {
        if (!key.startsWith('param:')) continue;
        if (String(value) !== '') parameters[key.slice(6)] = value;
      }
      if (!name || !type) return false;
      try {
        if (current) await api.updateRemote(current.name, current.type, parameters);
        else await api.createRemote(name, type, parameters);
        store.addActivity?.({ title: current ? tr('remotes.updated', '网盘配置已更新', 'Remote updated') : tr('remotes.created', '网盘已创建', 'Remote created'), detail: name, status: 'success', at: Date.now() });
        toast.success(current ? tr('remotes.updated', '网盘配置已更新', 'Remote updated') : tr('remotes.created', '网盘已创建', 'Remote created'));
        await loadRemotes({ background: true });
        return true;
      } catch (error) {
        toast.error(`${current ? tr('remotes.updateFailed', '更新失败', 'Update failed') : tr('remotes.createFailed', '创建失败', 'Create failed')}：${getErrorMessage(error)}`);
        return false;
      }
    },
  });
}

function openProviderBrowser() {
  const modalId = uid('providers-modal');
  const listId = uid('providers-list');
  const providersMarkup = (providers) => providers.map((provider) => `<button class="provider-list-item" type="button" data-provider-pick="${encode(provider.name)}"><span class="provider-icon" aria-hidden="true">${svg('cloud', 18)}</span><span><strong>${escapeHtml(provider.description)}</strong><small>${escapeHtml(provider.name)} · ${provider.options.length} ${tr('remotes.options', '项配置', 'options')}</small></span>${svg('chevron-right', 16)}</button>`).join('') || `<div class="empty-state empty-state-compact"><p>${tr('remotes.noProviders', '没有匹配的存储类型。', 'No matching providers.')}</p></div>`;
  const content = `<div id="${modalId}" class="provider-browser"><label class="search-field">${svg('search', 17)}<span class="sr-only">${tr('remotes.searchProviders', '搜索存储类型', 'Search providers')}</span><input type="search" placeholder="${tr('remotes.providerSearchPlaceholder', '搜索 Google Drive、S3、WebDAV...', 'Search Google Drive, S3, WebDAV...')}" data-provider-search autofocus></label><div id="${listId}" class="provider-list">${providersMarkup(state.providers)}</div></div>`;
  const openedId = openModal({
    title: `${tr('remotes.providers', '存储类型', 'Providers')} (${state.providers.length})`,
    content,
    size: 'lg',
    hideFooter: true,
    onOpen: () => {
      const root = document.getElementById(modalId);
      const input = root?.querySelector('[data-provider-search]');
      const list = document.getElementById(listId);
      input?.addEventListener('input', debounce(() => {
        const query = input.value.trim().toLowerCase();
        const filtered = state.providers.filter((provider) => `${provider.name} ${provider.description}`.toLowerCase().includes(query));
        if (list) list.innerHTML = providersMarkup(filtered);
      }, 120));
      root?.addEventListener('click', (event) => {
        const target = event.target.closest('[data-provider-pick]');
        if (!target || state.mode !== 'live') return;
        closeModal(openedId);
        openRemoteEditor(null, decode(target.dataset.providerPick));
      });
    },
  });
}

async function testRemote(name) {
  if (state.mode !== 'live' || state.testing.has(name)) return;
  state.testing.add(name);
  renderIntoRoot();
  try {
    try {
      await api.about(fsName(name));
    } catch (aboutError) {
      await api.list(fsName(name), '', { maxDepth: 1 });
      if (!aboutError) throw aboutError;
    }
    state.testedAt.set(name, Date.now());
    toast.success(`${name}：${tr('remotes.connectionOk', '连接正常', 'Connection successful')}`);
  } catch (error) {
    toast.error(`${name}：${getErrorMessage(error)}`);
  } finally {
    state.testing.delete(name);
    renderIntoRoot();
  }
}

async function deleteRemote(name) {
  if (state.mode !== 'live') return;
  const accepted = await confirmModal({
    title: tr('remotes.deleteTitle', '删除网盘', 'Delete remote'),
    message: `${tr('remotes.deleteConfirm', '这将从 rclone.conf 中删除该配置。远程文件不会被删除。', 'This removes the configuration from rclone.conf. Remote files will not be deleted.')}\n\n${name}`,
    confirmLabel: tr('actions.delete', '删除', 'Delete'),
    cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
    danger: true,
  });
  if (!accepted) return;
  try {
    await api.deleteRemote(name);
    store.addActivity?.({ title: tr('remotes.deleted', '网盘配置已删除', 'Remote deleted'), detail: name, status: 'warning', at: Date.now() });
    toast.success(tr('remotes.deleted', '网盘配置已删除', 'Remote deleted'));
    await loadRemotes({ background: true });
  } catch (error) {
    toast.error(`${tr('remotes.deleteFailed', '删除失败', 'Delete failed')}：${getErrorMessage(error)}`);
  }
}

function navigateToExplorer(name) {
  try {
    store.set('explorerSeed', { remote: name, at: Date.now() });
  } catch {
    // Explorer falls back to its first available remote.
  }
  try {
    router.navigate('/explorer');
  } catch {
    window.location.hash = '#/explorer';
  }
}

function onClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  const name = decode(target.dataset.remote);
  if (action === 'refresh' || action === 'retry') loadRemotes({ background: action === 'refresh' });
  if (action === 'create') openRemoteEditor();
  if (action === 'providers') openProviderBrowser();
  if (action === 'clear-filters') {
    state.search = '';
    state.typeFilter = 'all';
    renderIntoRoot();
  }
  if (action === 'browse') navigateToExplorer(name);
  if (action === 'test') testRemote(name);
  if (action === 'edit') {
    const remote = state.remotes.find((item) => item.name === name);
    if (remote) openRemoteEditor(remote);
  }
  if (action === 'delete') deleteRemote(name);
}

function onInput(event) {
  if (!event.target.matches('[data-remote-search]')) return;
  state.search = event.target.value;
  const value = state.search;
  renderIntoRoot();
  const input = state.root?.querySelector('[data-remote-search]');
  if (input) {
    input.focus();
    input.setSelectionRange(value.length, value.length);
  }
}

function onChange(event) {
  if (!event.target.matches('[data-type-filter]')) return;
  state.typeFilter = event.target.value;
  renderIntoRoot();
}

const remotesPage = {
  titleKey: 'nav.remotes',

  async render() {
    return renderView();
  },

  mount(root) {
    state.root = root;
    state.root.addEventListener('click', onClick);
    state.root.addEventListener('input', onInput);
    state.root.addEventListener('change', onChange);
    loadRemotes();
  },

  unmount() {
    state.requestToken += 1;
    state.root?.removeEventListener('click', onClick);
    state.root?.removeEventListener('input', onInput);
    state.root?.removeEventListener('change', onChange);
    state.root = null;
    state.testing.clear();
  },
};

export default remotesPage;
