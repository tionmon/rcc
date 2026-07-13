import { uid } from './utils.js';

const STORAGE_KEY = 'rcc:state:v1';
const SESSION_PASSWORD_KEY = 'rcc:session:password';

function getDefaultApiUrl() {
  const fallback = 'http://localhost:5572';
  try {
    const location = globalThis.location;
    if (!location || !['http:', 'https:'].includes(location.protocol)) return fallback;
    if (location.protocol === 'http:' && !isLoopbackHost(location.hostname)) return fallback;
    const origin = String(location.origin || '').trim();
    return origin && origin !== 'null' ? origin : fallback;
  } catch {
    return fallback;
  }
}

function isLoopbackHost(hostname) {
  const value = String(hostname || '').toLowerCase();
  return value === 'localhost' || value === '127.0.0.1' || value === '::1';
}

function sanitizeApiUrl(value, fallback = getDefaultApiUrl()) {
  const candidate = String(value || '').trim();
  if (!candidate) return fallback;
  try {
    const parsed = new URL(candidate);
    const allowed = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname));
    return allowed ? parsed.href.replace(/\/+$/, '') : fallback;
  } catch {
    return fallback;
  }
}

function readJson(storage, key, fallback) {
  try {
    const value = storage.getItem(key);
    return value ? JSON.parse(value) : fallback;
  } catch {
    return fallback;
  }
}

function readStorageValue(storage, key, fallback = '') {
  try {
    return storage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

const persistedValue = readJson(localStorage, STORAGE_KEY, {});
const persisted = persistedValue && typeof persistedValue === 'object' && !Array.isArray(persistedValue)
  ? persistedValue
  : {};
const persistedSettings = persisted.settings && typeof persisted.settings === 'object' && !Array.isArray(persisted.settings)
  ? persisted.settings
  : {};
const browserLanguage = navigator.language?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';

const persistedApiUrl = sanitizeApiUrl(persistedSettings.apiUrl ?? persistedSettings.baseUrl, getDefaultApiUrl());
const safePersistedSettings = { ...persistedSettings, apiUrl: persistedApiUrl, baseUrl: persistedApiUrl };

const defaults = {
  currentRoute: '/dashboard',
  connection: { connected: false, checking: true, checkedAt: null, detail: '' },
  connected: false,
  version: null,
  remotes: [],
  providers: [],
  jobs: [],
  stats: {},
  explorerSeed: null,
  schedules: [],
  syncTasks: [],
  transferHistory: [],
  activities: [],
  logs: [],
  settings: {
    // rclone serves the UI and RC API from one origin when --rc-files is used.
    apiUrl: persistedApiUrl,
    username: '',
    password: '',
    timeout: 12000,
    pollInterval: 5000,
    theme: 'light',
    language: browserLanguage,
    bandwidthLimit: 'off',
    autoScrollLogs: true,
    ...safePersistedSettings,
  },
  sidebarCollapsed: persisted.sidebarCollapsed === true,
};

defaults.settings.password = readStorageValue(sessionStorage, SESSION_PASSWORD_KEY);
defaults.schedules = Array.isArray(persisted.schedules) ? persisted.schedules : [];
defaults.syncTasks = Array.isArray(persisted.syncTasks) ? persisted.syncTasks : [];
defaults.transferHistory = Array.isArray(persisted.transferHistory) ? persisted.transferHistory : [];
defaults.activities = Array.isArray(persisted.activities) ? persisted.activities : [];
defaults.logs = Array.isArray(persisted.logs) ? persisted.logs : [];

const listeners = new Set();
let muted = false;

function notify(change = {}) {
  if (muted) return;
  for (const listener of [...listeners]) {
    try {
      listener(state, change);
    } catch (error) {
      console.error('Store listener failed', error);
    }
  }
}

const state = new Proxy(defaults, {
  set(target, key, value) {
    const previous = target[key];
    if (Object.is(previous, value)) return true;
    target[key] = value;
    notify({ key, value, previous });
    return true;
  },
});

function persist() {
  const settings = { ...state.settings };
  const password = settings.password || '';
  delete settings.password;
  try {
    sessionStorage.setItem(SESSION_PASSWORD_KEY, password);
  } catch (error) {
    console.warn('Unable to persist the session password', error);
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      settings,
      sidebarCollapsed: state.sidebarCollapsed,
      schedules: state.schedules.slice(0, 200),
      syncTasks: state.syncTasks.slice(0, 120),
      transferHistory: state.transferHistory.slice(0, 200),
      activities: state.activities.slice(0, 120),
      logs: state.logs.slice(-300),
    }));
  } catch (error) {
    console.warn('Unable to persist application state', error);
  }
}

export const store = {
  getState() {
    return state;
  },

  set(keyOrPatch, value) {
    if (typeof keyOrPatch === 'string') {
      state[keyOrPatch] = value;
      if (keyOrPatch === 'connection') state.connected = Boolean(value?.connected);
      return state[keyOrPatch];
    }
    if (!keyOrPatch || typeof keyOrPatch !== 'object') return state;
    muted = true;
    const changes = [];
    for (const [key, nextValue] of Object.entries(keyOrPatch)) {
      const previous = state[key];
      if (!Object.is(previous, nextValue)) {
        state[key] = nextValue;
        changes.push({ key, value: nextValue, previous });
      }
    }
    if ('connection' in keyOrPatch) state.connected = Boolean(keyOrPatch.connection?.connected);
    muted = false;
    if (changes.length) notify({ changes });
    return state;
  },

  update(key, valueOrUpdater) {
    const nextValue = typeof valueOrUpdater === 'function'
      ? valueOrUpdater(state[key], state)
      : valueOrUpdater;
    state[key] = nextValue;
    return nextValue;
  },

  subscribe(listener, { immediate = false } = {}) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    if (immediate) listener(state, { initial: true });
    return () => listeners.delete(listener);
  },

  addActivity(entry = {}) {
    const timestamp = entry.timestamp || entry.at || new Date().toISOString();
    const activity = { id: entry.id || uid('activity'), status: entry.status || 'info', ...entry, timestamp, at: entry.at || timestamp };
    state.activities = [activity, ...state.activities].slice(0, 120);
    persist();
    return activity;
  },

  addLog(level = 'info', message = '', context = null) {
    const log = {
      id: uid('log'),
      level: String(level || 'info').toUpperCase(),
      message: String(message || ''),
      context,
      timestamp: new Date().toISOString(),
    };
    state.logs = [...state.logs, log].slice(-1000);
    if (state.logs.length % 10 === 0 || log.level === 'ERROR') persist();
    return log;
  },

  persist,

  resetTransient() {
    this.set({ connection: { connected: false, checking: false, checkedAt: Date.now(), detail: '' }, connected: false, jobs: [], stats: {} });
  },
};
