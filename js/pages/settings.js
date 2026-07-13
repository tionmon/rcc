import { api } from '../api.js';
import { store } from '../state.js';
import { t, setLocale } from '../i18n.js';
import {
  clamp,
  downloadText,
  escapeHtml,
  formatBytes,
  formatDateTime,
  getErrorMessage,
  icon,
} from '../utils.js';
import { toast } from '../components/toast.js';

const PASSWORD_SESSION_KEY = 'rcc:session:password';
let pageRoot = null;
let configDump = null;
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

function sessionPassword() {
  try {
    return sessionStorage.getItem(PASSWORD_SESSION_KEY) || '';
  } catch {
    return '';
  }
}

function isLoopbackHost(hostname) {
  const value = String(hostname || '').toLowerCase();
  return value === 'localhost' || value === '127.0.0.1' || value === '::1';
}

function apiUrlSecurityMessage(value) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) return '';
  } catch {
    // Use the same recovery message for malformed and insecure endpoints.
  }
  return tr('settings.secureApiUrl', '\u8fdc\u7a0b RC API \u5fc5\u987b\u4f7f\u7528 HTTPS\uff1b\u4ec5\u5141\u8bb8 localhost/127.0.0.1 \u4f7f\u7528 HTTP\u3002', 'Remote RC API endpoints must use HTTPS; HTTP is allowed only for localhost or 127.0.0.1.');
}

function storeSessionPassword(password) {
  try {
    if (password) sessionStorage.setItem(PASSWORD_SESSION_KEY, password);
    else sessionStorage.removeItem(PASSWORD_SESSION_KEY);
  } catch {
    // Private browsing policies can disable session storage; the in-memory value still works.
  }
}

function readSettings() {
  const source = store.getState()?.settings || {};
  const language = source.language || (navigator.language?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US');
  return {
    ...source,
    apiUrl: source.apiUrl || source.baseUrl || 'http://localhost:5572',
    username: source.username || '',
    timeout: clamp(Number(source.timeout) || 12_000, 2_000, 120_000),
    pollInterval: clamp(Number(source.pollInterval) || 5_000, 2_000, 60_000),
    theme: source.theme === 'dark' ? 'dark' : 'light',
    language: String(language).toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN',
    bandwidthLimit: source.bandwidthLimit || 'off',
  };
}

function applyTheme(theme) {
  const resolved = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
  pageRoot?.querySelectorAll('[data-theme-value]').forEach((button) => {
    const active = button.dataset.themeValue === resolved;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}

function updateSettings(patch, { persist = true } = {}) {
  const current = store.getState()?.settings || {};
  const next = { ...current, ...patch };
  store.set({ settings: next });
  if (persist) store.persist();
  return next;
}

function connectionValues(form = pageRoot?.querySelector('[data-connection-form]')) {
  const values = form ? new FormData(form) : new FormData();
  const apiUrl = String(values.get('apiUrl') || '').trim().replace(/\/+$/, '');
  const apiUrlInput = form?.elements?.namedItem?.('apiUrl');
  const securityMessage = apiUrlSecurityMessage(apiUrl);
  apiUrlInput?.setCustomValidity?.(securityMessage);
  if (securityMessage) throw new Error(securityMessage);
  const username = String(values.get('username') || '').trim();
  const password = String(values.get('password') || '');
  const timeout = clamp(Number(values.get('timeout')) || 12_000, 2_000, 120_000);
  const pollInterval = clamp(Number(values.get('pollInterval')) || 5_000, 2_000, 60_000);
  return { apiUrl, baseUrl: apiUrl, username, password, timeout, pollInterval };
}

function setConnectionStatus(status, message) {
  const badge = pageRoot?.querySelector('[data-connection-status]');
  const detail = pageRoot?.querySelector('[data-connection-detail]');
  if (badge) {
    badge.className = `badge ${status === 'success' ? 'badge-success' : status === 'error' ? 'badge-danger' : ''}`;
    badge.textContent = status === 'success'
      ? tr('status.connected', '已连接', 'Connected')
      : status === 'error'
        ? tr('status.failed', '连接失败', 'Connection failed')
        : tr('status.notTested', '尚未测试', 'Not tested');
  }
  if (detail) detail.textContent = message || tr(
    'settings.connectionNotTested',
    '保存或测试连接后会在这里显示结果。',
    'The result appears here after saving or testing.',
  );
}

async function saveConnection(form) {
  if (!form.reportValidity()) return;
  let values;
  try {
    values = connectionValues(form);
  } catch (error) {
    notify('error', getErrorMessage(error));
    return;
  }
  const submit = form.querySelector('[type="submit"]');
  if (submit) {
    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
  }
  try {
    api.configure(values);
    storeSessionPassword(values.password);
    updateSettings({
      apiUrl: values.apiUrl,
      baseUrl: values.apiUrl,
      username: values.username,
      password: values.password,
      timeout: values.timeout,
      pollInterval: values.pollInterval,
    });
    notify('success', tr('settings.connectionSaved', '连接设置已保存', 'Connection settings saved'));
  } catch (error) {
    notify('error', getErrorMessage(error));
  } finally {
    if (submit) {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
    }
  }
}

async function testConnection(button) {
  const form = pageRoot?.querySelector('[data-connection-form]');
  if (!form?.reportValidity()) return;
  let values;
  try {
    values = connectionValues(form);
  } catch (error) {
    notify('error', getErrorMessage(error));
    return;
  }
  const previousSettings = { ...(store.getState()?.settings || {}) };
  const previousConnection = { ...(store.getState()?.connection || {}) };
  const previousVersion = store.getState()?.version || null;
  updateSettings(values, { persist: false });
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  setConnectionStatus('idle', tr('status.testing', '正在连接…', 'Testing connection…'));
  try {
    api.configure(values);
    const result = await api.checkConnection();
    if (result === false || result?.connected === false || result?.ok === false) {
      throw new Error(tr('settings.connectionRejected', 'Rclone RC 未通过连接检查', 'Rclone RC did not pass the connection check'));
    }
    setConnectionStatus('success', `${tr('settings.connectionReady', 'Rclone RC 已响应', 'Rclone RC responded')} · ${formatDateTime(Date.now())}`);
    store.set({ connection: { connected: true, checkedAt: Date.now() } });
    notify('success', tr('settings.connectionSuccess', '连接测试成功', 'Connection test succeeded'));
  } catch (error) {
    setConnectionStatus('error', getErrorMessage(error));
    store.set({ connection: { connected: false, checkedAt: Date.now(), detail: getErrorMessage(error) } });
    notify('error', getErrorMessage(error));
  } finally {
    store.set({
      settings: previousSettings,
      connection: previousConnection,
      version: previousVersion,
    });
    api.configure(previousSettings);
    storeSessionPassword(previousSettings.password || '');
    store.persist();
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

function setTheme(theme) {
  const resolved = theme === 'dark' ? 'dark' : 'light';
  applyTheme(resolved);
  updateSettings({ theme: resolved });
  window.dispatchEvent(new CustomEvent('theme:change', { detail: { theme: resolved } }));
}

function setLanguage(language) {
  const resolved = String(language).toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN';
  updateSettings({ language: resolved });
  setLocale(resolved);
  notify('success', resolved === 'zh-CN' ? '语言已切换为中文' : 'Language changed to English');
}

async function applyBandwidth(form) {
  const input = form.elements.namedItem('bandwidth');
  const value = String(input?.value || '').trim();
  if (!/^(off|\d+(?:\.\d+)?[kKmMgGtT]?)$/.test(value)) {
    input?.setCustomValidity(tr('settings.invalidBandwidth', '请输入 off 或类似 10M 的值', 'Enter off or a value such as 10M'));
    input?.reportValidity();
    return;
  }
  input?.setCustomValidity('');
  const submit = form.querySelector('[type="submit"]');
  if (submit) submit.disabled = true;
  try {
    await api.setBandwidth(value);
    updateSettings({ bandwidthLimit: value });
    notify('success', tr('settings.bandwidthSaved', '全局限速已应用', 'Global bandwidth limit applied'));
  } catch (error) {
    notify('error', getErrorMessage(error));
  } finally {
    if (submit) submit.disabled = false;
  }
}

function configText(value) {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value, null, 2); } catch { return String(value ?? ''); }
}

async function loadConfig(button) {
  const output = pageRoot?.querySelector('[data-config-dump]');
  if (!output) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  output.value = tr('status.loading', '正在加载…', 'Loading…');
  try {
    configDump = await api.dumpConfig();
    if (disposed || !pageRoot) return;
    output.value = configText(configDump);
    const exportButton = pageRoot.querySelector('[data-export-config]');
    if (exportButton) exportButton.disabled = false;
  } catch (error) {
    output.value = '';
    notify('error', getErrorMessage(error));
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

function exportConfig() {
  if (configDump == null) return;
  const stamp = new Date().toISOString().slice(0, 10);
  downloadText(`rclone-config-${stamp}.json`, configText(configDump), 'application/json;charset=utf-8');
  notify('success', tr('settings.configExported', '配置快照已导出', 'Configuration snapshot exported'));
}

function renderAbout(version, memstats = {}) {
  const container = pageRoot?.querySelector('[data-about]');
  if (!container) return;
  const heapAlloc = Number(memstats.HeapAlloc ?? memstats.heapAlloc);
  const systemMemory = Number(memstats.Sys ?? memstats.sys);
  const heapObjects = Number(memstats.HeapObjects ?? memstats.heapObjects);
  const rows = [
    [tr('settings.rcloneVersion', 'Rclone 版本', 'Rclone version'), version?.version ?? version?.Version],
    [tr('settings.platform', '平台', 'Platform'), [version?.os ?? version?.OS, version?.arch ?? version?.Arch].filter(Boolean).join(' / ')],
    ['Go', version?.goVersion ?? version?.GoVersion],
    [tr('settings.decomposed', '版本详情', 'Version details'), version?.decomposed ? version.decomposed.join('.') : ''],
    [tr('settings.heapAllocated', '堆内存', 'Heap allocated'), Number.isFinite(heapAlloc) ? formatBytes(heapAlloc) : ''],
    [tr('settings.systemMemory', 'RC 内存池', 'RC memory pool'), Number.isFinite(systemMemory) ? formatBytes(systemMemory) : ''],
    [tr('settings.heapObjects', '堆对象', 'Heap objects'), Number.isFinite(heapObjects) ? heapObjects.toLocaleString() : ''],
  ].filter(([, value]) => value !== '' && value != null);
  container.innerHTML = rows.length
    ? `<dl class="definition-list">${rows.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(value))}</dd></div>`).join('')}</dl>`
    : `<div class="empty-state compact"><p>${tr('settings.aboutUnavailable', '版本信息不可用', 'Version information unavailable')}</p></div>`;
}

async function loadAbout(button = pageRoot?.querySelector('[data-refresh-about]')) {
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  }
  try {
    const [versionResult, memoryResult] = await Promise.allSettled([api.version(), api.memstats()]);
    if (versionResult.status === 'rejected' && memoryResult.status === 'rejected') {
      throw versionResult.reason;
    }
    if (!disposed) {
      renderAbout(
        versionResult.status === 'fulfilled' ? versionResult.value : {},
        memoryResult.status === 'fulfilled' ? memoryResult.value : {},
      );
    }
  } catch (error) {
    const container = pageRoot?.querySelector('[data-about]');
    if (container) container.innerHTML = `<div class="alert alert-warning" role="status">${icon('triangle-alert')}<span>${escapeHtml(getErrorMessage(error))}</span></div>`;
  } finally {
    if (button?.isConnected) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  }
}

function togglePassword(button) {
  const input = pageRoot?.querySelector('[name="password"]');
  if (!input) return;
  const showing = input.type === 'text';
  input.type = showing ? 'password' : 'text';
  button.innerHTML = icon(showing ? 'eye' : 'eye-off');
  button.setAttribute('aria-label', showing
    ? tr('settings.showPassword', '显示密码', 'Show password')
    : tr('settings.hidePassword', '隐藏密码', 'Hide password'));
  button.setAttribute('title', button.getAttribute('aria-label'));
}

function onClick(event) {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.matches('[data-test-connection]')) testConnection(button);
  else if (button.matches('[data-toggle-password]')) togglePassword(button);
  else if (button.matches('[data-theme-value]')) setTheme(button.dataset.themeValue);
  else if (button.matches('[data-load-config]')) loadConfig(button);
  else if (button.matches('[data-export-config]')) exportConfig();
  else if (button.matches('[data-refresh-about]')) loadAbout(button);
}

function onSubmit(event) {
  if (event.target.matches('[data-connection-form]')) {
    event.preventDefault();
    saveConnection(event.target);
  } else if (event.target.matches('[data-settings-bandwidth]')) {
    event.preventDefault();
    applyBandwidth(event.target);
  }
}

function onChange(event) {
  if (event.target.matches('[data-language]')) setLanguage(event.target.value);
}

function onInput(event) {
  if (event.target.matches('[data-settings-bandwidth] [name="bandwidth"]') || event.target.matches('[data-connection-form] [name="apiUrl"]')) {
    event.target.setCustomValidity('');
  }
}

const settingsPage = {
  titleKey: 'nav.settings',

  async render() {
    const settings = readSettings();
    return `<section class="page page-stack settings-page" data-page="settings">
      <header class="page-toolbar">
        <div class="page-toolbar__title"><span class="page-eyebrow">PREFERENCES</span><h2>${tr('settings.title', '系统设置', 'Settings')}</h2><p>${tr('settings.subtitle', '连接、安全、外观与运行偏好', 'Connection, security, appearance, and runtime preferences')}</p></div>
      </header>

      <div class="grid grid-2 settings-grid">
        <section class="card form-span-2">
          <div class="card-header"><div class="card-header-copy"><h2 class="card-title">${tr('settings.connection', 'Rclone 连接', 'Rclone connection')}</h2><p class="card-subtitle">${tr('settings.connectionSubtitle', '配置 RC API 地址、Basic Auth 与请求时限', 'Configure the RC API URL, Basic Auth, and request timing')}</p></div><span class="badge" data-connection-status>${tr('status.notTested', '尚未测试', 'Not tested')}</span></div>
          <form class="card-body stack" data-connection-form>
            <div class="form-grid">
              <label class="field form-span-2"><span class="field-label">${tr('settings.apiUrl', 'API 地址', 'API URL')}</span><input class="input" type="url" name="apiUrl" value="${escapeHtml(settings.apiUrl)}" placeholder="https://rcc.example.com" required><small class="field-help">${tr('settings.apiUrlHelp', '应指向已启用 RC 的 Rclone 实例', 'Point this to an Rclone instance with RC enabled')}</small></label>
              <label class="field"><span class="field-label">${tr('settings.username', '用户名', 'Username')}</span><input class="input" name="username" value="${escapeHtml(settings.username)}" autocomplete="username"></label>
              <label class="field"><span class="field-label">${tr('settings.password', '密码', 'Password')}</span><span class="input-group"><input class="input" type="password" name="password" autocomplete="current-password"><button class="btn btn-secondary btn-icon" type="button" data-toggle-password title="${tr('settings.showPassword', '显示密码', 'Show password')}" aria-label="${tr('settings.showPassword', '显示密码', 'Show password')}">${icon('eye')}</button></span><small class="field-help">${tr('settings.passwordSession', '密码仅保留在当前浏览器标签页，不写入持久存储。', 'The password is kept only for this browser tab and is not persisted.')}</small></label>
              <label class="field"><span class="field-label">${tr('settings.timeout', '请求超时', 'Request timeout')}</span><span class="input-group"><input class="input" type="number" name="timeout" min="2000" max="120000" step="1000" value="${settings.timeout}" required><span class="input-suffix">ms</span></span></label>
              <label class="field"><span class="field-label">${tr('settings.pollInterval', '轮询间隔', 'Polling interval')}</span><span class="input-group"><input class="input" type="number" name="pollInterval" min="2000" max="60000" step="1000" value="${settings.pollInterval}" required><span class="input-suffix">ms</span></span></label>
            </div>
            <div class="alert" role="status"><span class="status-dot"></span><span data-connection-detail>${tr('settings.connectionNotTested', '保存或测试连接后会在这里显示结果。', 'The result appears here after saving or testing.')}</span></div>
            <div class="inline-wrap"><button class="btn btn-primary" type="submit">${icon('save')}<span>${tr('actions.save', '保存', 'Save')}</span></button><button class="btn btn-secondary" type="button" data-test-connection>${icon('plug-zap')}<span>${tr('settings.testConnection', '测试连接', 'Test connection')}</span></button></div>
          </form>
        </section>

        <section class="card">
          <div class="card-header"><div class="card-header-copy"><h2 class="card-title">${tr('settings.appearance', '外观', 'Appearance')}</h2><p class="card-subtitle">${tr('settings.appearanceSubtitle', '默认使用清晰的浅色主题', 'The clear light theme is used by default')}</p></div></div>
          <div class="card-body stack">
            <div class="field"><span class="field-label">${tr('settings.theme', '主题', 'Theme')}</span><div class="segmented" role="group" aria-label="${tr('settings.theme', '主题', 'Theme')}"><button type="button" data-theme-value="light" aria-pressed="${settings.theme === 'light'}">${icon('sun')}<span>${tr('settings.light', '浅色', 'Light')}</span></button><button type="button" data-theme-value="dark" aria-pressed="${settings.theme === 'dark'}">${icon('moon')}<span>${tr('settings.dark', '深色', 'Dark')}</span></button></div></div>
            <label class="field"><span class="field-label">${tr('settings.language', '语言', 'Language')}</span><select class="select" data-language><option value="zh-CN" ${settings.language === 'zh-CN' ? 'selected' : ''}>简体中文</option><option value="en-US" ${settings.language === 'en-US' ? 'selected' : ''}>English</option></select></label>
          </div>
        </section>

        <section class="card">
          <div class="card-header"><div class="card-header-copy"><h2 class="card-title">${tr('settings.bandwidth', '全局带宽', 'Global bandwidth')}</h2><p class="card-subtitle">${tr('settings.bandwidthSubtitle', '应用到所有新的 Rclone 传输', 'Applied to all new Rclone transfers')}</p></div></div>
          <form class="card-body stack" data-settings-bandwidth><label class="field"><span class="field-label">${tr('settings.rateLimit', '速率限制', 'Rate limit')}</span><input class="input text-mono" name="bandwidth" value="${escapeHtml(settings.bandwidthLimit)}" placeholder="10M" required><small class="field-help">${tr('settings.bandwidthHelp', '使用 512K、10M、1G，或输入 off 关闭限制', 'Use 512K, 10M, 1G, or off to disable the limit')}</small></label><button class="btn btn-primary" type="submit">${icon('gauge')}<span>${tr('actions.apply', '应用', 'Apply')}</span></button></form>
        </section>

        <section class="card form-span-2">
          <div class="card-header"><div class="card-header-copy"><h2 class="card-title">${tr('settings.configDump', '配置快照', 'Configuration snapshot')}</h2><p class="card-subtitle">${tr('settings.configDumpSubtitle', '只读查看当前 config dump，内容可能包含敏感配置', 'Read-only view of the current config dump, which may contain sensitive configuration')}</p></div><div class="inline-wrap"><button class="btn btn-secondary btn-sm" type="button" data-load-config>${icon('refresh-cw')}<span>${tr('actions.load', '加载', 'Load')}</span></button><button class="btn btn-secondary btn-sm" type="button" data-export-config disabled>${icon('download')}<span>${tr('actions.export', '导出', 'Export')}</span></button></div></div>
          <div class="card-body"><label class="field"><span class="visually-hidden">${tr('settings.configDump', '配置快照', 'Configuration snapshot')}</span><textarea class="textarea text-mono config-dump" data-config-dump readonly spellcheck="false" placeholder="${tr('settings.loadConfigPrompt', '点击“加载”读取配置', 'Select Load to read the configuration')}"></textarea></label></div>
        </section>

        <section class="card form-span-2">
          <div class="card-header"><div class="card-header-copy"><h2 class="card-title">${tr('settings.about', '关于 Rclone', 'About Rclone')}</h2><p class="card-subtitle">${tr('settings.aboutSubtitle', '当前连接实例的版本与运行平台', 'Version and platform for the connected instance')}</p></div><button class="btn btn-ghost btn-icon" type="button" data-refresh-about title="${tr('actions.refresh', '刷新', 'Refresh')}" aria-label="${tr('actions.refresh', '刷新', 'Refresh')}">${icon('refresh-cw')}</button></div>
          <div class="card-body" data-about aria-live="polite"><div class="skeleton" style="height:96px"></div></div>
        </section>
      </div>
    </section>`;
  },

  mount(root) {
    pageRoot = root.querySelector?.('[data-page="settings"]') || root;
    disposed = false;
    configDump = null;
    const settings = readSettings();
    const passwordInput = pageRoot.querySelector('[name="password"]');
    if (passwordInput) passwordInput.value = sessionPassword() || settings.password || '';
    applyTheme(settings.theme);
    setLocale(settings.language, { notify: false });
    if (!store.getState()?.settings?.theme) updateSettings({ theme: 'light' });
    api.configure({ ...settings, baseUrl: settings.apiUrl, password: passwordInput?.value || '' });
    pageRoot.addEventListener('click', onClick);
    pageRoot.addEventListener('submit', onSubmit);
    pageRoot.addEventListener('change', onChange);
    pageRoot.addEventListener('input', onInput);
    loadAbout();
  },

  unmount() {
    disposed = true;
    pageRoot?.removeEventListener('click', onClick);
    pageRoot?.removeEventListener('submit', onSubmit);
    pageRoot?.removeEventListener('change', onChange);
    pageRoot?.removeEventListener('input', onInput);
    pageRoot = null;
    configDump = null;
  },
};

export default settingsPage;
