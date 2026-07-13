import { escapeHtml } from '../utils.js';
import { t } from '../i18n.js';

const PRESETS = [
  { value: '* * * * *', key: 'scheduler.everyMinute', zh: '每分钟', en: 'Every minute' },
  { value: '*/15 * * * *', key: 'scheduler.every15Minutes', zh: '每 15 分钟', en: 'Every 15 minutes' },
  { value: '0 * * * *', key: 'scheduler.hourly', zh: '每小时', en: 'Every hour' },
  { value: '0 2 * * *', key: 'scheduler.daily', zh: '每天 02:00', en: 'Daily at 02:00' },
  { value: '0 2 * * 1', key: 'scheduler.weekly', zh: '每周一 02:00', en: 'Mondays at 02:00' },
  { value: '0 2 1 * *', key: 'scheduler.monthly', zh: '每月 1 日 02:00', en: 'Monthly on day 1 at 02:00' },
];

let pickerSequence = 0;

function isChinese() {
  return String(document.documentElement.lang || navigator.language).toLowerCase().startsWith('zh');
}

function text(key, zh, en = zh) {
  const translated = t(key);
  return translated && translated !== key ? translated : (isChinese() ? zh : en);
}

function isValidPart(part, minimum, maximum) {
  if (!part) return false;

  const [range, step, ...extra] = part.split('/');
  if (extra.length || (step !== undefined && (!/^\d+$/.test(step) || Number(step) < 1))) {
    return false;
  }

  if (range === '*') return true;
  if (/^\d+$/.test(range)) {
    const value = Number(range);
    return value >= minimum && value <= maximum;
  }

  const match = range.match(/^(\d+)-(\d+)$/);
  if (!match) return false;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start >= minimum && end <= maximum && start <= end;
}

function isValidField(field, minimum, maximum) {
  return field.split(',').every((part) => isValidPart(part, minimum, maximum));
}

function validateExpression(expression) {
  const fields = expression.trim().split(/\s+/);
  const ranges = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
  return fields.length === 5 && fields.every((field, index) => (
    isValidField(field, ranges[index][0], ranges[index][1])
  ));
}

/** Render a compact five-field Cron picker with common presets. */
export function cronPicker(value = '0 2 * * *') {
  const expression = String(value || '0 2 * * *').trim();
  const selectedPreset = PRESETS.some((preset) => preset.value === expression)
    ? expression
    : 'custom';
  const id = `cron-expression-${pickerSequence += 1}`;

  return `
    <div class="cron-picker" data-cron-picker>
      <div class="form-group">
        <label class="form-label" for="${id}-preset">${text('scheduler.frequency', '执行频率', 'Frequency')}</label>
        <select class="form-control" id="${id}-preset" name="cronPreset" data-cron-preset>
          ${PRESETS.map((preset) => `
            <option value="${preset.value}" ${preset.value === selectedPreset ? 'selected' : ''}>
              ${text(preset.key, preset.zh, preset.en)}
            </option>
          `).join('')}
          <option value="custom" ${selectedPreset === 'custom' ? 'selected' : ''}>
            ${text('scheduler.customCron', '自定义表达式', 'Custom expression')}
          </option>
        </select>
      </div>

      <div class="form-group cron-expression-field">
        <label class="form-label" for="${id}">${text('scheduler.cronExpression', 'Cron 表达式', 'Cron expression')}</label>
        <input
          class="form-control code-input"
          id="${id}"
          name="cron"
          value="${escapeHtml(expression)}"
          inputmode="text"
          spellcheck="false"
          autocomplete="off"
          aria-describedby="${id}-help ${id}-error"
          data-cron-expression
          required
        >
        <p class="form-help" id="${id}-help">
          ${text('scheduler.cronHelp', '格式：分钟 小时 日期 月份 星期。支持 *、范围、列表和步进值。', 'Format: minute hour day month weekday. Supports *, ranges, lists, and steps.')}
        </p>
        <p class="form-error" id="${id}-error" data-cron-error role="alert" hidden></p>
      </div>

      <div class="cron-preview" aria-live="polite">
        <span class="cron-preview-label">${text('scheduler.nextRun', '下次执行', 'Next run')}</span>
        <output data-cron-next>${text('scheduler.calculating', '等待计算', 'Waiting to calculate')}</output>
      </div>
    </div>
  `;
}

/** Read and validate a Cron expression from a containing form. */
export function readCronPicker(form) {
  const input = form?.querySelector?.('[data-cron-expression], [name="cron"]');
  if (!input) {
    throw new Error(text('scheduler.cronMissing', '未找到 Cron 表达式字段', 'Cron expression field was not found'));
  }

  const expression = String(input.value || '').trim().replace(/\s+/g, ' ');
  const error = form.querySelector?.('[data-cron-error]');
  const message = validateExpression(expression)
    ? ''
    : text('scheduler.cronInvalid', '请输入有效的五段 Cron 表达式，例如 0 2 * * *', 'Enter a valid five-field Cron expression, such as 0 2 * * *');

  input.setCustomValidity(message);
  input.setAttribute('aria-invalid', message ? 'true' : 'false');
  if (error) {
    error.textContent = message;
    error.hidden = !message;
  }

  if (message) {
    input.focus();
    throw new Error(message);
  }

  input.value = expression;
  return expression;
}

export default cronPicker;
