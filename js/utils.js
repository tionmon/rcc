const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export const escapeAttribute = escapeHtml;

export function icon(name, size = 18, className = '') {
  const safeName = String(name || 'circle-alert').toLowerCase().replace(/[^a-z0-9-]/g, '');
  const safeSize = clamp(size, 10, 64);
  const safeClass = className ? ` ${escapeAttribute(className)}` : '';
  return `<svg class="icon${safeClass}" width="${safeSize}" height="${safeSize}" aria-hidden="true" focusable="false"><use href="#icon-${safeName}"></use></svg>`;
}

export function uid(prefix = 'id') {
  const random = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  return `${String(prefix).replace(/[^a-zA-Z0-9_-]/g, '') || 'id'}-${random}`;
}

export function formatBytes(value, decimals = 1) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes)) return '—';
  if (bytes === 0) return '0 B';
  const sign = bytes < 0 ? '-' : '';
  const absolute = Math.abs(bytes);
  const unitIndex = Math.min(Math.floor(Math.log(absolute) / Math.log(1024)), BYTE_UNITS.length - 1);
  const amount = absolute / (1024 ** unitIndex);
  const precision = unitIndex === 0 ? 0 : clamp(decimals, 0, 3);
  return `${sign}${new Intl.NumberFormat(undefined, { maximumFractionDigits: precision }).format(amount)} ${BYTE_UNITS[unitIndex]}`;
}

export function formatSpeed(value, decimals = 1) {
  const formatted = formatBytes(value, decimals);
  return formatted === '—' ? formatted : `${formatted}/s`;
}

export function formatPercent(value, decimals = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '—';
  return `${clamp(number, 0, 100).toFixed(clamp(decimals, 0, 2))}%`;
}

export function formatDuration(value) {
  let seconds = Math.max(0, Math.round(Number(value) || 0));
  if (seconds < 60) return `${seconds}s`;
  const days = Math.floor(seconds / 86400);
  seconds %= 86400;
  const hours = Math.floor(seconds / 3600);
  seconds %= 3600;
  const minutes = Math.floor(seconds / 60);
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes || !parts.length) parts.push(`${minutes}m`);
  return parts.slice(0, 2).join(' ');
}

export function toDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === 'number' && value < 10_000_000_000) return new Date(value * 1000);
  return new Date(value ?? Date.now());
}

export function formatDateTime(value, options = {}) {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: options.seconds === false ? undefined : '2-digit',
    hour12: false,
    ...options,
  }).format(date);
}

export function relativeTime(value, now = Date.now()) {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '—';
  const deltaSeconds = Math.round((date.getTime() - now) / 1000);
  const absolute = Math.abs(deltaSeconds);
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (absolute < 60) return formatter.format(deltaSeconds, 'second');
  if (absolute < 3600) return formatter.format(Math.round(deltaSeconds / 60), 'minute');
  if (absolute < 86400) return formatter.format(Math.round(deltaSeconds / 3600), 'hour');
  if (absolute < 2_592_000) return formatter.format(Math.round(deltaSeconds / 86400), 'day');
  return formatter.format(Math.round(deltaSeconds / 2_592_000), 'month');
}

export function getErrorMessage(error, fallback = 'Unknown error') {
  if (!error) return fallback;
  if (typeof error === 'string') return error;
  if (error.name === 'AbortError') return 'Request timed out or was cancelled';
  return String(error.message || error.error || error.statusText || fallback);
}

export function debounce(callback, wait = 200) {
  let timer = 0;
  function debounced(...args) {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => callback.apply(this, args), wait);
  }
  debounced.cancel = () => window.clearTimeout(timer);
  return debounced;
}

export function throttle(callback, wait = 150) {
  let lastRun = 0;
  let timer = 0;
  let pendingArgs;
  return function throttled(...args) {
    const now = Date.now();
    const remaining = wait - (now - lastRun);
    pendingArgs = args;
    if (remaining <= 0) {
      window.clearTimeout(timer);
      lastRun = now;
      callback.apply(this, pendingArgs);
      pendingArgs = undefined;
      return;
    }
    if (!timer) {
      timer = window.setTimeout(() => {
        lastRun = Date.now();
        timer = 0;
        callback.apply(this, pendingArgs);
        pendingArgs = undefined;
      }, remaining);
    }
  };
}

export function joinPath(...parts) {
  return parts
    .filter((part) => part !== null && part !== undefined && String(part) !== '')
    .map((part, index) => {
      const value = String(part).replaceAll('\\', '/');
      if (index === 0) return value.replace(/\/+$/g, '');
      return value.replace(/^\/+|\/+$/g, '');
    })
    .filter(Boolean)
    .join('/');
}

export function splitRemotePath(value) {
  const text = String(value || '');
  const separator = text.indexOf(':');
  if (separator < 0) return { fs: text, remote: '' };
  return { fs: text.slice(0, separator + 1), remote: text.slice(separator + 1).replace(/^\/+/, '') };
}

export async function copyText(value) {
  const text = String(value ?? '');
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.append(textarea);
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

export function downloadText(filename, content, type = 'text/plain;charset=utf-8') {
  const blob = new Blob([String(content ?? '')], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = String(filename || 'download.txt');
  anchor.hidden = true;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function expandCronField(field, min, max) {
  const values = new Set();
  for (const item of String(field).split(',')) {
    const [base, stepText] = item.split('/');
    const step = Number(stepText || 1);
    if (!Number.isInteger(step) || step < 1) return null;
    let start = min;
    let end = max;
    if (base !== '*') {
      if (base.includes('-')) {
        [start, end] = base.split('-').map(Number);
      } else {
        start = Number(base);
        end = Number(base);
      }
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) return null;
    for (let value = start; value <= end; value += step) values.add(value);
  }
  return values;
}

function parseCronExpression(expression) {
  const fields = String(expression || '').trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const parsed = [
    expandCronField(fields[0], 0, 59),
    expandCronField(fields[1], 0, 23),
    expandCronField(fields[2], 1, 31),
    expandCronField(fields[3], 1, 12),
    expandCronField(fields[4], 0, 7),
  ];
  if (parsed.some((values) => !values)) return null;
  return { fields, parsed };
}

function cronMatchesParsed(cron, date) {
  const { fields, parsed } = cron;
  const weekday = date.getDay();
  const dayOfMonthMatches = parsed[2].has(date.getDate());
  const weekdayMatches = parsed[4].has(weekday) || (weekday === 0 && parsed[4].has(7));
  const dayMatches = fields[2] === '*'
    ? weekdayMatches
    : fields[4] === '*'
      ? dayOfMonthMatches
      : dayOfMonthMatches || weekdayMatches;
  return parsed[0].has(date.getMinutes())
    && parsed[1].has(date.getHours())
    && parsed[3].has(date.getMonth() + 1)
    && dayMatches;
}

export function cronMatches(expression, date = new Date()) {
  const cron = parseCronExpression(expression);
  return cron ? cronMatchesParsed(cron, date) : false;
}

export function cronNext(expression, from = new Date()) {
  const cron = parseCronExpression(expression);
  if (!cron) return null;
  const cursor = new Date(toDate(from));
  if (Number.isNaN(cursor.getTime())) return null;
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  const limit = 8 * 366 * 24 * 60;
  for (let i = 0; i < limit; i += 1) {
    if (cronMatchesParsed(cron, cursor)) return new Date(cursor);
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return null;
}

export function qs(selector, root = document) {
  return root.querySelector(selector);
}

export function qsa(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}
