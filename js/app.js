import { api } from './api.js';
import { setLocale } from './i18n.js';
import { router } from './router.js';
import { store } from './state.js';
import { getErrorMessage } from './utils.js';
import { mountSidebar } from './components/sidebar.js';
import { mountHeader } from './components/header.js';

import dashboardPage from './pages/dashboard.js';
import remotesPage from './pages/remotes.js';
import explorerPage from './pages/explorer.js';
import syncPage from './pages/sync.js';
import migrationPage from './pages/migration.js';
import schedulerPage from './pages/scheduler.js';
import transfersPage from './pages/transfers.js';
import mountsPage from './pages/mounts.js';
import logsPage from './pages/logs.js';
import settingsPage from './pages/settings.js';

const routeTable = [
  ['/dashboard', dashboardPage],
  ['/remotes', remotesPage],
  ['/explorer', explorerPage],
  ['/sync', syncPage],
  ['/migration', migrationPage],
  ['/scheduler', schedulerPage],
  ['/transfers', transfersPage],
  ['/mounts', mountsPage],
  ['/logs', logsPage],
  ['/settings', settingsPage],
];

let connectionTimer = 0;
let connectionCheckRunning = false;

function applyPreferences() {
  const settings = store.getState().settings;
  const theme = settings.theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  setLocale(settings.language, { notify: false });
  api.configure(settings);
}

async function checkConnection({ quiet = true } = {}) {
  if (connectionCheckRunning || document.hidden) return;
  if (!navigator.onLine) {
    store.set('connection', { connected: false, checking: false, checkedAt: Date.now(), detail: 'Browser is offline' });
    return;
  }
  connectionCheckRunning = true;
  const previous = store.getState().connection;
  if (!quiet || !previous.checkedAt) store.set('connection', { ...previous, checking: true });
  try {
    await api.checkConnection();
  } catch (error) {
    store.set('connection', { connected: false, checking: false, checkedAt: Date.now(), detail: getErrorMessage(error) });
  } finally {
    connectionCheckRunning = false;
  }
}

function startConnectionMonitor() {
  checkConnection({ quiet: false });
  connectionTimer = window.setInterval(() => checkConnection(), 30_000);
  window.addEventListener('online', checkConnection);
  window.addEventListener('offline', () => {
    store.set('connection', { connected: false, checking: false, checkedAt: Date.now(), detail: 'Browser is offline' });
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkConnection();
  });
}

function boot() {
  applyPreferences();
  store.addLog('info', 'Rclone Cloud Commander started', { theme: store.getState().settings.theme });

  const sidebarCleanup = mountSidebar(document.getElementById('app-sidebar'));
  const headerCleanup = mountHeader(document.getElementById('app-header'));
  for (const [path, page] of routeTable) router.register(path, page);
  schedulerPage.startEngine?.();
  syncPage.startEngine?.();
  router.start(document.getElementById('app-content'));
  startConnectionMonitor();

  let localeRenderQueued = false;
  window.addEventListener('i18n:change', () => {
    if (localeRenderQueued) return;
    localeRenderQueued = true;
    queueMicrotask(() => {
      localeRenderQueued = false;
      router.handle();
    });
  });

  window.addEventListener('beforeunload', () => {
    window.clearInterval(connectionTimer);
    store.persist();
    sidebarCleanup?.();
    headerCleanup?.();
    router.stop();
  }, { once: true });
}

boot();
