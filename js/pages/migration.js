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
import { confirmModal } from '../components/modal.js';
import { toast } from '../components/toast.js';
import { linearProgress } from '../components/progress.js';

const REFERENCE_SPEED = 25 * 1024 * 1024;
const ACTIVE_STATUSES = new Set(['running', 'cancelling']);
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
const MAX_RECOVERY_ATTEMPTS = 10;

let hostRoot = null;
let pageRoot = null;
let remotes = [];
let remoteError = '';
let step = 1;
let draft = createDraft();
let preflight = null;
let currentJob = null;
let eventLog = [];
let busy = false;
let pollError = '';
let unsubscribeTasks = null;

function createDraft() {
  return {
    srcRemoteName: '',
    srcPath: '',
    dstRemoteName: '',
    dstPath: '',
    mode: 'copy',
    filters: [],
    bwlimit: '',
  };
}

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
  else if (typeof toast?.show === 'function') toast.show({ type, message });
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

function normalizeList(payload) {
  const source = payload?.list ?? payload?.items ?? payload;
  return Array.isArray(source) ? source : [];
}

function allTasks() {
  const value = store.getState()?.syncTasks;
  return Array.isArray(value) ? value : [];
}

function saveTasks(nextTasks) {
  store.update('syncTasks', nextTasks.slice(0, 120));
  store.persist();
}

function migrationTasks() {
  return allTasks().filter((task) => task.kind === 'migration');
}

function isPendingMigration(task) {
  return ACTIVE_STATUSES.has(task?.status)
    || (task?.status === 'unknown'
      && !task.ownershipLost
      && Number(task.recoveryAttempts || 0) < MAX_RECOVERY_ATTEMPTS);
}

function endpoint(remote, path) {
  return `${String(remote || '').replace(/:$/, '')}:${path || '/'}`;
}

function jobStatusMeta(status) {
  const values = {
    running: ['运行中', 'Running', 'info'],
    cancelling: ['正在停止', 'Stopping', 'warning'],
    completed: ['已完成', 'Completed', 'success'],
    failed: ['失败', 'Failed', 'danger'],
    cancelled: ['已停止', 'Stopped', 'warning'],
    unknown: ['状态未知', 'Status unknown', 'warning'],
  };
  const [zh, en, tone] = values[status] || values.running;
  return { label: isChinese() ? zh : en, tone };
}

function addEvent(level, message, details = '') {
  const entry = {
    id: uid('migration-log'),
    level,
    message,
    details,
    timestamp: new Date().toISOString(),
  };
  eventLog = [...eventLog, entry].slice(-80);
  return entry;
}

function updateStoredJob(patch) {
  if (!currentJob?.id) return;
  const existing = allTasks();
  const index = existing.findIndex((task) => task.id === currentJob.id);
  const latest = index >= 0 ? existing[index] : currentJob;
  currentJob = { ...latest, ...patch, logs: patch.logs || eventLog };
  const next = index >= 0
    ? existing.map((task) => task.id === currentJob.id ? currentJob : task)
    : [currentJob, ...existing];
  saveTasks(next);
}

function hydrateActiveMigration() {
  const active = migrationTasks().find((task) => isPendingMigration(task));
  const storedCurrent = currentJob?.id ? migrationTasks().find((task) => task.id === currentJob.id) : null;
  const selected = active || storedCurrent;
  if (!selected) {
    currentJob = null;
    return;
  }
  currentJob = { ...selected };
  draft = {
    srcRemoteName: String(selected.srcFs || '').replace(/:$/, ''),
    srcPath: selected.srcRemote || '',
    dstRemoteName: String(selected.dstFs || '').replace(/:$/, ''),
    dstPath: selected.dstRemote || '',
    mode: selected.mode || 'copy',
    filters: selected.filters || [],
    bwlimit: selected.bwlimit || '',
  };
  preflight = selected.preflight || null;
  eventLog = Array.isArray(selected.logs) ? selected.logs : [];
  pollError = selected.lastPollError || selected.status === 'unknown'
    ? tr('migration.pollOffline', `暂时无法确认任务状态：${selected.lastPollError || selected.error || ''}`, `Unable to confirm job status: ${selected.lastPollError || selected.error || ''}`)
    : '';
  step = 4;
}

function syncCurrentJobFromStore() {
  if (!currentJob?.id) return;
  const stored = migrationTasks().find((task) => task.id === currentJob.id);
  if (!stored || stored === currentJob) return;
  currentJob = stored;
  preflight = stored.preflight || preflight;
  eventLog = Array.isArray(stored.logs) ? stored.logs : [];
  pollError = stored.lastPollError || stored.status === 'unknown'
    ? tr('migration.pollOffline', `暂时无法确认任务状态：${stored.lastPollError || stored.error || ''}`, `Unable to confirm job status: ${stored.lastPollError || stored.error || ''}`)
    : '';
  renderPage();
}

function remoteOptions(selected = '') {
  if (!remotes.length) {
    return `<option value="">${tr('migration.noRemotes', '没有可用网盘', 'No remotes available')}</option>`;
  }
  return `<option value="">${tr('migration.selectRemote', '选择网盘', 'Select a remote')}</option>${remotes.map((remote) => `
    <option value="${escapeHtml(remote)}" ${remote === selected ? 'selected' : ''}>${escapeHtml(remote)}</option>
  `).join('')}`;
}

function stepIndicator() {
  const labels = isChinese()
    ? ['选择源', '选择目标', '预检确认', '迁移进度']
    : ['Source', 'Destination', 'Preflight', 'Progress'];
  return `<ol class="wizard-steps" aria-label="${tr('migration.steps', '迁移步骤', 'Migration steps')}">
    ${labels.map((label, index) => {
      const number = index + 1;
      const status = number < step ? 'complete' : number === step ? 'current' : 'upcoming';
      return `<li class="wizard-step wizard-step-${status}" ${number === step ? 'aria-current="step"' : ''}>
        <span class="wizard-step-number">${number < step ? icon('check') : number}</span><span>${escapeHtml(label)}</span>
      </li>`;
    }).join('')}
  </ol>`;
}

function locationSummary(remote, path, role) {
  return `<div class="location-summary">
    <span class="location-summary-icon" aria-hidden="true">${icon(role === 'source' ? 'cloud' : 'hard-drive')}</span>
    <div><small>${role === 'source' ? tr('migration.source', '源位置', 'Source') : tr('migration.destination', '目标位置', 'Destination')}</small><strong class="text-mono wrap-anywhere">${escapeHtml(endpoint(remote, path))}</strong></div>
  </div>`;
}

function sourceStep() {
  const disabled = remotes.length ? '' : 'disabled';
  return `<section class="wizard-panel" aria-labelledby="migration-source-title">
    <div class="wizard-panel-heading"><span class="wizard-panel-icon">${icon('cloud')}</span><div><h3 id="migration-source-title">${tr('migration.chooseSource', '选择要迁移的数据', 'Choose the data to migrate')}</h3><p>${tr('migration.sourceHint', '路径相对于所选网盘根目录，留空表示整个网盘。', 'The path is relative to the remote root; leave it blank for the entire remote.')}</p></div></div>
    <form class="form-stack" data-source-form>
      <label class="form-field"><span>${tr('common.remote', '源网盘', 'Source remote')} *</span><select class="select" name="srcRemoteName" required ${disabled}>${remoteOptions(draft.srcRemoteName)}</select></label>
      <label class="form-field"><span>${tr('common.path', '源路径', 'Source path')}</span><input class="input text-mono" name="srcPath" value="${escapeHtml(draft.srcPath)}" placeholder="例如 Projects/2026" autocomplete="off"><small>${tr('migration.pathHelp', '不要包含网盘名称或开头的斜杠。', 'Do not include the remote name or a leading slash.')}</small></label>
      <div class="form-actions form-actions-end"><button class="btn btn-primary" type="submit" ${disabled}>${tr('actions.continue', '继续', 'Continue')}${icon('chevron-right')}</button></div>
    </form>
  </section>`;
}

function destinationStep() {
  const disabled = remotes.length ? '' : 'disabled';
  return `<section class="wizard-panel" aria-labelledby="migration-destination-title">
    <div class="wizard-panel-heading"><span class="wizard-panel-icon">${icon('arrow-right-left')}</span><div><h3 id="migration-destination-title">${tr('migration.chooseDestination', '设置目标与迁移方式', 'Set the destination and migration mode')}</h3><p>${tr('migration.destinationHint', '复制会保留源文件；移动仅在目标写入成功后删除源文件。', 'Copy keeps source files; move deletes them only after successful destination writes.')}</p></div></div>
    ${locationSummary(draft.srcRemoteName, draft.srcPath, 'source')}
    <form class="form-stack" data-destination-form>
      <fieldset class="form-fieldset"><legend>${tr('migration.mode', '迁移方式', 'Migration mode')} *</legend>
        <div class="choice-grid">
          <label class="choice-card"><input type="radio" name="mode" value="copy" ${draft.mode !== 'move' ? 'checked' : ''}><span>${icon('copy')}<strong>${tr('migration.copy', '复制迁移', 'Copy migration')}</strong><small>${tr('migration.copyHint', '保留源端数据', 'Keep source data')}</small></span></label>
          <label class="choice-card choice-card-danger"><input type="radio" name="mode" value="move" ${draft.mode === 'move' ? 'checked' : ''}><span>${icon('move-right')}<strong>${tr('migration.move', '移动迁移', 'Move migration')}</strong><small>${tr('migration.moveHint', '成功后删除源文件', 'Delete source files after success')}</small></span></label>
        </div>
      </fieldset>
      <label class="form-field"><span>${tr('common.remote', '目标网盘', 'Destination remote')} *</span><select class="select" name="dstRemoteName" required ${disabled}>${remoteOptions(draft.dstRemoteName)}</select></label>
      <label class="form-field"><span>${tr('common.path', '目标路径', 'Destination path')}</span><input class="input text-mono" name="dstPath" value="${escapeHtml(draft.dstPath)}" placeholder="例如 Archive/2026" autocomplete="off"></label>
      <details class="advanced-options">
        <summary>${icon('sliders-horizontal')}<span>${tr('migration.options', '过滤与限速', 'Filters and bandwidth')}</span></summary>
        <div class="form-stack">
          <label class="form-field"><span>${tr('migration.filters', '过滤规则', 'Filter rules')}</span><textarea class="textarea text-mono" name="filters" rows="4" placeholder="+ *.zip&#10;- *.tmp">${escapeHtml(draft.filters.join('\n'))}</textarea><small>${tr('migration.filterHelp', '每行一条 Rclone 过滤规则。', 'One Rclone filter rule per line.')}</small></label>
          <label class="form-field"><span>${tr('migration.bandwidth', '任务限速', 'Task bandwidth')}</span><input class="input text-mono" name="bwlimit" value="${escapeHtml(draft.bwlimit)}" placeholder="例如 10M" autocomplete="off"></label>
        </div>
      </details>
      <div class="form-actions form-actions-between"><button class="btn btn-secondary" type="button" data-previous-step>${icon('chevron-left')}<span>${tr('actions.back', '返回', 'Back')}</span></button><button class="btn btn-primary" type="submit" ${disabled}>${icon('scan-search')}<span>${tr('migration.preflight', '开始预检', 'Run preflight')}</span></button></div>
    </form>
  </section>`;
}

function preflightStep() {
  const files = Number(preflight?.files) || 0;
  const directories = Number(preflight?.directories) || 0;
  const bytes = Number(preflight?.bytes) || 0;
  const estimate = bytes > 0 ? Math.max(1, Math.ceil(bytes / REFERENCE_SPEED)) : 0;
  const isMove = draft.mode === 'move';
  return `<section class="wizard-panel" aria-labelledby="migration-review-title">
    <div class="wizard-panel-heading"><span class="wizard-panel-icon">${icon('clipboard-check')}</span><div><h3 id="migration-review-title">${tr('migration.review', '核对预检结果', 'Review preflight results')}</h3><p>${tr('migration.reviewHint', '以下数据来自 Rclone 对源路径的实时扫描。', 'These figures come from a live Rclone scan of the source path.')}</p></div></div>
    <div class="migration-route">${locationSummary(draft.srcRemoteName, draft.srcPath, 'source')}<span class="migration-route-arrow" aria-hidden="true">${icon('arrow-right')}</span>${locationSummary(draft.dstRemoteName, draft.dstPath, 'destination')}</div>
    <dl class="preflight-metrics">
      <div><dt>${tr('common.files', '文件', 'Files')}</dt><dd>${files.toLocaleString()}</dd></div>
      <div><dt>${tr('common.folders', '文件夹', 'Folders')}</dt><dd>${directories.toLocaleString()}</dd></div>
      <div><dt>${tr('common.size', '数据量', 'Data size')}</dt><dd>${formatBytes(bytes)}</dd></div>
      <div><dt>${tr('migration.estimatedTime', '参考耗时', 'Reference time')}</dt><dd>${estimate ? formatDuration(estimate) : '—'}</dd></div>
    </dl>
    <div class="alert alert-info">${icon('info')}<span>${tr('migration.estimateBasis', '耗时按 25 MiB/s 粗略估算，实际速度取决于两端限流、网络和 API 配额。', 'Time is estimated at 25 MiB/s; actual speed depends on remote limits, network, and API quotas.')}</span></div>
    ${isMove ? `<div class="alert alert-danger" role="alert">${icon('triangle-alert')}<div><strong>${tr('migration.moveWarning', '移动迁移会删除源文件', 'Move migration deletes source files')}</strong><span>${tr('migration.moveWarningDetail', '只有已成功写入目标的文件才会从源端删除，但中断后仍需核对两端内容。', 'Only successfully written files are removed, but both sides should be checked after an interruption.')}</span></div></div>` : ''}
    <div class="form-actions form-actions-between"><button class="btn btn-secondary" type="button" data-previous-step>${icon('chevron-left')}<span>${tr('actions.back', '返回', 'Back')}</span></button><button class="btn ${isMove ? 'btn-danger' : 'btn-primary'}" type="button" data-start-migration>${icon('play')}<span>${isMove ? tr('migration.startMove', '确认并开始移动', 'Confirm and start move') : tr('migration.startCopy', '开始复制迁移', 'Start copy migration')}</span></button></div>
  </section>`;
}

function currentProgress() {
  const progress = currentJob?.progress || {};
  const total = Number(progress.total || preflight?.bytes) || 0;
  const bytes = Number(progress.bytes) || 0;
  const explicit = Number(progress.percent);
  const percent = Number.isFinite(explicit) ? explicit : total > 0 ? (bytes / total) * 100 : null;
  return {
    bytes,
    total,
    speed: Number(progress.speed) || 0,
    percent: percent == null ? null : Math.min(100, Math.max(0, percent)),
    currentFile: String(progress.currentFile || ''),
    eta: Number(progress.eta) || 0,
  };
}

function logMarkup() {
  if (!eventLog.length) {
    return `<div class="empty-state compact"><p>${tr('migration.noLogs', '暂无迁移日志', 'No migration log entries yet')}</p></div>`;
  }
  return `<ol class="migration-log">${[...eventLog].reverse().map((entry) => `
    <li class="migration-log-${escapeHtml(entry.level)}">
      <span class="migration-log-marker" aria-hidden="true">${icon(entry.level === 'error' ? 'x' : entry.level === 'success' ? 'check' : entry.level === 'warning' ? 'triangle-alert' : 'info')}</span>
      <div><strong>${escapeHtml(entry.message)}</strong>${entry.details ? `<small>${escapeHtml(entry.details)}</small>` : ''}</div>
      <time datetime="${escapeHtml(entry.timestamp)}">${escapeHtml(formatDateTime(entry.timestamp))}</time>
    </li>
  `).join('')}</ol>`;
}

function progressStep() {
  if (!currentJob) return sourceStep();
  const status = jobStatusMeta(currentJob.status);
  const progress = currentProgress();
  const active = ACTIVE_STATUSES.has(currentJob.status);
  const pending = isPendingMigration(currentJob);
  const progressHtml = progress.percent == null
    ? `<div class="progress progress-indeterminate" role="status"><span class="progress-bar"></span><span class="visually-hidden">${tr('migration.running', '迁移正在运行', 'Migration is running')}</span></div>`
    : linearProgress(progress.percent, { label: tr('migration.overallProgress', '迁移总进度', 'Overall migration progress'), tone: status.tone === 'danger' ? 'danger' : 'primary', showValue: true });

  return `<section class="wizard-panel migration-progress-panel" aria-labelledby="migration-progress-title">
    <div class="wizard-panel-heading"><span class="wizard-panel-icon">${icon(active ? 'activity' : status.tone === 'success' ? 'check-circle' : 'triangle-alert')}</span><div><h3 id="migration-progress-title">${tr('migration.progress', '迁移进度', 'Migration progress')}</h3><p class="text-mono">Rclone job #${escapeHtml(String(currentJob.jobId || '—'))}</p></div><span class="badge badge-${status.tone}">${escapeHtml(status.label)}</span></div>
    ${pollError ? `<div class="alert alert-warning" role="status">${icon('wifi-off')}<span>${escapeHtml(pollError)}</span></div>` : ''}
    <div class="migration-route">${locationSummary(draft.srcRemoteName, draft.srcPath, 'source')}<span class="migration-route-arrow" aria-hidden="true">${icon('arrow-right')}</span>${locationSummary(draft.dstRemoteName, draft.dstPath, 'destination')}</div>
    <div class="migration-progress-block">
      ${progressHtml}
      <div class="migration-progress-meta tabular"><span>${formatBytes(progress.bytes)} / ${progress.total ? formatBytes(progress.total) : '—'}</span><span>${progress.speed ? formatSpeed(progress.speed) : '—'}</span><span>${progress.eta ? `ETA ${formatDuration(progress.eta)}` : '—'}</span><span>${currentJob.startedAt ? formatDateTime(currentJob.startedAt) : '—'}</span>${progress.currentFile ? `<span class="migration-current-file" title="${escapeHtml(progress.currentFile)}">${escapeHtml(progress.currentFile)}</span>` : ''}</div>
    </div>
    <div class="form-actions form-actions-end">
      ${active ? `<button class="btn btn-danger" type="button" data-cancel-migration>${icon('square')}<span>${tr('actions.stop', '停止迁移', 'Stop migration')}</span></button>` : pending ? '' : `<button class="btn btn-primary" type="button" data-new-migration>${icon('plus')}<span>${tr('migration.new', '新建迁移', 'New migration')}</span></button>`}
    </div>
    <section class="migration-log-panel"><div class="section-heading"><div><span>LOG</span><h3>${tr('migration.log', '迁移日志', 'Migration log')}</h3></div></div>${logMarkup()}</section>
  </section>`;
}

function recentHistory() {
  const history = migrationTasks().filter((task) => !isPendingMigration(task)).slice(0, 8);
  if (!history.length) return '';
  return `<section class="card">
    <div class="card-header"><div><h3>${tr('migration.history', '最近迁移', 'Recent migrations')}</h3><p>${tr('migration.localHistory', '历史保存在当前浏览器中', 'History is stored in this browser')}</p></div></div>
    <div class="table-wrap"><table><thead><tr><th>${tr('common.route', '路径', 'Route')}</th><th>${tr('migration.mode', '方式', 'Mode')}</th><th>${tr('common.status', '状态', 'Status')}</th><th>${tr('common.started', '开始时间', 'Started')}</th></tr></thead><tbody>
      ${history.map((task) => {
        const status = jobStatusMeta(task.status);
        return `<tr><td class="text-mono wrap-anywhere">${escapeHtml(`${endpoint(task.srcFs, task.srcRemote)} -> ${endpoint(task.dstFs, task.dstRemote)}`)}</td><td>${task.mode === 'move' ? tr('migration.move', '移动', 'Move') : tr('migration.copy', '复制', 'Copy')}</td><td><span class="badge badge-${status.tone}">${status.label}</span></td><td>${task.startedAt ? formatDateTime(task.startedAt) : '—'}</td></tr>`;
      }).join('')}
    </tbody></table></div>
  </section>`;
}

function connectionNotice() {
  if (!remoteError) return '';
  return `<div class="alert alert-warning" role="status">${icon('wifi-off')}<div><strong>${tr('common.offline', 'Rclone 离线', 'Rclone offline')}</strong><span>${escapeHtml(remoteError)}</span></div><button class="btn btn-secondary btn-sm" type="button" data-retry-remotes>${icon('refresh-cw')}<span>${tr('actions.retry', '重试', 'Retry')}</span></button></div>`;
}

function activeStep() {
  if (step === 2) return destinationStep();
  if (step === 3) return preflightStep();
  if (step === 4) return progressStep();
  return sourceStep();
}

function pageMarkup() {
  return `<section class="page-stack migration-page" data-page="migration">
    <header class="page-heading">
      <div class="page-heading-copy"><p class="page-kicker">${tr('migration.kicker', 'GUIDED TRANSFER', 'GUIDED TRANSFER')}</p><h2>${tr('migration.title', '云盘迁移', 'Cloud migration')}</h2><p>${tr('migration.subtitle', '通过预检和可追踪的异步作业，在两个网盘之间复制或移动目录。', 'Copy or move directories between remotes with preflight checks and a trackable async job.')}</p></div>
      ${step > 1 && step < 4 ? `<div class="page-actions"><button class="btn btn-ghost" type="button" data-reset-migration>${icon('rotate-ccw')}<span>${tr('migration.reset', '重新开始', 'Start over')}</span></button></div>` : ''}
    </header>
    ${connectionNotice()}
    <section class="card migration-wizard">
      ${stepIndicator()}
      <div class="migration-wizard-body">${activeStep()}</div>
    </section>
    ${recentHistory()}
  </section>`;
}

function renderPage() {
  if (!hostRoot) return;
  hostRoot.innerHTML = pageMarkup();
  pageRoot = hostRoot.querySelector('[data-page="migration"]') || hostRoot;
}

async function loadRemotes({ announce = false } = {}) {
  try {
    remotes = normalizeRemotes(await api.listRemotes());
    remoteError = '';
    if (announce) notify('success', tr('migration.remotesLoaded', '网盘列表已刷新', 'Remote list refreshed'));
  } catch (error) {
    remotes = [];
    remoteError = getErrorMessage(error);
    if (announce) notify('error', remoteError);
  }
}

function readSource(form) {
  const data = new FormData(form);
  draft.srcRemoteName = String(data.get('srcRemoteName') || '').trim();
  draft.srcPath = String(data.get('srcPath') || '').trim().replace(/^\/+/, '');
}

function readDestination(form) {
  const data = new FormData(form);
  draft.dstRemoteName = String(data.get('dstRemoteName') || '').trim();
  draft.dstPath = String(data.get('dstPath') || '').trim().replace(/^\/+/, '');
  draft.mode = String(data.get('mode') || 'copy');
  draft.filters = String(data.get('filters') || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  draft.bwlimit = String(data.get('bwlimit') || '').trim();
}

async function runPreflight(form) {
  if (!form.reportValidity() || busy) return;
  readDestination(form);
  if (draft.srcRemoteName === draft.dstRemoteName && draft.srcPath === draft.dstPath) {
    notify('error', tr('migration.sameEndpoint', '源与目标不能完全相同', 'Source and destination cannot be identical'));
    return;
  }

  const button = form.querySelector('[type="submit"]');
  busy = true;
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.querySelector('span')?.replaceChildren(document.createTextNode(tr('migration.scanning', '正在扫描源目录…', 'Scanning source directory…')));
  }

  try {
    const response = await api.list(fsName(draft.srcRemoteName), draft.srcPath, {
      recurse: true,
      noModTime: true,
      noMimeType: true,
    });
    const entries = normalizeList(response);
    const files = entries.filter((entry) => !(entry.IsDir ?? entry.isDir));
    const directories = entries.length - files.length;
    const bytes = files.reduce((total, entry) => total + Math.max(0, Number(entry.Size ?? entry.size) || 0), 0);
    preflight = {
      files: files.length,
      directories,
      bytes,
      scannedAt: new Date().toISOString(),
    };
    step = 3;
    renderPage();
  } catch (error) {
    const message = getErrorMessage(error);
    store.addLog('error', tr('migration.preflightFailed', '迁移预检失败', 'Migration preflight failed'), { error: message });
    notify('error', tr('migration.preflightRecovery', `预检失败：${message}。请检查 Rclone 连接和源路径。`, `Preflight failed: ${message}. Check the Rclone connection and source path.`));
  } finally {
    busy = false;
    if (button?.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

async function startMigration(button) {
  if (busy) return;
  if (migrationTasks().some((task) => isPendingMigration(task))) {
    hydrateActiveMigration();
    step = 4;
    renderPage();
    notify('warning', tr('migration.pendingExists', '已有迁移任务仍在等待状态恢复', 'A migration job is still waiting for status recovery.'));
    return;
  }
  busy = true;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    const group = `rcc/migration/${uid('group')}`;
    const response = await api.startSync(draft.mode, {
      srcFs: fsName(draft.srcRemoteName),
      srcRemote: draft.srcPath,
      dstFs: fsName(draft.dstRemoteName),
      dstRemote: draft.dstPath,
      filters: draft.filters,
      bwlimit: draft.bwlimit,
      _group: group,
    });
    const jobId = response?.jobid ?? response?.jobId ?? response?.id;
    if (jobId === null || jobId === undefined || jobId === '') {
      throw new Error(tr('migration.noJobId', 'Rclone 未返回异步任务 ID', 'Rclone did not return an async job ID'));
    }

    const startedAt = new Date().toISOString();
    eventLog = [];
    addEvent('info', tr('migration.accepted', 'Rclone 已接受迁移任务', 'Rclone accepted the migration job'), `job #${jobId}`);
    currentJob = {
      id: uid('migration'),
      kind: 'migration',
      name: `${draft.mode === 'move' ? tr('migration.move', '移动迁移', 'Move migration') : tr('migration.copy', '复制迁移', 'Copy migration')} · ${draft.srcRemoteName} -> ${draft.dstRemoteName}`,
      mode: draft.mode,
      srcFs: fsName(draft.srcRemoteName),
      srcRemote: draft.srcPath,
      dstFs: fsName(draft.dstRemoteName),
      dstRemote: draft.dstPath,
      filters: [...draft.filters],
      bwlimit: draft.bwlimit,
      jobId: String(jobId),
      group,
      status: 'running',
      startedAt,
      finishedAt: null,
      preflight: { ...preflight },
      progress: { bytes: 0, total: preflight?.bytes || 0, speed: 0, percent: null },
      logs: eventLog,
      error: '',
    };
    saveTasks([currentJob, ...allTasks()]);
    store.addActivity({ id: uid('activity'), type: 'migration', title: tr('migration.started', '云盘迁移已启动', 'Cloud migration started'), detail: `${endpoint(draft.srcRemoteName, draft.srcPath)} -> ${endpoint(draft.dstRemoteName, draft.dstPath)}`, status: 'info', timestamp: startedAt });
    store.addLog('info', currentJob.name, { jobId: String(jobId), mode: draft.mode });
    step = 4;
    renderPage();
    notify('success', tr('migration.jobStarted', `迁移任务 #${jobId} 已启动`, `Migration job #${jobId} started`));
  } catch (error) {
    const message = getErrorMessage(error);
    store.addLog('error', tr('migration.startFailed', '迁移启动失败', 'Failed to start migration'), { error: message });
    notify('error', message);
  } finally {
    busy = false;
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

async function cancelMigration(button) {
  if (!currentJob?.jobId || busy) return;
  const taskId = currentJob.id;
  const confirmed = await confirmModal({
    title: tr('migration.stopTitle', '停止迁移', 'Stop migration'),
    message: tr('migration.stopMessage', '停止后已写入目标的文件不会回滚。确定继续吗？', 'Files already written to the destination will not be rolled back. Continue?'),
    confirmLabel: tr('actions.stop', '停止迁移', 'Stop migration'),
    cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
    danger: true,
  });
  if (!confirmed) return;
  busy = true;
  button.disabled = true;
  let cancellationMarker = '';
  let previousStatus = '';
  let previousStopRequestedAt = null;
  try {
    const latest = migrationTasks().find((task) => task.id === taskId);
    if (!latest || !ACTIVE_STATUSES.has(latest.status)) {
      notify('info', tr('migration.alreadyFinished', '迁移任务已经结束', 'The migration job already finished.'));
      syncCurrentJobFromStore();
      return;
    }
    if (!latest.group) {
      throw new Error(tr('migration.unverifiableJob', '任务缺少统计组，无法安全停止', 'The task has no stats group, so it cannot be stopped safely.'));
    }
    if (latest.status === 'cancelling') {
      notify('info', tr('migration.stopAlreadyPending', '停止请求正在处理中', 'A stop request is already pending.'));
      return;
    }
    const status = await api.jobStatus(latest.jobId);
    const actualGroup = String(status?.group || '');
    if (actualGroup !== latest.group) {
      throw new Error(tr('migration.jobOwnershipChanged', '任务编号已属于其他操作，已拒绝停止', 'The job ID belongs to another operation, so the stop was refused.'));
    }
    if (status?.finished) {
      notify('info', tr('migration.alreadyFinished', '迁移任务已经结束，状态即将刷新', 'The migration job already finished; its status will refresh shortly.'));
      return;
    }

    const marker = new Date().toISOString();
    let markedJob = null;
    const nextTasks = allTasks().map((task) => {
      if (task.id !== taskId) return task;
      if (String(task.jobId || '') !== String(latest.jobId || '')
        || task.group !== latest.group
        || !ACTIVE_STATUSES.has(task.status)
        || task.status === 'cancelling') return task;
      previousStatus = task.status;
      previousStopRequestedAt = task.stopRequestedAt || null;
      markedJob = { ...task, status: 'cancelling', stopRequestedAt: marker };
      return markedJob;
    });
    if (!markedJob) {
      syncCurrentJobFromStore();
      notify('info', tr('migration.alreadyFinished', '迁移任务状态已变化，请刷新后重试', 'The migration job changed; refresh and try again.'));
      return;
    }
    cancellationMarker = marker;
    currentJob = markedJob;
    eventLog = Array.isArray(markedJob.logs) ? markedJob.logs : [];
    saveTasks(nextTasks);
    await api.stopJob(latest.jobId);
    const afterStop = migrationTasks().find((task) => task.id === taskId);
    if (!afterStop) {
      syncCurrentJobFromStore();
      notify('info', tr('migration.alreadyFinished', '迁移任务已在停止请求期间结束', 'The migration finished while the stop was being requested.'));
      return;
    }
    currentJob = afterStop;
    eventLog = Array.isArray(afterStop.logs) ? afterStop.logs : [];
    if (!eventLog.some((entry) => entry.stopRequestedAt === cancellationMarker)) {
      const auditEntry = addEvent('warning', tr('migration.stopRequested', '已向 Rclone 发送停止请求', 'Stop request sent to Rclone'), `job #${latest.jobId}`);
      auditEntry.stopRequestedAt = cancellationMarker;
      updateStoredJob({ logs: eventLog });
      store.addActivity({ id: uid('activity'), type: 'migration', title: tr('migration.stopRequested', '迁移停止请求已发送', 'Migration stop requested'), detail: `#${latest.jobId}`, status: 'warning', timestamp: cancellationMarker });
    }
    if (TERMINAL_STATUSES.has(currentJob.status)) {
      renderPage();
      notify('info', tr('migration.alreadyFinished', '迁移任务已在停止请求期间结束', 'The migration finished while the stop was being requested.'));
      return;
    }
    renderPage();
    notify('success', tr('migration.stopping', '停止请求已发送，正在等待任务结束', 'Stop request sent; waiting for the job to finish'));
  } catch (error) {
    if (cancellationMarker) {
      const stored = migrationTasks().find((task) => task.id === taskId);
      if (stored?.stopRequestedAt === cancellationMarker) {
        currentJob = stored;
        eventLog = Array.isArray(stored.logs) ? stored.logs : [];
        updateStoredJob({
          ...(stored.status === 'cancelling' ? { status: previousStatus || 'running' } : {}),
          stopRequestedAt: previousStopRequestedAt,
        });
      }
    }
    notify('error', getErrorMessage(error));
  } finally {
    busy = false;
    if (button.isConnected) button.disabled = false;
  }
}

function resetMigration() {
  step = 1;
  draft = createDraft();
  preflight = null;
  currentJob = null;
  eventLog = [];
  pollError = '';
  renderPage();
}

async function onClick(event) {
  if (event.target.closest('[data-previous-step]')) {
    step = Math.max(1, step - 1);
    renderPage();
    return;
  }
  if (event.target.closest('[data-reset-migration], [data-new-migration]')) {
    resetMigration();
    return;
  }
  const start = event.target.closest('[data-start-migration]');
  if (start) {
    startMigration(start);
    return;
  }
  const cancel = event.target.closest('[data-cancel-migration]');
  if (cancel) {
    cancelMigration(cancel);
    return;
  }
  if (event.target.closest('[data-retry-remotes]')) {
    await loadRemotes({ announce: true });
    renderPage();
  }
}

function onSubmit(event) {
  if (event.target.matches('[data-source-form]')) {
    event.preventDefault();
    if (!event.target.reportValidity()) return;
    readSource(event.target);
    step = 2;
    renderPage();
    return;
  }
  if (event.target.matches('[data-destination-form]')) {
    event.preventDefault();
    runPreflight(event.target);
  }
}

const migrationPage = {
  titleKey: 'nav.migration',

  async render() {
    await loadRemotes();
    hydrateActiveMigration();
    return pageMarkup();
  },

  mount(root) {
    hostRoot = root;
    pageRoot = root.querySelector?.('[data-page="migration"]') || root;
    hostRoot.addEventListener('click', onClick);
    hostRoot.addEventListener('submit', onSubmit);
    unsubscribeTasks?.();
    unsubscribeTasks = store.subscribe((_state, change) => {
      const keys = change?.changes?.map((item) => item.key) || [change?.key];
      if (keys.includes('syncTasks')) syncCurrentJobFromStore();
    });
  },

  unmount() {
    unsubscribeTasks?.();
    unsubscribeTasks = null;
    hostRoot?.removeEventListener('click', onClick);
    hostRoot?.removeEventListener('submit', onSubmit);
    hostRoot = null;
    pageRoot = null;
  },
};

export default migrationPage;
