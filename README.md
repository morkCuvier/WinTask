# WinTask

Windows 桌面任务挂件 + 完整管理窗口（Tauri 2 + Vue 3 + TypeScript + Fastify 5 + Drizzle ORM + PostgreSQL）。

- 当前进度：**M0~M5 已完成**——后端 7 个接口（16 个测试）、桌面端 Vue 3 双窗口界面（29 个前端单测）、Rust/Tauri 完整壳层（11 个 Rust 单测，设置持久化、API 自动拉起与 Job Object 回收、托盘、WorkerW/Progman/SHELLDLL_DefView 挂靠、默认定位与发布配置校验、日志）、NSIS 安装包构建与安装/卸载/发布运行验证均已通过（已在 Windows 11 26H2 完成核心功能与桌面挂靠回归；Explorer 重启、托盘真实点击、多屏/混合 DPI 切换等人工项待现场复核）
- 内部设计、验收记录与使用手册仅保留在本地，不随本仓库发布

## 目录结构

```text
WinTask/
├── apps/
│   ├── api/                 # Fastify 5 + Drizzle + PostgreSQL 后端
│   └── desktop/             # Tauri 2 + Vue 3 + Vite + Element Plus + Pinia
├── packages/
│   └── shared/              # @wintask/shared：zod 契约 + TS 类型（前后端唯一来源）
├── pnpm-workspace.yaml
├── package.json
└── pnpm-lock.yaml
```

## 环境要求

| 依赖 | 要求 / 本机实测 |
|---|---|
| 系统 | Windows 10 22H2（Build 19045）及以上，x64；本轮已在 Windows 11 26H2（Build 26300.10251）回归 |
| Node.js | 22+（实测 v24.19.0） |
| pnpm | 12.x（实测 12.31.0） |
| Rust | rustup + stable MSVC 工具链（实测 1.101.0） |
| Visual Studio | 「使用 C++ 的桌面开发」工作负载 + Windows SDK（Windows 11 实测 VS Professional 2026 22.12.0 / SDK 10.0.26100.0） |
| PostgreSQL | 18.6（服务运行中） |
| WebView2 Runtime | Windows 10 1803+ 自带（Windows 11 26H2 实测 159.0.4402.78） |

## 首次配置

```powershell
cd D:\path\to\WinTask
pnpm install
```

创建数据库（只需一次；使用本机 PostgreSQL 管理员账号）：

```sql
CREATE DATABASE wintask;
CREATE DATABASE wintask_test;
```

配置后端环境变量（真实密码不要提交）：

```powershell
cd apps\api
Copy-Item .env.example .env
# 编辑 .env，把 <password> 替换为本机 postgres 密码：
# DATABASE_URL=postgres://postgres:<password>@localhost:5432/wintask
# TEST_DATABASE_URL=postgres://postgres:<password>@localhost:5432/wintask_test
```

## 常用命令

在项目根 `WinTask/` 下执行：

```powershell
pnpm dev:api        # 启动后端（先自动迁移，再监听 http://127.0.0.1:5080；/api/health、/docs）
pnpm dev:desktop    # 启动桌面端（pnpm tauri dev；M4 完整壳层，会自动探测并拉起本地 API）
pnpm typecheck      # 全 workspace TypeScript 类型检查（API + 桌面端含测试）
pnpm test           # 全部 TS 测试（API 16 个 + 桌面端 29 个，共 45 个）
pnpm build          # 构建 API（tsc → apps/api/dist）与桌面端前端（vite → apps/desktop/dist）
```

后端单独命令（`apps/api`）：

```powershell
pnpm --filter @wintask/api dev          # node --import tsx src/server.ts（dotenv 读取 .env）
pnpm --filter @wintask/api build        # tsc -p tsconfig.build.json
pnpm --filter @wintask/api start        # node dist/server.js
pnpm --filter @wintask/api test         # vitest run
pnpm --filter @wintask/api db:generate  # 修改 src/db/schema.ts 后生成迁移到 apps/api/drizzle/
pnpm --filter @wintask/api db:migrate   # drizzle-kit migrate 应用迁移（API 启动时也会自动迁移）
```

桌面端打包（M5，输出 NSIS 安装包）：

```powershell
pnpm --filter @wintask/desktop tauri build
# 产物：apps/desktop/src-tauri/target/release/bundle/nsis/WinTask_0.1.0_x64-setup.exe
# 首次构建需要联网下载 NSIS 工具链（本机已缓存）；beforeBuildCommand 会自动执行
# 根构建 + apps/desktop/scripts/prepare-api-resources.mjs 准备 resources/api
```

安装与首次运行：

- 安装包为按当前用户安装（无需管理员），默认安装到 `%LOCALAPPDATA%\WinTask`。
- 目标机需安装 Node.js 22+，并运行 PostgreSQL、提前创建 `wintask` 数据库。
- 首次运行会在 `%APPDATA%\com.wintask.app\api.env` 生成模板并提示填写 `DATABASE_URL`；填写后点击「重试」或重启应用，应用会自动拉起随包 API（资源目录 `api/` 含 `dist`、生产 `node_modules`、`drizzle` 与 `api.env.example`，不包含 `.env`）。
- 卸载：运行安装目录下的 `uninstall.exe`（支持静默 `/S`）。
- 构建脚本细节：`prepare:api` 使用 `pnpm deploy --prod --offline --config.node-linker=hoisted` 生成无 Junction 的独立 `node_modules`，并把 `@wintask/shared` 编译为 JS（Node 不支持对 `node_modules` 下的 TS 源码做类型剥离）。

> 说明：`apps/desktop` 已完成 M3 界面与 M4 Rust/Tauri 壳层；`packages/shared` 包含完整任务契约；后端 M1+M2 已完成全部 7 个接口并通过 16 个自动化测试。Rust 壳层位于 `apps/desktop/src-tauri/src/{settings,api_launcher,commands,tray,desktop_host,logging}.rs`，`cargo test` 当前 11 个单测通过。

## 桌面端 Rust 壳层（M4）

- `settings.rs`：`settings.json`（camelCase）持久化、损坏 JSON 备份 `.bak`、`apiBaseUrl` 仅允许回环 HTTP 并规范化。
- `api_launcher.rs`：single-flight `ensure_api`；`/api/health` 800ms 探测；Node 22+ 检查；开发构建拉起 `node --import tsx src/server.ts`；轮询 200ms × 40 次；`api.log` 5MB 轮转；Windows Job Object（`KILL_ON_JOB_CLOSE`）防孤儿；外部已有 API 复用且不关闭；发布构建分支支持 `api.env` 模板复制与 `ENV_FILE`/`MIGRATIONS_DIR`。
- `desktop_host.rs`：桌面图标宿主/视图挂靠，owner 模式（`WS_POPUP` + `WS_EX_TOOLWINDOW`）；隐藏顶层辅助窗口接收 `TaskbarCreated` / `WM_DISPLAYCHANGE`；Explorer 重启后以新 label `widget2…` 重建挂件；主屏右上角默认定位与越界归位。Windows 11 24H2+（build ≥ 26100）的 `Progman` 直接包含 `SHELLDLL_DefView` 与背景 `WorkerW`：实测挂到 `Progman` 时挂件可见、命中测试指向 WebView2，但真实鼠标事件不会送达；改为挂到 `SHELLDLL_DefView` 后真实点击/输入/拖拽恢复正常，旧系统保持挂原顶层宿主。置顶/桌面层往返切换正常。
- `tray.rs`：托盘 tooltip「任务管理」，菜单「显示/隐藏挂件 / 打开完整窗口 / 退出」，左键打开管理窗口。
- `commands.rs`：`get_settings`、`set_locked`、`set_topmost`、`set_autostart`（与系统实际状态同步）、`get_desktop_state`、`get_widget_label`、`show_manager`、`toggle_widget`、`ensure_api`、`exit_app`；管理窗口关闭拦截为隐藏并发出 `manager-hidden`，挂件关闭在退出前一律拦截。
- `logging.rs`：`wintask.log` 5MB × 3 份轮转；不记录任务正文与数据库密码。
- 运行期文件：设置 `%APPDATA%\com.wintask.app\settings.json`；日志 `%LOCALAPPDATA%\com.wintask.app\logs\wintask.log` 与 `api.log`。
- Windows 11 26H2（Build 26300.10251）回归记录（2026-12-28）：Progman 挂靠、置顶/桌面层往返、快速添加/勾选/取消/编辑/删除/搜索、跨窗口同步、管理窗口关闭隐藏、锁定位置、自启动同步、单实例、第二实例唤醒、API 自动拉起与退出回收已通过；NSIS 重新打包并完成静默安装/卸载、发布模式首次运行 `api.env` 模板、仅填 `DATABASE_URL` 自动拉起随包 API、无窗口状态默认右上角定位、强杀进程后的 Job Object 回收、挂件显隐切换验证；修复了无窗口状态时未使用主屏右上角默认定位（首次启动落在系统级联位置）以及发布版仅填 `DATABASE_URL` 时被 `TEST_DATABASE_URL` 的 `<password>` 占位符阻塞两个问题；并在真实鼠标回归（Win32 `WindowFromPoint`/`SendInput` + CDP 事件监听）中发现 Win11 26H2 下挂在 `Progman` 的挂件虽可见且命中测试指向其 WebView2，但真实鼠标事件不会送达（仅 CDP 注入的 DOM 点击有效），修复为 Win11 24H2+ 挂到 `SHELLDLL_DefView`（旧系统保留原宿主），真实点击/输入框聚焦/解锁/拖拽/锁定与置顶往返均复测通过。Explorer 重启、托盘真实点击、多屏/混合 DPI 切换未在本次回归中执行，仍待现场人工复核。
- 真实运行已验证：Tauri 启动时自动拉起 API（`owned=true`，health 200 后挂件加载）；强制结束 `wintask.exe` 后 Job Object 自动回收 API 子进程（无孤儿、5080 释放）；外部已运行 API 被复用（`owned=false`）且应用退出后仍存活；菜单置顶开关 detach/reattach 往返并在菜单显示「置顶悬浮 / 桌面层」；锁定与设置重启后保持；正常退出回收自有进程并写日志。

## 桌面端（M3）

- 入口：`src/main.ts` 启动先 `initApiBaseUrl()`（`invoke('get_settings')`）再挂载；`App.vue` 按 `getCurrentWindow().label` 分流 `widget*` / `manager`。
- API 客户端：`src/api/client.ts`（10s 超时、外部 `AbortSignal` 手动联动、ProblemDetails → `ApiError`、204）、`src/api/tasks.ts`（`@wintask/shared` 类型）。
- 状态：Pinia Setup Stores `widgetStore`（`ensure_api` → 未完成前 50 条、快速添加、乐观勾选回滚、定向通知、请求取消/序号）与 `managerStore`（懒加载、隐藏置脏、300ms 搜索防抖、分页与页码收敛、CRUD 后刷新与定向通知）。
- 视图/组件：`WidgetView`、`ManagerView` 及 `TaskRow`、`TaskEditDialog`、`ConfirmDialog`、`WidgetMenu`、`StatusTag`、`PriorityDot`、`ErrorBar`；`useTasksChanged` 通过 `emitTo` 只定向另一个窗口，目标为挂件时先取 `get_widget_label`。
- 事件：`tasks-changed`、`widget-shown`、`manager-shown`、`manager-hidden`；`clawdcursor` + WebView2 CDP 已完成真实窗口 UI 冒烟（挂件加载/快速添加/勾选、管理窗口懒加载/新建/搜索/删除、跨窗口同步、菜单置顶状态切换）。

## 当前 API（M1 + M2，后端已完成）

- 迁移文件位于 `apps/api/drizzle/`；API 启动时自动执行迁移，也可用 `pnpm --filter @wintask/api db:migrate` 手动应用。
- 已实现：
  - `GET /api/health`（不查数据库）
  - `GET /api/tasks`（`status` 可重复传、`q` 搜索、`page`、`pageSize`；固定排序与分页）
  - `GET /api/tasks/:id`
  - `POST /api/tasks`（201 + `Location`；默认 `Todo`/`Medium`/`previousStatus: null`；`description` trim 后为空落库 `NULL`）
  - `PUT /api/tasks/:id`（事务内 `SELECT ... FOR UPDATE` 后全量更新；`previousStatus` 按状态流转规则维护）
  - `PATCH /api/tasks/:id/status`（单条原子 `UPDATE ... CASE` 维护 `previous_status`）
  - `DELETE /api/tasks/:id`（204 空 body；不存在 404）
- 状态流转：非 Done → Done 记录原状态；Done → Done 保持；Done → 非 Done 清空；新建即 Done 为 `null`；客户端取消完成时取 `previousStatus ?? 'Todo'`。
- 所有写接口的 `updated_at` 由数据库 `now()` 维护；校验失败/404/500 统一返回 `application/problem+json` 的 ProblemDetails；开发环境 Swagger UI 位于 `/docs`。

## 测试说明

- 测试框架：Vitest。
- 后端：`apps/api` 使用 `fastify.inject()`（不监听端口），测试库为 `wintask_test`（`TEST_DATABASE_URL`）；`test/setup.ts` 强制切到测试库，禁止连接 `wintask`；`beforeAll` 调用 `runMigrations()`，`beforeEach` 执行 `TRUNCATE tasks RESTART IDENTITY`。
- 后端 16 个测试覆盖 T-01~T-16：`/api/health`、POST 默认值/显式字段/只读 `previousStatus`/字段边界与非法值/空描述归一化、列表固定排序与 tiebreaker/多值与单值 status/搜索大小写与 `%` `_` 转义/分页、GET 单条与 404、PUT 全字段更新与 `updatedAt` 严格递增及 400/404、PUT 与 PATCH 状态流转一致、PATCH 全状态流转与 400/404、DELETE 204 后再 GET/DELETE 404、ProblemDetails 错误格式、CORS、数据库 `previous_status` 不变式。
- 桌面端 29 个测试（`apps/desktop`，happy-dom，`pnpm --filter @wintask/desktop test`）覆盖前端单测：`utils/date` 本地日期/逾期/临期/跨年/格式化边界（7）；`api/client` 基址、超时、外部取消、网络失败、ProblemDetails、204（5）；`widgetStore` 初始化等待 ensure_api、快速添加、乐观勾选回滚、自身事件忽略、删除 404（9）；`managerStore` 懒加载、隐藏置脏、页码收敛、afterCreated/afterEdited、取消静默、300ms 防抖、定向通知（8）。
- Rust 11 个测试（`apps/desktop/src-tauri`，`cargo test`）：`settings.rs` 默认值与 camelCase 序列化、回环 API 地址校验/规范化、损坏 JSON 备份 `.bak` 回默认、非法 `apiBaseUrl` 回落与保存往返；`api_launcher.rs` health JSON 严格校验、Node 主版本解析、回环 URL/端口提取、发布版 `DATABASE_URL` 校验（不被测试库占位符阻塞）；`desktop_host.rs` 窗口状态文件识别（完整 / 缺失 / 损坏 / 无 `widget` / 字段不完整）、Win11 24H2+ 挂靠目标选择（`SHELLDLL_DefView` 与旧宿主回退）。
- 质量门禁：`cargo fmt --check`、`cargo clippy --all-targets --all-features -- -D warnings`、`cargo test`。

## 数据备份（当前阶段手动）

```powershell
# 手动备份（示例；按本机 psql/pg_dump 路径调整，并确保 PATH 可找到 pg_dump）
pg_dump -U postgres -h localhost -d wintask -f wintask-backup.sql
```

本期不做自动备份；恢复前请确认目标库。

## 日志与排障

- 手动运行 API（`pnpm dev:api`）日志输出到控制台；通过桌面端拉起时，pino 输出写入 `%LOCALAPPDATA%\com.wintask.app\logs\api.log`（5MB 轮转 1 份）。
- 桌面壳层日志写入 `%LOCALAPPDATA%\com.wintask.app\logs\wintask.log`（5MB 保留 3 份）；设置文件位于 `%APPDATA%\com.wintask.app\settings.json`。
- `.env`、`api.env` 和数据库密码不得写入文档或提交到 Git。

## 相关文档

- 内部设计、验收记录与使用手册仅保留在本地，不随本仓库发布。
