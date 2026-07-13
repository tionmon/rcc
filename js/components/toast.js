import { icon, uid } from '../utils.js';
import { t } from '../i18n.js';

const icons = {
  success: 'check-circle',
  error: 'circle-alert',
  warning: 'triangle-alert',
  info: 'info',
};

const timers = new Map();

function root() {
  return document.getElementById('toast-root');
}

function dismiss(id) {
  const element = document.getElementById(id);
  if (!element) return;
  window.clearTimeout(timers.get(id));
  timers.delete(id);
  element.style.opacity = '0';
  element.style.transform = 'translateX(14px)';
  window.setTimeout(() => element.remove(), 160);
}

function normalizeShow(input, options = {}) {
  if (typeof input === 'object' && input !== null) return input;
  return { message: input, ...options };
}

function show(input, options = {}) {
  const config = normalizeShow(input, options);
  const type = ['success', 'error', 'warning', 'info'].includes(config.type) ? config.type : 'info';
  const id = uid('toast');
  const element = document.createElement('article');
  element.id = id;
  element.className = `toast toast-${type}`;
  element.setAttribute('role', type === 'error' ? 'alert' : 'status');
  element.innerHTML = `
    <span class="toast-icon" aria-hidden="true">${icon(icons[type], 19)}</span>
    <div>
      <div class="toast-title">${String(config.title || t(`toast.${type}`))}</div>
      <div class="toast-message"></div>
    </div>
    <button class="btn btn-ghost btn-icon toast-close" type="button" aria-label="${t('common.close')}">${icon('x', 16)}</button>`;
  element.querySelector('.toast-message').textContent = String(config.message ?? '');
  element.querySelector('.toast-title').textContent = String(config.title || t(`toast.${type}`));
  element.querySelector('.toast-close').addEventListener('click', () => dismiss(id));
  root()?.append(element);

  while ((root()?.children.length || 0) > 5) root()?.firstElementChild?.remove();
  const duration = Number(config.duration ?? (type === 'error' ? 6500 : 4500));
  if (duration > 0) timers.set(id, window.setTimeout(() => dismiss(id), duration));
  return id;
}

export const toast = {
  show,
  dismiss,
  success(message, title) { return show({ type: 'success', message, title }); },
  error(message, title) { return show({ type: 'error', message, title }); },
  warning(message, title) { return show({ type: 'warning', message, title }); },
  info(message, title) { return show({ type: 'info', message, title }); },
};
