import { api } from '../api.js';
import { store } from '../state.js';
import { t } from '../i18n.js';
import {
  escapeHtml,
  formatBytes,
  formatDateTime,
  formatDuration,
  formatSpeed,
  getErrorMessage,
  icon,
  uid,
} from '../utils.js';
import { toast } from '../components/toast.js';
import { confirmModal } from '../components/modal.js';

const ACTIVE_STATUSES = new Set(['queued', 'running', 'cancelling']);
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
const POLL_INTERVAL = 3_500;
const UNKNOWN_RETRY_INTERVAL = 60_000;
const MAX_POLL_FAILURES = 10;
const MAX_RECOVERY_ATTEMPTS = 10;
const MODES = {
  sync: {
    icon: 'refresh-cw',
    zh: '镜像同步',
    en: 'Mirror sync',
    noteZh: '使目标与源保持一致。目标中源端不存在的文件会被删除。',
    noteEn: 'Make the destination match the source. Extra destination files are removed.',
    tone: 'warning',
  },
  copy: {
    icon: 'copy',
    zh: '增量复制',
    en: 'Copy',
    noteZh: '仅复制新增或变更的文件，不删除目标中的其他内容。',
    noteEn: 'Copy new and changed files without deleting other destination content.',
    tone: 'info',
  },
  move: {
    icon: 'move-right',
    zh: '移动',
    en: 'Move',
    noteZh: '文件成功写入目标后会从源端删除，请先确认目标空间与权限。',
    noteEn: 'Source files are removed after a successful transfer. Verify destination capacity and access first.',
    tone: 'danger',
  },
  bisync: {
    icon: 'arrow-right-left',
    zh: '双向同步',
    en: 'Bisync',
    noteZh: '合并两端的变更。首次运行前建议在命令行完成 bisync 初始化。',
    noteEn: 'Merge changes in both directions. Initialize bisync from the CLI before the first run.',
    tone: 'warning',
  },
};

let pageRoot = null;
let remotes = [];
let remoteError = '';
let jobsError = '';
let externalJobs = [];
let verifiedLocalJobIds = new Set();
let engineTimer = 0;
let polling = false;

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

function fsName(name) {
  const value = String(name || '').trim();
  return value.endsWith(':') ? value : `${value}:`;
}

function normalizeRemotes(payload) {
  const source = payload?.remotes ?? payload;
  return Array.isArray(source)
    ? source.map((remote) => typeof remote === 'string' ? remote : remote?.name).filter(Boolean)
    : [];
}

function normalizeJobIds(payload) {
  const source = payload?.jobids ?? payload?.jobIds ?? payload?.jobs ?? payload;
  if (!Array.isArray(source)) return [];
  return source
    .map((job) => typeof job === 'object' ? job.jobid ?? job.id : job)
    .filter((id) => id !== null && id !== undefined && id !== '')
    .map(String);
}

function tasks() {
  const value = store.getState()?.syncTasks;
  return Array.isArray(value) ? value : [];
}

function saveTasks(nextTasks) {
  store.update('syncTasks', nextTasks.slice(0, 120));
  store.persist();
}

function taskMode(task) {
  return MODES[task.mode] || MODES.copy;
}

function modeLabel(mode) {
  const item = MODES[mode] || MODES.copy;
  return isChinese() ? item.zh : item.en;
}

function taskStatus(task) {
  const values = {
    queued: ['等待中', 'Queued', 'neutral'],
    running: ['运行中', 'Running', 'info'],
    cancelling: ['正在停止', 'Stopping', 'warning'],
    completed: ['已完成', 'Completed', 'success'],
    failed: ['失败', 'Failed', 'danger'],
    cancelled: ['已停止', 'Stopped', 'warning'],
    unknown: ['状态未知', 'Status unknown', 'warning'],
  };
  const [zh, en, tone] = values[task.status] || values.queued;
  return { label: isChinese() ? zh : en, tone };
}

function progressFromStatus(status = {}, task = {}) {
  const stats = status.stats || status.output?.stats || status.output || {};
  const transferring = Array.isArray(stats.transferring) ? stats.transferring : [];
  const activeFile = transferring[0] || {};
  const bytes = Number(stats.bytes ?? stats.transferredBytes ?? status.bytes) || 0;
  const total = Number(stats.totalBytes ?? stats.totalSize ?? status.totalBytes ?? task.preflight?.bytes) || 0;
  const speed = Number(stats.speed ?? status.speed) || 0;
  let percent = total > 0 ? Math.min(100, Math.max(0, (bytes / total) * 100)) : null;
  if (status.finished && jobSucceeded(status)) percent = 100;
  return {
    bytes: percent === 100 ? Math.max(bytes, total) : bytes,
    total,
    speed,
    percent,
    currentFile: String(activeFile.name || activeFile.path || ''),
    eta: Number(activeFile.eta ?? stats.eta) || 0,
  };
}

function resolvedProgress(status, task) {
  if (!status.statsUnavailable) return progressFromStatus(status, task);
  const existing = { ...(task.progress || {}) };
  if (status.finished) {
    existing.speed = 0;
    existing.eta = 0;
    existing.currentFile = '';
  }
  if (status.finished && jobSucceeded(status)) {
    const total = Number(existing.total ?? task.preflight?.bytes) || 0;
    existing.percent = 100;
    existing.bytes = Math.max(Number(existing.bytes) || 0, total);
    existing.total = total;
    existing.speed = 0;
  }
  return existing;
}

function pathLabel(task) {
  const source = `${String(task.srcFs || '').replace(/:$/, '')}:${task.srcRemote || '/'}`;
  const destination = `${String(task.dstFs || '').replace(/:$/, '')}:${task.dstRemote || '/'}`;
  return `${source} -> ${destination}`;
}

function statusGroup(status = {}) {
  return String(status.group ?? '');
}

function ownershipError(task, status) {
  const actual = statusGroup(status);
  if (!task.group) {
    return tr('sync.unverifiableJob', '任务缺少统计组，无法确认所有权', 'The task has no stats group, so ownership cannot be verified');
  }
  if (actual === task.group) return '';
  if (!actual) {
    return tr(
      'sync.jobGroupMissing',
      `Rclone 任务 #${task.jobId} 未返回所有权组`,
      `Rclone job #${task.jobId} did not return an ownership group`,
    );
  }
  return tr(
    'sync.jobOwnershipChanged',
    `Rclone 任务 #${task.jobId} 已属于其他操作（${actual}）`,
    `Rclone job #${task.jobId} now belongs to another operation (${actual})`,
  );
}

function isCancellationError(error) {
  return /(?:context\s+cancel(?:led|ed)|\bcancel(?:led|ed)\b|\bstopp?ed\b|job\s+stopped)/i.test(String(error || ''));
}

function jobSucceeded(result = {}) {
  return result.success === true || (result.success !== false && !result.error);
}

function resolvedStatus(task, result) {
  if (!result.finished) return task.status === 'cancelling' || task.stopRequestedAt ? 'cancelling' : 'running';
  if (jobSucceeded(result)) return 'completed';
  if ((task.status === 'cancelling' || task.stopRequestedAt) && isCancellationError(result.error)) return 'cancelled';
  return 'failed';
}

function taskTitle(task, status) {
  const migration = task.kind === 'migration';
  const values = {
    completed: migration
      ? [tr('migration.completed', '迁移已完成', 'Migration completed'), 'success', 'info']
      : [tr('sync.completed', '同步任务已完成', 'Sync task completed'), 'success', 'info'],
    cancelled: migration
      ? [tr('migration.cancelled', '迁移已停止', 'Migration stopped'), 'warning', 'warning']
      : [tr('sync.cancelled', '同步任务已停止', 'Sync task stopped'), 'warning', 'warning'],
    failed: migration
      ? [tr('migration.failed', '迁移失败', 'Migration failed'), 'error', 'error']
      : [tr('sync.failed', '同步任务失败', 'Sync task failed'), 'error', 'error'],
    unknown: migration
      ? [tr('migration.jobLost', '迁移任务状态不可用', 'Migration job status unavailable'), 'warning', 'warning']
      : [tr('sync.jobLost', '同步任务状态不可用', 'Sync job status unavailable'), 'warning', 'warning'],
    restored: migration
      ? [tr('migration.jobRestored', '迁移任务状态已恢复', 'Migration job status restored'), 'info', 'info']
      : [tr('sync.jobRestored', '同步任务状态已恢复', 'Sync job status restored'), 'info', 'info'],
  };
  return values[status];
}

function appendTaskLog(task, level, message, details, timestamp) {
  if (task.kind !== 'migration') return task.logs;
  const logs = Array.isArray(task.logs) ? task.logs : [];
  return [...logs, {
    id: uid('migration-log'),
    level,
    message,
    details,
    timestamp,
  }].slice(-80);
}

function recordTaskEvent(task, event, details = '', timestamp = new Date().toISOString()) {
  const [title, activityStatus, logLevel] = taskTitle(task, event);
  store.addActivity({
    id: uid('activity'),
    type: task.kind === 'migration' ? 'migration' : 'sync',
    title,
    detail: task.kind === 'migration' ? task.name : pathLabel(task),
    status: activityStatus,
    timestamp,
  });
  store.addLog(logLevel, title, { jobId: String(task.jobId || ''), taskId: task.id, error: details });
  return {
    ...task,
    logs: appendTaskLog(task, activityStatus, title, details, timestamp),
  };
}

function isManagedExternalGroup(group) {
  return /^rcc\/(?:migration|schedule)\//.test(String(group || ''));
}

function progressMarkup(task) {
  const progress = task.progress || {};
  if (Number.isFinite(progress.percent)) {
    const percent = Math.min(100, Math.max(0, progress.percent));
    return `
      <div class="task-progress">
        <div class="progress" role="progressbar" aria-label="${escapeHtml(pathLabel(task))}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}">
          <span class="progress-bar" style="width:${percent.toFixed(2)}%"></span>
        </div>
        <span class="task-progress-meta tabular">${percent.toFixed(0)}% · ${formatBytes(progress.bytes || 0)} / ${formatBytes(progress.total || 0)}${progress.speed ? ` · ${formatSpeed(progress.speed)}` : ''}</span>
        ${progress.currentFile ? `<span class="task-progress-current" title="${escapeHtml(progress.currentFile)}">${escapeHtml(progress.currentFile)}${progress.eta ? ` · ETA ${formatDuration(progress.eta)}` : ''}</span>` : ''}
      </div>`;
  }

  return ACTIVE_STATUSES.has(task.status)
    ? `<span class="text-muted text-sm">${progress.currentFile ? `${escapeHtml(progress.currentFile)}${progress.eta ? ` · ETA ${formatDuration(progress.eta)}` : ''}` : tr('sync.waitingForStats', '任务运行中，等待 Rclone 返回进度统计', 'Running; waiting for progress data from Rclone')}</span>`
    : `<span class="text-muted">—</span>`;
}

function taskRow(task, external = false) {
  const status = taskStatus(task);
  const startedAt = task.startedAt || task.startTime;
  const finishedAt = task.finishedAt || task.endTime;
  const durationSeconds = startedAt
    ? Math.max(0, (new Date(finishedAt || Date.now()).getTime() - new Date(startedAt).getTime()) / 1000)
    : null;
  const jobId = String(task.jobId ?? task.jobid ?? '');
  const mode = taskMode(task);

  return `
    <tr>
      <td>
        <span class="sync-task-name">${icon(mode.icon)}<span><strong>${escapeHtml(task.name || `${tr('common.job', '任务', 'Job')} #${jobId}`)}</strong><small class="text-muted text-mono">${escapeHtml(external ? `Rclone #${jobId}` : pathLabel(task))}</small></span></span>
      </td>
      <td><span class="badge badge-${escapeHtml(status.tone)}">${escapeHtml(status.label)}</span></td>
      <td>${progressMarkup(task)}</td>
      <td><span class="tabular">${startedAt ? escapeHtml(formatDateTime(startedAt)) : '—'}</span>${durationSeconds != null ? `<small class="text-muted">${escapeHtml(formatDuration(durationSeconds))}</small>` : ''}</td>
      <td class="table-actions">
        ${ACTIVE_STATUSES.has(task.status) && jobId ? `
          <button class="btn btn-danger btn-sm" type="button" data-stop-job="${encodeURIComponent(jobId)}" data-local-task="${external ? '' : escapeHtml(task.id || '')}" data-job-start="${external ? encodeURIComponent(startedAt || '') : ''}" data-job-execute="${external ? encodeURIComponent(task.executeId || '') : ''}">
            ${icon('square')}<span>${tr('actions.stop', '停止', 'Stop')}</span>
          </button>` : `<span class="text-muted">${task.error ? escapeHtml(task.error) : '—'}</span>`}
      </td>
    </tr>`;
}

function renderTaskTables() {
  const container = pageRoot?.querySelector('[data-sync-tasks]');
  if (!container) return;

  const localTasks = tasks().filter((task) => task.kind !== 'migration' && task.kind !== 'schedule');
  const active = localTasks.filter((task) => ACTIVE_STATUSES.has(task.status) || task.status === 'unknown');
  const knownIds = new Set(verifiedLocalJobIds);
  const external = externalJobs.filter((task) => !knownIds.has(String(task.jobId)) && !isManagedExternalGroup(task.group));
  const history = localTasks.filter((task) => !ACTIVE_STATUSES.has(task.status) && task.status !== 'unknown');

  container.innerHTML = `
    ${jobsError ? `<div class="alert alert-warning" role="status">${icon('wifi-off')}<span>${escapeHtml(jobsError)}</span></div>` : ''}
    <section class="card">
      <div class="card-header"><div><h3>${tr('sync.activeJobs', '活动任务', 'Active jobs')}</h3><p>${tr('sync.activeHint', '由本页面创建及 Rclone 当前报告的异步任务', 'Async jobs created here and currently reported by Rclone')}</p></div><span class="badge badge-neutral">${active.length + external.length}</span></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>${tr('common.task', '任务', 'Task')}</th><th>${tr('common.status', '状态', 'Status')}</th><th>${tr('common.progress', '进度', 'Progress')}</th><th>${tr('common.started', '开始时间', 'Started')}</th><th><span class="visually-hidden">${tr('common.actions', '操作', 'Actions')}</span></th></tr></thead>
          <tbody>${active.length || external.length
            ? `${active.map((task) => taskRow(task)).join('')}${external.map((task) => taskRow(task, true)).join('')}`
            : `<tr><td colspan="5"><div class="empty-state compact">${icon('check-circle')}<p>${tr('sync.noActiveJobs', '当前没有活动同步任务', 'No sync jobs are currently active')}</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="card-header"><div><h3>${tr('sync.history', '任务历史', 'Task history')}</h3><p>${tr('sync.historyHint', '保存在当前浏览器中的最近记录', 'Recent records saved in this browser')}</p></div></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>${tr('common.task', '任务', 'Task')}</th><th>${tr('common.status', '状态', 'Status')}</th><th>${tr('common.progress', '进度', 'Progress')}</th><th>${tr('common.started', '开始时间', 'Started')}</th><th>${tr('common.details', '详情', 'Details')}</th></tr></thead>
          <tbody>${history.length
            ? history.slice(0, 30).map((task) => taskRow(task)).join('')
            : `<tr><td colspan="5"><div class="empty-state compact"><p>${tr('sync.noHistory', '还没有同步历史', 'No sync history yet')}</p></div></td></tr>`}
          </tbody>
        </table>
      </div>
    </section>`;
}

function remoteOptions(selected = '') {
  if (!remotes.length) {
    return `<option value="">${tr('sync.noRemotes', '没有可用网盘', 'No remotes available')}</option>`;
  }
  return `<option value="">${tr('sync.selectRemote', '选择网盘', 'Select a remote')}</option>${remotes.map((remote) => `
    <option value="${escapeHtml(remote)}" ${remote === selected ? 'selected' : ''}>${escapeHtml(remote)}</option>
  `).join('')}`;
}

function modePicker() {
  return Object.entries(MODES).map(([value, mode], index) => `
    <label class="mode-option">
      <input type="radio" name="mode" value="${value}" ${index === 1 ? 'checked' : ''}>
      <span>${icon(mode.icon)}<strong>${escapeHtml(isChinese() ? mode.zh : mode.en)}</strong></span>
    </label>
  `).join('');
}

function modeNotice(mode = 'copy') {
  const item = MODES[mode] || MODES.copy;
  return `<div class="alert alert-${item.tone}" data-mode-note role="status">${icon(item.tone === 'danger' ? 'triangle-alert' : 'info')}<span>${escapeHtml(isChinese() ? item.noteZh : item.noteEn)}</span></div>`;
}

function connectionNotice() {
  if (!remoteError) return '';
  return `<div class="alert alert-warning" data-sync-connection role="status">
    ${icon('wifi-off')}<div><strong>${tr('common.offline', 'Rclone 离线', 'Rclone offline')}</strong><span>${escapeHtml(remoteError)}</span></div>
    <button class="btn btn-secondary btn-sm" type="button" data-refresh-remotes>${icon('refresh-cw')}<span>${tr('actions.retry', '重试', 'Retry')}</span></button>
  </div>`;
}

function pageMarkup() {
  const disabled = remotes.length ? '' : 'disabled';
  return `<section class="page-stack sync-page" data-page="sync">
    <header class="page-heading">
      <div class="page-heading-copy">
        <p class="page-kicker">${tr('sync.kicker', 'TRANSFER POLICY', 'TRANSFER POLICY')}</p>
        <h2>${tr('sync.title', '同步任务', 'Sync tasks')}</h2>
        <p>${tr('sync.subtitle', '配置单向、增量、移动或双向任务，并跟踪真实的 Rclone 异步作业。', 'Configure sync, copy, move, or bisync jobs and track real Rclone async work.')}</p>
      </div>
      <div class="page-actions"><button class="btn btn-secondary" type="button" data-refresh-jobs>${icon('refresh-cw')}<span>${tr('actions.refreshJobs', '刷新任务', 'Refresh jobs')}</span></button></div>
    </header>

    ${connectionNotice()}

    <div class="content-grid content-grid-2-1 sync-workspace">
      <section class="card sync-builder">
        <div class="card-header"><div><h3>${tr('sync.newTask', '新建同步任务', 'New sync task')}</h3><p>${tr('sync.formHint', '源和目标路径均相对于所选网盘根目录', 'Source and destination paths are relative to the selected remote root')}</p></div></div>
        <form class="form-stack" data-sync-form>
          <fieldset class="form-fieldset">
            <legend>${tr('sync.mode', '同步模式', 'Sync mode')} <span aria-hidden="true">*</span></legend>
            <div class="segmented-control sync-mode-picker">${modePicker()}</div>
          </fieldset>
          ${modeNotice('copy')}

          <div class="sync-endpoints">
            <fieldset class="endpoint-panel">
              <legend>${tr('sync.source', '源位置', 'Source')}</legend>
              <label class="form-field"><span>${tr('common.remote', '网盘', 'Remote')} *</span><select class="select" name="srcRemoteName" required ${disabled}>${remoteOptions()}</select></label>
              <label class="form-field"><span>${tr('common.path', '路径', 'Path')}</span><input class="input text-mono" name="srcPath" placeholder="/" autocomplete="off"></label>
            </fieldset>

            <button class="btn btn-ghost btn-icon sync-swap" type="button" data-swap-endpoints title="${tr('sync.swap', '交换源与目标', 'Swap source and destination')}" aria-label="${tr('sync.swap', '交换源与目标', 'Swap source and destination')}">${icon('arrow-right-left')}</button>

            <fieldset class="endpoint-panel">
              <legend>${tr('sync.destination', '目标位置', 'Destination')}</legend>
              <label class="form-field"><span>${tr('common.remote', '网盘', 'Remote')} *</span><select class="select" name="dstRemoteName" required ${disabled}>${remoteOptions()}</select></label>
              <label class="form-field"><span>${tr('common.path', '路径', 'Path')}</span><input class="input text-mono" name="dstPath" placeholder="/" autocomplete="off"></label>
            </fieldset>
          </div>

          <details class="advanced-options">
            <summary>${icon('sliders-horizontal')}<span>${tr('sync.advanced', '过滤与带宽', 'Filters and bandwidth')}</span></summary>
            <div class="form-stack">
              <label class="form-field"><span>${tr('sync.filters', '过滤规则', 'Filter rules')}</span><textarea class="textarea text-mono" name="filters" rows="4" placeholder="+ *.pdf&#10;- *.tmp"></textarea><small>${tr('sync.filterHelp', '每行一条 Rclone 过滤规则；留空表示不过滤。', 'One Rclone filter rule per line; leave blank to transfer everything.')}</small></label>
              <label class="form-field"><span>${tr('sync.bandwidth', '任务限速', 'Task bandwidth')}</span><input class="input text-mono" name="bwlimit" placeholder="例如 10M" autocomplete="off" pattern="(?:off|\\d+(?:\\.\\d+)?[kKmMgGtT]?)"><small>${tr('sync.bandwidthHelp', '若当前 Rclone 版本不支持任务级限速，将由后端返回错误，不会修改全局限速。', 'If this Rclone version cannot apply a task limit, the backend returns an error; the global limit is not changed.')}</small></label>
            </div>
          </details>

          <div class="form-actions">
            <button class="btn btn-primary" type="submit" ${disabled}>${icon('play')}<span>${tr('sync.start', '启动异步任务', 'Start async job')}</span></button>
          </div>
        </form>
      </section>

      <aside class="sync-guidance">
        <section class="card">
          <div class="card-header"><div><h3>${tr('sync.beforeStart', '执行前检查', 'Before you start')}</h3></div></div>
          <ul class="check-list">
            <li>${icon('shield-check')}<span>${tr('sync.checkBackup', '镜像同步与移动可能删除文件，请先确认备份。', 'Mirror sync and move can delete files; verify your backup first.')}</span></li>
            <li>${icon('hard-drive')}<span>${tr('sync.checkCapacity', '确认目标端剩余容量和写入权限。', 'Confirm destination capacity and write access.')}</span></li>
            <li>${icon('activity')}<span>${tr('sync.checkBrowser', '任务在 Rclone 后台运行，离开本页面不会中断作业。', 'Jobs run in Rclone; leaving this page does not interrupt them.')}</span></li>
          </ul>
        </section>
      </aside>
    </div>

    <div class="page-stack" data-sync-tasks aria-live="polite"></div>
  </section>`;
}

async function loadRemotes({ announce = false } = {}) {
  try {
    remotes = normalizeRemotes(await api.listRemotes());
    remoteError = '';
    if (announce) notify('success', tr('sync.remotesLoaded', '网盘列表已刷新', 'Remote list refreshed'));
  } catch (error) {
    remotes = [];
    remoteError = getErrorMessage(error);
    if (announce) notify('error', remoteError);
  }
}

function shouldTrackTask(task, { force = false, now = Date.now() } = {}) {
  if (task.kind === 'schedule' || !task.id || !task.jobId) return false;
  if (ACTIVE_STATUSES.has(task.status)) return true;
  if (task.status !== 'unknown') return false;
  if (force) return true;
  if (task.ownershipLost || Number(task.recoveryAttempts || 0) >= MAX_RECOVERY_ATTEMPTS) return false;
  const nextRetry = Date.parse(task.nextRetryAt || '') || 0;
  return nextRetry <= now;
}

function markTaskUnavailable(task, failure, { immediate = false } = {}) {
  const message = typeof failure === 'string' ? failure : getErrorMessage(failure);
  const failures = Number(task.pollFailures || 0) + 1;
  const unavailable = immediate || failures >= MAX_POLL_FAILURES || task.status === 'unknown';
  if (!unavailable) {
    return { ...task, pollFailures: failures, lastPollError: message, error: message };
  }

  const timestamp = new Date().toISOString();
  const newlyUnknown = task.status !== 'unknown';
  let next = {
    ...task,
    status: 'unknown',
    pollFailures: failures,
    recoveryAttempts: task.status === 'unknown' ? Number(task.recoveryAttempts || 0) + 1 : 0,
    nextRetryAt: immediate ? null : new Date(Date.now() + UNKNOWN_RETRY_INTERVAL).toISOString(),
    ownershipLost: immediate || Boolean(task.ownershipLost),
    finishedAt: task.finishedAt || null,
    lastPollError: message,
    error: message,
  };
  if (newlyUnknown) next = recordTaskEvent(next, 'unknown', message, timestamp);
  return next;
}

function updateLocalStatuses(statusByTaskId, failedByTaskId = new Map(), onlyTaskIds = null) {
  const current = tasks();
  let changed = false;
  const updated = current.map((task) => {
    if (task.kind === 'schedule' || (onlyTaskIds && !onlyTaskIds.has(String(task.id || '')))) return task;
    const id = String(task.jobId ?? '');
    if (!id || (!ACTIVE_STATUSES.has(task.status) && task.status !== 'unknown')) return task;

    const taskId = String(task.id || '');
    if (!statusByTaskId.has(taskId)) {
      const failure = failedByTaskId.get(taskId);
      if (!failure) return task;
      changed = true;
      return markTaskUnavailable(task, failure);
    }

    const result = statusByTaskId.get(taskId);
    const mismatch = ownershipError(task, result);
    if (mismatch) {
      changed = true;
      return markTaskUnavailable(task, mismatch, { immediate: true });
    }

    const nextStatus = resolvedStatus(task, result);
    let next = {
      ...task,
      pollFailures: 0,
      recoveryAttempts: 0,
      nextRetryAt: null,
      ownershipLost: false,
      lastPollError: '',
      status: nextStatus,
      progress: resolvedProgress(result, task),
      startedAt: result.startTime || task.startedAt,
      finishedAt: result.finished ? (result.endTime || new Date().toISOString()) : null,
      error: jobSucceeded(result) ? '' : (result.error || ''),
      lastStatsError: result.statsUnavailable ? getErrorMessage(result.statsError) : '',
      observedGroup: statusGroup(result) || task.observedGroup || '',
    };
    changed = true;

    if (result.finished && task.status !== nextStatus) {
      next = recordTaskEvent(next, nextStatus, next.error, next.finishedAt || new Date().toISOString());
    } else if (task.status === 'unknown' && nextStatus === 'running') {
      next = recordTaskEvent(next, 'restored', '', new Date().toISOString());
    }
    return next;
  });

  if (changed) saveTasks(updated);
}

async function pollJobs({ announce = false, force = false } = {}) {
  if (polling) return;
  polling = true;
  const localTracked = tasks().filter((task) => shouldTrackTask(task, { force }));
  if (!pageRoot && !localTracked.length) {
    polling = false;
    return;
  }
  const ids = new Set(localTracked.map((task) => String(task.jobId)));
  const listedJobIds = new Set();
  let listError = '';

  try {
    if (pageRoot) {
      try {
        const listed = await api.listJobs();
        normalizeJobIds(listed).forEach((id) => {
          listedJobIds.add(id);
          ids.add(id);
        });
      } catch (error) {
        listError = tr('sync.jobsOffline', `无法读取 Rclone 任务：${getErrorMessage(error)}`, `Unable to read Rclone jobs: ${getErrorMessage(error)}`);
      }
    }

    const results = await Promise.allSettled([...ids].map((id) => api.jobStatus(id)));
    const jobStatusById = new Map();
    const jobFailureById = new Map();
    [...ids].forEach((id, index) => {
      const result = results[index];
      if (result.status === 'fulfilled') jobStatusById.set(id, result.value || {});
      else jobFailureById.set(id, result.reason);
    });

    const groupedStats = await Promise.allSettled(localTracked.map((task) => task.group
      ? api.stats(task.group)
      : Promise.resolve(null)));
    const statusByTaskId = new Map();
    const failedByTaskId = new Map();
    const verifiedJobIds = new Set();
    localTracked.forEach((task, index) => {
      const taskId = String(task.id || '');
      const jobId = String(task.jobId || '');
      if (!taskId) return;
      if (jobFailureById.has(jobId)) {
        failedByTaskId.set(taskId, jobFailureById.get(jobId));
        return;
      }
      const statsResult = groupedStats[index];
      if (!jobStatusById.has(jobId)) {
        failedByTaskId.set(taskId, new Error(tr('sync.jobUnavailable', 'Rclone 未返回任务状态', 'Rclone did not return job status')));
        return;
      }
      const status = jobStatusById.get(jobId);
      statusByTaskId.set(taskId, {
        ...status,
        ...(statsResult.status === 'fulfilled' && statsResult.value ? { stats: statsResult.value } : {}),
        ...(statsResult.status === 'rejected' ? { statsUnavailable: true, statsError: statsResult.reason } : {}),
      });
      if (!ownershipError(task, status)) verifiedJobIds.add(jobId);
    });

    verifiedLocalJobIds = verifiedJobIds;
    updateLocalStatuses(statusByTaskId, failedByTaskId);
    externalJobs = pageRoot && !listError
      ? [...listedJobIds]
        .filter((jobId) => jobStatusById.has(jobId))
        .map((jobId) => {
          const status = jobStatusById.get(jobId);
          return {
        jobId,
        name: `${tr('common.rcloneJob', 'Rclone 任务', 'Rclone job')} #${jobId}`,
        mode: status.type || 'copy',
        group: statusGroup(status),
        executeId: String(status.executeId || ''),
        status: status.finished ? (jobSucceeded(status) ? 'completed' : 'failed') : 'running',
        startedAt: status.startTime,
        finishedAt: status.endTime,
        progress: progressFromStatus(status),
        error: status.error || '',
          };
        })
        .filter((task) => ACTIVE_STATUSES.has(task.status))
      : [];
    jobsError = listError;
    if (announce) {
      notify(listError ? 'warning' : 'success', listError || tr('sync.jobsRefreshed', '任务状态已刷新', 'Job status refreshed'));
    }
  } catch (error) {
    jobsError = tr('sync.jobsOffline', `无法读取 Rclone 任务：${getErrorMessage(error)}`, `Unable to read Rclone jobs: ${getErrorMessage(error)}`);
    if (announce) notify('error', jobsError);
  } finally {
    polling = false;
    renderTaskTables();
  }
}

export function startEngine() {
  if (engineTimer) return;
  engineTimer = window.setInterval(() => pollJobs(), POLL_INTERVAL);
  pollJobs();
}

async function submitSync(form) {
  if (!form.reportValidity()) return;
  const data = new FormData(form);
  const mode = String(data.get('mode') || 'copy');
  const srcName = String(data.get('srcRemoteName') || '').trim();
  const dstName = String(data.get('dstRemoteName') || '').trim();
  const srcPath = String(data.get('srcPath') || '').trim().replace(/^\/+/, '');
  const dstPath = String(data.get('dstPath') || '').trim().replace(/^\/+/, '');
  const filters = String(data.get('filters') || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const bwlimit = String(data.get('bwlimit') || '').trim();

  if (srcName === dstName && srcPath === dstPath) {
    notify('error', tr('sync.sameEndpoint', '源与目标不能完全相同', 'Source and destination cannot be identical'));
    return;
  }

  if (mode !== 'copy') {
    const modeInfo = MODES[mode] || MODES.sync;
    const confirmed = await confirmModal({
      title: tr('sync.confirmDestructiveTitle', `确认${modeLabel(mode)}`, `Confirm ${modeLabel(mode)}`),
      message: `${isChinese() ? modeInfo.noteZh : modeInfo.noteEn}\n\n${srcName}:${srcPath || '/'} -> ${dstName}:${dstPath || '/'}`,
      confirmLabel: tr('sync.confirmStart', '确认并启动', 'Confirm and start'),
      cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
      danger: true,
    });
    if (!confirmed) return;
  }

  const submit = form.querySelector('[type="submit"]');
  if (submit) {
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
  }

  try {
    const group = `rcc/sync/${uid('group')}`;
    const result = await api.startSync(mode, {
      srcFs: fsName(srcName),
      srcRemote: srcPath,
      dstFs: fsName(dstName),
      dstRemote: dstPath,
      filters,
      bwlimit,
      _group: group,
    });
    const jobId = result?.jobid ?? result?.jobId ?? result?.id;
    if (jobId === null || jobId === undefined || jobId === '') {
      throw new Error(tr('sync.noJobId', 'Rclone 已响应，但未返回异步任务 ID', 'Rclone responded without an async job ID'));
    }

    const createdAt = new Date().toISOString();
    const task = {
      id: uid('sync'),
      kind: 'sync',
      name: `${modeLabel(mode)} · ${srcName} -> ${dstName}`,
      mode,
      srcFs: fsName(srcName),
      srcRemote: srcPath,
      dstFs: fsName(dstName),
      dstRemote: dstPath,
      filters,
      bwlimit,
      jobId: String(jobId),
      group,
      status: 'running',
      startedAt: createdAt,
      finishedAt: null,
      progress: {},
      pollFailures: 0,
      error: '',
    };
    saveTasks([task, ...tasks()]);
    store.addActivity({ id: uid('activity'), type: 'sync', title: tr('sync.started', '同步任务已启动', 'Sync task started'), detail: pathLabel(task), status: 'info', timestamp: createdAt });
    store.addLog('info', task.name, { jobId: String(jobId), mode });
    notify('success', tr('sync.jobStarted', `任务 #${jobId} 已在 Rclone 后台启动`, `Job #${jobId} started in Rclone`));
    renderTaskTables();
    pollJobs();
  } catch (error) {
    const message = getErrorMessage(error);
    store.addLog('error', tr('sync.startFailed', '启动同步任务失败', 'Failed to start sync task'), { error: message });
    notify('error', message);
  } finally {
    if (submit?.isConnected) {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
    }
  }
}

async function stopJob(button) {
  const jobId = decodeURIComponent(button.dataset.stopJob || '');
  const localTaskId = String(button.dataset.localTask || '');
  const externalStart = decodeURIComponent(button.dataset.jobStart || '');
  const externalExecuteId = decodeURIComponent(button.dataset.jobExecute || '');
  if (!jobId) return;
  const confirmed = window.confirm(tr('sync.confirmStop', `确定停止任务 #${jobId}？已经写入的文件不会回滚。`, `Stop job #${jobId}? Files already written will not be rolled back.`));
  if (!confirmed) return;

  button.disabled = true;
  let cancellationMarker = '';
  let previousStatus = '';
  let previousStopRequestedAt = null;
  try {
    const localTask = localTaskId ? tasks().find((task) => String(task.id || '') === localTaskId) : null;
    if (localTaskId && (!localTask || String(localTask.jobId || '') !== jobId)) {
      throw new Error(tr('sync.localTaskChanged', '本地任务已发生变化，请刷新后重试', 'The local task changed. Refresh and try again.'));
    }
    if (localTask) {
      if (localTask.status === 'cancelling') {
        notify('info', tr('sync.stopAlreadyPending', '停止请求正在处理中', 'A stop request is already pending.'));
        return;
      }
      const status = await api.jobStatus(jobId);
      const mismatch = ownershipError(localTask, status);
      if (mismatch) {
        saveTasks(tasks().map((task) => String(task.id || '') === localTaskId
          ? markTaskUnavailable(task, mismatch, { immediate: true })
          : task));
        throw new Error(mismatch);
      }
      if (status.finished) {
        updateLocalStatuses(
          new Map([[localTaskId, status]]),
          new Map(),
          new Set([localTaskId]),
        );
        notify('info', tr('sync.alreadyFinished', '任务已经结束，状态已刷新', 'The job already finished and its status was refreshed.'));
        renderTaskTables();
        return;
      }
      cancellationMarker = new Date().toISOString();
      previousStatus = localTask.status;
      previousStopRequestedAt = localTask.stopRequestedAt || null;
      saveTasks(tasks().map((task) => String(task.id || '') === localTaskId
        && String(task.jobId || '') === jobId
        && task.group === localTask.group
        && ACTIVE_STATUSES.has(task.status)
        ? { ...task, status: 'cancelling', stopRequestedAt: cancellationMarker }
        : task));
      const markedTask = tasks().find((task) => String(task.id || '') === localTaskId);
      if (markedTask?.status !== 'cancelling' || markedTask.stopRequestedAt !== cancellationMarker) {
        notify('info', tr('sync.alreadyFinished', '任务已在停止请求前结束', 'The job finished before the stop request was sent.'));
        renderTaskTables();
        return;
      }
    } else {
      if (!externalStart && !externalExecuteId) {
        throw new Error(tr('sync.unverifiableExternalJob', '任务缺少启动身份，无法安全停止', 'The job has no start identity, so it cannot be stopped safely.'));
      }
      const status = await api.jobStatus(jobId);
      const sameStart = !externalStart || String(status.startTime || '') === externalStart;
      const sameExecution = !externalExecuteId || String(status.executeId || '') === externalExecuteId;
      if (!sameStart || !sameExecution) {
        throw new Error(tr('sync.externalJobChanged', 'Rclone 已重启或任务编号已被复用，请刷新后重试', 'Rclone restarted or the job ID was reused. Refresh and try again.'));
      }
      if (status.finished) {
        notify('info', tr('sync.alreadyFinished', '任务已经结束，状态已刷新', 'The job already finished and its status was refreshed.'));
        pollJobs();
        return;
      }
    }

    await api.stopJob(jobId);
    const requestedAt = cancellationMarker || new Date().toISOString();
    store.addActivity({ id: uid('activity'), type: 'sync', title: tr('sync.stopRequested', '已请求停止同步任务', 'Sync stop requested'), detail: `#${jobId}`, status: 'warning', timestamp: requestedAt });
    const latestLocalTask = localTaskId ? tasks().find((task) => String(task.id || '') === localTaskId) : null;
    if (localTaskId && (!latestLocalTask || TERMINAL_STATUSES.has(latestLocalTask.status))) {
      notify('info', tr('sync.alreadyFinished', '任务已在停止请求期间结束', 'The job finished while the stop was being requested.'));
      renderTaskTables();
      return;
    }
    notify('success', tr('sync.stopping', '停止请求已发送', 'Stop request sent'));
    renderTaskTables();
    pollJobs();
  } catch (error) {
    if (localTaskId && cancellationMarker) {
      saveTasks(tasks().map((task) => String(task.id || '') === localTaskId
        && task.stopRequestedAt === cancellationMarker
        ? {
          ...task,
          ...(task.status === 'cancelling' ? { status: previousStatus || 'running' } : {}),
          stopRequestedAt: previousStopRequestedAt,
        }
        : task));
    }
    notify('error', getErrorMessage(error));
  } finally {
    if (button.isConnected) button.disabled = false;
  }
}

function updateModeNotice(mode) {
  const current = pageRoot?.querySelector('[data-mode-note]');
  if (current) current.outerHTML = modeNotice(mode);
}

function swapEndpoints(form) {
  const srcRemote = form.elements.namedItem('srcRemoteName');
  const dstRemote = form.elements.namedItem('dstRemoteName');
  const srcPath = form.elements.namedItem('srcPath');
  const dstPath = form.elements.namedItem('dstPath');
  [srcRemote.value, dstRemote.value] = [dstRemote.value, srcRemote.value];
  [srcPath.value, dstPath.value] = [dstPath.value, srcPath.value];
}

async function refreshRemoteControls() {
  const form = pageRoot?.querySelector('[data-sync-form]');
  const selectedSource = form?.elements.namedItem('srcRemoteName')?.value || '';
  const selectedDestination = form?.elements.namedItem('dstRemoteName')?.value || '';
  await loadRemotes({ announce: true });
  if (!pageRoot) return;
  const source = form?.elements.namedItem('srcRemoteName');
  const destination = form?.elements.namedItem('dstRemoteName');
  if (source) {
    source.innerHTML = remoteOptions(selectedSource);
    source.disabled = !remotes.length;
  }
  if (destination) {
    destination.innerHTML = remoteOptions(selectedDestination);
    destination.disabled = !remotes.length;
  }
  const notice = pageRoot.querySelector('[data-sync-connection]');
  if (notice && !remoteError) notice.remove();
}

function onClick(event) {
  const swap = event.target.closest('[data-swap-endpoints]');
  if (swap) {
    const form = swap.closest('form');
    if (form) swapEndpoints(form);
    return;
  }
  const stop = event.target.closest('[data-stop-job]');
  if (stop) {
    stopJob(stop);
    return;
  }
  if (event.target.closest('[data-refresh-jobs]')) {
    pollJobs({ announce: true, force: true });
    return;
  }
  if (event.target.closest('[data-refresh-remotes]')) refreshRemoteControls();
}

function onChange(event) {
  if (event.target.matches('[name="mode"]')) updateModeNotice(event.target.value);
}

function onSubmit(event) {
  if (!event.target.matches('[data-sync-form]')) return;
  event.preventDefault();
  submitSync(event.target);
}

const syncPage = {
  titleKey: 'nav.sync',

  async render() {
    await loadRemotes();
    return pageMarkup();
  },

  mount(root) {
    pageRoot = root.querySelector?.('[data-page="sync"]') || root;
    pageRoot.addEventListener('click', onClick);
    pageRoot.addEventListener('change', onChange);
    pageRoot.addEventListener('submit', onSubmit);
    renderTaskTables();
    pollJobs();
    startEngine();
  },

  unmount() {
    pageRoot?.removeEventListener('click', onClick);
    pageRoot?.removeEventListener('change', onChange);
    pageRoot?.removeEventListener('submit', onSubmit);
    pageRoot = null;
  },
  startEngine,
};

export default syncPage;
