import { store } from '../state.js';
import { t } from '../i18n.js';
import { downloadText, escapeHtml, formatDateTime, icon, relativeTime } from '../utils.js';
import { toast } from '../components/toast.js';

const MAX_RENDERED_LOGS = 1000;
let pageRoot = null;
let unsubscribe = null;
let renderFrame = 0;
let latestState = null;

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

function getLogs(state = store.getState()) {
  const logs = state?.logs ?? state?.apiLogs ?? [];
  return Array.isArray(logs) ? logs : [];
}

function normalizeLevel(value) {
  const level = String(value || 'INFO').toUpperCase();
  if (level === 'WARN' || level === 'WARNING') return 'NOTICE';
  return ['DEBUG', 'INFO', 'NOTICE', 'ERROR'].includes(level) ? level : 'INFO';
}

function contextText(context) {
  if (context == null || context === '') return '';
  if (typeof context === 'string') return context;
  try {
    return JSON.stringify(context);
  } catch {
    return String(context);
  }
}

function timestampOf(log) {
  return log.timestamp ?? log.time ?? log.createdAt ?? Date.now();
}

function messageOf(log) {
  return String(log.message ?? log.text ?? log.event ?? '');
}

function readFilters() {
  return {
    level: pageRoot?.querySelector('[data-log-level]')?.value || 'ALL',
    query: String(pageRoot?.querySelector('[data-log-search]')?.value || '').trim().toLowerCase(),
  };
}

function filterLogs(logs) {
  const { level, query } = readFilters();
  return logs.filter((log) => {
    const normalizedLevel = normalizeLevel(log.level ?? log.severity);
    if (level !== 'ALL' && normalizedLevel !== level) return false;
    if (!query) return true;
    return `${messageOf(log)} ${contextText(log.context ?? log.details)} ${normalizedLevel}`.toLowerCase().includes(query);
  });
}

function updateCounts(all, filtered) {
  const count = pageRoot?.querySelector('[data-log-count]');
  if (count) count.textContent = tr(
    'logs.resultCount',
    `${filtered.length} / ${all.length} 条`,
    `${filtered.length} of ${all.length}`,
  );
  ['DEBUG', 'INFO', 'NOTICE', 'ERROR'].forEach((level) => {
    const element = pageRoot?.querySelector(`[data-level-count="${level}"]`);
    if (element) element.textContent = String(all.filter((log) => normalizeLevel(log.level ?? log.severity) === level).length);
  });
}

function logRow(log) {
  const level = normalizeLevel(log.level ?? log.severity);
  const timestamp = timestampOf(log);
  const message = escapeHtml(messageOf(log) || tr('logs.emptyMessage', '无消息内容', 'No message content'));
  const details = contextText(log.context ?? log.details);
  const relative = (() => {
    try { return relativeTime(timestamp); } catch { return ''; }
  })();
  const absolute = (() => {
    try { return formatDateTime(timestamp); } catch { return String(timestamp); }
  })();
  const isoTimestamp = (() => {
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? '' : date.toISOString();
  })();
  return `<article class="log-entry log-${level.toLowerCase()}">
    <div class="log-meta">
      <span class="log-level">${level}</span>
      <time${isoTimestamp ? ` datetime="${escapeHtml(isoTimestamp)}"` : ''} title="${escapeHtml(absolute)}">${escapeHtml(relative || absolute)}</time>
    </div>
    <div class="log-content"><p>${message}</p>${details ? `<pre>${escapeHtml(details)}</pre>` : ''}</div>
  </article>`;
}

function renderLogs(state = latestState || store.getState()) {
  if (!pageRoot) return;
  const all = getLogs(state);
  const filtered = filterLogs(all);
  const visible = filtered.slice(-MAX_RENDERED_LOGS);
  const container = pageRoot.querySelector('[data-log-list]');
  if (!container) return;

  if (!visible.length) {
    container.innerHTML = `<div class="empty-state">
      <span class="empty-state-icon" aria-hidden="true">${icon('file-search')}</span>
      <h3>${tr('logs.noMatchesTitle', '没有匹配的日志', 'No matching logs')}</h3>
      <p>${all.length
        ? tr('logs.noMatchesBody', '尝试调整级别或搜索条件。', 'Try another level or search term.')
        : tr('logs.noDataBody', '应用发起 API 请求后，调用记录会显示在这里。', 'API call records appear here after the app makes requests.')}</p>
    </div>`;
  } else {
    const clippedNotice = filtered.length > MAX_RENDERED_LOGS
      ? `<div class="log-limit-notice">${tr(
        'logs.renderLimit',
        `为保证性能，仅显示最近 ${MAX_RENDERED_LOGS} 条匹配日志。`,
        `For performance, only the latest ${MAX_RENDERED_LOGS} matching logs are shown.`,
      )}</div>`
      : '';
    container.innerHTML = clippedNotice + visible.map(logRow).join('');
  }

  updateCounts(all, filtered);
  const autoScroll = pageRoot.querySelector('[data-auto-scroll]');
  if (autoScroll?.checked) container.scrollTop = container.scrollHeight;
}

function scheduleRender(state) {
  latestState = state || store.getState();
  cancelAnimationFrame(renderFrame);
  renderFrame = requestAnimationFrame(() => {
    renderFrame = 0;
    renderLogs(latestState);
  });
}

function exportLogs() {
  const filtered = filterLogs(getLogs());
  if (!filtered.length) {
    notify('warning', tr('logs.nothingToExport', '没有可导出的日志', 'There are no logs to export'));
    return;
  }

  const output = filtered.map((log) => {
    const time = (() => {
      try { return new Date(timestampOf(log)).toISOString(); } catch { return String(timestampOf(log)); }
    })();
    const context = contextText(log.context ?? log.details);
    return `[${time}] [${normalizeLevel(log.level ?? log.severity)}] ${messageOf(log)}${context ? ` ${context}` : ''}`;
  }).join('\n');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  downloadText(`rcc-application-logs-${stamp}.txt`, output, 'text/plain;charset=utf-8');
  notify('success', tr('logs.exported', '日志已导出', 'Logs exported'));
}

function clearLogs() {
  if (!getLogs().length) return;
  if (!window.confirm(tr(
    'logs.confirmClear',
    '清空当前应用调用日志？此操作不会影响 rclone 后端日志。',
    'Clear the application call log? This does not affect rclone backend logs.',
  ))) return;
  store.set({ logs: [] });
  store.persist();
  scheduleRender(store.getState());
  notify('success', tr('logs.cleared', '应用日志已清空', 'Application logs cleared'));
}

function onClick(event) {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.matches('[data-export-logs]')) exportLogs();
  else if (button.matches('[data-clear-logs]')) clearLogs();
  else if (button.matches('[data-scroll-bottom]')) {
    const container = pageRoot?.querySelector('[data-log-list]');
    if (container) container.scrollTop = container.scrollHeight;
  }
}

function onFilterChange() {
  scheduleRender(store.getState());
}

const logsPage = {
  titleKey: 'nav.logs',

  async render() {
    return `<section class="page-stack logs-page" data-page="logs">
      <div class="page-toolbar">
        <div><p class="page-kicker">${tr('logs.kicker', '诊断记录', 'Diagnostics')}</p><h2>${tr('logs.title', '应用日志', 'Application logs')}</h2></div>
        <div class="toolbar-actions">
          <button class="btn btn-secondary" type="button" data-export-logs>${icon('download')}<span>${tr('actions.export', '导出', 'Export')}</span></button>
          <button class="btn btn-danger" type="button" data-clear-logs>${icon('trash-2')}<span>${tr('actions.clear', '清空', 'Clear')}</span></button>
        </div>
      </div>

      <div class="alert alert-info" role="note">
        ${icon('info')}<div><strong>${tr('logs.sourceTitle', '日志来源：RCC Web UI', 'Source: RCC Web UI')}</strong><p>${tr(
          'logs.sourceBody',
          '这里记录应用发起的 API 调用与界面错误，不是 rclone 后端实时日志流。',
          'This view records application API calls and UI errors. It is not the live rclone backend log stream.',
        )}</p></div>
      </div>

      <div class="metrics-grid">
        <article class="metric-card"><span class="metric-icon tone-neutral">${icon('bug')}</span><div><span>DEBUG</span><strong data-level-count="DEBUG">0</strong></div></article>
        <article class="metric-card"><span class="metric-icon tone-blue">${icon('info')}</span><div><span>INFO</span><strong data-level-count="INFO">0</strong></div></article>
        <article class="metric-card"><span class="metric-icon tone-amber">${icon('triangle-alert')}</span><div><span>NOTICE</span><strong data-level-count="NOTICE">0</strong></div></article>
        <article class="metric-card"><span class="metric-icon tone-red">${icon('circle-x')}</span><div><span>ERROR</span><strong data-level-count="ERROR">0</strong></div></article>
      </div>

      <section class="card log-console-card">
        <div class="log-toolbar">
          <label class="form-field form-field-inline"><span>${tr('logs.level', '级别', 'Level')}</span><select class="select" data-log-level><option value="ALL">${tr('common.all', '全部', 'All')}</option><option value="DEBUG">DEBUG</option><option value="INFO">INFO</option><option value="NOTICE">NOTICE</option><option value="ERROR">ERROR</option></select></label>
          <label class="search-field"><span class="sr-only">${tr('logs.search', '搜索日志', 'Search logs')}</span>${icon('search')}<input class="input" type="search" data-log-search placeholder="${tr('logs.searchPlaceholder', '搜索消息或上下文', 'Search messages or context')}"></label>
          <label class="check-field"><input type="checkbox" data-auto-scroll checked><span>${tr('logs.autoScroll', '自动滚动', 'Auto-scroll')}</span></label>
          <span class="results-count" data-log-count aria-live="polite">0</span>
          <button class="btn btn-ghost btn-icon" type="button" data-scroll-bottom title="${tr('logs.latest', '跳到最新', 'Jump to latest')}" aria-label="${tr('logs.latest', '跳到最新', 'Jump to latest')}">${icon('arrow-down-to-line')}</button>
        </div>
        <div class="log-list" data-log-list role="log" aria-live="polite" aria-relevant="additions"><div class="skeleton skeleton-block"></div></div>
      </section>
    </section>`;
  },

  mount(root) {
    pageRoot = root.querySelector?.('[data-page="logs"]') || root;
    latestState = store.getState();
    pageRoot.addEventListener('click', onClick);
    pageRoot.querySelector('[data-log-level]')?.addEventListener('change', onFilterChange);
    pageRoot.querySelector('[data-log-search]')?.addEventListener('input', onFilterChange);
    pageRoot.querySelector('[data-auto-scroll]')?.addEventListener('change', onFilterChange);
    unsubscribe = store.subscribe((state) => scheduleRender(state));
    renderLogs(latestState);
  },

  unmount() {
    cancelAnimationFrame(renderFrame);
    renderFrame = 0;
    if (typeof unsubscribe === 'function') unsubscribe();
    unsubscribe = null;
    pageRoot?.removeEventListener('click', onClick);
    pageRoot?.querySelector('[data-log-level]')?.removeEventListener('change', onFilterChange);
    pageRoot?.querySelector('[data-log-search]')?.removeEventListener('input', onFilterChange);
    pageRoot?.querySelector('[data-auto-scroll]')?.removeEventListener('change', onFilterChange);
    pageRoot = null;
    latestState = null;
  },
};

export default logsPage;
