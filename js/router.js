import { store } from './state.js';
import { t } from './i18n.js';
import { escapeHtml, icon } from './utils.js';

class Router {
  constructor() {
    this.routes = new Map();
    this.outlet = null;
    this.activePage = null;
    this.navigationId = 0;
    this.onHashChange = this.handle.bind(this);
  }

  register(path, page) {
    this.routes.set(this.normalize(path), page);
    return this;
  }

  normalize(path) {
    const value = String(path || '/dashboard').replace(/^#/, '');
    const pathname = value.split('?')[0];
    return `/${pathname.replace(/^\/+|\/+$/g, '') || 'dashboard'}`;
  }

  parse() {
    const raw = location.hash.slice(1) || '/dashboard';
    const [pathname, queryString = ''] = raw.split('?');
    return { path: this.normalize(pathname), query: new URLSearchParams(queryString) };
  }

  navigate(path, { replace = false } = {}) {
    const target = `#${String(path).startsWith('/') ? path : `/${path}`}`;
    if (replace) history.replaceState(null, '', target);
    else if (location.hash === target) this.handle();
    else location.hash = target;
  }

  start(outlet) {
    this.outlet = typeof outlet === 'string' ? document.querySelector(outlet) : outlet;
    if (!this.outlet) throw new Error('Router outlet was not found');
    window.addEventListener('hashchange', this.onHashChange);
    if (!location.hash) history.replaceState(null, '', '#/dashboard');
    this.handle();
  }

  stop() {
    window.removeEventListener('hashchange', this.onHashChange);
    this.activePage?.unmount?.();
    this.activePage = null;
  }

  async handle() {
    const navigationId = ++this.navigationId;
    let { path, query } = this.parse();
    let page = this.routes.get(path);
    if (!page) {
      path = '/dashboard';
      query = new URLSearchParams();
      history.replaceState(null, '', '#/dashboard');
      page = this.routes.get('/dashboard');
    }

    try {
      this.activePage?.unmount?.();
    } catch (error) {
      console.error('Page cleanup failed', error);
    }
    this.activePage = null;
    store.set('currentRoute', path);
    this.outlet.setAttribute('aria-busy', 'true');
    this.outlet.innerHTML = `<div class="page-loading" role="status"><span class="spinner" aria-hidden="true"></span><span>${escapeHtml(t('common.loading'))}</span></div>`;

    window.dispatchEvent(new CustomEvent('app:routechange', { detail: { path, page, query } }));

    try {
      const html = await page.render({ path, query, router: this });
      if (navigationId !== this.navigationId) return;
      this.outlet.innerHTML = html ?? '';
      this.activePage = page;
      await page.mount?.(this.outlet, { path, query, router: this });
      this.outlet.removeAttribute('aria-busy');
      this.outlet.focus({ preventScroll: true });
      window.scrollTo({ top: 0, behavior: 'instant' });
    } catch (error) {
      if (navigationId !== this.navigationId) return;
      console.error(`Unable to render ${path}`, error);
      this.outlet.removeAttribute('aria-busy');
      this.outlet.innerHTML = `
        <section class="error-state" role="alert">
          <span class="error-state-icon">${icon('circle-alert', 26)}</span>
          <h2>${escapeHtml(t('common.pageUnavailable'))}</h2>
          <p>${escapeHtml(error?.message || String(error))}</p>
          <button class="btn btn-secondary" type="button" data-router-retry>${icon('refresh-cw')} ${escapeHtml(t('common.retry'))}</button>
        </section>`;
      this.outlet.querySelector('[data-router-retry]')?.addEventListener('click', () => this.handle());
    }
  }
}

export const router = new Router();
