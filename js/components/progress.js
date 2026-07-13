import { clamp, escapeHtml } from '../utils.js';

const toneClass = (tone) => (['success', 'warning', 'danger'].includes(tone) ? tone : '');

export function linearProgress(value, { label = '', tone = 'primary', showValue = true } = {}) {
  const progress = clamp(value, 0, 100);
  return `
    <div class="progress-component" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(progress)}"${label ? ` aria-label="${escapeHtml(label)}"` : ''}>
      ${label || showValue ? `<div class="progress-meta"><span>${escapeHtml(label)}</span>${showValue ? `<span class="tabular">${Math.round(progress)}%</span>` : ''}</div>` : ''}
      <div class="progress"><div class="progress-bar ${toneClass(tone)}" style="--progress:${progress}%"></div></div>
    </div>`;
}

export function ringProgress(value, { label = '', size = 84, tone = 'primary' } = {}) {
  const progress = clamp(value, 0, 100);
  const colors = { success: 'var(--color-success)', warning: 'var(--color-warning)', danger: 'var(--color-danger)', primary: 'var(--color-primary)' };
  return `<div class="ring-progress" style="--ring-value:${progress};--ring-size:${Math.max(48, Number(size) || 84)}px;--ring-color:${colors[tone] || colors.primary}" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(progress)}"${label ? ` aria-label="${escapeHtml(label)}"` : ''}><span class="ring-progress-value">${Math.round(progress)}%</span></div>`;
}
