import { store } from '../state.js';
import { t } from '../i18n.js';
import { escapeHtml, icon } from '../utils.js';
import { router } from '../router.js';

const navItems = [
  ['/dashboard', 'layout-dashboard', 'nav.dashboard'],
  ['/remotes', 'cloud', 'nav.remotes'],
  ['/explorer', 'folder-kanban', 'nav.explorer'],
  ['/sync', 'refresh-cw', 'nav.sync'],
  ['/migration', 'arrow-right-left', 'nav.migration'],
  ['/scheduler', 'calendar-clock', 'nav.scheduler'],
  ['/transfers', 'activity', 'nav.transfers'],
  ['/mounts', 'hard-drive', 'nav.mounts'],
  ['/logs', 'scroll-text', 'nav.logs'],
  ['/settings', 'settings', 'nav.settings'],
];

export function mountSidebar(root) {
  const shell = document.getElementById('app');
  const scrim = document.getElementById('sidebar-scrim');
  const main = document.querySelector('.app-main');
  const mobileQuery = window.matchMedia?.('(max-width: 1023px)');

  const syncAccessibility = () => {
    const mobile = Boolean(mobileQuery?.matches);
    const open = mobile && shell.classList.contains('sidebar-open');
    if (mobile && !open) {
      root.setAttribute('inert', '');
      root.setAttribute('aria-hidden', 'true');
    } else {
      root.removeAttribute('inert');
      root.removeAttribute('aria-hidden');
    }
    if (open) main?.setAttribute('inert', '');
    else main?.removeAttribute('inert');
    if (!mobile) {
      shell.classList.remove('sidebar-open');
      scrim.hidden = true;
      document.querySelector('[data-mobile-menu]')?.setAttribute('aria-expanded', 'false');
    }
  };

  const closeMobile = () => {
    shell.classList.remove('sidebar-open');
    scrim.hidden = true;
    document.querySelector('[data-mobile-menu]')?.setAttribute('aria-expanded', 'false');
    syncAccessibility();
  };

  const render = () => {
    const state = store.getState();
    const connection = state.connection || {};
    const activePath = state.currentRoute || '/dashboard';
    shell.classList.toggle('sidebar-collapsed', Boolean(state.sidebarCollapsed));
    root.innerHTML = `
      <div class="sidebar-brand">
        <span class="brand-mark">${icon('cloud', 22)}</span>
        <div class="brand-copy"><div class="brand-title">${t('app.name')}</div><div class="brand-subtitle">${t('app.tagline')}</div></div>
      </div>
      <nav class="sidebar-nav" aria-label="${t('nav.main')}">
        <div class="nav-section-label">${t('nav.main')}</div>
        <ul class="sidebar-nav-list">
          ${navItems.map(([path, iconName, key]) => `<li><a class="nav-link" href="#${path}" ${activePath === path ? 'aria-current="page"' : ''} title="${t(key)}">${icon(iconName, 20)}<span class="nav-label">${t(key)}</span></a></li>`).join('')}
        </ul>
      </nav>
      <div class="sidebar-footer">
        <button class="sidebar-status" type="button" data-sidebar-settings title="${t('nav.settings')}">
          <span class="status-dot ${connection.connected ? 'success' : connection.checking ? 'warning' : 'danger'}" aria-hidden="true"></span>
          <span class="sidebar-status-copy"><span class="sidebar-status-title">${connection.connected ? t('header.connected') : connection.checking ? t('header.checking') : t('header.disconnected')}</span><span class="sidebar-status-value">${escapeHtml(connection.detail || store.getState().settings.apiUrl)}</span></span>
        </button>
        <button class="btn btn-ghost btn-icon desktop-sidebar-toggle" type="button" data-sidebar-collapse aria-label="${state.sidebarCollapsed ? t('header.expandSidebar') : t('header.collapseSidebar')}" data-tooltip="${state.sidebarCollapsed ? t('header.expandSidebar') : t('header.collapseSidebar')}">${icon(state.sidebarCollapsed ? 'panel-left-open' : 'panel-left-close', 19)}</button>
      </div>`;
  };

  const onClick = (event) => {
    if (event.target.closest('.nav-link')) closeMobile();
    if (event.target.closest('[data-sidebar-settings]')) {
      router.navigate('/settings');
      closeMobile();
    }
    if (event.target.closest('[data-sidebar-collapse]')) {
      store.set('sidebarCollapsed', !store.getState().sidebarCollapsed);
      store.persist();
    }
  };
  const onKeydown = (event) => {
    if (event.key !== 'Escape' || !shell.classList.contains('sidebar-open')) return;
    closeMobile();
    document.querySelector('[data-mobile-menu]')?.focus();
  };

  render();
  syncAccessibility();
  root.addEventListener('click', onClick);
  scrim.addEventListener('click', closeMobile);
  document.addEventListener('keydown', onKeydown);
  mobileQuery?.addEventListener?.('change', syncAccessibility);
  const unsubscribe = store.subscribe((state, change) => {
    const keys = change?.changes?.map((item) => item.key) || [change?.key];
    if (keys.some((key) => ['currentRoute', 'connection', 'connected', 'sidebarCollapsed', 'settings'].includes(key))) render();
  });
  window.addEventListener('i18n:change', render);
  return () => {
    root.removeEventListener('click', onClick);
    scrim.removeEventListener('click', closeMobile);
    document.removeEventListener('keydown', onKeydown);
    mobileQuery?.removeEventListener?.('change', syncAccessibility);
    main?.removeAttribute('inert');
    window.removeEventListener('i18n:change', render);
    unsubscribe();
  };
}

export function openMobileSidebar() {
  const shell = document.getElementById('app');
  shell?.classList.add('sidebar-open');
  const sidebar = document.getElementById('app-sidebar');
  sidebar?.removeAttribute('inert');
  sidebar?.removeAttribute('aria-hidden');
  document.querySelector('.app-main')?.setAttribute('inert', '');
  const scrim = document.getElementById('sidebar-scrim');
  if (scrim) scrim.hidden = false;
  document.querySelector('[data-mobile-menu]')?.setAttribute('aria-expanded', 'true');
  window.requestAnimationFrame(() => document.querySelector('.app-sidebar .nav-link')?.focus());
}
