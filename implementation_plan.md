# Rclone Cloud Commander — 高级云存储管理 Web UI

一个基于 Rclone RC API 的现代化、全功能云存储管理 Web 界面，采用顶级 UI/UX 设计，提供类似 MultCloud / CloudHQ 的专业体验。

## 项目概述

**技术栈**: 纯 HTML + CSS + JavaScript (单页应用，无框架依赖)
**后端通信**: Rclone RC API (HTTP POST JSON)
**设计语言**: 暗色主题 + 玻璃拟态 + 渐变色 + 微动画
**部署方式**: 作为 rclone 的自定义 Web GUI 使用 (`--rc-files`)

> [!IMPORTANT]
> Production deployment must keep rclone RC authenticated and bound to loopback only. Serve the UI and API through the same HTTPS origin, for example with Caddy reverse-proxying to `127.0.0.1`. Do not use `--rc-no-auth` or `--rc-allow-origin="*"`.

## 核心功能模块 (10 大模块)

### 模块 1: 🏠 仪表板 Dashboard
实时系统概览，一目了然掌握所有云盘状态

- **存储空间概览卡片** — 每个网盘的已用/总容量，环形进度图
- **活动传输监控** — 实时传输速度、进度条、ETA
- **系统状态指标** — CPU、内存、带宽使用率
- **快速操作入口** — 新建同步、新增网盘、文件浏览等快捷按钮
- **最近活动时间线** — 最近的操作记录流
- **Rclone 版本信息** — 显示当前 rclone 版本和系统信息

### 模块 2: ☁️ 网盘管理 Remotes Manager
完整的 CRUD 操作管理所有云存储后端

- **网盘列表** — 卡片式展示所有已配置的 remotes，显示类型图标、存储空间
- **新增网盘** — 向导式表单，支持 70+ 存储后端（Google Drive, OneDrive, S3, Dropbox 等）
- **编辑网盘** — 修改现有网盘配置参数
- **删除网盘** — 确认删除对话框
- **连接测试** — 一键测试网盘连接是否正常
- **存储空间查看** — 调用 `operations/about` 查看剩余容量
- **支持的类型浏览器** — 从 `config/providers` 获取完整的支持列表

### 模块 3: 📁 文件浏览器 File Explorer
双面板文件管理器，支持跨网盘操作

- **双面板布局** — 左右面板分别浏览不同网盘/路径
- **面包屑导航** — 可点击的路径层级导航
- **文件/文件夹列表** — 支持列表视图和网格视图切换
- **右键菜单** — 复制、移动、删除、重命名、下载、公开链接
- **文件上传** — 拖拽上传 + 按钮上传
- **创建文件夹** — 在任意远程创建目录
- **文件搜索** — 按名称搜索当前目录
- **排序功能** — 按名称、大小、修改时间排序
- **文件详情面板** — 侧边栏显示选中文件的详细信息

### 模块 4: 🔄 同步任务 Sync Tasks
管理单向同步和双向同步任务

- **创建同步任务** — 选择源/目标远程和路径
- **同步模式选择**:
  - `sync/sync` — 单向同步（使目标与源一致）
  - `sync/copy` — 仅复制新文件到目标
  - `sync/move` — 移动文件到目标
  - `sync/bisync` — 双向同步
- **过滤规则配置** — 包含/排除特定文件模式
- **实时进度监控** — 当前文件、总进度、速度、ETA
- **任务历史** — 已完成同步任务的历史记录
- **带宽限制** — 对单个任务设置限速

### 模块 5: 🚀 云盘迁移 Cloud Migration
一键在不同云存储之间迁移数据

- **迁移向导** — 分步引导选择源和目标
- **选择源网盘与路径** — 树形结构选择
- **选择目标网盘与路径** — 树形结构选择
- **迁移模式** — 复制迁移（保留源文件）/ 移动迁移（删除源文件）
- **迁移预检** — 估算数据量和预计时间
- **实时进度追踪** — 当前文件、进度百分比、速度
- **迁移日志** — 详细记录迁移过程中的每个操作

### 模块 6: ⏰ 定时任务 Scheduled Tasks
基于 Cron 表达式的任务调度系统

- **任务列表** — 所有定时任务概览
- **创建定时任务** — 表单式创建
  - 任务名称和描述
  - 操作类型：同步 / 复制 / 移动 / 清理
  - 源和目标配置
  - Cron 表达式设置 (可视化选择器)
  - 过滤规则
- **任务状态** — 启用/禁用切换
- **下次执行时间** — 显示倒计时
- **执行历史** — 每次执行的状态和日志
- **手动触发** — 立即执行按钮

> [!NOTE]
> 定时任务功能在前端使用 `setInterval` + Cron 表达式解析实现。对于生产环境，建议搭配系统 crontab 或 Task Scheduler 使用。前端调度适合浏览器持续运行的场景。

### 模块 7: 📊 传输监控 Transfer Monitor
实时监控所有正在进行的传输操作

- **活动任务面板** — 所有进行中的 jobs 列表
- **传输进度详情** — 每个文件的进度条、速度、ETA
- **全局速度图表** — 实时带宽使用折线图
- **传输历史** — 已完成传输的记录
- **暂停/恢复/取消** — 任务控制操作
- **带宽限制控制** — 全局和单任务限速滑块
- **错误和警告** — 失败文件列表和重试选项

### 模块 8: 💾 挂载管理 Mount Manager
将远程存储挂载为本地驱动器

- **当前挂载列表** — 显示所有活动挂载点
- **创建新挂载** — 选择远程 + 本地挂载点 + VFS 缓存选项
- **卸载** — 一键卸载
- **VFS 缓存统计** — 缓存大小、命中率
- **挂载类型** — 支持的挂载类型列表

### 模块 9: 📋 日志查看器 Log Viewer
实时日志流和历史日志查询

- **实时日志流** — WebSocket 式实时日志输出
- **日志级别筛选** — DEBUG / INFO / NOTICE / ERROR
- **日志搜索** — 全文搜索
- **日志导出** — 下载日志文件
- **自动滚动** — 跟随最新日志

### 模块 10: ⚙️ 系统设置 Settings
全局配置和偏好设置

- **Rclone 连接设置** — API 地址、认证信息
- **全局带宽限制** — 上传/下载限速
- **主题切换** — 暗色/亮色主题
- **语言切换** — 中文/英文
- **配置文件编辑器** — 直接编辑 rclone.conf
- **关于页面** — 版本信息、系统状态

---

## UI/UX 设计规范

### 色彩方案 (暗色主题)
```
背景主色: #0a0e1a (深太空蓝)
面板背景: rgba(15, 23, 42, 0.8) (半透明深蓝)
卡片背景: rgba(30, 41, 59, 0.6) (玻璃拟态)
主强调色: #6366f1 → #8b5cf6 (靛蓝到紫色渐变)
成功色: #10b981 (翠绿)
警告色: #f59e0b (琥珀)
错误色: #ef4444 (珊瑚红)
信息色: #3b82f6 (天蓝)
文本主色: #f1f5f9
文本次色: #94a3b8
边框色: rgba(148, 163, 184, 0.1)
```

### 字体
- 主字体: `Inter` (Google Fonts)
- 代码字体: `JetBrains Mono` (Google Fonts)
- 中文: `Noto Sans SC`

### 设计特色
- **玻璃拟态 (Glassmorphism)** — 面板和卡片使用 `backdrop-filter: blur()`
- **渐变边框** — 关键元素的彩色发光边框
- **微动画** — 平滑过渡、悬停缩放、加载骨架屏
- **响应式** — 支持 1024px+ 桌面设备
- **图标** — 使用 Lucide Icons (SVG inline)

---

## 项目文件结构

```
rclone-web-ui/
├── index.html          # 主 HTML 入口 (SPA)
├── css/
│   ├── variables.css   # CSS 变量、主题定义
│   ├── base.css        # 重置样式、基础排版
│   ├── layout.css      # 侧边栏、面板布局
│   ├── components.css  # 通用组件样式 (按钮、卡片、模态框等)
│   └── pages.css       # 各页面特定样式
├── js/
│   ├── app.js          # 应用入口、路由
│   ├── api.js          # Rclone RC API 封装
│   ├── state.js        # 全局状态管理
│   ├── router.js       # SPA 路由
│   ├── i18n.js         # 国际化
│   ├── utils.js        # 工具函数
│   ├── components/
│   │   ├── sidebar.js      # 侧边栏导航
│   │   ├── header.js       # 顶部栏
│   │   ├── modal.js        # 模态框
│   │   ├── toast.js        # 通知提示
│   │   ├── progress.js     # 进度条组件
│   │   ├── chart.js        # 图表组件 (纯 Canvas)
│   │   └── cron-picker.js  # Cron 表达式可视化选择器
│   └── pages/
│       ├── dashboard.js     # 仪表板
│       ├── remotes.js       # 网盘管理
│       ├── explorer.js      # 文件浏览器
│       ├── sync.js          # 同步任务
│       ├── migration.js     # 云盘迁移
│       ├── scheduler.js     # 定时任务
│       ├── transfers.js     # 传输监控
│       ├── mounts.js        # 挂载管理
│       ├── logs.js          # 日志查看器
│       └── settings.js      # 系统设置
└── assets/
    └── icons/               # 云服务商图标 (SVG)
```

---

## Rclone RC API 映射

| 功能 | API 端点 | 方法 |
|:---|:---|:---|
| 列出所有网盘 | `config/listremotes` | POST |
| 获取网盘详情 | `config/get` | POST |
| 创建网盘 | `config/create` | POST |
| 更新网盘 | `config/update` | POST |
| 删除网盘 | `config/delete` | POST |
| 获取支持的类型 | `config/providers` | POST |
| 导出配置 | `config/dump` | POST |
| 浏览文件列表 | `operations/list` | POST |
| 创建文件夹 | `operations/mkdir` | POST |
| 删除文件 | `operations/deletefile` | POST |
| 删除文件夹 | `operations/purge` | POST |
| 复制文件 | `operations/copyfile` | POST |
| 移动文件 | `operations/movefile` | POST |
| 获取远程信息 | `operations/about` | POST |
| 获取文件信息 | `operations/stat` | POST |
| 上传文件 | `operations/uploadfile` | POST |
| 获取公开链接 | `operations/publiclink` | POST |
| 同步目录 | `sync/sync` | POST |
| 复制目录 | `sync/copy` | POST |
| 移动目录 | `sync/move` | POST |
| 双向同步 | `sync/bisync` | POST |
| 获取传输统计 | `core/stats` | POST |
| 已完成的传输 | `core/transferred` | POST |
| 设置带宽限制 | `core/bwlimit` | POST |
| 获取版本信息 | `core/version` | POST |
| 获取内存统计 | `core/memstats` | POST |
| 列出运行的任务 | `job/list` | POST |
| 获取任务状态 | `job/status` | POST |
| 停止任务 | `job/stop` | POST |
| 列出挂载 | `mount/listmounts` | POST |
| 创建挂载 | `mount/mount` | POST |
| 卸载 | `mount/unmount` | POST |
| 全部卸载 | `mount/unmountall` | POST |

---

## Proposed Changes

### 基础架构层

#### [NEW] [index.html](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/index.html)
主 HTML 入口文件。包含 SPA 骨架结构：侧边栏、主内容区、模态框容器、Toast 容器。引入所有 CSS 和 JS 文件。内联 Lucide Icons SVG 精灵图。

#### [NEW] [variables.css](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/css/variables.css)
CSS 自定义属性定义：暗色/亮色主题变量、颜色调色板、间距比例尺、圆角、阴影、模糊度、动画时长。

#### [NEW] [base.css](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/css/base.css)
CSS Reset、基础排版、字体引入 (Inter, JetBrains Mono, Noto Sans SC)、全局滚动条样式。

#### [NEW] [layout.css](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/css/layout.css)
应用整体布局：侧边栏固定定位、主内容区自适应、响应式断点。

#### [NEW] [components.css](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/css/components.css)
所有通用 UI 组件样式：按钮、卡片、表格、模态框、下拉菜单、进度条、Toast、徽章、输入框、开关、标签页、骨架屏。

#### [NEW] [pages.css](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/css/pages.css)
各页面独有的样式：仪表板网格、文件浏览器双面板、日志查看器等。

---

### JavaScript 核心层

#### [NEW] [api.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/api.js)
Rclone RC API 客户端封装。统一的 `fetch` wrapper，支持认证、错误处理、超时控制。所有 API 端点的命名方法映射。

#### [NEW] [state.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/state.js)
简单的响应式全局状态管理。基于 `Proxy` 和事件发射器模式。管理：当前路由、网盘列表、传输状态、设置偏好、定时任务列表。

#### [NEW] [router.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/router.js)
Hash-based SPA 路由。注册路由与页面渲染函数。支持路由参数和导航守卫。

#### [NEW] [i18n.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/i18n.js)
国际化模块。中/英文语言包。`t('key')` 翻译函数。自动检测浏览器语言。

#### [NEW] [utils.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/utils.js)
工具函数：文件大小格式化、时间格式化、Cron 表达式解析、防抖/节流、DOM 帮助函数。

#### [NEW] [app.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/app.js)
应用入口。初始化路由、加载设置、渲染侧边栏、启动定时轮询（stats 等）。

---

### 组件层

#### [NEW] [sidebar.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/components/sidebar.js)
侧边栏导航组件。Logo、导航菜单项（带图标和活跃指示器）、折叠/展开功能。

#### [NEW] [header.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/components/header.js)
顶部栏组件。页面标题、搜索框、通知铃铛、连接状态指示器、设置快捷按钮。

#### [NEW] [modal.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/components/modal.js)
模态框组件系统。支持不同尺寸、确认对话框、表单对话框。带遮罩动画。

#### [NEW] [toast.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/components/toast.js)
Toast 通知组件。成功/错误/警告/信息四种类型。堆叠显示、自动消失。

#### [NEW] [progress.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/components/progress.js)
进度条组件。线性进度条、环形进度指示器、带标签的进度条。

#### [NEW] [chart.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/components/chart.js)
轻量级图表组件 (纯 Canvas 实现)。折线图（带宽监控）、环形图（存储空间）、柱状图。

#### [NEW] [cron-picker.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/components/cron-picker.js)
Cron 表达式可视化选择器。支持：每分钟/每小时/每天/每周/每月/自定义。实时预览下次执行时间。

---

### 页面层

#### [NEW] [dashboard.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/dashboard.js)
仪表板页面。网格布局展示：存储概览卡片、活动传输、系统状态、快速操作、最近活动流。定时轮询 `core/stats` 和 `core/memstats`。

#### [NEW] [remotes.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/remotes.js)
网盘管理页面。卡片网格展示所有 remotes。新增/编辑表单模态框（基于 provider 动态生成表单字段）。连接测试、存储空间查询。

#### [NEW] [explorer.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/explorer.js)
文件浏览器页面。双面板布局、面包屑导航、文件列表/网格切换、右键菜单、拖拽操作、文件上传。

#### [NEW] [sync.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/sync.js)
同步任务页面。创建同步任务表单、任务列表、进度监控、历史记录。

#### [NEW] [migration.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/migration.js)
云盘迁移页面。分步向导 UI (Step Wizard)、源/目标选择、迁移模式、进度追踪。

#### [NEW] [scheduler.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/scheduler.js)
定时任务页面。任务列表表格、Cron 选择器集成、启用/禁用开关、执行历史。

#### [NEW] [transfers.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/transfers.js)
传输监控页面。活动任务列表、全局速度图表、传输历史、带宽控制滑块。

#### [NEW] [mounts.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/mounts.js)
挂载管理页面。当前挂载列表、创建/卸载操作、VFS 统计信息。

#### [NEW] [logs.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/logs.js)
日志查看器页面。终端风格的日志显示、级别筛选、搜索、自动滚动。

#### [NEW] [settings.js](file:///C:/Users/T/.gemini/antigravity/scratch/rclone-web-ui/js/pages/settings.js)
设置页面。API 连接配置、全局带宽、主题切换、语言切换、配置文件编辑器。

---

## Open Questions

> [!IMPORTANT]
> **API 地址配置**: 默认连接 `http://localhost:5572`。是否需要支持用户在界面中自定义 API 地址和认证信息？（当前计划已包含此功能在 Settings 页面中）

> [!IMPORTANT]
> **定时任务持久化**: 前端的定时任务配置将使用 `localStorage` 持久化。这意味着清除浏览器数据会丢失定时任务。是否可以接受？还是需要后端存储方案？

## Verification Plan

### Manual Verification
1. 启动 rclone: `bash install.sh --domain rcc.example.com --caddy`
2. 在浏览器中打开 `index.html` 或通过 Live Server 启动
3. 逐一验证所有 10 个功能模块
4. 测试暗色/亮色主题切换
5. 测试中/英文切换
6. 在 Chrome / Firefox / Edge 中测试兼容性
