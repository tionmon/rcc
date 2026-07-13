const dictionaries = {
  'zh-CN': {
    'app.name': 'Rclone Cloud Commander',
    'app.shortName': 'RCC',
    'app.tagline': '云存储控制台',
    'nav.main': '主要功能',
    'nav.dashboard': '仪表板',
    'nav.remotes': '网盘管理',
    'nav.explorer': '文件浏览器',
    'nav.sync': '同步任务',
    'nav.migration': '云盘迁移',
    'nav.scheduler': '定时任务',
    'nav.transfers': '传输监控',
    'nav.mounts': '挂载管理',
    'nav.logs': '应用日志',
    'nav.settings': '系统设置',
    'header.search': '搜索当前页面',
    'header.notifications': '通知',
    'header.lightTheme': '切换到亮色主题',
    'header.darkTheme': '切换到暗色主题',
    'header.openNavigation': '打开导航',
    'header.expandSidebar': '展开侧栏',
    'header.collapseSidebar': '收起侧栏',
    'header.connected': 'Rclone 已连接',
    'header.disconnected': 'Rclone 未连接',
    'header.checking': '正在检查连接',
    'common.add': '新增',
    'common.create': '创建',
    'common.edit': '编辑',
    'common.delete': '删除',
    'common.cancel': '取消',
    'common.confirm': '确认',
    'common.close': '关闭',
    'common.save': '保存',
    'common.refresh': '刷新',
    'common.retry': '重试',
    'common.search': '搜索',
    'common.loading': '正在加载...',
    'common.empty': '暂无数据',
    'common.unavailable': '不可用',
    'common.pageUnavailable': '页面暂时不可用',
    'common.offline': '离线',
    'common.online': '在线',
    'common.demo': '演示数据',
    'common.settings': '打开设置',
    'status.running': '运行中',
    'status.queued': '排队中',
    'status.completed': '已完成',
    'status.failed': '失败',
    'status.stopped': '已停止',
    'status.enabled': '已启用',
    'status.disabled': '已停用',
    'toast.success': '操作成功',
    'toast.error': '操作失败',
    'toast.warning': '请注意',
    'toast.info': '提示',
    'page.dashboard.context': '运行状态与存储概览',
    'page.remotes.context': '远程存储连接与容量',
    'page.explorer.context': '跨网盘文件管理',
    'page.sync.context': '同步、复制与双向同步',
    'page.migration.context': '跨云端数据迁移',
    'page.scheduler.context': '浏览器常驻调度',
    'page.transfers.context': '实时作业与带宽',
    'page.mounts.context': '本地 VFS 挂载',
    'page.logs.context': '控制台 API 活动记录',
    'page.settings.context': '连接、安全与偏好',
  },
  'en-US': {
    'app.name': 'Rclone Cloud Commander',
    'app.shortName': 'RCC',
    'app.tagline': 'Cloud storage console',
    'nav.main': 'Workspace',
    'nav.dashboard': 'Dashboard',
    'nav.remotes': 'Remotes',
    'nav.explorer': 'File explorer',
    'nav.sync': 'Sync tasks',
    'nav.migration': 'Cloud migration',
    'nav.scheduler': 'Schedules',
    'nav.transfers': 'Transfers',
    'nav.mounts': 'Mounts',
    'nav.logs': 'App logs',
    'nav.settings': 'Settings',
    'header.search': 'Search this page',
    'header.notifications': 'Notifications',
    'header.lightTheme': 'Switch to light theme',
    'header.darkTheme': 'Switch to dark theme',
    'header.openNavigation': 'Open navigation',
    'header.expandSidebar': 'Expand sidebar',
    'header.collapseSidebar': 'Collapse sidebar',
    'header.connected': 'Rclone connected',
    'header.disconnected': 'Rclone disconnected',
    'header.checking': 'Checking connection',
    'common.add': 'Add',
    'common.create': 'Create',
    'common.edit': 'Edit',
    'common.delete': 'Delete',
    'common.cancel': 'Cancel',
    'common.confirm': 'Confirm',
    'common.close': 'Close',
    'common.save': 'Save',
    'common.refresh': 'Refresh',
    'common.retry': 'Retry',
    'common.search': 'Search',
    'common.loading': 'Loading...',
    'common.empty': 'No data',
    'common.unavailable': 'Unavailable',
    'common.pageUnavailable': 'Page unavailable',
    'common.offline': 'Offline',
    'common.online': 'Online',
    'common.demo': 'Demo data',
    'common.settings': 'Open settings',
    'status.running': 'Running',
    'status.queued': 'Queued',
    'status.completed': 'Completed',
    'status.failed': 'Failed',
    'status.stopped': 'Stopped',
    'status.enabled': 'Enabled',
    'status.disabled': 'Disabled',
    'toast.success': 'Success',
    'toast.error': 'Operation failed',
    'toast.warning': 'Attention',
    'toast.info': 'Information',
    'page.dashboard.context': 'Runtime and storage overview',
    'page.remotes.context': 'Remote connections and capacity',
    'page.explorer.context': 'Cross-remote file management',
    'page.sync.context': 'Sync, copy and bisync',
    'page.migration.context': 'Cross-cloud data migration',
    'page.scheduler.context': 'Browser-resident scheduling',
    'page.transfers.context': 'Live jobs and bandwidth',
    'page.mounts.context': 'Local VFS mounts',
    'page.logs.context': 'Console API activity',
    'page.settings.context': 'Connection, security and preferences',
  },
};

let activeLocale = 'zh-CN';

export function normalizeLocale(locale) {
  return String(locale || '').toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US';
}

export function setLocale(locale, { notify = true } = {}) {
  activeLocale = normalizeLocale(locale);
  document.documentElement.lang = activeLocale;
  if (notify) window.dispatchEvent(new CustomEvent('i18n:change', { detail: { locale: activeLocale } }));
  return activeLocale;
}

export function getLocale() {
  return activeLocale;
}

export function t(key, params = {}) {
  let value = dictionaries[activeLocale]?.[key] ?? dictionaries['zh-CN']?.[key] ?? key;
  if (typeof params !== 'object' || params === null) return value;
  for (const [name, replacement] of Object.entries(params)) {
    value = value.replaceAll(`{${name}}`, String(replacement));
  }
  return value;
}

export function addTranslations(locale, translations) {
  const normalized = normalizeLocale(locale);
  dictionaries[normalized] = { ...dictionaries[normalized], ...translations };
}
