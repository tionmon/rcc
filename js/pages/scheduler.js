import { api } from '../api.js';
import { store } from '../state.js';
import { t } from '../i18n.js';
import {
  cronNext,
  escapeHtml,
  formatDateTime,
  getErrorMessage,
  icon,
  uid,
} from '../utils.js';
import { confirmModal } from '../components/modal.js';
import { cronPicker, readCronPicker } from '../components/cron-picker.js';
import { toast } from '../components/toast.js';

const ENGINE_INTERVAL = 10_000;
const UI_INTERVAL = 1_000;
const STARTING_TIMEOUT = 60_000;
const ACTIVE_STATUSES = new Set(['starting', 'running']);
const CRON_PRESETS = new Set(['* * * * *', '*/15 * * * *', '0 * * * *', '0 2 * * *', '0 2 * * 1', '0 2 1 * *']);

let hostRoot = null;
let pageRoot = null;
let editingId = null;
let remotes = [];
let remoteError = '';
let uiTimer = 0;
let engineTimer = 0;
let engineBusy = false;
const activeRuns = new Set();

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

function schedules() {
  const value = store.getState()?.schedules;
  return Array.isArray(value) ? value : [];
}

function saveSchedules(nextSchedules) {
  store.update('schedules', nextSchedules.slice(0, 80));
  store.persist();
}

function normalizeRemotes(payload) {
  const source = payload?.remotes ?? payload;
  return Array.isArray(source)
    ? source.map((remote) => typeof remote === 'string' ? remote : remote?.name).filter(Boolean)
    : [];
}

function toDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function nextCronDate(expression, after = new Date()) {
  const next = cronNext(expression, after);
  const date = toDate(next);
  if (!date) throw new Error(tr('scheduler.cronUnavailable', '无法计算下一次执行时间', 'Unable to calculate the next run time'));
  return date;
}

function ensureNextRuns() {
  const current = schedules();
  let changed = false;
  const normalized = current.map((schedule) => {
    if (toDate(schedule.nextRunAt)) return schedule;
    try {
      changed = true;
      return { ...schedule, nextRunAt: nextCronDate(schedule.cron).toISOString() };
    } catch {
      return schedule;
    }
  });
  if (changed) saveSchedules(normalized);
}

function operationMeta(operation) {
  const entries = {
    sync: { zh: '镜像同步', en: 'Mirror sync', icon: 'refresh-cw', tone: 'info' },
    copy: { zh: '增量复制', en: 'Copy', icon: 'copy', tone: 'success' },
    move: { zh: '移动', en: 'Move', icon: 'move-right', tone: 'warning' },
    purge: { zh: '清理目录', en: 'Purge', icon: 'trash-2', tone: 'danger' },
  };
  return entries[operation] || entries.copy;
}

function operationLabel(operation) {
  const meta = operationMeta(operation);
  return isChinese() ? meta.zh : meta.en;
}

function statusMeta(status) {
  const entries = {
    idle: ['等待执行', 'Waiting', 'neutral'],
    starting: ['正在提交', 'Submitting', 'info'],
    running: ['运行中', 'Running', 'info'],
    completed: ['上次成功', 'Last run succeeded', 'success'],
    failed: ['上次失败', 'Last run failed', 'danger'],
  };
  const [zh, en, tone] = entries[status] || entries.idle;
  return { label: isChinese() ? zh : en, tone };
}

function routeLabel(schedule) {
  const source = `${String(schedule.srcFs || '').replace(/:$/, '')}:${schedule.srcRemote || '/'}`;
  if (schedule.operation === 'purge') return source;
  const destination = `${String(schedule.dstFs || '').replace(/:$/, '')}:${schedule.dstRemote || '/'}`;
  return `${source} -> ${destination}`;
}

function appendHistory(schedule, entry) {
  const history = Array.isArray(schedule.history) ? schedule.history : [];
  return [{ id: uid('schedule-run'), ...entry }, ...history].slice(0, 30);
}

function updateSchedule(id, updater) {
  const next = schedules().map((schedule) => schedule.id === id
    ? (typeof updater === 'function' ? updater(schedule) : { ...schedule, ...updater })
    : schedule);
  saveSchedules(next);
  refreshRuntime();
  return next.find((schedule) => schedule.id === id);
}

function sameScheduledRun(current, snapshot) {
  return current?.id === snapshot?.id
    && current.lastStatus === 'running'
    && String(current.lastJobId || '') === String(snapshot.lastJobId || '')
    && current.lastGroup === snapshot.lastGroup;
}

function countdownText(value, enabled = true) {
  if (!enabled) return tr('scheduler.paused', '已暂停', 'Paused');
  const date = toDate(value);
  if (!date) return tr('scheduler.unscheduled', '待重新计算', 'Needs recalculation');
  const seconds = Math.ceil((date.getTime() - Date.now()) / 1000);
  if (seconds <= 0) return tr('scheduler.waitingDispatch', '等待调度', 'Waiting to run');
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainingSeconds = seconds % 60;
  if (days) return isChinese() ? `${days} 天 ${hours} 小时` : `${days}d ${hours}h`;
  if (hours) return isChinese() ? `${hours} 小时 ${minutes} 分` : `${hours}h ${minutes}m`;
  return isChinese() ? `${minutes} 分 ${remainingSeconds} 秒` : `${minutes}m ${remainingSeconds}s`;
}

function updateCountdowns() {
  pageRoot?.querySelectorAll('[data-schedule-countdown]').forEach((element) => {
    const schedule = schedules().find((item) => item.id === element.dataset.scheduleCountdown);
    if (!schedule) return;
    element.textContent = countdownText(schedule.nextRunAt, schedule.enabled);
    const next = toDate(schedule.nextRunAt);
    element.title = next ? formatDateTime(next) : '';
  });
}

function scheduleCard(schedule) {
  const operation = operationMeta(schedule.operation);
  const status = statusMeta(schedule.lastStatus);
  const isRunning = ACTIVE_STATUSES.has(schedule.lastStatus) || activeRuns.has(schedule.id);
  return `<article class="schedule-card ${schedule.enabled ? '' : 'schedule-card-disabled'}">
    <div class="schedule-main">
      <div class="schedule-card-heading">
        <span class="schedule-operation tone-${operation.tone}" aria-hidden="true">${icon(operation.icon)}</span>
        <div><div class="schedule-name">${escapeHtml(schedule.name)}</div>${schedule.description ? `<p class="schedule-description">${escapeHtml(schedule.description)}</p>` : ''}</div>
        <span class="badge badge-${status.tone}">${escapeHtml(status.label)}</span>
      </div>
      <div class="task-route">${icon('arrow-right-left')}<span>${escapeHtml(routeLabel(schedule))}</span></div>
      <div class="schedule-meta">
        <span>${icon('calendar-clock')}<code>${escapeHtml(schedule.cron)}</code></span>
        <span>${icon('clock')}<strong data-schedule-countdown="${escapeHtml(schedule.id)}">${escapeHtml(countdownText(schedule.nextRunAt, schedule.enabled))}</strong></span>
        ${schedule.lastRunAt ? `<span>${tr('scheduler.lastRun', '上次执行', 'Last run')} ${escapeHtml(formatDateTime(schedule.lastRunAt))}</span>` : ''}
      </div>
      ${schedule.lastError ? `<div class="schedule-error" role="status">${icon('triangle-alert')}<span>${escapeHtml(schedule.lastError)}</span></div>` : ''}
    </div>
    <div class="schedule-actions">
      <label class="switch" title="${schedule.enabled ? tr('scheduler.disable', '停用任务', 'Disable schedule') : tr('scheduler.enable', '启用任务', 'Enable schedule')}">
        <input type="checkbox" data-toggle-schedule="${escapeHtml(schedule.id)}" ${schedule.enabled ? 'checked' : ''} aria-label="${schedule.enabled ? tr('scheduler.disable', '停用任务', 'Disable schedule') : tr('scheduler.enable', '启用任务', 'Enable schedule')}">
        <span class="switch-track" aria-hidden="true"></span>
      </label>
      <button class="btn btn-secondary btn-sm" type="button" data-run-schedule="${escapeHtml(schedule.id)}" ${isRunning ? 'disabled' : ''}>${icon(isRunning ? 'activity' : 'play')}<span>${isRunning ? tr('scheduler.running', '运行中', 'Running') : tr('scheduler.runNow', '立即执行', 'Run now')}</span></button>
      <button class="btn btn-ghost btn-icon" type="button" data-edit-schedule="${escapeHtml(schedule.id)}" title="${tr('actions.edit', '编辑', 'Edit')}" aria-label="${escapeHtml(tr('scheduler.editNamed', `编辑 ${schedule.name}`, `Edit ${schedule.name}`))}">${icon('pencil')}</button>
      <button class="btn btn-danger-ghost btn-icon" type="button" data-delete-schedule="${escapeHtml(schedule.id)}" title="${tr('actions.delete', '删除', 'Delete')}" aria-label="${escapeHtml(tr('scheduler.deleteNamed', `删除 ${schedule.name}`, `Delete ${schedule.name}`))}">${icon('trash-2')}</button>
    </div>
  </article>`;
}

function summaryMarkup() {
  const items = schedules();
  const enabled = items.filter((schedule) => schedule.enabled).length;
  const running = items.filter((schedule) => ACTIVE_STATUSES.has(schedule.lastStatus)).length;
  const failed = items.filter((schedule) => schedule.lastStatus === 'failed').length;
  return `<div class="metrics-grid scheduler-metrics" aria-label="${tr('scheduler.summary', '定时任务摘要', 'Schedule summary')}">
    <article class="metric-card"><span class="metric-icon tone-blue">${icon('calendar-clock')}</span><div><span>${tr('scheduler.total', '任务总数', 'Total')}</span><strong>${items.length}</strong></div></article>
    <article class="metric-card"><span class="metric-icon tone-green">${icon('check-circle')}</span><div><span>${tr('scheduler.enabled', '已启用', 'Enabled')}</span><strong>${enabled}</strong></div></article>
    <article class="metric-card"><span class="metric-icon tone-violet">${icon('activity')}</span><div><span>${tr('scheduler.active', '运行中', 'Running')}</span><strong>${running}</strong></div></article>
    <article class="metric-card"><span class="metric-icon tone-red">${icon('triangle-alert')}</span><div><span>${tr('scheduler.failed', '上次失败', 'Last run failed')}</span><strong>${failed}</strong></div></article>
  </div>`;
}

function scheduleListMarkup() {
  const items = schedules();
  return `<section class="page-section">
    <div class="section-heading"><div><span>SCHEDULES</span><h3>${tr('scheduler.taskList', '任务列表', 'Schedules')}</h3></div><span class="badge badge-neutral">${items.length}</span></div>
    <div class="scheduler-list">${items.length
      ? items.map(scheduleCard).join('')
      : `<div class="empty-state"><span class="empty-state-icon">${icon('calendar-clock')}</span><h3>${tr('scheduler.empty', '还没有定时任务', 'No schedules yet')}</h3><p>${tr('scheduler.emptyHint', '创建任务后，调度器会在此浏览器保持运行期间触发它。', 'Create a schedule to run it while this browser remains open.')}</p><button class="btn btn-primary" type="button" data-new-schedule>${icon('plus')}<span>${tr('scheduler.create', '创建定时任务', 'Create schedule')}</span></button></div>`}
    </div>
  </section>`;
}

function historyMarkup() {
  const rows = schedules().flatMap((schedule) => (Array.isArray(schedule.history) ? schedule.history : []).map((entry) => ({ ...entry, scheduleName: schedule.name, operation: schedule.operation })))
    .sort((left, right) => new Date(right.startedAt || 0) - new Date(left.startedAt || 0))
    .slice(0, 30);
  return `<section class="card">
    <div class="card-header"><div><h3>${tr('scheduler.history', '执行历史', 'Execution history')}</h3><p>${tr('scheduler.historyHint', '最近的自动执行与手动触发结果', 'Recent automatic and manual runs')}</p></div></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>${tr('common.task', '任务', 'Task')}</th><th>${tr('common.trigger', '触发方式', 'Trigger')}</th><th>${tr('common.status', '状态', 'Status')}</th><th>${tr('common.started', '开始时间', 'Started')}</th><th>${tr('common.details', '详情', 'Details')}</th></tr></thead><tbody>
      ${rows.length ? rows.map((entry) => {
        const status = statusMeta(entry.status);
        return `<tr><td><strong>${escapeHtml(entry.scheduleName)}</strong><small class="text-muted">${escapeHtml(operationLabel(entry.operation))}</small></td><td>${entry.trigger === 'manual' ? tr('scheduler.manual', '手动', 'Manual') : tr('scheduler.automatic', '自动', 'Automatic')}</td><td><span class="badge badge-${status.tone}">${escapeHtml(status.label)}</span></td><td>${entry.startedAt ? escapeHtml(formatDateTime(entry.startedAt)) : '—'}</td><td class="wrap-anywhere">${escapeHtml(entry.error || (entry.jobId ? `Rclone job #${entry.jobId}` : '—'))}</td></tr>`;
      }).join('') : `<tr><td colspan="5"><div class="empty-state compact"><p>${tr('scheduler.noHistory', '暂无执行记录', 'No execution history yet')}</p></div></td></tr>`}
    </tbody></table></div>
  </section>`;
}

function runtimeMarkup() {
  return `${summaryMarkup()}${scheduleListMarkup()}${historyMarkup()}`;
}

function refreshRuntime() {
  const container = pageRoot?.querySelector('[data-scheduler-runtime]');
  if (container) container.innerHTML = runtimeMarkup();
  updateCountdowns();
}

function remoteDatalist() {
  return `<datalist id="scheduler-remotes">${remotes.map((remote) => `<option value="${escapeHtml(remote)}"></option>`).join('')}</datalist>`;
}

function editorMarkup() {
  if (!editingId) return '';
  const existing = editingId === 'new' ? null : schedules().find((schedule) => schedule.id === editingId);
  const schedule = existing || {
    name: '',
    description: '',
    operation: 'copy',
    srcFs: '',
    srcRemote: '',
    dstFs: '',
    dstRemote: '',
    filters: [],
    bwlimit: '',
    cron: '0 2 * * *',
    enabled: true,
  };
  const operation = schedule.operation || 'copy';
  const destructive = operation === 'move' || operation === 'purge';
  return `<section class="card scheduler-editor" data-schedule-editor>
    <div class="card-header"><div><h3>${existing ? tr('scheduler.edit', '编辑定时任务', 'Edit schedule') : tr('scheduler.new', '新建定时任务', 'New schedule')}</h3><p>${tr('scheduler.localOnly', '配置保存在此浏览器中，不会写入系统 crontab。', 'Configuration is stored in this browser and is not written to the system crontab.')}</p></div><button class="btn btn-ghost btn-icon" type="button" data-cancel-editor aria-label="${tr('actions.close', '关闭编辑器', 'Close editor')}" title="${tr('actions.close', '关闭', 'Close')}">${icon('x')}</button></div>
    <form class="form-stack card-body" data-schedule-form data-schedule-id="${escapeHtml(existing?.id || '')}">
      <div class="form-grid">
        <label class="form-field"><span>${tr('scheduler.name', '任务名称', 'Schedule name')} *</span><input class="input" name="name" value="${escapeHtml(schedule.name)}" maxlength="80" required autocomplete="off"></label>
        <label class="form-field"><span>${tr('scheduler.operation', '操作类型', 'Operation')} *</span><select class="select" name="operation" data-schedule-operation>
          ${['sync', 'copy', 'move', 'purge'].map((value) => `<option value="${value}" ${value === operation ? 'selected' : ''}>${escapeHtml(operationLabel(value))}</option>`).join('')}
        </select></label>
        <label class="form-field form-span-2"><span>${tr('scheduler.description', '说明', 'Description')}</span><input class="input" name="description" value="${escapeHtml(schedule.description || '')}" maxlength="160" autocomplete="off"></label>
      </div>

      <fieldset class="form-fieldset"><legend>${tr('scheduler.source', '源位置', 'Source')}</legend><div class="form-grid">
        <label class="form-field"><span>${tr('common.remote', '网盘', 'Remote')} *</span><input class="input" name="srcRemoteName" value="${escapeHtml(String(schedule.srcFs || '').replace(/:$/, ''))}" list="scheduler-remotes" required autocomplete="off"></label>
        <label class="form-field"><span>${tr('common.path', '路径', 'Path')}</span><input class="input text-mono" name="srcPath" value="${escapeHtml(schedule.srcRemote || '')}" placeholder="/" autocomplete="off"></label>
      </div></fieldset>

      <fieldset class="form-fieldset" data-destination-fields ${operation === 'purge' ? 'hidden' : ''}><legend>${tr('scheduler.destination', '目标位置', 'Destination')}</legend><div class="form-grid">
        <label class="form-field"><span>${tr('common.remote', '网盘', 'Remote')} *</span><input class="input" name="dstRemoteName" value="${escapeHtml(String(schedule.dstFs || '').replace(/:$/, ''))}" list="scheduler-remotes" ${operation === 'purge' ? '' : 'required'} autocomplete="off"></label>
        <label class="form-field"><span>${tr('common.path', '路径', 'Path')}</span><input class="input text-mono" name="dstPath" value="${escapeHtml(schedule.dstRemote || '')}" placeholder="/" autocomplete="off"></label>
      </div></fieldset>

      <details class="advanced-options" ${schedule.filters?.length || schedule.bwlimit ? 'open' : ''}><summary>${icon('sliders-horizontal')}<span>${tr('scheduler.advanced', '过滤与限速', 'Filters and bandwidth')}</span></summary><div class="form-grid">
        <label class="form-field"><span>${tr('scheduler.filters', '过滤规则', 'Filter rules')}</span><textarea class="textarea text-mono" name="filters" rows="4" placeholder="+ *.pdf&#10;- *.tmp">${escapeHtml((schedule.filters || []).join('\n'))}</textarea></label>
        <label class="form-field"><span>${tr('scheduler.bandwidth', '任务限速', 'Task bandwidth')}</span><input class="input text-mono" name="bwlimit" value="${escapeHtml(schedule.bwlimit || '')}" placeholder="例如 10M" autocomplete="off"><small>${tr('scheduler.bandwidthHint', '任务级限速是否生效取决于当前 Rclone 版本。', 'Task-level bandwidth support depends on the Rclone version.')}</small></label>
      </div></details>

      <fieldset class="form-fieldset"><legend>${tr('scheduler.timing', '执行时间', 'Timing')}</legend>${cronPicker(schedule.cron)}</fieldset>

      <div class="alert alert-danger" data-destructive-warning ${destructive ? '' : 'hidden'}>${icon('triangle-alert')}<div><strong>${tr('scheduler.destructive', '此操作可能删除文件', 'This operation may delete files')}</strong><span>${tr('scheduler.destructiveHint', '保存前请确认路径无误，并了解浏览器恢复后可能立即补执行一次。', 'Verify the paths before saving. The task may run once immediately after the browser resumes.')}</span><label class="checkbox"><input type="checkbox" name="acknowledgeDestructive" ${existing && destructive ? 'checked' : ''}><span>${tr('scheduler.acknowledge', '我已核对路径并接受删除风险', 'I verified the paths and accept the deletion risk')}</span></label></div></div>

      <label class="switch"><input type="checkbox" name="enabled" ${schedule.enabled !== false ? 'checked' : ''}><span class="switch-track" aria-hidden="true"></span><span class="switch-label">${tr('scheduler.enableAfterSave', '保存后启用此任务', 'Enable this schedule after saving')}</span></label>
      <div class="form-actions form-actions-end"><button class="btn btn-secondary" type="button" data-cancel-editor>${tr('actions.cancel', '取消', 'Cancel')}</button><button class="btn btn-primary" type="submit">${icon('save')}<span>${tr('actions.save', '保存任务', 'Save schedule')}</span></button></div>
    </form>
  </section>`;
}

function connectionNotice() {
  if (!remoteError) return '';
  return `<div class="alert alert-warning" role="status">${icon('wifi-off')}<div><strong>${tr('scheduler.offlineTitle', 'Rclone 当前离线', 'Rclone is offline')}</strong><span>${tr('scheduler.offlineDetail', '仍可编辑本地计划，但执行时会失败并留下真实错误记录。', 'You can still edit local schedules, but executions will fail and record the actual error.')}</span><small>${escapeHtml(remoteError)}</small></div><button class="btn btn-secondary btn-sm" type="button" data-retry-remotes>${icon('refresh-cw')}<span>${tr('actions.retry', '重试', 'Retry')}</span></button></div>`;
}

function pageMarkup() {
  return `<section class="page-stack scheduler-page" data-page="scheduler">
    <header class="page-heading"><div class="page-heading-copy"><p class="page-kicker">${tr('scheduler.kicker', 'BROWSER SCHEDULER', 'BROWSER SCHEDULER')}</p><h2>${tr('scheduler.title', '定时任务', 'Scheduled tasks')}</h2><p>${tr('scheduler.subtitle', '按 Cron 表达式自动执行同步、复制、移动或目录清理。', 'Run sync, copy, move, or purge operations automatically using Cron expressions.')}</p></div><div class="page-actions"><button class="btn btn-primary" type="button" data-new-schedule>${icon('plus')}<span>${tr('scheduler.create', '新建任务', 'New schedule')}</span></button></div></header>
    <div class="alert alert-warning" role="note">${icon('triangle-alert')}<div><strong>${tr('scheduler.browserLimit', '调度器依赖浏览器持续运行', 'The scheduler requires this browser to remain running')}</strong><span>${tr('scheduler.browserLimitDetail', '关闭浏览器、设备休眠或后台标签页节流都可能延迟执行。生产环境请使用系统 crontab 或 Task Scheduler。', 'Closing the browser, device sleep, or background tab throttling can delay runs. Use system cron or Task Scheduler in production.')}</span></div></div>
    ${connectionNotice()}
    ${remoteDatalist()}
    ${editorMarkup()}
    <div class="page-stack" data-scheduler-runtime>${runtimeMarkup()}</div>
  </section>`;
}

function renderPage() {
  if (!hostRoot) return;
  hostRoot.innerHTML = pageMarkup();
  pageRoot = hostRoot.querySelector('[data-page="scheduler"]') || hostRoot;
  updateCronPreview(pageRoot.querySelector('[data-schedule-form]'));
  updateCountdowns();
}

async function loadRemotes({ announce = false } = {}) {
  try {
    remotes = normalizeRemotes(await api.listRemotes());
    remoteError = '';
    if (announce) notify('success', tr('scheduler.remotesLoaded', '网盘列表已刷新', 'Remote list refreshed'));
  } catch (error) {
    remotes = [];
    remoteError = getErrorMessage(error);
    if (announce) notify('error', remoteError);
  }
}

function updateCronPreview(form) {
  if (!form) return;
  const input = form.querySelector('[data-cron-expression]');
  const output = form.querySelector('[data-cron-next]');
  if (!input || !output) return;
  input.setCustomValidity('');
  try {
    const next = nextCronDate(String(input.value || '').trim());
    output.textContent = formatDateTime(next);
    input.setAttribute('aria-invalid', 'false');
  } catch {
    output.textContent = tr('scheduler.invalidCron', '表达式无效', 'Invalid expression');
    input.setAttribute('aria-invalid', 'true');
  }
}

function toggleOperationFields(form) {
  const operation = form?.elements.namedItem('operation')?.value || 'copy';
  const purge = operation === 'purge';
  const destructive = purge || operation === 'move';
  const destination = form?.querySelector('[data-destination-fields]');
  const warning = form?.querySelector('[data-destructive-warning]');
  const acknowledgement = form?.elements.namedItem('acknowledgeDestructive');
  if (destination) destination.hidden = purge;
  if (warning) warning.hidden = !destructive;
  if (!destructive) acknowledgement?.setCustomValidity('');
  const destinationInput = form?.elements.namedItem('dstRemoteName');
  if (destinationInput) destinationInput.required = !purge;
}

function saveSchedule(form) {
  if (!form.reportValidity()) return;
  let cron;
  try {
    cron = readCronPicker(form);
  } catch (error) {
    notify('error', getErrorMessage(error));
    return;
  }
  const data = new FormData(form);
  const operation = String(data.get('operation') || 'copy');
  const destructive = operation === 'move' || operation === 'purge';
  const acknowledgement = form.elements.namedItem('acknowledgeDestructive');
  if (destructive && !acknowledgement?.checked) {
    acknowledgement?.setCustomValidity(tr('scheduler.ackRequired', '请先确认删除风险', 'Confirm the deletion risk before saving'));
    acknowledgement?.reportValidity();
    return;
  }
  acknowledgement?.setCustomValidity('');

  const srcRemoteName = String(data.get('srcRemoteName') || '').trim().replace(/:$/, '');
  const srcPath = String(data.get('srcPath') || '').trim().replace(/^\/+/, '');
  const dstRemoteName = operation === 'purge' ? '' : String(data.get('dstRemoteName') || '').trim().replace(/:$/, '');
  const dstPath = operation === 'purge' ? '' : String(data.get('dstPath') || '').trim().replace(/^\/+/, '');
  if (operation !== 'purge' && srcRemoteName === dstRemoteName && srcPath === dstPath) {
    notify('error', tr('scheduler.sameEndpoint', '源与目标不能完全相同', 'Source and destination cannot be identical'));
    return;
  }

  const existingId = form.dataset.scheduleId;
  const existing = schedules().find((schedule) => schedule.id === existingId);
  const now = new Date().toISOString();
  const next = nextCronDate(cron).toISOString();
  const schedule = {
    id: existing?.id || uid('schedule'),
    name: String(data.get('name') || '').trim(),
    description: String(data.get('description') || '').trim(),
    operation,
    srcFs: fsName(srcRemoteName),
    srcRemote: srcPath,
    dstFs: operation === 'purge' ? '' : fsName(dstRemoteName),
    dstRemote: dstPath,
    filters: String(data.get('filters') || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean),
    bwlimit: String(data.get('bwlimit') || '').trim(),
    cron,
    enabled: form.elements.namedItem('enabled')?.checked ?? true,
    nextRunAt: next,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    lastRunAt: existing?.lastRunAt || null,
    lastStatus: existing?.lastStatus || 'idle',
    lastJobId: existing?.lastJobId || null,
    lastGroup: existing?.lastGroup || null,
    lastError: existing?.lastError || '',
    history: existing?.history || [],
  };
  const nextSchedules = existing
    ? schedules().map((item) => item.id === existing.id ? schedule : item)
    : [schedule, ...schedules()];
  saveSchedules(nextSchedules);
  store.addActivity({ id: uid('activity'), type: 'schedule', title: existing ? tr('scheduler.updated', '定时任务已更新', 'Schedule updated') : tr('scheduler.created', '定时任务已创建', 'Schedule created'), detail: schedule.name, status: 'success', timestamp: now });
  notify('success', existing ? tr('scheduler.saved', '定时任务已保存', 'Schedule saved') : tr('scheduler.created', '定时任务已创建', 'Schedule created'));
  editingId = null;
  renderPage();
}

async function runSchedule(schedule, trigger = 'automatic') {
  if (!schedule || activeRuns.has(schedule.id) || ACTIVE_STATUSES.has(schedule.lastStatus)) return;
  activeRuns.add(schedule.id);
  const startedAt = new Date().toISOString();
  const runGroup = schedule.operation === 'purge' ? '' : `rcc/schedule/${schedule.id}/${uid('group')}`;
  let nextRunAt = schedule.nextRunAt;
  try {
    nextRunAt = nextCronDate(schedule.cron).toISOString();
  } catch {
    // Keep the previous value so the invalid schedule remains visible for correction.
  }
  let runEntry = {
    trigger,
    status: 'starting',
    startedAt,
    finishedAt: null,
    jobId: null,
    group: runGroup,
    error: '',
  };
  updateSchedule(schedule.id, (current) => ({
    ...current,
    lastRunAt: startedAt,
    lastStatus: 'starting',
    lastJobId: null,
    lastGroup: runGroup,
    dispatchStartedAt: startedAt,
    lastError: '',
    nextRunAt,
    history: appendHistory(current, runEntry),
  }));
  store.addLog('info', tr('scheduler.runStarted', '定时任务开始执行', 'Scheduled run started'), { scheduleId: schedule.id, trigger });

  try {
    if (schedule.operation === 'purge') {
      await api.purge(schedule.srcFs, schedule.srcRemote);
      const finishedAt = new Date().toISOString();
      updateSchedule(schedule.id, (current) => ({
        ...current,
        lastStatus: 'completed',
        dispatchStartedAt: null,
        lastError: '',
        history: current.history.map((entry, index) => index === 0 ? { ...entry, status: 'completed', finishedAt } : entry),
      }));
      store.addActivity({ id: uid('activity'), type: 'schedule', title: tr('scheduler.purgeCompleted', '定时清理已完成', 'Scheduled purge completed'), detail: schedule.name, status: 'success', timestamp: finishedAt });
      store.addLog('info', tr('scheduler.purgeCompleted', '定时清理已完成', 'Scheduled purge completed'), { scheduleId: schedule.id });
      if (trigger === 'manual') notify('success', tr('scheduler.runCompleted', '任务执行完成', 'Run completed'));
      return;
    }

    const response = await api.startSync(schedule.operation, {
      srcFs: schedule.srcFs,
      srcRemote: schedule.srcRemote,
      dstFs: schedule.dstFs,
      dstRemote: schedule.dstRemote,
      filters: schedule.filters || [],
      bwlimit: schedule.bwlimit || '',
      _group: runGroup,
    });
    const jobId = response?.jobid ?? response?.jobId ?? response?.id;
    if (jobId === null || jobId === undefined || jobId === '') {
      throw new Error(tr('scheduler.noJobId', 'Rclone 未返回异步任务 ID', 'Rclone did not return an async job ID'));
    }
    runEntry = { ...runEntry, status: 'running', jobId: String(jobId) };
    updateSchedule(schedule.id, (current) => ({
      ...current,
      lastStatus: 'running',
      lastJobId: String(jobId),
      lastGroup: runGroup,
      dispatchStartedAt: null,
      jobPollFailures: 0,
      history: current.history.map((entry, index) => index === 0 ? { ...entry, status: 'running', jobId: String(jobId) } : entry),
    }));
    store.addActivity({ id: uid('activity'), type: 'schedule', title: tr('scheduler.jobSubmitted', '定时任务已提交', 'Scheduled job submitted'), detail: `${schedule.name} · #${jobId}`, status: 'info', timestamp: startedAt });
    if (trigger === 'manual') notify('success', tr('scheduler.jobSubmittedWithId', `任务 #${jobId} 已提交`, `Job #${jobId} submitted`));
  } catch (error) {
    const message = getErrorMessage(error);
    const finishedAt = new Date().toISOString();
    updateSchedule(schedule.id, (current) => ({
      ...current,
      lastStatus: 'failed',
      dispatchStartedAt: null,
      lastError: message,
      history: current.history.map((entry, index) => index === 0 ? { ...entry, status: 'failed', error: message, finishedAt } : entry),
    }));
    store.addActivity({ id: uid('activity'), type: 'schedule', title: tr('scheduler.runFailed', '定时任务执行失败', 'Scheduled run failed'), detail: `${schedule.name}: ${message}`, status: 'error', timestamp: finishedAt });
    store.addLog('error', tr('scheduler.runFailed', '定时任务执行失败', 'Scheduled run failed'), { scheduleId: schedule.id, error: message });
    if (trigger === 'manual') notify('error', message);
  } finally {
    activeRuns.delete(schedule.id);
    refreshRuntime();
  }
}

async function pollRunningJobs(currentSchedules) {
  const running = currentSchedules.filter((schedule) => schedule.lastStatus === 'running' && schedule.lastJobId);
  if (!running.length) return currentSchedules;
  const results = await Promise.allSettled(running.map(async (schedule) => {
    if (!schedule.lastGroup) {
      throw new Error(tr('scheduler.unverifiableJob', '任务缺少统计组，无法确认所有权', 'The job has no stats group, so ownership cannot be verified'));
    }
    const status = await api.jobStatus(schedule.lastJobId);
    const actualGroup = String(status?.group || '');
    if (actualGroup !== schedule.lastGroup) {
      throw new Error(tr('scheduler.jobOwnershipChanged', '任务编号已属于其他操作', 'The job ID belongs to another operation'));
    }
    return status;
  }));
  const latestSchedules = schedules();
  let nextSchedules = latestSchedules;
  running.forEach((schedule, index) => {
    const result = results[index];
    const currentRun = nextSchedules.find((item) => sameScheduledRun(item, schedule));
    if (!currentRun) return;
    if (result.status === 'rejected') {
      const message = getErrorMessage(result.reason);
      const failures = Number(currentRun.jobPollFailures || 0) + 1;
      const abandoned = failures >= 3;
      const finishedAt = abandoned ? new Date().toISOString() : null;
      nextSchedules = nextSchedules.map((item) => sameScheduledRun(item, schedule) ? {
        ...item,
        jobPollFailures: failures,
        lastStatus: abandoned ? 'failed' : item.lastStatus,
        lastError: message,
        history: abandoned
          ? (item.history || []).map((entry) => entry.jobId === schedule.lastJobId && entry.group === schedule.lastGroup ? { ...entry, status: 'failed', error: message, finishedAt } : entry)
          : item.history,
      } : item);
      if (abandoned) {
        store.addActivity({ id: uid('activity'), type: 'schedule', title: tr('scheduler.jobLost', '定时任务失去连接', 'Scheduled job connection lost'), detail: schedule.name, status: 'error', timestamp: finishedAt });
        store.addLog('error', tr('scheduler.jobLost', '定时任务失去连接', 'Scheduled job connection lost'), { scheduleId: schedule.id, jobId: schedule.lastJobId, error: message });
      }
      return;
    }
    const status = result.value || {};
    if (!status.finished) {
      if (currentRun.jobPollFailures || currentRun.lastError) {
        nextSchedules = nextSchedules.map((item) => sameScheduledRun(item, schedule) ? { ...item, jobPollFailures: 0, lastError: '' } : item);
      }
      return;
    }
    const completed = status.success === true || (status.success !== false && !status.error);
    const finishedAt = status.endTime || new Date().toISOString();
    nextSchedules = nextSchedules.map((item) => sameScheduledRun(item, schedule) ? {
      ...item,
      lastStatus: completed ? 'completed' : 'failed',
      lastError: completed ? '' : (status.error || ''),
      jobPollFailures: 0,
      history: (item.history || []).map((entry) => entry.jobId === schedule.lastJobId && entry.group === schedule.lastGroup ? { ...entry, status: completed ? 'completed' : 'failed', error: completed ? '' : (status.error || ''), finishedAt } : entry),
    } : item);
    store.addActivity({ id: uid('activity'), type: 'schedule', title: completed ? tr('scheduler.jobCompleted', '定时任务已完成', 'Scheduled job completed') : tr('scheduler.jobFailed', '定时任务失败', 'Scheduled job failed'), detail: schedule.name, status: completed ? 'success' : 'error', timestamp: finishedAt });
    store.addLog(completed ? 'info' : 'error', completed ? tr('scheduler.jobCompleted', '定时任务已完成', 'Scheduled job completed') : tr('scheduler.jobFailed', '定时任务失败', 'Scheduled job failed'), { scheduleId: schedule.id, jobId: schedule.lastJobId, error: completed ? '' : (status.error || '') });
  });
  if (nextSchedules !== latestSchedules) saveSchedules(nextSchedules);
  return nextSchedules;
}

function recoverStaleStarting(now = Date.now()) {
  const recovered = [];
  const nextSchedules = schedules().map((schedule) => {
    if (schedule.lastStatus !== 'starting' || activeRuns.has(schedule.id)) return schedule;
    const startedAt = Date.parse(schedule.dispatchStartedAt || schedule.lastRunAt || '');
    if (Number.isFinite(startedAt) && now - startedAt < STARTING_TIMEOUT) return schedule;
    const finishedAt = new Date(now).toISOString();
    const message = tr('scheduler.dispatchInterrupted', '任务提交被页面重载或连接中断，请手动核对 Rclone 作业', 'Job submission was interrupted by a reload or connection loss; verify Rclone jobs manually.');
    recovered.push({ schedule, finishedAt, message });
    return {
      ...schedule,
      lastStatus: 'failed',
      lastJobId: null,
      dispatchStartedAt: null,
      lastError: message,
      history: (schedule.history || []).map((entry, index) => index === 0 && entry.status === 'starting'
        ? { ...entry, status: 'failed', error: message, finishedAt }
        : entry),
    };
  });
  if (!recovered.length) return;
  saveSchedules(nextSchedules);
  recovered.forEach(({ schedule, finishedAt, message }) => {
    store.addActivity({ id: uid('activity'), type: 'schedule', title: tr('scheduler.dispatchFailed', '定时任务提交中断', 'Scheduled dispatch interrupted'), detail: schedule.name, status: 'error', timestamp: finishedAt });
    store.addLog('error', tr('scheduler.dispatchFailed', '定时任务提交中断', 'Scheduled dispatch interrupted'), { scheduleId: schedule.id, error: message });
  });
}

async function engineTick() {
  if (engineBusy) return;
  engineBusy = true;
  try {
    recoverStaleStarting();
    let current = schedules();
    await pollRunningJobs(current);
    current = schedules();
    refreshRuntime();
    const now = Date.now();
    current.filter((schedule) => schedule.enabled && !ACTIVE_STATUSES.has(schedule.lastStatus)).forEach((schedule) => {
      let next = toDate(schedule.nextRunAt);
      if (!next) {
        try {
          next = nextCronDate(schedule.cron);
          updateSchedule(schedule.id, { ...schedule, nextRunAt: next.toISOString() });
        } catch (error) {
          updateSchedule(schedule.id, { ...schedule, lastStatus: 'failed', lastError: getErrorMessage(error) });
          return;
        }
      }
      if (next.getTime() <= now) runSchedule(schedule, 'automatic');
    });
  } finally {
    engineBusy = false;
  }
}

export function startEngine() {
  if (engineTimer) return;
  engineTimer = window.setInterval(engineTick, ENGINE_INTERVAL);
  engineTick();
}

async function deleteSchedule(id) {
  const schedule = schedules().find((item) => item.id === id);
  if (!schedule) return;
  const confirmed = await confirmModal({
    title: tr('scheduler.deleteTitle', '删除定时任务', 'Delete schedule'),
    message: tr('scheduler.deleteMessage', `确定删除“${schedule.name}”及其本地执行历史吗？正在运行的 Rclone 作业不会被停止。`, `Delete “${schedule.name}” and its local history? A running Rclone job will not be stopped.`),
    confirmLabel: tr('actions.delete', '删除', 'Delete'),
    cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
    danger: true,
  });
  if (!confirmed) return;
  saveSchedules(schedules().filter((item) => item.id !== id));
  notify('success', tr('scheduler.deleted', '定时任务已删除', 'Schedule deleted'));
  refreshRuntime();
}

async function runNow(id) {
  const schedule = schedules().find((item) => item.id === id);
  if (!schedule) return;
  if (schedule.operation === 'move' || schedule.operation === 'purge') {
    const confirmed = await confirmModal({
      title: tr('scheduler.runDestructiveTitle', '立即执行高风险任务', 'Run destructive task now'),
      message: tr('scheduler.runDestructiveMessage', `“${schedule.name}”可能删除文件。确定立即执行吗？`, `“${schedule.name}” may delete files. Run it now?`),
      confirmLabel: tr('scheduler.runNow', '立即执行', 'Run now'),
      cancelLabel: tr('actions.cancel', '取消', 'Cancel'),
      danger: true,
    });
    if (!confirmed) return;
  }
  runSchedule(schedule, 'manual');
}

async function onClick(event) {
  if (event.target.closest('[data-new-schedule]')) {
    editingId = 'new';
    renderPage();
    pageRoot.querySelector('[data-schedule-editor] input[name="name"]')?.focus();
    return;
  }
  if (event.target.closest('[data-cancel-editor]')) {
    editingId = null;
    renderPage();
    return;
  }
  const edit = event.target.closest('[data-edit-schedule]');
  if (edit) {
    editingId = edit.dataset.editSchedule;
    renderPage();
    pageRoot.querySelector('[data-schedule-editor]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const remove = event.target.closest('[data-delete-schedule]');
  if (remove) {
    deleteSchedule(remove.dataset.deleteSchedule);
    return;
  }
  const run = event.target.closest('[data-run-schedule]');
  if (run) {
    runNow(run.dataset.runSchedule);
    return;
  }
  if (event.target.closest('[data-retry-remotes]')) {
    await loadRemotes({ announce: true });
    renderPage();
  }
}

function onChange(event) {
  if (event.target.matches('[name="acknowledgeDestructive"]') && event.target.checked) {
    event.target.setCustomValidity('');
  }
  const toggle = event.target.closest('[data-toggle-schedule]');
  if (toggle) {
    const id = toggle.dataset.toggleSchedule;
    updateSchedule(id, (schedule) => {
      let nextRunAt = schedule.nextRunAt;
      if (toggle.checked) {
        try { nextRunAt = nextCronDate(schedule.cron).toISOString(); } catch { /* Keep the existing time and surface it in the countdown. */ }
      }
      return { ...schedule, enabled: toggle.checked, nextRunAt, updatedAt: new Date().toISOString() };
    });
    notify('success', toggle.checked ? tr('scheduler.enabledMessage', '定时任务已启用', 'Schedule enabled') : tr('scheduler.disabledMessage', '定时任务已停用', 'Schedule disabled'));
    return;
  }

  const form = event.target.closest('[data-schedule-form]');
  if (!form) return;
  if (event.target.matches('[data-schedule-operation]')) toggleOperationFields(form);
  if (event.target.matches('[data-cron-preset]')) {
    const expression = form.querySelector('[data-cron-expression]');
    if (expression && event.target.value !== 'custom') expression.value = event.target.value;
    updateCronPreview(form);
  }
}

function onInput(event) {
  if (!event.target.matches('[data-cron-expression]')) return;
  const form = event.target.closest('[data-schedule-form]');
  const preset = form?.querySelector('[data-cron-preset]');
  if (preset) preset.value = CRON_PRESETS.has(event.target.value.trim()) ? event.target.value.trim() : 'custom';
  updateCronPreview(form);
}

function onSubmit(event) {
  if (!event.target.matches('[data-schedule-form]')) return;
  event.preventDefault();
  saveSchedule(event.target);
}

const schedulerPage = {
  titleKey: 'nav.scheduler',
  startEngine,

  async render() {
    await loadRemotes();
    ensureNextRuns();
    return pageMarkup();
  },

  mount(root) {
    hostRoot = root;
    pageRoot = root.querySelector?.('[data-page="scheduler"]') || root;
    hostRoot.addEventListener('click', onClick);
    hostRoot.addEventListener('change', onChange);
    hostRoot.addEventListener('input', onInput);
    hostRoot.addEventListener('submit', onSubmit);
    updateCronPreview(pageRoot.querySelector('[data-schedule-form]'));
    startEngine();
    uiTimer = window.setInterval(updateCountdowns, UI_INTERVAL);
    updateCountdowns();
  },

  unmount() {
    window.clearInterval(uiTimer);
    uiTimer = 0;
    hostRoot?.removeEventListener('click', onClick);
    hostRoot?.removeEventListener('change', onChange);
    hostRoot?.removeEventListener('input', onInput);
    hostRoot?.removeEventListener('submit', onSubmit);
    hostRoot = null;
    pageRoot = null;
    editingId = null;
    // engineTimer intentionally remains active: enabled schedules must survive route changes.
  },
};

export default schedulerPage;
