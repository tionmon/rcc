import { store } from '../state.js';
import { t } from '../i18n.js';
import { escapeHtml, icon } from '../utils.js';
import { router } from '../router.js';
import { toast } from './toast.js';
import { openMobileSidebar } from './sidebar.js';

const routeContextKeys = {
  '/dashboard': 'page.dashboard.context',
  '/remotes': 'page.remotes.context',
  '/explorer': 'page.explorer.context',
  '/sync': 'page.sync.context',
  '/migration': 'page.migration.context',
  '/scheduler': 'page.scheduler.context',
  '/transfers': 'page.transfers.context',
  '/mounts': 'page.mounts.context',
  '/logs': 'page.logs.context',
  '/settings': 'page.settings.context',
};

const routeTitleKeys = Object.fromEntries([
  ['/dashboard', 'nav.dashboard'], ['/remotes', 'nav.remotes'], ['/explorer', 'nav.explorer'], ['/sync', 'nav.sync'], ['/migration', 'nav.migration'], ['/scheduler', 'nav.scheduler'], ['/transfers', 'nav.transfers'], ['/mounts', 'nav.mounts'], ['/logs', 'nav.logs'], ['/settings', 'nav.settings'],
]);

const routeSearchSelectors = {
  '/remotes': '[data-remote-search]',
  '/explorer': '.explorer-pane.is-active [data-panel-search]',
  '/logs': '[data-log-search]',
};

export function mountHeader(root) {
  const render = () => {
    const state = store.getState();
    const route = state.currentRoute || '/dashboard';
    const connection = state.connection || {};
    const dark = state.settings.theme === 'dark';
    const searchSelector = routeSearchSelectors[route];
    const navigationOpen = document.getElementById('app')?.classList.contains('sidebar-open') || false;
    root.innerHTML = `
      <div class="header-inner">
        <div class="header-leading">
          <button class="btn btn-ghost btn-icon mobile-menu-button mobile-essential" type="button" data-mobile-menu aria-label="${t('header.openNavigation')}" aria-controls="app-sidebar" aria-expanded="${navigationOpen}">${icon('menu', 20)}</button>
          <div class="header-title-wrap"><h1 class="header-title">${t(routeTitleKeys[route] || 'app.name')}</h1><p class="header-context">${t(routeContextKeys[route] || 'app.tagline')}</p></div>
        </div>
        <div class="header-actions">
          ${searchSelector ? `<label class="header-search optional-mobile"><span class="visually-hidden">${t('header.search')}</span>${icon('search', 17)}<input type="search" data-global-search placeholder="${t('header.search')}" autocomplete="off"></label>` : ''}
          <button class="connection-pill ${connection.connected ? 'connected' : 'disconnected'}" type="button" data-connection title="${escapeHtml(connection.detail || state.settings.apiUrl)}">${icon(connection.connected ? 'wifi' : 'wifi-off', 16)}<span>${connection.connected ? t('common.online') : t('common.offline')}</span></button>
          <button class="btn btn-ghost btn-icon optional-mobile" type="button" data-notifications aria-label="${t('header.notifications')}" data-tooltip="${t('header.notifications')}">${icon('bell', 19)}</button>
          <button class="btn btn-ghost btn-icon mobile-essential" type="button" data-theme-toggle aria-label="${dark ? t('header.lightTheme') : t('header.darkTheme')}" data-tooltip="${dark ? t('header.lightTheme') : t('header.darkTheme')}">${icon(dark ? 'sun' : 'moon', 19)}</button>
        </div>
      </div>`;
  };

  let searchTimer = 0;
  const onInput = (event) => {
    const input = event.target.closest('[data-global-search]');
    if (!input) return;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      const route = store.getState().currentRoute;
      const target = document.querySelector(routeSearchSelectors[route]);
      if (target && target !== input) {
        target.value = input.value;
        target.dispatchEvent(new Event('input', { bubbles: true }));
      }
      window.dispatchEvent(new CustomEvent('app:search', { detail: { query: input.value, route } }));
    }, 180);
  };
  const onClick = (event) => {
    if (event.target.closest('[data-mobile-menu]')) openMobileSidebar();
    if (event.target.closest('[data-connection]')) router.navigate('/settings');
    if (event.target.closest('[data-notifications]')) {
      const errorCount = store.getState().logs.filter((log) => log.level === 'ERROR').length;
      toast.info(errorCount ? `${errorCount} API error${errorCount > 1 ? 's' : ''} recorded` : 'No unread alerts');
    }
    if (event.target.closest('[data-theme-toggle]')) {
      const settings = store.getState().settings;
      const theme = settings.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = theme;
      store.set('settings', { ...settings, theme });
      store.persist();
      window.dispatchEvent(new CustomEvent('theme:change', { detail: { theme } }));
    }
  };

  render();
  root.addEventListener('input', onInput);
  root.addEventListener('click', onClick);
  const unsubscribe = store.subscribe((state, change) => {
    const keys = change?.changes?.map((item) => item.key) || [change?.key];
    if (keys.some((key) => ['currentRoute', 'connection', 'connected', 'settings'].includes(key))) render();
  });
  window.addEventListener('i18n:change', render);
  return () => {
    window.clearTimeout(searchTimer);
    root.removeEventListener('input', onInput);
    root.removeEventListener('click', onClick);
    window.removeEventListener('i18n:change', render);
    unsubscribe();
  };
}
