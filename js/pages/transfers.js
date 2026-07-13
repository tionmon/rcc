import { api } from '../api.js';
import { store } from '../state.js';
import { t } from '../i18n.js';
import {
  clamp,
  escapeHtml,
  formatBytes,
  formatDateTime,
  formatDuration,
  formatSpeed,
  getErrorMessage,
  icon,
} from '../utils.js';
import { toast } from '../components/toast.js';
import { createLineChart } from '../components/chart.js';

let pageRoot = null;
let pollTimer = 0;
let speedChart = null;
let speedSamples = [];
let loading = false;
let disposed = false;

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

function safeFormat(formatter, value, fallback = '—') {
  try {
    return value == null ? fallback : formatter(value);
  } catch {
    return fallback;
  }
}

function extractJobIds(payload) {
  const source = payload?.jobids ?? payload?.jobIds ?? payload?.jobs ?? payload;
  if (!Array.isArray(source)) return [];
  return source.map((entry) => (typeof entry === 'object' ? entry.id ?? entry.jobid : entry)).filter(Boolean);
}

function extractHistory(payload) {
  const source = payload?.transferred ?? payload?.items ?? payload;
  return Array.isArray(source) ? source : [];
}

function transferRows(stats) {
  return Array.isArray(stats?.transferring) ? stats.transferring : [];
}

function getSpeed(stats) {
  const direct = Number(stats?.speed ?? stats?.bytesPerSecond);
  if (Number.isFinite(direct)) return Math.max(0, direct);
  return transferRows(stats).reduce((sum, transfer) => sum + Math.max(0, Number(transfer.speed) || 0), 0);
}

function getPercent(item) {
  const explicit = Number(item?.percentage ?? item?.percent);
  if (Number.isFinite(explicit)) return clamp(explicit, 0, 100);
  const bytes = Number(item?.bytes) || 0;
  const size = Number(item?.size) || 0;
  return size > 0 ? clamp((bytes / size) * 100, 0, 100) : 0;
}

function statusBadge(job) {
  if (job?.error && !job?.finished) {
    return `<span class="badge badge-danger">${tr('common.unavailable', '不可用', 'Unavailable')}</span>`;
  }
  if (job?.finished) {
    return job.success === false || job.error
      ? `<span class="badge badge-danger">${tr('status.failed', '失败', 'Failed')}</span>`
      : `<span class="badge badge-success">${tr('status.completed', '已完成', 'Completed')}</span>`;
  }
  return `<span class="badge badge-info">${tr('status.running', '运行中', 'Running')}</span>`;
}

function renderTransferRows(items) {
  const container = pageRoot?.querySelector('[data-transfer-files]');
  if (!container) return;

  if (!items.length) {
    container.innerHTML = `<div class="empty-state compact">
      <span class="empty-state-icon" aria-hidden="true">${icon('circle-check')}</span>
      <p>${tr('transfers.noActiveFiles', '当前没有正在传输的文件', 'No files are being transferred')}</p>
    </div>`;
    return;
  }

  container.innerHTML = items.map((item) => {
    const percent = getPercent(item);
    const name = escapeHtml(item.name || item.path || tr('common.unknownFile', '未知文件', 'Unknown file'));
    return `<div class="transfer-row">
      <div class="transfer-row-main">
        <span class="transfer-file-icon" aria-hidden="true">${icon('file')}</span>
        <div class="transfer-file-copy">
          <strong title="${name}">${name}</strong>
          <span>${safeFormat(formatBytes, item.bytes, '0 B')} / ${safeFormat(formatBytes, item.size)}</span>
        </div>
        <div class="transfer-file-meta">
          <span>${safeFormat(formatSpeed, item.speed, '0 B/s')}</span>
          <span>${item.eta == null ? '—' : safeFormat(formatDuration, item.eta)}</span>
        </div>
      </div>
      <div class="progress" role="progressbar" aria-label="${name}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}">
        <span class="progress-bar" style="width:${percent}%"></span>
      </div>
    </div>`;
  }).join('');
}

function renderJobs(jobs) {
  const body = pageRoot?.querySelector('[data-jobs-body]');
  if (!body) return;

  if (!jobs.length) {
    body.innerHTML = `<tr><td colspan="5"><div class="empty-state compact">${tr(
      'transfers.noJobs',
      '没有活动任务',
      'No active jobs',
    )}</div></td></tr>`;
    return;
  }

  body.innerHTML = jobs.map((job) => {
    const id = String(job.id ?? job.jobid ?? '—');
    const operation = job.group || job.type || job.command || tr('common.backgroundJob', '后台任务', 'Background job');
    const started = job.startTime || job.startedAt;
    const duration = job.duration ?? job.elapsedTime;
    return `<tr>
      <td><span class="mono">#${escapeHtml(id)}</span></td>
      <td>${escapeHtml(operation)}</td>
      <td>${statusBadge(job)}</td>
      <td>${duration != null ? safeFormat(formatDuration, duration) : safeFormat(formatDateTime, started)}</td>
      <td class="table-actions">
        <button class="btn btn-danger btn-sm" type="button" data-stop-job="${encodeURIComponent(id)}">
          ${icon('square')}<span>${tr('actions.stop', '停止', 'Stop')}</span>
        </button>
      </td>
    </tr>`;
  }).join('');
}

function renderHistory(items) {
  const body = pageRoot?.querySelector('[data-history-body]');
  if (!body) return;

  if (!items.length) {
    body.innerHTML = `<tr><td colspan="5"><div class="empty-state compact">${tr(
      'transfers.noHistory',
      '暂无传输历史',
      'No transfer history yet',
    )}</div></td></tr>`;
    return;
  }

  body.innerHTML = items.slice(0, 40).map((item) => {
    const failed = Boolean(item.error || item.success === false);
    return `<tr>
      <td><span class="file-name-cell">${icon(failed ? 'file-x' : 'file-check')}<span>${escapeHtml(item.name || item.path || '—')}</span></span></td>
      <td>${safeFormat(formatBytes, item.size ?? item.bytes)}</td>
      <td>${safeFormat(formatDateTime, item.when ?? item.time ?? item.completedAt)}</td>
      <td>${failed
        ? `<span class="badge badge-danger">${tr('status.failed', '失败', 'Failed')}</span>`
        : `<span class="badge badge-success">${tr('status.completed', '已完成', 'Completed')}</span>`}</td>
      <td class="text-muted">${escapeHtml(item.error || item.group || '—')}</td>
    </tr>`;
  }).join('');
}

function updateSummary(stats, jobs, history) {
  const activeJobs = jobs.filter((job) => !job.finished).length;
  const speed = getSpeed(stats);
  const errors = Number(stats?.errors) || jobs.filter((job) => job.error || job.success === false).length;
  const completed = history.length || Number(stats?.transfers) || 0;
  const values = {
    active: String(activeJobs),
    speed: safeFormat(formatSpeed, speed, '0 B/s'),
    completed: String(completed),
    errors: String(errors),
  };
  Object.entries(values).forEach(([key, value]) => {
    const element = pageRoot?.querySelector(`[data-metric="${key}"]`);
    if (element) element.textContent = value;
  });

  const timestamp = new Date();
  speedSamples.push({ value: speed, label: timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
  speedSamples = speedSamples.slice(-30);
  speedChart?.update({
    data: speedSamples,
    ariaLabel: tr('transfers.speedChart', '全局传输速度趋势', 'Global transfer speed trend'),
  });
}

async function getJobs() {
  const result = await api.listJobs();
  const ids = extractJobIds(result);
  const statuses = await Promise.allSettled(ids.map((id) => api.jobStatus(id)));
  return statuses.map((status, index) => status.status === 'fulfilled'
    ? { id: ids[index], ...status.value }
    : { id: ids[index], error: getErrorMessage(status.reason), finished: false });
}

async function refreshData({ announce = false } = {}) {
  if (loading || disposed || !pageRoot) return;
  loading = true;
  const refreshButton = pageRoot.querySelector('[data-refresh-transfers]');
  refreshButton?.setAttribute('aria-busy', 'true');
  if (refreshButton) refreshButton.disabled = true;

  try {
    const [statsResult, jobsResult, historyResult] = await Promise.allSettled([
      api.stats(),
      getJobs(),
      api.transferred(),
    ]);
    if (disposed || !pageRoot) return;

    const stats = statsResult.status === 'fulfilled' ? statsResult.value : {};
    const jobs = jobsResult.status === 'fulfilled' ? jobsResult.value : [];
    const history = historyResult.status === 'fulfilled' ? extractHistory(historyResult.value) : [];
    renderTransferRows(transferRows(stats));
    renderJobs(jobs.filter((job) => !job.finished));
    renderHistory(history);
    updateSummary(stats, jobs, history);

    const failures = [statsResult, jobsResult, historyResult].filter((result) => result.status === 'rejected');
    const notice = pageRoot.querySelector('[data-transfer-notice]');
    if (notice) {
      notice.hidden = failures.length === 0;
      notice.textContent = failures.length
        ? tr('transfers.partialData', '部分传输数据暂时不可用，请检查 Rclone 连接。', 'Some transfer data is unavailable. Check the Rclone connection.')
        : '';
    }
    if (announce) {
      notify(failures.length ? 'warning' : 'success', failures.length
        ? tr('messages.partialRefresh', '已刷新可用数据', 'Available data refreshed')
        : tr('messages.refreshed', '数据已刷新', 'Data refreshed'));
    }
  } finally {
    loading = false;
    if (refreshButton) {
      refreshButton.disabled = false;
      refreshButton.removeAttribute('aria-busy');
    }
  }
}

async function stopJob(button) {
  const id = decodeURIComponent(button.dataset.stopJob || '');
  if (!id) return;
  const confirmed = window.confirm(tr(
    'transfers.confirmStop',
    `确定停止任务 #${id}？`,
    `Stop job #${id}?`,
  ));
  if (!confirmed) return;

  button.disabled = true;
  try {
    await api.stopJob(id);
    store.addActivity({ type: 'job', action: 'stop', jobId: id, timestamp: new Date().toISOString() });
    notify('success', tr('transfers.stopped', '任务已停止', 'Job stopped'));
    await refreshData();
  } catch (error) {
    notify('error', getErrorMessage(error));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

async function applyBandwidth(form) {
  const input = form.elements.namedItem('bandwidth');
  const value = String(input?.value || '').trim();
  if (!/^(off|\d+(?:\.\d+)?[kKmMgGtT]?)$/.test(value)) {
    input?.setCustomValidity(tr(
      'transfers.bandwidthInvalid',
      '请输入 off 或类似 10M 的限速值',
      'Enter off or a limit such as 10M',
    ));
    input?.reportValidity();
    return;
  }
  input?.setCustomValidity('');
  const submit = form.querySelector('[type="submit"]');
  if (submit) submit.disabled = true;
  try {
    await api.setBandwidth(value);
    const settings = store.getState()?.settings || {};
    store.set({ settings: { ...settings, bandwidthLimit: value } });
    store.persist();
    notify('success', tr('transfers.bandwidthSaved', '全局限速已更新', 'Global bandwidth limit updated'));
  } catch (error) {
    notify('error', getErrorMessage(error));
  } finally {
    if (submit) submit.disabled = false;
  }
}

function onClick(event) {
  const refreshButton = event.target.closest('[data-refresh-transfers]');
  if (refreshButton) {
    refreshData({ announce: true });
    return;
  }
  const stopButton = event.target.closest('[data-stop-job]');
  if (stopButton) stopJob(stopButton);
}

function onSubmit(event) {
  if (event.target.matches('[data-bandwidth-form]')) {
    event.preventDefault();
    applyBandwidth(event.target);
  }
}

function onInput(event) {
  if (event.target.matches('[data-bandwidth-form] [name="bandwidth"]')) {
    event.target.setCustomValidity('');
  }
}

const transfersPage = {
  titleKey: 'nav.transfers',

  async render() {
    const limit = store.getState()?.settings?.bandwidthLimit || 'off';
    return `<section class="page-stack transfers-page" data-page="transfers">
      <div class="page-toolbar">
        <div>
          <p class="page-kicker">${tr('transfers.kicker', '运行概览', 'Runtime overview')}</p>
          <h2>${tr('transfers.title', '传输监控', 'Transfer monitor')}</h2>
        </div>
        <button class="btn btn-secondary" type="button" data-refresh-transfers>
          ${icon('refresh-cw')}<span>${tr('actions.refresh', '刷新', 'Refresh')}</span>
        </button>
      </div>

      <div class="alert alert-warning" data-transfer-notice role="status" hidden></div>

      <div class="metrics-grid" aria-label="${tr('transfers.summary', '传输摘要', 'Transfer summary')}">
        <article class="metric-card"><span class="metric-icon tone-blue">${icon('activity')}</span><div><span>${tr('transfers.activeJobs', '活动任务', 'Active jobs')}</span><strong data-metric="active">—</strong></div></article>
        <article class="metric-card"><span class="metric-icon tone-green">${icon('gauge')}</span><div><span>${tr('transfers.currentSpeed', '当前速度', 'Current speed')}</span><strong data-metric="speed">—</strong></div></article>
        <article class="metric-card"><span class="metric-icon tone-violet">${icon('circle-check')}</span><div><span>${tr('transfers.completed', '历史记录', 'History entries')}</span><strong data-metric="completed">—</strong></div></article>
        <article class="metric-card"><span class="metric-icon tone-red">${icon('triangle-alert')}</span><div><span>${tr('transfers.errors', '错误', 'Errors')}</span><strong data-metric="errors">—</strong></div></article>
      </div>

      <div class="content-grid content-grid-2-1">
        <section class="card chart-card">
          <div class="card-header"><div><h3>${tr('transfers.speedTrend', '全局速度趋势', 'Global speed trend')}</h3><p>${tr('transfers.lastSamples', '最近 30 次刷新', 'Last 30 refreshes')}</p></div></div>
          <div class="chart-frame"><canvas data-speed-chart></canvas></div>
        </section>
        <section class="card">
          <div class="card-header"><div><h3>${tr('transfers.bandwidth', '全局限速', 'Global bandwidth')}</h3><p>${tr('transfers.bandwidthHint', '支持 10M、512K 或 off', 'Use values such as 10M, 512K, or off')}</p></div></div>
          <form class="form-stack" data-bandwidth-form>
            <label class="form-field"><span>${tr('transfers.rate', '速率', 'Rate')}</span><input class="input mono" name="bandwidth" value="${escapeHtml(limit)}" autocomplete="off" required></label>
            <button class="btn btn-primary" type="submit">${icon('save')}<span>${tr('actions.apply', '应用', 'Apply')}</span></button>
          </form>
        </section>
      </div>

      <section class="card">
        <div class="card-header"><div><h3>${tr('transfers.currentFiles', '正在传输', 'Transferring now')}</h3><p>${tr('transfers.fileProgress', '当前文件、速度与预计时间', 'Current files, speed, and ETA')}</p></div></div>
        <div class="transfer-list" data-transfer-files aria-live="polite"><div class="skeleton skeleton-block"></div></div>
      </section>

      <section class="card">
        <div class="card-header"><div><h3>${tr('transfers.jobs', '后台任务', 'Background jobs')}</h3><p>${tr('transfers.pauseNote', '暂停与恢复在当前 RC API 中不可用', 'Pause and resume are unavailable in the current RC API')}</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>${tr('common.id', 'ID', 'ID')}</th><th>${tr('common.operation', '操作', 'Operation')}</th><th>${tr('common.status', '状态', 'Status')}</th><th>${tr('common.duration', '时长', 'Duration')}</th><th><span class="sr-only">${tr('common.actions', '操作', 'Actions')}</span></th></tr></thead><tbody data-jobs-body><tr><td colspan="5"><div class="skeleton skeleton-row"></div></td></tr></tbody></table></div>
      </section>

      <section class="card">
        <div class="card-header"><div><h3>${tr('transfers.history', '传输历史', 'Transfer history')}</h3><p>${tr('transfers.historySubtitle', '最近完成或失败的文件', 'Recently completed or failed files')}</p></div></div>
        <div class="table-wrap"><table><thead><tr><th>${tr('common.file', '文件', 'File')}</th><th>${tr('common.size', '大小', 'Size')}</th><th>${tr('common.time', '时间', 'Time')}</th><th>${tr('common.status', '状态', 'Status')}</th><th>${tr('common.details', '详情', 'Details')}</th></tr></thead><tbody data-history-body><tr><td colspan="5"><div class="skeleton skeleton-row"></div></td></tr></tbody></table></div>
      </section>
    </section>`;
  },

  mount(root) {
    pageRoot = root.querySelector?.('[data-page="transfers"]') || root;
    disposed = false;
    speedSamples = [];
    const canvas = pageRoot.querySelector('[data-speed-chart]');
    if (canvas) {
      speedChart = createLineChart(canvas, {
        data: speedSamples,
        min: 0,
        formatValue: (value) => safeFormat(formatSpeed, value, '0 B/s'),
        ariaLabel: tr('transfers.speedChart', '全局传输速度趋势', 'Global transfer speed trend'),
      });
    }
    pageRoot.addEventListener('click', onClick);
    pageRoot.addEventListener('submit', onSubmit);
    pageRoot.addEventListener('input', onInput);
    refreshData();
    const pollInterval = clamp(Number(store.getState()?.settings?.pollInterval) || 5000, 2000, 60000);
    pollTimer = window.setInterval(() => refreshData(), pollInterval);
  },

  unmount() {
    disposed = true;
    window.clearInterval(pollTimer);
    pollTimer = 0;
    speedChart?.destroy();
    speedChart = null;
    pageRoot?.removeEventListener('click', onClick);
    pageRoot?.removeEventListener('submit', onSubmit);
    pageRoot?.removeEventListener('input', onInput);
    pageRoot = null;
    loading = false;
  },
};

export default transfersPage;
