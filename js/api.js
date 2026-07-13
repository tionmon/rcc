import { store } from './state.js';
import { getErrorMessage } from './utils.js';

const FILE_TRANSFER_TIMEOUT = 60 * 60 * 1000;

export class RcloneAPIError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'RcloneAPIError';
    Object.assign(this, details);
  }
}

function isLoopbackHost(hostname) {
  const value = String(hostname || '').toLowerCase();
  return value === 'localhost' || value === '127.0.0.1' || value === '::1';
}

function defaultBaseUrl() {
  try {
    const location = globalThis.location;
    if (location && ['https:', 'http:'].includes(location.protocol)) {
      const allowed = location.protocol === 'https:' || isLoopbackHost(location.hostname);
      if (allowed && location.origin && location.origin !== 'null') return location.origin;
    }
  } catch {
    // Fall through to the loopback-only development default.
  }
  return 'http://localhost:5572';
}

function normalizeBaseUrl(url) {
  const fallback = defaultBaseUrl();
  const value = String(url || '').trim() || fallback;
  try {
    const parsed = new URL(value);
    const allowed = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
    return allowed ? parsed.href.replace(/\/+$/, '') : fallback;
  } catch {
    return fallback;
  }
}

function basicAuth(username, password) {
  if (!username && !password) return '';
  const bytes = new TextEncoder().encode(`${username || ''}:${password || ''}`);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

class RcloneAPI {
  constructor() {
    this.configure(store.getState().settings);
  }

  configure(settings = {}) {
    this.baseUrl = normalizeBaseUrl(settings.apiUrl ?? settings.baseUrl ?? this.baseUrl);
    this.username = settings.username ?? this.username ?? '';
    this.password = settings.password ?? this.password ?? '';
    this.timeout = Math.max(1000, Number(settings.timeout ?? this.timeout) || 12000);
    return this;
  }

  endpoint(path) {
    return `${this.baseUrl}/${String(path || '').replace(/^\/+/, '')}`;
  }

  async request(path, payload = {}, options = {}) {
    this.configure(store.getState().settings);
    const controller = new AbortController();
    const externalSignal = options.signal;
    const abortFromExternal = () => controller.abort(externalSignal?.reason);
    if (externalSignal) {
      if (externalSignal.aborted) abortFromExternal();
      else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
    }
    const timeout = window.setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), options.timeout || this.timeout);
    const startedAt = performance.now();
    const headers = new Headers(options.headers || {});
    const authorization = basicAuth(this.username, this.password);
    if (authorization) headers.set('Authorization', authorization);
    let body = options.body;
    if (body === undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(payload ?? {});
    }

    try {
      const response = await fetch(this.endpoint(path), {
        method: options.method || 'POST',
        headers,
        body,
        signal: controller.signal,
        credentials: options.credentials || 'same-origin',
      });
      const contentType = response.headers.get('content-type') || '';
      let data;
      if (options.responseType === 'blob') data = await response.blob();
      else if (contentType.includes('application/json')) data = await response.json();
      else {
        const text = await response.text();
        try { data = text ? JSON.parse(text) : {}; } catch { data = text; }
      }
      const hasErrorField = data && typeof data === 'object' && data.error && !options.allowErrorField;
      if (!response.ok || hasErrorField) {
        const message = data?.error || data?.message || `${response.status} ${response.statusText}`;
        throw new RcloneAPIError(String(message), { endpoint: path, status: response.status, response: data });
      }
      const duration = Math.round(performance.now() - startedAt);
      store.addLog('debug', `POST ${path}`, { duration, status: response.status });
      return data ?? {};
    } catch (error) {
      const timedOut = controller.signal.aborted && !externalSignal?.aborted;
      const message = timedOut ? `Rclone request timed out after ${options.timeout || this.timeout} ms` : getErrorMessage(error);
      store.addLog('error', `POST ${path}: ${message}`, { endpoint: path });
      if (error instanceof RcloneAPIError) throw error;
      throw new RcloneAPIError(message, { endpoint: path, cause: error, timedOut });
    } finally {
      window.clearTimeout(timeout);
      externalSignal?.removeEventListener?.('abort', abortFromExternal);
    }
  }

  async checkConnection({ persist = true } = {}) {
    try {
      const version = await this.version();
      if (persist) {
        store.set('connection', { connected: true, checking: false, checkedAt: Date.now(), detail: version?.version || '' });
        store.set('version', version);
      }
      return { connected: true, ok: true, ...version };
    } catch (error) {
      if (persist) store.set('connection', { connected: false, checking: false, checkedAt: Date.now(), detail: getErrorMessage(error) });
      throw error;
    }
  }

  async listRemotes({ persist = true } = {}) {
    const data = await this.request('config/listremotes');
    const remotes = Array.isArray(data) ? data : data?.remotes || [];
    if (persist) store.set('remotes', remotes);
    return remotes;
  }

  async listProviders() {
    const data = await this.request('config/providers');
    const providers = Array.isArray(data) ? data : data?.providers || [];
    store.set('providers', providers);
    return providers;
  }

  getRemote(name) { return this.request('config/get', { name }); }
  createRemote(name, type, parameters = {}) { return this.request('config/create', { name, type, parameters }); }
  updateRemote(name, type, parameters = {}) {
    if (type && typeof type === 'object') return this.request('config/update', { name, parameters: type });
    return this.request('config/update', { name, type, parameters });
  }
  deleteRemote(name) { return this.request('config/delete', { name }); }
  dumpConfig() { return this.request('config/dump'); }

  list(fs, remote = '', options = {}) {
    const { opt = {}, ...rest } = options || {};
    const listOpt = { ...opt };
    for (const key of ['recurse', 'noModTime', 'noMimeType', 'showEncrypted', 'showHash', 'dirsOnly', 'filesOnly']) {
      if (key in rest) { listOpt[key] = rest[key]; delete rest[key]; }
    }
    return this.request('operations/list', { fs, remote, ...rest, ...(Object.keys(listOpt).length ? { opt: listOpt } : {}) });
  }
  about(fs, remote = '') { return this.request('operations/about', { fs, remote }); }
  stat(fs, remote = '') { return this.request('operations/stat', { fs, remote }); }
  mkdir(fs, remote = '') { return this.request('operations/mkdir', { fs, remote }); }
  deleteFile(fs, remote) { return this.request('operations/deletefile', { fs, remote }); }
  purge(fs, remote = '') { return this.request('operations/purge', { fs, remote }); }
  copyFile(srcFs, srcRemote, dstFs, dstRemote) { return this.request('operations/copyfile', { srcFs, srcRemote, dstFs, dstRemote }); }
  moveFile(srcFs, srcRemote, dstFs, dstRemote) { return this.request('operations/movefile', { srcFs, srcRemote, dstFs, dstRemote }); }
  publicLink(fs, remote = '', options = {}) { return this.request('operations/publiclink', { fs, remote, ...options }); }
  downloadFile(fs, remote) {
    return this.request('operations/cat', { fs, remote }, { responseType: 'blob', timeout: FILE_TRANSFER_TIMEOUT });
  }

  uploadFile(fs, remote, file) {
    const formData = new FormData();
    formData.append('file', file, file.name);
    const query = new URLSearchParams({ fs: String(fs), remote: String(remote || '') });
    return this.request(`operations/uploadfile?${query}`, {}, { body: formData, timeout: FILE_TRANSFER_TIMEOUT });
  }

  startSync(mode, params = {}) {
    const allowed = new Set(['sync', 'copy', 'move', 'bisync']);
    if (!allowed.has(mode)) throw new RcloneAPIError(`Unsupported sync mode: ${mode}`);
    const payload = { ...params };
    const appendRemote = (fs, remote) => {
      const base = String(fs || '');
      const path = String(remote || '').replace(/^\/+/, '');
      if (!path) return base;
      return base.endsWith(':') || base.endsWith('/') ? `${base}${path}` : `${base}/${path}`;
    };
    payload.srcFs = appendRemote(payload.srcFs, payload.srcRemote);
    payload.dstFs = appendRemote(payload.dstFs, payload.dstRemote);
    delete payload.srcRemote;
    delete payload.dstRemote;
    const filters = Array.isArray(payload.filters) ? payload.filters.filter(Boolean) : [];
    if (filters.length) payload._filter = { RulesOpt: { FilterRule: filters } };
    delete payload.filters;
    if (payload.bwlimit && payload.bwlimit !== 'off') payload._config = { ...(payload._config || {}), BwLimit: payload.bwlimit };
    delete payload.bwlimit;
    payload._async = true;
    payload._group = payload._group || `rcc/${mode}`;
    return this.request(`sync/${mode}`, payload);
  }
  stats(group = '') { return this.request('core/stats', group ? { group } : {}); }
  transferred(group = '') { return this.request('core/transferred', group ? { group } : {}); }
  setBandwidth(rate = 'off') { return this.request('core/bwlimit', { rate: String(rate || 'off') }); }
  version() { return this.request('core/version'); }
  memstats() { return this.request('core/memstats'); }
  listJobs() { return this.request('job/list'); }
  jobStatus(jobid) { return this.request('job/status', { jobid: Number(jobid) || jobid }, { allowErrorField: true }); }
  stopJob(jobid) { return this.request('job/stop', { jobid: Number(jobid) || jobid }); }

  listMounts() { return this.request('mount/listmounts'); }
  mount(fs, mountPoint, options = {}) {
    const payload = { fs, mountPoint, ...options };
    if (options.vfsOpt && !payload.vfsOpt) payload.vfsOpt = options.vfsOpt;
    return this.request('mount/mount', payload);
  }
  unmount(mountPoint) { return this.request('mount/unmount', { mountPoint }); }
  unmountAll() { return this.request('mount/unmountall'); }
}

export const api = new RcloneAPI();
