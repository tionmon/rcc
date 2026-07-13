import { api } from '../api.js';
import { store } from '../state.js';
import {
  icon,
  escapeHtml,
  formatBytes,
  formatDuration,
  formatSpeed,
  relativeTime,
  getErrorMessage,
} from '../utils.js';
import { router } from '../router.js';
import { confirmModal } from '../components/modal.js';
import { toast } from '../components/toast.js';
import { t } from '../i18n.js';

const POLL_INTERVAL = 12_000;

const DEMO_DATA = Object.freeze({
  remotes: [
    { name: 'Team Drive', type: 'drive', used: 824_633_720_832, total: 2_199_023_255_552 },
    { name: 'Archive S3', type: 's3', used: 1_597_117_456_384, total: 5_497_558_138_880 },
    { name: 'Design Dropbox', type: 'dropbox', used: 256_624_295_936, total: 549_755_813_888 },
  ],
  stats: {
    bytes: 3_154_870_272,
    speed: 18_643_872,
    totalBytes: 7_516_192_768,
    eta: 234,
    errors: 0,
    checks: 184,
    transferring: [
      { name: 'Q3/product-shoot-raw.zip', bytes: 3_154_870_272, size: 7_516_192_768, speed: 18_643_872, eta: 234 },
    ],
  },
  memstats: { Alloc: 83_886_080, Sys: 201_326_592, HeapObjects: 92_814 },
  version: { version: 'v1.70.2', goVersion: 'go1.24.4', os: 'windows', arch: 'amd64' },
  jobs: ['1842'],
  activities: [
    { id: 'demo-a1', title: '同步任务已完成', detail: 'Team Drive / Marketing', status: 'success', at: Date.now() - 8 * 60_000 },
    { id: 'demo-a2', title: '已创建远程存储', detail: 'Archive S3', status: 'info', at: Date.now() - 42 * 60_000 },
    { id: 'demo-a3', title: '传输完成', detail: '24 个文件，18.6 GB', status: 'success', at: Date.now() - 2.4 * 60 * 60_000 },
  ],
});

const state = {
  root: null,
  mode: 'loading',
  loading: true,
  refreshing: false,
  error: '',
  warnings: [],
  remotes: [],
  stats: {},
  memstats: {},
  version: {},
  jobs: [],
  activities: [],
  updatedAt: null,
  pollTimer: null,
  requestToken: 0,
  unsubscribe: null,
};

function tr(key, fallback) {
  try {
    const value = t(key);
    return value && value !== key ? value : fallback;
  } catch {
    return fallback;
  }
}

function svg(name, size = 18) {
  try {
    return icon(name, size) || '';
  } catch {
    return '';
  }
}

function clampPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(100, Math.max(0, number));
}

function fsName(name) {
  const value = String(name || '').trim();
  return value.endsWith(':') ? value : `${value}:`;
}

function normalizeRemoteNames(response) {
  if (Array.isArray(response)) return response;
  if (Array.isArray(response?.remotes)) return response.remotes;
  return [];
}

function normalizeJobs(response) {
  const jobs = Array.isArray(response) ? response : response?.jobids;
  return Array.isArray(jobs) ? jobs.map(String) : [];
}

function normalizeActivities() {
  try {
    const snapshot = store.getState?.() || {};
    const activities = snapshot.activities || snapshot.activity || [];
    return Array.isArray(activities) ? activities.slice(0, 8) : [];
  } catch {
    return [];
  }
}

function activityTime(activity) {
  return activity?.at || activity?.timestamp || activity?.time || activity?.createdAt || Date.now();
}

function markConnection(connected, detail = '') {
  try {
    store.set('connection', {
      connected,
      checkedAt: Date.now(),
      detail,
    });
  } catch {
    // The dashboard remains usable if the shared store has not initialized yet.
  }
}

function isConnectionAvailable(result) {
  if (result === false || result?.connected === false || result?.ok === false) return false;
  return result !== null;
}

function metricCard({ iconName, label, value, meta, tone = 'neutral' }) {
  return `
    <article class="metric-card metric-card--${tone}">
      <span class="metric-card__icon" aria-hidden="true">${svg(iconName, 18)}</span>
      <div class="metric-card__body">
        <span class="metric-card__label">${escapeHtml(label)}</span>
        <strong class="metric-card__value">${escapeHtml(value)}</strong>
        <span class="metric-card__meta">${escapeHtml(meta)}</span>
      </div>
    </article>`;
}

function progressBar(value, label) {
  const percent = clampPercent(value);
  return `
    <div class="progress progress--compact" role="progressbar" aria-label="${escapeHtml(label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent.toFixed(0)}">
      <span class="progress__bar" style="width:${percent.toFixed(2)}%"></span>
    </div>`;
}

function ring(value, label) {
  const percent = clampPercent(value);
  return `
    <span class="storage-ring" role="img" aria-label="${escapeHtml(`${label} ${percent.toFixed(0)}%`)}" style="--progress:${percent.toFixed(2)}">
      <strong>${percent.toFixed(0)}%</strong>
    </span>`;
}

function statusBanner() {
  if (state.mode === 'demo') {
    return `
      <div class="status-banner status-banner--demo" role="status">
        <span class="status-banner__icon" aria-hidden="true">${svg('flask-conical', 18)}</span>
        <div><strong>${tr('common.demoMode', '演示模式')}</strong><span>${tr('dashboard.demoNotice', '未连接到 Rclone，当前数据仅用于界面预览，所有写操作均已禁用。')}</span></div>
        <button class="btn btn--secondary btn--sm" type="button" data-action="retry">${svg('plug-zap', 16)}<span>${tr('common.reconnect', '重新连接')}</span></button>
      </div>`;
  }
  if (state.mode === 'error') {
    return `
      <div class="status-banner status-banner--danger" role="alert">
        <span class="status-banner__icon" aria-hidden="true">${svg('circle-alert', 18)}</span>
        <div><strong>${tr('common.loadFailed', '数据加载失败')}</strong><span>${escapeHtml(state.error)}</span></div>
        <button class="btn btn--secondary btn--sm" type="button" data-action="retry">${svg('rotate-cw', 16)}<span>${tr('common.retry', '重试')}</span></button>
      </div>`;
  }
  if (state.warnings.length) {
    return `
      <div class="status-banner status-banner--warning" role="status">
        <span class="status-banner__icon" aria-hidden="true">${svg('triangle-alert', 18)}</span>
        <div><strong>${tr('dashboard.partialData', '部分数据不可用')}</strong><span>${escapeHtml(state.warnings.join('；'))}</span></div>
      </div>`;
  }
  return '';
}

function storageCards() {
  if (!state.remotes.length) {
    return `
      <div class="empty-state empty-state--compact">
        <span class="empty-state__icon" aria-hidden="true">${svg('hard-drive', 24)}</span>
        <strong>${tr('dashboard.noRemotes', '尚未配置远程存储')}</strong>
        <button class="btn btn--secondary btn--sm" type="button" data-route="/remotes">${svg('plus', 16)}<span>${tr('remotes.add', '添加网盘')}</span></button>
      </div>`;
  }

  return `<div class="storage-grid">${state.remotes.map((remote) => {
    const total = Number(remote.total) || 0;
    const used = Number(remote.used) || 0;
    const percent = total > 0 ? (used / total) * 100 : 0;
    const unavailable = !total;
    return `
      <article class="storage-card">
        <div class="storage-card__main">
          <span class="provider-mark provider-mark--${escapeHtml(remote.type || 'remote')}" aria-hidden="true">${svg('cloud', 18)}</span>
          <div class="storage-card__identity">
            <strong title="${escapeHtml(remote.name)}">${escapeHtml(remote.name)}</strong>
            <span>${escapeHtml(remote.type || tr('common.remote', '远程存储'))}</span>
          </div>
          ${ring(percent, remote.name)}
        </div>
        <div class="storage-card__usage">
          ${progressBar(percent, `${remote.name} ${tr('common.storageUsage', '存储用量')}`)}
          <span>${unavailable ? tr('dashboard.capacityUnavailable', '容量信息不可用') : `${formatBytes(used)} / ${formatBytes(total)}`}</span>
        </div>
        <button class="storage-card__link" type="button" data-action="browse-remote" data-remote="${escapeHtml(remote.name)}">
          <span>${tr('dashboard.openExplorer', '浏览文件')}</span>${svg('arrow-up-right', 15)}
        </button>
      </article>`;
  }).join('')}</div>`;
}

function transferRows() {
  const transferring = Array.isArray(state.stats?.transferring) ? state.stats.transferring : [];
  if (!transferring.length) {
    return `
      <div class="empty-state empty-state--compact">
        <span class="empty-state__icon" aria-hidden="true">${svg('circle-check', 24)}</span>
        <strong>${tr('dashboard.noTransfers', '当前没有活动传输')}</strong>
        <span>${tr('dashboard.queueClear', '传输队列已清空')}</span>
      </div>`;
  }

  return `<div class="transfer-list">${transferring.slice(0, 5).map((item) => {
    const size = Number(item.size) || 0;
    const bytes = Number(item.bytes) || 0;
    const percent = size > 0 ? (bytes / size) * 100 : Number(item.percentage) || 0;
    return `
      <article class="transfer-row">
        <span class="transfer-row__icon" aria-hidden="true">${svg('file-up', 17)}</span>
        <div class="transfer-row__main">
          <div class="transfer-row__title"><strong title="${escapeHtml(item.name || '')}">${escapeHtml(item.name || tr('common.unknownFile', '未知文件'))}</strong><span>${percent.toFixed(0)}%</span></div>
          ${progressBar(percent, item.name || tr('common.transfer', '传输'))}
          <div class="transfer-row__meta"><span>${formatBytes(bytes)} / ${formatBytes(size)}</span><span>${formatSpeed(item.speed || state.stats.speed || 0)}</span><span>ETA ${formatDuration(item.eta || state.stats.eta || 0)}</span></div>
        </div>
      </article>`;
  }).join('')}</div>`;
}

function activityRows() {
  const activities = state.activities.length ? state.activities : [];
  if (!activities.length) {
    return `<div class="empty-state empty-state--compact"><span class="empty-state__icon" aria-hidden="true">${svg('history', 24)}</span><strong>${tr('dashboard.noActivity', '暂无活动记录')}</strong></div>`;
  }
  return `<ol class="activity-list">${activities.slice(0, 7).map((activity) => {
    const status = activity.status || activity.level || 'info';
    const title = activity.title || activity.action || activity.message || tr('common.activity', '系统活动');
    const detail = activity.detail || activity.description || '';
    return `
      <li class="activity-item activity-item--${escapeHtml(status)}">
        <span class="activity-item__marker" aria-hidden="true">${svg(status === 'success' ? 'check' : status === 'error' ? 'x' : 'arrow-right', 13)}</span>
        <div><strong>${escapeHtml(title)}</strong>${detail ? `<span>${escapeHtml(detail)}</span>` : ''}</div>
        <time datetime="${new Date(activityTime(activity)).toISOString()}">${escapeHtml(relativeTime(activityTime(activity)))}</time>
      </li>`;
  }).join('')}</ol>`;
}

function skeletonView() {
  return `
    <section class="page dashboard-page" aria-busy="true" aria-label="${tr('common.loading', '正在加载')}">
      <div class="page-toolbar"><div><span class="skeleton skeleton--text skeleton--sm"></span><span class="skeleton skeleton--text skeleton--lg"></span></div><span class="skeleton skeleton--button"></span></div>
      <div class="metric-grid">${Array.from({ length: 4 }, () => '<span class="skeleton skeleton--metric"></span>').join('')}</div>
      <div class="dashboard-grid"><span class="skeleton skeleton--panel"></span><span class="skeleton skeleton--panel"></span><span class="skeleton skeleton--panel"></span></div>
    </section>`;
}

function renderView() {
  if (state.loading) return skeletonView();

  const stats = state.stats || {};
  const memoryUsed = Number(state.memstats?.Alloc) || 0;
  const memoryTotal = Number(state.memstats?.Sys) || 0;
  const memoryPercent = memoryTotal ? (memoryUsed / memoryTotal) * 100 : 0;
  const transferPercent = Number(stats.totalBytes) > 0 ? (Number(stats.bytes) / Number(stats.totalBytes)) * 100 : 0;
  const version = state.version?.version || state.version?.Version || tr('common.unavailable', '不可用');
  const platform = [state.version?.os || state.version?.OS, state.version?.arch || state.version?.Arch].filter(Boolean).join(' / ') || tr('common.unknown', '未知');

  return `
    <section class="page dashboard-page" data-mode="${state.mode}">
      <header class="page-toolbar">
        <div class="page-toolbar__title">
          <span class="page-eyebrow">${tr('dashboard.eyebrow', 'CONTROL PLANE')}</span>
          <h2>${tr('dashboard.title', '仪表板')}</h2>
          <p>${state.updatedAt ? `${tr('common.updated', '更新于')} ${escapeHtml(relativeTime(state.updatedAt))}` : tr('dashboard.overview', '云存储运行概览')}</p>
        </div>
        <div class="page-toolbar__actions">
          <span class="connection-chip connection-chip--${state.mode === 'live' ? 'online' : 'offline'}"><span aria-hidden="true"></span>${state.mode === 'live' ? tr('common.connected', '已连接') : tr('common.offline', '未连接')}</span>
          <button class="btn btn--secondary" type="button" data-action="refresh" ${state.refreshing ? 'disabled' : ''}>${svg('refresh-cw', 17)}<span>${state.refreshing ? tr('common.refreshing', '刷新中') : tr('common.refresh', '刷新')}</span></button>
        </div>
      </header>

      ${statusBanner()}

      <div class="metric-grid" aria-label="${tr('dashboard.systemMetrics', '系统指标')}">
        ${metricCard({ iconName: 'gauge', label: tr('dashboard.transferSpeed', '当前速度'), value: formatSpeed(stats.speed || 0), meta: `${(Array.isArray(stats.transferring) ? stats.transferring.length : 0)} ${tr('dashboard.activeFiles', '个活动文件')}`, tone: 'primary' })}
        ${metricCard({ iconName: 'memory-stick', label: tr('dashboard.memory', 'Rclone 内存'), value: formatBytes(memoryUsed), meta: memoryTotal ? `${memoryPercent.toFixed(0)}% ${tr('common.ofSystem', '占 RC 内存池')}` : tr('common.unavailable', '不可用'), tone: 'cyan' })}
        ${metricCard({ iconName: 'briefcase-business', label: tr('dashboard.activeJobs', '活动任务'), value: String(state.jobs.length), meta: state.jobs.length ? tr('dashboard.jobsRunning', '正在后台运行') : tr('dashboard.queueClear', '传输队列已清空'), tone: 'amber' })}
        ${metricCard({ iconName: 'circle-alert', label: tr('dashboard.errors', '传输错误'), value: String(Number(stats.errors) || 0), meta: `${Number(stats.checks) || 0} ${tr('dashboard.checks', '项检查')}`, tone: Number(stats.errors) ? 'danger' : 'success' })}
      </div>

      <section class="page-section">
        <div class="section-heading"><div><span>${tr('dashboard.storage', '存储')}</span><h2>${tr('dashboard.storageOverview', '空间概览')}</h2></div><button class="btn btn--ghost btn--sm" type="button" data-route="/remotes">${tr('common.manage', '管理')}${svg('arrow-right', 15)}</button></div>
        ${storageCards()}
      </section>

      <div class="dashboard-grid">
        <section class="dashboard-panel dashboard-panel--transfers">
          <div class="section-heading"><div><span>${tr('dashboard.transfer', 'TRANSFER')}</span><h2>${tr('dashboard.activeTransfers', '活动传输')}</h2></div><button class="btn btn--ghost btn--sm" type="button" data-route="/transfers">${tr('common.viewAll', '查看全部')}${svg('arrow-right', 15)}</button></div>
          ${transferRows()}
          ${stats.totalBytes ? `<div class="transfer-summary"><span>${tr('dashboard.sessionProgress', '本次进度')}</span><strong>${transferPercent.toFixed(0)}%</strong>${progressBar(transferPercent, tr('dashboard.sessionProgress', '本次进度'))}</div>` : ''}
        </section>

        <section class="dashboard-panel dashboard-panel--activity">
          <div class="section-heading"><div><span>${tr('dashboard.activity', 'ACTIVITY')}</span><h2>${tr('dashboard.recentActivity', '最近活动')}</h2></div></div>
          ${activityRows()}
        </section>

        <aside class="dashboard-side">
          <section class="dashboard-panel dashboard-panel--quick">
            <div class="section-heading"><div><span>${tr('dashboard.actions', 'ACTIONS')}</span><h2>${tr('dashboard.quickActions', '快捷操作')}</h2></div></div>
            <div class="quick-action-grid">
              <button type="button" data-route="/explorer">${svg('folders', 18)}<span>${tr('nav.explorer', '文件浏览')}</span></button>
              <button type="button" data-route="/sync">${svg('refresh-cw', 18)}<span>${tr('nav.sync', '新建同步')}</span></button>
              <button type="button" data-route="/remotes">${svg('cloud-cog', 18)}<span>${tr('nav.remotes', '网盘管理')}</span></button>
              <button type="button" data-route="/migration">${svg('arrow-right-left', 18)}<span>${tr('nav.migration', '云盘迁移')}</span></button>
            </div>
          </section>

          <section class="dashboard-panel dashboard-panel--runtime">
            <div class="section-heading"><div><span>${tr('dashboard.runtime', 'RUNTIME')}</span><h2>Rclone</h2></div><span class="badge badge--${state.mode === 'live' ? 'success' : 'neutral'}">${escapeHtml(version)}</span></div>
            <dl class="runtime-list">
              <div><dt>${tr('dashboard.platform', '平台')}</dt><dd>${escapeHtml(platform)}</dd></div>
              <div><dt>Go</dt><dd>${escapeHtml(state.version?.goVersion || tr('common.unavailable', '不可用'))}</dd></div>
              <div><dt>${tr('dashboard.heapObjects', '堆对象')}</dt><dd>${Number(state.memstats?.HeapObjects || 0).toLocaleString()}</dd></div>
              <div><dt>CPU</dt><dd>${state.mode === 'demo' ? '18% · DEMO' : tr('dashboard.notExposed', 'RC 未提供')}</dd></div>
            </dl>
          </section>
        </aside>
      </div>
    </section>`;
}

function renderIntoRoot() {
  if (state.root) state.root.innerHTML = renderView();
}

async function loadDashboard({ background = false } = {}) {
  const token = ++state.requestToken;
  let connection = null;
  if (background) state.refreshing = true;
  else state.loading = true;
  if (!background) renderIntoRoot();

  try {
    connection = await api.checkConnection();
    if (!isConnectionAvailable(connection)) throw new Error(tr('dashboard.connectionRejected', 'Rclone RC 未响应连接检查'));
  } catch (error) {
    if (token !== state.requestToken) return;
    state.mode = 'demo';
    state.loading = false;
    state.refreshing = false;
    state.error = getErrorMessage(error);
    state.warnings = [];
    state.remotes = DEMO_DATA.remotes.map((item) => ({ ...item }));
    state.stats = { ...DEMO_DATA.stats, transferring: DEMO_DATA.stats.transferring.map((item) => ({ ...item })) };
    state.memstats = { ...DEMO_DATA.memstats };
    state.version = { ...DEMO_DATA.version };
    state.jobs = [...DEMO_DATA.jobs];
    state.activities = DEMO_DATA.activities.map((item) => ({ ...item }));
    state.updatedAt = Date.now();
    markConnection(false, state.error);
    renderIntoRoot();
    return;
  }

  const [remotesResult, statsResult, memoryResult, versionResult, jobsResult] = await Promise.allSettled([
    api.listRemotes(),
    api.stats(),
    api.memstats(),
    api.version(),
    api.listJobs(),
  ]);

  if (token !== state.requestToken) return;
  const warnings = [];
  const names = remotesResult.status === 'fulfilled' ? normalizeRemoteNames(remotesResult.value) : [];
  if (remotesResult.status === 'rejected') warnings.push(`${tr('nav.remotes', '网盘')}: ${getErrorMessage(remotesResult.reason)}`);

  const storageResults = await Promise.allSettled(names.map(async (name) => {
    try {
      const about = await api.about(fsName(name));
      return {
        name,
        type: about?.type || '',
        used: Number(about?.used) || 0,
        total: Number(about?.total) || 0,
      };
    } catch {
      return { name, type: '', used: 0, total: 0 };
    }
  }));

  if (token !== state.requestToken) return;
  state.mode = 'live';
  state.loading = false;
  state.refreshing = false;
  state.error = '';
  state.warnings = warnings;
  state.remotes = storageResults.filter((result) => result.status === 'fulfilled').map((result) => result.value);
  state.stats = statsResult.status === 'fulfilled' ? statsResult.value || {} : {};
  state.memstats = memoryResult.status === 'fulfilled' ? memoryResult.value || {} : {};
  state.version = versionResult.status === 'fulfilled' ? versionResult.value || {} : connection || {};
  state.jobs = jobsResult.status === 'fulfilled' ? normalizeJobs(jobsResult.value) : [];
  state.activities = normalizeActivities();
  state.updatedAt = Date.now();

  if (statsResult.status === 'rejected') warnings.push(`${tr('dashboard.transfer', '传输')}: ${getErrorMessage(statsResult.reason)}`);
  if (memoryResult.status === 'rejected') warnings.push(`${tr('dashboard.memory', '内存')}: ${getErrorMessage(memoryResult.reason)}`);
  if (versionResult.status === 'rejected') warnings.push(`${tr('dashboard.version', '版本')}: ${getErrorMessage(versionResult.reason)}`);
  if (jobsResult.status === 'rejected') warnings.push(`${tr('dashboard.jobs', '任务')}: ${getErrorMessage(jobsResult.reason)}`);

  markConnection(true);
  renderIntoRoot();
}

function navigate(path) {
  try {
    router.navigate(path);
  } catch {
    window.location.hash = `#${path}`;
  }
}

async function stopJob(jobId) {
  if (state.mode !== 'live') {
    toast.warning(tr('common.demoReadonly', '演示数据为只读，未向 Rclone 发送请求。'));
    return;
  }
  const accepted = await confirmModal({
    title: tr('dashboard.stopJob', '停止任务'),
    message: `${tr('dashboard.stopJobConfirm', '确定停止任务')} ${jobId}？`,
    confirmLabel: tr('common.stop', '停止'),
    cancelLabel: tr('common.cancel', '取消'),
    danger: true,
  });
  if (!accepted) return;
  try {
    await api.stopJob(jobId);
    store.addActivity?.({ title: tr('dashboard.jobStopped', '任务已停止'), detail: `Job ${jobId}`, status: 'warning', at: Date.now() });
    toast.success(tr('dashboard.jobStopped', '任务已停止'));
    await loadDashboard({ background: true });
  } catch (error) {
    toast.error(`${tr('dashboard.stopFailed', '停止失败')}：${getErrorMessage(error)}`);
  }
}

function onClick(event) {
  const routeTarget = event.target.closest('[data-route]');
  if (routeTarget) {
    navigate(routeTarget.dataset.route);
    return;
  }

  const actionTarget = event.target.closest('[data-action]');
  if (!actionTarget) return;
  const { action } = actionTarget.dataset;
  if (action === 'refresh' || action === 'retry') loadDashboard({ background: action === 'refresh' });
  if (action === 'browse-remote') {
    try {
      store.set('explorerSeed', { remote: actionTarget.dataset.remote, at: Date.now() });
    } catch {
      // Explorer can still open with its default remote.
    }
    navigate('/explorer');
  }
  if (action === 'stop-job') stopJob(actionTarget.dataset.jobId);
}

function onVisibilityChange() {
  if (!document.hidden && state.mode === 'live') loadDashboard({ background: true });
}

const dashboardPage = {
  titleKey: 'nav.dashboard',

  async render() {
    return renderView();
  },

  mount(root) {
    state.root = root;
    root.addEventListener('click', onClick);
    document.addEventListener('visibilitychange', onVisibilityChange);
    try {
      state.unsubscribe = store.subscribe?.(() => {
        if (!state.root || state.mode !== 'live') return;
        state.activities = normalizeActivities();
        renderIntoRoot();
      });
    } catch {
      state.unsubscribe = null;
    }
    loadDashboard();
    state.pollTimer = window.setInterval(() => {
      if (!document.hidden && state.mode === 'live') loadDashboard({ background: true });
    }, POLL_INTERVAL);
  },

  unmount() {
    state.requestToken += 1;
    if (state.root) state.root.removeEventListener('click', onClick);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (state.pollTimer) window.clearInterval(state.pollTimer);
    if (typeof state.unsubscribe === 'function') state.unsubscribe();
    state.root = null;
    state.pollTimer = null;
    state.unsubscribe = null;
  },
};

export default dashboardPage;
