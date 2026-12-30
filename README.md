# WinTask
Windows 桌面任务挂件 + 完整管理窗口（Tauri 2 + Vue 3 + TypeScript + Fastify 5 + Drizzle ORM + SQLite），并可通过 OpenCode 插件展示/管理 OpenCode 执行中的任务。

- 当前进度：**M0~M5 已完成**——后端 7 个公共接口 + 任务工作内容记录 + 同会话多任务 + 起始/预计截止/实际完成日期 + 项目筛选 + 总结查重写入（47 个测试）、桌面端 Vue 3 双窗口界面（32 个前端单测，含项目筛选、按需批量删除、完成态样式、预计截止与实际完成日期列）、OpenCode V2 桥接插件（12 个单测，不实时同步；`wintask_*` 任务工具 + 手动 `/wintask-summary` 整会话按工作项总结查重补全）、通用 MCP 服务（5 个单测，stdio，任意支持 MCP 的客户端可接入）、Rust/Tauri 完整壳层（11 个 Rust 单测，设置持久化、内置 Node 运行时与 API 自动拉起及 Job Object 回收、自动端口选择、托盘、WorkerW/Progman/SHELLDLL_DefView 挂靠、默认定位与发布配置校验、日志）、NSIS 安装包构建与安装/卸载/发布运行验证均已通过（已在 Windows 11 26H2 完成核心功能与桌面挂靠回归；Explorer 重启、托盘真实点击、多屏/混合 DPI 切换等人工项待现场复核）
- 数据库与运行环境已完成 SQLite 化与零配置改造：目标机不再需要安装 Node.js / PostgreSQL，也无需首次填写配置；数据文件与自动备份保存在用户数据目录
- OpenCode 集成已落地：不再实时自动同步会话；只有手动执行 `/wintask-summary`（或在已有任务的记录弹窗点「生成会话总结」）时，才把会话成果按工作项查重后写入 WinTask——重复内容跳过、不完整内容只补缺失字段、新工作项创建任务（标题统一带项目名前缀并带独立项目字段，可在管理窗口按项目筛选、按需进入批量删除）；任务下记录“工作内容记录”（实现 + 方式 + 文件/工具，支持手动新增/编辑/删除/拆分为新任务），模型也可通过 `wintask_list_tasks` / `wintask_start_task` / `wintask_complete_task` 操作 WinTask 任务
- 内部设计、验收记录与使用手册仅保留在本地，不随本仓库发布

## 目录结构

```text
WinTask/
├── apps/
│   ├── api/                 # Fastify 5 + Drizzle + SQLite 后端
│   └── desktop/             # Tauri 2 + Vue 3 + Vite + Element Plus + Pinia
├── packages/
│   ├── shared/              # @wintask/shared：zod 契约 + TS 类型（前后端唯一来源）
│   ├── opencode-plugin/     # @wintask/opencode-plugin：OpenCode V2 桥接插件（零依赖 ESM）
│   └── wintask-mcp/         # @wintask/mcp：通用 stdio MCP 服务（零依赖，供各客户端接入）
├── scripts/                 # 仓库级脚本（collect-release.mjs：收集安装包到 release/）
├── release/                 # 发布产物（随仓库提交）：WinTask_0.1.0_x64-setup.exe
├── docs/                    # 本地内部设计/计划文档（不提交）
├── installSys/              # 本机安装目录示例（本地目录，不提交）
├── pnpm-workspace.yaml
├── package.json
├── rust-toolchain.toml
└── pnpm-lock.yaml
```

## 环境要求

### 运行环境（安装包目标机）

| 依赖 | 要求 / 本机实测 |
|---|---|
| 系统 | Windows 10 22H2（Build 19045）及以上，x64；本轮已在 Windows 11 26H2（Build 26300.10251）回归 |
| WebView2 Runtime | Windows 10 1803+ 自带（Windows 11 26H2 实测 159.0.4402.78） |

- 不再需要安装 Node.js、PostgreSQL 或创建数据库；安装包已内置运行 API 的 Node 运行时（`api/node.exe`）与 SQLite（`better-sqlite3`）。

### 构建环境

| 依赖 | 要求 / 本机实测 |
|---|---|
| Node.js | 22+（实测 v24.19.0；用于开发/构建，打包时会复制其 `node.exe` 进安装包） |
| pnpm | 12.x（实测 12.31.0；`packageManager` 已声明，建议先 `corepack enable`；受限网络下安装依赖需配置代理） |
| Rust | rustup + stable MSVC 工具链（实测 1.101.0；`rust-toolchain.toml` 固定 stable 与 rustfmt/clippy） |
| Visual Studio | 「使用 C++ 的桌面开发」工作负载 + Windows SDK（Windows 11 实测 VS Professional 2026 22.12.0 / SDK 10.0.26100.0） |
| WebView2 Runtime | Windows 10 1803+ 自带（Windows 11 26H2 实测 159.0.4402.78） |

## 首次配置

```powershell
cd D:\path\to\WinTask
corepack enable
pnpm install
```

不需要创建数据库或填写连接串：后端默认使用 SQLite 文件，开发数据在 `apps/api/data/wintask.db`（已被 `.gitignore` 忽略），首次启动自动建库并迁移。可选在 `apps/api/.env` 覆盖 `HOST`、`PORT`、`DATABASE_FILE`（参考 `.env.example`），不创建也能直接运行。

## 常用命令

在项目根 `WinTask/` 下执行：

```powershell
pnpm dev:api        # 启动后端（先备份已有库并自动迁移，再监听 http://127.0.0.1:5080；/api/health、/docs）
pnpm dev:desktop    # 启动桌面端（pnpm tauri dev；M4 完整壳层，会自动探测并拉起本地 API）
pnpm typecheck      # 全 workspace TypeScript 类型检查（API + 桌面端含测试）
pnpm test           # 全部测试（API 47 个 + 桌面端 32 个 + OpenCode 插件 12 个 + MCP 服务 5 个，共 96 个）
pnpm build          # 构建 API（tsc → apps/api/dist）与桌面端前端（vite → apps/desktop/dist）
pnpm build:installer   # 打包桌面端并把安装包收集到 release/WinTask_0.1.0_x64-setup.exe
pnpm collect:installer # 不重新打包，只把已构建的安装包复制到 release/

# 把 OpenCode 插件安装到全局插件目录（~/.config/opencode/plugins/wintask-bridge）
pnpm --filter @wintask/opencode-plugin sync-plugin
```

后端单独命令（`apps/api`）：

```powershell
pnpm --filter @wintask/api dev          # node --import tsx src/server.ts（dotenv 读取可选 .env）
pnpm --filter @wintask/api build        # tsc -p tsconfig.build.json
pnpm --filter @wintask/api start        # node dist/server.js
pnpm --filter @wintask/api test         # vitest run（内存 SQLite，无需外部数据库）
pnpm --filter @wintask/api db:generate  # 修改 src/db/schema.ts 后生成 SQLite 迁移到 apps/api/drizzle/
pnpm --filter @wintask/api db:migrate   # drizzle-kit migrate 应用迁移（API 启动时也会自动迁移）
```

桌面端打包（M5，输出 NSIS 安装包）：

```powershell
pnpm build:installer
# 产物：release/WinTask_0.1.0_x64-setup.exe（根目录 release/ 下直接可见）
# 等价步骤：pnpm --filter @wintask/desktop tauri build 先生成到
# apps/desktop/src-tauri/target/release/bundle/nsis/，再执行 pnpm collect:installer 复制到 release/
# 首次构建需要联网下载 NSIS 工具链（本机已缓存）；beforeBuildCommand 会自动执行
# 根构建 + apps/desktop/scripts/prepare-api-resources.mjs 准备 resources/api
```

安装与首次运行：

- 安装包为按当前用户安装（无需管理员），默认安装到 `%LOCALAPPDATA%\WinTask`；安装时也可自定义目录（例如本机使用的 `installSys/`）。程序文件放在安装目录，数据位置与安装目录无关。
- 目标机无需安装 Node.js 或 PostgreSQL，也无需首次配置；安装后双击运行即自动拉起随包 API。
- 数据位置：`%APPDATA%\com.wintask.app\wintask.db`；启动备份在 `%APPDATA%\com.wintask.app\backups\`（保留最近 5 份）。升级/卸载不会删除数据库与备份。
- 端口：优先 5080（开发时复用外部 `pnpm dev:api` 的 5080 实例）；被其他程序占用时自动选择空闲回环端口，前端自动获取实际端口，无需手工配置。
- 卸载：运行安装目录下的 `uninstall.exe`（支持静默 `/S`）。
- 构建脚本细节：`prepare:api` 使用 `pnpm deploy --prod --offline --config.node-linker=hoisted` 生成无 Junction 的独立 `node_modules`，复制构建机 `node.exe` 到 `resources/api/`，把 `@wintask/shared` 编译为 JS，并用内置 `node.exe` 实际加载一次 `better-sqlite3` 做冒烟校验。

> 说明：`apps/desktop` 已完成 M3 界面与 M4 Rust/Tauri 壳层；`packages/shared` 包含完整任务契约；后端 M1+M2 已完成全部 7 个公共接口并通过 19 个接口测试 + 5 个启动备份测试 + 15 个桥接测试 + 1 个迁移升级测试 + 2 个工作内容记录接口测试 + 4 个 OpenCode 总结请求工具测试 + 1 个请求总结接口测试。Rust 壳层位于 `apps/desktop/src-tauri/src/{settings,api_launcher,commands,tray,desktop_host,logging}.rs`，`cargo test` 当前 11 个单测通过。

## OpenCode 集成（任务面板 + 任务工具）

- 插件源码在 `packages/opencode-plugin/`（OpenCode V2 `Plugin.define` 风格，纯 ESM 无依赖）；执行 `pnpm --filter @wintask/opencode-plugin sync-plugin` 复制到 `~/.config/opencode/plugins/wintask-bridge/`，OpenCode 重新加载配置后生效。
- **不实时同步**：插件不订阅 OpenCode 事件，不自动创建/更新任务、状态、实时说明、标题、项目或执行日志；只有手动执行 `/wintask-summary`（或在已有任务的记录弹窗点「生成会话总结」）时才写入 WinTask。不保存用户提示词原文；历史 OpenCode 任务及其执行日志保留，执行接口仍保留用于兼容。
  - **标题与项目**：写入时任务标题统一带项目前缀——主任务 `项目名 · 会话标题`（会话标题来自 OpenCode 会话信息，缺失时用首个工作项标题），其余工作项 `项目名 · 工作项成果标题`；项目名取会话 location（或插件所在目录）的 basename 写入 `tasks.project`；会话标题与项目只在总结时读取，不做实时修改；旧版占位标题/缺项目的老任务在命中总结时自动补全。
  - 迁移 `0004` 新增 `tasks.project` 并从旧标题的 ` · ` 后缀提取项目名；本机升级时已一次性从 OpenCode 会话列表回填历史任务的会话标题与项目名（不调用模型）。
- **起始日期、预计截止日期与实际完成日期**：任务 DTO 有 `startDate`（起始日期）、`dueDate`（预计截止日期）与 `completedDate`（实际完成日期），均为 `YYYY-MM-DD` 或 `null`。
  - 新建任务默认起始日期为当天（可修改或清空），编辑弹窗「起始日期」与「预计截止日期」并排选择；管理窗口列表显示「起始日期」「预计截止日期」「实际完成日期」，任务记录弹窗顶部显示起始、预计截止与实际完成日期；OpenCode 总结新建/拆出任务、手动拆分任务默认起始日期为当天；旧任务起始日期在迁移 `0003` 中按 `created_at` 的本地日期回填。
  - **实际完成日期（只读，自动维护）**：所有完成入口统一由后端处理（挂件/管理窗口勾选完成、`PATCH /api/tasks/:id/status`、`PUT /api/tasks/:id`、桥接 `complete`/状态更新/`runs/end`、MCP/`wintask_complete_task`、总结新建的已完成任务等）——状态从非 Done 变为 Done 时自动记为服务器本地当天，预计截止日期保持原值；已完成再次完成保留原实际完成日期；取消完成（变为非 Done）清空实际完成日期；新建即 Done 也记为当天。编辑弹窗把状态改为已完成时提示「标记为已完成时，实际完成日期会自动记为当天」。历史已完成任务不回填（`completedDate` 为 `null`）；迁移 `0005` 新增 `completed_date` 列。
- **任务记录（工作内容记录）**：`task_worklogs` 表保存任务的工作内容记录（成果标题、实现了什么、如何实现、涉及文件、使用工具、来源、时间）。管理窗口操作列「记录」打开「任务记录」弹窗：
  - 主体展示工作内容记录时间线，支持手动「新增记录」「编辑」「删除」「拆分为新任务」，也支持 OpenCode `/wintask-summary` 与 MCP 完成摘要写入；拆分记录接口 `POST /api/tasks/:id/worklogs/:worklogId/split` 把该记录移到新任务（继承来源、会话关联、项目、状态与优先级，标题带项目前缀），并同步两条任务的描述；
  - 对 OpenCode 任务提供「生成会话总结」按钮：点击调用 `POST /api/tasks/:id/request-summary` 触发该会话的 `/wintask-summary`（传入当前任务编号），按钮进入“正在生成总结…”并每 2 秒轮询工作内容记录与任务 `updatedAt`（最长 60 秒）；因查重可能不新增记录（只补全或跳过），以任务 `updatedAt` 变化作为完成信号，完成后提示「会话总结已完成」，失败给出错误提示；手动任务不显示该按钮；
  - 最近一次执行失败/中断时在弹窗顶部给出提示；成功/失败/耗时/会话等流水收在底部折叠的「执行日志（排错用）」中，默认收起；
  - 没有工作内容记录时提示可在 OpenCode 执行 `/wintask-summary`、点击「生成会话总结」或手动新增；编辑无描述的 OpenCode 任务时描述框下方会提示可去「记录」生成会话总结或手动填写。
- **手动模型总结 `/wintask-summary`（整会话，查重补全写入）**：在 OpenCode 当前会话执行 `/wintask-summary` 或在 WinTask 点「生成会话总结」时，插件读取**整个会话**上下文（所有 assistant 回复按时间顺序摘录、全会话改动文件并集、工具调用总次数；文本上限约 4000 字，超长保留首尾）以及同项目已有任务/工作记录摘要，调用一次当前会话模型生成严格 JSON 总结 `{"items":[{"title","achieved","how","files","matchTaskId","matchWorklogId"}]}`；多个独立任务拆成多项，同一任务的多轮修改合并为一项，模型参考已有清单填写匹配的任务/记录编号。写入时 API 逐项查重（模型匹配编号优先，规范化标题/实现内容兜底）：
  - 全新工作项：创建任务（`source='opencode'`、同会话关联、`project`、起始日期当天、**默认已完成**；主任务标题 `项目名 · 会话标题`，拆出项 `项目名 · 工作项成果标题`）并写入来源 `opencode-summary` 的工作内容记录；
  - 已存在且内容完整：跳过，不重复添加任务/记录，也不覆盖已有非空内容（保护手动编辑）；
  - 已存在但不完整：只补缺失内容（实现方式、涉及文件并集、缺失的成果描述/工具、任务描述、项目、起始日期、占位标题等），不新增重复项；
  - 完全跳过时也会更新第一项目标任务的 `updatedAt`，供「生成会话总结」按钮结束等待；`taskId=<编号>` 指定时第一项写回该任务，否则优先同会话主任务；已有记录仅当对应任务被总结命中时才更新描述（`实现：…` / `方式：…`）。
  - **平时不会自动调用模型或同步会话**；不保存/不传入用户提示词原文；模型返回非 JSON 或旧单对象格式时使用整会话摘录与文件/工具信息做确定性兜底。已有历史任务不会自动回填总结。
- **WinTask 触发总结的机制**：API 通过本机 OpenCode CLI 执行 `opencode api post /api/session/<会话ID>/command --data {"name":"wintask-summary","text":"taskId=<任务编号>"}`（直接输入命令时 `text` 为空；不经过 shell）；CLI 路径依次尝试环境变量 `OPENCODE_CLI`、`%APPDATA%\npm\node_modules\@opencode\cli\bin\opencode.exe`、`%LOCALAPPDATA%\Programs\opencode\opencode.exe`、PATH 的 `opencode.exe`；找不到或调用失败返回 ProblemDetails 错误（400/404/502）。
- **任务工具**：插件注册命名空间 `wintask` 的工具 `wintask_list_tasks`、`wintask_start_task`、`wintask_complete_task`，模型可列出 WinTask 待办/进行中任务、认领开始（置为进行中）并完成（置为已完成并写一条执行记录）；也可直接使用挂件里手动创建的任务。
- **桥接发现与安全**：API 启动监听后把实际端口、随机令牌和进程号写入数据库同目录的 `bridge.json`（安装版 `%APPDATA%\com.wintask.app\bridge.json`，开发版 `apps/api/data/bridge.json`）；`/api/bridge/*` 校验 `Authorization: Bearer <token>`，仅接受本机回环调用。插件读取该文件，WinTask 未运行或文件缺失时静默跳过，不影响 OpenCode。
  - 开发环境想指定其他文件时可用环境变量 `WINTASK_BRIDGE_FILE` 或插件选项 `bridgeFile`（`opencode.jsonc` 的 `plugins` 对象形式）；也可用 `enabled: false` 关闭。
- **桥接接口**（`/api/bridge`，Bearer 令牌）：
  - `GET /opencode/sessions/:sessionId/summary-context?project=<项目名>`（返回同项目或同会话的 OpenCode 任务及每个任务最近 10 条工作记录摘要，供总结模型查重参考；无任务返回空数组）
  - `PUT /opencode/sessions/:sessionId`（兼容旧版实时同步：创建/更新会话任务标题、说明、状态、实时说明、项目名 `project`；空项目不覆盖已有项目）
  - `POST /opencode/sessions/:sessionId/runs/start`、`POST /opencode/sessions/:sessionId/runs/end`（兼容旧版执行记录与状态收尾；可带项目名与会话标题/描述）
  - `POST /opencode/sessions/:sessionId/summary`（手动总结查重写入：请求字段 `taskId?`、`project?`、`sessionTitle?`、`items:[{title,achieved,how?,files?,matchTaskId?,matchWorklogId?}]`、`tools?`，兼容旧单条 `title/achieved/how/files/tools`；首次总结可为新会话创建任务；按项目范围查重，重复跳过、不完整只补缺失；响应含 `task/worklog`、`tasks/worklogs` 与 `results:[{taskId,worklogId,action:created|updated|skipped}]`）
  - `GET /tasks`（按状态/来源/关键词列出）、`POST /tasks`（创建任务，支持 `startDate`，未传默认当天）、`PATCH /tasks/:id`（部分更新，支持 `startDate`）、`POST /tasks/:id/start`、`POST /tasks/:id/complete`（可带 `summary` 写一条工作内容记录，`source` 为 `manual/mcp/opencode-tool`）、`GET /tasks/:id/runs`（执行流水）
  - 公共接口：`GET /api/tasks/:id/worklogs`（工作内容记录，按时间倒序）、`POST /api/tasks/:id/worklogs`（手动新增）、`PATCH/DELETE /api/tasks/:id/worklogs/:worklogId`（编辑/删除）；`GET /api/tasks/:id/runs` 返回技术执行流水（按开始时间倒序）。
- **前端刷新**：跨窗口或后台写入（如按钮触发的会话总结）不经过 Tauri 事件，挂件每 2 秒、管理窗口显示时每 3 秒轮询一次（错误态下不轮询，避免打断报错提示）；挂件任务行显示 OpenCode 来源标签与进行中说明，管理窗口标题下同样展示。

## MCP 服务（通用任务工具）

- `packages/wintask-mcp/` 提供零依赖的 **stdio MCP 服务**，复用 `bridge.json` 中的端口与 Bearer 令牌调用 `/api/bridge/*`；任何支持 MCP 的客户端（OpenCode、Claude Code、Codex、WorkBuddy 等）配置同一条启动命令即可接入：
  ```text
  node D:\container\WinTask\packages\wintask-mcp\index.js
  ```
  路径按实际仓库位置调整；也支持 `--bridge-file <路径>` 或环境变量 `WINTASK_BRIDGE_FILE` 指定桥接文件（默认 `%APPDATA%\com.wintask.app\bridge.json`）。
- 提供的工具：
  - `wintask_list_tasks`：列出任务（`status` 可选 `Todo/InProgress/Done/all`，默认未完成；支持 `q` 与 `limit`；文本含开始/预计截止日期）
  - `wintask_create_task`：创建任务（标题、描述、状态、优先级、起始日期、预计截止日期；起始日期未传默认当天）
  - `wintask_update_task`：部分更新标题/描述/状态/优先级/起始日期/预计截止日期（状态变已完成时后端自动记录实际完成日期）
  - `wintask_complete_task`：完成任务并记录一次执行结果（`summary` 写入一条来源 `mcp` 的工作内容记录与任务描述，会话记录为 `mcp:<客户端名>`）
  - `wintask_get_task_runs`：查询任务的执行记录
- 配置示例：
  - WorkBuddy（`~/.workbuddy/mcp.json`，项目级 `.workbuddy/mcp.json`）：
    ```json
    {
      "mcpServers": {
        "wintask": {
          "command": "node",
          "args": ["D:/container/WinTask/packages/wintask-mcp/index.js"]
        }
      }
    }
    ```
  - OpenCode（`opencode.json`）：
    ```json
    {
      "mcp": {
        "servers": {
          "wintask": {
            "type": "local",
            "command": ["node", "D:/container/WinTask/packages/wintask-mcp/index.js"]
          }
        }
      }
    }
    ```
  - Claude Code：`claude mcp add wintask -- node D:/container/WinTask/packages/wintask-mcp/index.js`（或 `.mcp.json` 的 `mcpServers` 写法同 WorkBuddy）；Codex 等其他客户端在各自 MCP 配置中填写相同 `command/args`。
- 使用注意：
  - 需要先启动 WinTask；未启动时工具会返回“未找到 WinTask 桥接信息”的友好提示，不影响客户端本身。
  - MCP 是**按需工具**（模型调用才读写任务）；OpenCode 的“自动观测执行中/已执行”仍由现有 OpenCode 插件提供。其他客户端若需要自动观测执行状态，需要各自接 hook/脚本（另行适配）。OpenCode 同时启用插件与 MCP 时会出现两组任务工具，选其一即可（插件已包含列表/开始/完成工具）。
  - 协议实现约束：stdio 每行一条 JSON-RPC 消息（JSON-RPC 2.0），支持 `initialize`、`ping`、`tools/list`、`tools/call` 与常见协议版本（`2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`）；stdout 只输出协议消息，日志仅在 stderr。

## 桌面端 Rust 壳层（M4）

- `settings.rs`：`settings.json`（camelCase）持久化、损坏 JSON 备份 `.bak`；已移除 `apiBaseUrl`（旧文件中的该字段会被忽略）。
- `api_launcher.rs`：single-flight `ensure_api`；`/api/health` 800ms 探测；发布版优先使用随包内置 `api/node.exe`，缺失时回退系统 Node 并校验 22+；开发构建拉起 `node --import tsx src/server.ts`；轮询 200ms × 40 次；`api.log` 5MB 轮转；Windows Job Object（`KILL_ON_JOB_CLOSE`）防孤儿；开发模式复用 5080 上已运行的外部 API（`owned=false`）且不关闭，发布版始终拉起自有 API 并写入用户数据目录；端口优先 5080，被占用时由系统分配空闲回环端口，`get_api_base_url` 与 `ensure_api` 返回实际基址；发布版通过 `DATABASE_FILE` / `MIGRATIONS_DIR` 指向 `%APPDATA%\com.wintask.app\wintask.db` 与资源目录的迁移，不再生成/读取 `api.env`。
- `desktop_host.rs`：桌面图标宿主/视图挂靠，owner 模式（`WS_POPUP` + `WS_EX_TOOLWINDOW`）；隐藏顶层辅助窗口接收 `TaskbarCreated` / `WM_DISPLAYCHANGE`；Explorer 重启后以新 label `widget2…` 重建挂件；主屏右上角默认定位与越界归位。Windows 11 24H2+（build ≥ 26100）的 `Progman` 直接包含 `SHELLDLL_DefView` 与背景 `WorkerW`：实测挂到 `Progman` 时挂件可见、命中测试指向 WebView2，但真实鼠标事件不会送达；改为挂到 `SHELLDLL_DefView` 后真实点击/输入/拖拽恢复正常，旧系统保持挂原顶层宿主。置顶/桌面层往返切换正常。
- `tray.rs`：托盘 tooltip「任务管理」，菜单「显示/隐藏挂件 / 打开完整窗口 / 退出」，左键打开管理窗口。
- `commands.rs`：`get_settings`、`set_locked`、`set_topmost`、`set_autostart`（与系统实际状态同步）、`get_desktop_state`、`get_widget_label`、`show_manager`、`toggle_widget`、`ensure_api`、`get_api_base_url`、`exit_app`；管理窗口关闭拦截为隐藏并发出 `manager-hidden`，挂件关闭在退出前一律拦截。
- `logging.rs`：`wintask.log` 5MB × 3 份轮转；不记录任务正文与数据库内容。
- 运行期文件：设置 `%APPDATA%\com.wintask.app\settings.json`；数据库 `%APPDATA%\com.wintask.app\wintask.db`；备份 `%APPDATA%\com.wintask.app\backups\`；桥接发现 `%APPDATA%\com.wintask.app\bridge.json`（含本次端口与令牌）；日志 `%LOCALAPPDATA%\com.wintask.app\logs\wintask.log` 与 `api.log`。
- Windows 11 26H2（Build 26300.10251）回归记录（2026-12-28）：Progman 挂靠、置顶/桌面层往返、快速添加/勾选/取消/编辑/删除/搜索、跨窗口同步、管理窗口关闭隐藏、锁定位置、自启动同步、单实例、第二实例唤醒、API 自动拉起与退出回收已通过；NSIS 重新打包并完成静默安装/卸载、无窗口状态默认右上角定位、强杀进程后的 Job Object 回收、挂件显隐切换验证；并在真实鼠标回归（Win32 `WindowFromPoint`/`SendInput` + CDP 事件监听）中发现 Win11 26H2 下挂在 `Progman` 的挂件虽可见且命中测试指向其 WebView2，但真实鼠标事件不会送达（仅 CDP 注入的 DOM 点击有效），修复为 Win11 24H2+ 挂到 `SHELLDLL_DefView`（旧系统保留原宿主），真实点击/输入框聚焦/解锁/拖拽/锁定与置顶往返均复测通过。Explorer 重启、托盘真实点击、多屏/混合 DPI 切换未在本次回归中执行，仍待现场人工复核。
- 真实运行已验证：Tauri 启动时自动拉起 API（`owned=true`，health 200 后挂件加载）；强制结束 `wintask.exe` 后 Job Object 自动回收 API 子进程（无孤儿、5080 释放）；外部已运行 API 被复用（`owned=false`）且应用退出后仍存活；菜单置顶开关 detach/reattach 往返并在菜单显示「置顶悬浮 / 桌面层」；锁定与设置重启后保持；正常退出回收自有进程并写日志。

## 桌面端（M3）

- 入口：`src/main.ts` 启动先 `initApiBaseUrl()`（`invoke('get_api_base_url')`，取 Rust 解析出的实际端口）再挂载；`App.vue` 按 `getCurrentWindow().label` 分流 `widget*` / `manager`。
- API 客户端：`src/api/client.ts`（10s 超时、外部 `AbortSignal` 手动联动、ProblemDetails → `ApiError`、204）、`src/api/tasks.ts`（`@wintask/shared` 类型）。
- 状态：Pinia Setup Stores `widgetStore`（`ensure_api` → 未完成前 50 条、快速添加、乐观勾选回滚、定向通知、请求取消/序号）与 `managerStore`（懒加载、隐藏置脏、300ms 搜索防抖、分页与页码收敛、状态/项目筛选、项目列表加载、批量删除、CRUD 后刷新与定向通知）；`ensure_api` 返回的 `baseUrl` 会在成功后更新前端基址，重试换端口也能继续工作。
- 视图/组件：`WidgetView`、`ManagerView` 及 `TaskRow`、`TaskEditDialog`、`ConfirmDialog`、`WidgetMenu`、`StatusTag`、`PriorityDot`、`ErrorBar`；`useTasksChanged` 通过 `emitTo` 只定向另一个窗口，目标为挂件时先取 `get_widget_label`。
  - 管理窗口工具栏：状态筛选、项目筛选（全部项目 / 各项目 / 无项目（手动任务））、搜索、批量删除、刷新；默认不显示选择列与复选框，点击「批量删除」进入批量删除模式后表格最左才出现选择列（表头全选当前页 + 每行多选），工具栏变为「取消」和「删除选中（N）」（未选中时禁用）；确认删除后逐条调用删除接口（404 视为已删除），全部成功自动退出模式并提示，失败项保留选中并提示；点击「取消」退出模式并清空选择；切换筛选/搜索/分页保持模式但清空选择，轮询刷新仅保留仍在当前列表的选中项；
  - 完成态样式：已完成任务不使用删除线；标题保持正常深色，标题前显示绿色 ✓ 标记，已完成行使用浅灰绿底色，状态列继续显示绿色「已完成」标签。
- 事件：`tasks-changed`、`widget-shown`、`manager-shown`、`manager-hidden`；`clawdcursor` + WebView2 CDP 已完成真实窗口 UI 冒烟（挂件加载/快速添加/勾选、管理窗口懒加载/新建/搜索/删除、跨窗口同步、菜单置顶状态切换）。

## 当前 API（M1 + M2，SQLite 版）

- 迁移文件位于 `apps/api/drizzle/`（SQLite 方言）；API 启动时先对已有数据库文件做一次自动备份，再自动执行迁移，也可用 `pnpm --filter @wintask/api db:migrate` 手动应用。
- 已实现：
  - `GET /api/health`（不查数据库）
  - `GET /api/tasks`（`status` 可重复传、`q` 搜索、`project` 项目筛选（具体项目名精确匹配，`none` 表示无项目/手动任务）、`page`、`pageSize`；固定排序与分页）
  - `GET /api/tasks/projects`（返回任务中出现过的项目名，去重升序）
  - `GET /api/tasks/:id`
  - `POST /api/tasks`（201 + `Location`；默认 `Todo`/`Medium`/`previousStatus: null`；`description` trim 后为空落库 `NULL`；`startDate` 未传默认本地当天，可显式传日期或 `null`）
  - `PUT /api/tasks/:id`（`IMMEDIATE` 写事务内读旧值后全量更新；`previousStatus` 按状态流转规则维护；包含 `startDate`）
  - `PATCH /api/tasks/:id/status`（单条原子 `UPDATE ... CASE` 维护 `previous_status`）
  - `DELETE /api/tasks/:id`（204 空 body；不存在 404）
  - `GET /api/tasks/:id/runs`（返回该任务的技术执行流水，按开始时间倒序）
  - `GET /api/tasks/:id/worklogs`、`POST /api/tasks/:id/worklogs`（201 + `Location`）、`PATCH /api/tasks/:id/worklogs/:worklogId`、`DELETE /api/tasks/:id/worklogs/:worklogId`（任务工作内容记录；任务 `description` 始终为最新一条记录摘要）
  - `POST /api/tasks/:id/request-summary`（202 `{accepted:true}`；仅 `source='opencode'` 任务可用，触发时带当前任务编号 `taskId`，404/400/502 返回 ProblemDetails）
  - `POST /api/tasks/:id/worklogs/:worklogId/split`（201 + `Location`；把该工作内容记录拆分为新任务并同步两条任务描述；任务/记录不存在 404）
- 任务 DTO 新增 `source`（`manual` / `opencode`）、`project`（项目名，可为 `null`）、`activeDetail`（进行中实时说明，可为 `null`）、`startDate`（起始日期 `YYYY-MM-DD`，可为 `null`）、`dueDate`（预计截止日期，可为 `null`）与 `completedDate`（实际完成日期，只读，可为 `null`）；`task_runs` 表保存技术执行流水（`status` 为 `running/succeeded/failed/interrupted`、`sessionId`、`summary`、`startedAt`、`endedAt`）；`task_worklogs` 表保存工作内容记录（`title`、`achieved`、`how`、`files_json`、`tools_json`、`source` 为 `opencode-summary/manual/mcp/opencode-tool`、`session_id`、`created_at`、`updated_at`）；`tasks` 表新增 `external_id`（OpenCode 会话标识）与 `(source, external_id)` 普通索引（同一会话可关联多条任务，最早一条为主任务）、`start_date` 索引、`project` 字段/索引（长度 ≤ 100）与 `completed_date`（迁移 `0005`）。
- 状态流转：非 Done → Done 记录原状态（`previousStatus`）并把 `completedDate` 记为当天；Done → Done 保持原 `previousStatus` 与原 `completedDate`；Done → 非 Done 清空 `previousStatus` 与 `completedDate`；新建即 Done 为 `previousStatus: null` 且 `completedDate` 为当天；客户端取消完成时取 `previousStatus ?? 'Todo'`。
- 桥接接口（`/api/bridge/*`，需要 `Authorization: Bearer <bridge.json 中的 token>`）用于 OpenCode 插件，详见「OpenCode 集成」章节。
- 所有写接口的 `updated_at` 由数据库毫秒时间戳表达式维护；搜索使用 `LIKE ... ESCAPE '\'` 保留 `%`/`_`/`\` 字面量匹配（ASCII 大小写不敏感）；排序为未完成优先、预计截止日期升序且空值最后、创建时间与 id 降序。
- 数据库级约束：标题非空与长度 ≤ 200、描述长度 ≤ 2000、状态/优先级枚举、`previous_status` 仅 Done 可非空（`ck_tasks_previous_status_only_done`）。
- 校验失败/404/500 统一返回 `application/problem+json` 的 ProblemDetails；开发环境 Swagger UI 位于 `/docs`。

## 测试说明

- 测试框架：Vitest。
- 后端：`apps/api` 使用 `fastify.inject()`（不监听端口），测试库为内存 SQLite（`test/setup.ts` 设置 `DATABASE_FILE=:memory:`、`BRIDGE_TOKEN=test-bridge-token`，不需要 PostgreSQL 或 `TEST_DATABASE_URL`）；`beforeAll` 调用 `runMigrations()`，`beforeEach` 清空 `task_worklogs`/`task_runs`/`tasks` 并重置 `sqlite_sequence`。
- 后端 47 个测试：19 个接口行为测试覆盖 T-01~T-16、起始日期校验/清空/PUT 更新、项目筛选/项目列表与实际完成日期（`/api/health`、POST 默认值/显式字段/只读 `previousStatus`/字段边界与非法值/空描述归一化、列表固定排序与 tiebreaker/多值与单值 status/搜索大小写与 `%` `_` 转义/project 精确匹配与 `none` 无项目/project 与状态搜索组合/分页、`/api/tasks/projects` 去重升序、GET 单条与 404、PUT 全字段更新与 `updatedAt` 递增及 400/404、PUT 与 PATCH 状态流转一致、PATCH 全状态流转与 400/404、DELETE 204 后再 GET/DELETE 404、ProblemDetails 错误格式、CORS、数据库 `previous_status` 不变式、完成写入 `completedDate` 当天/重复完成保留/取消完成清空与预计截止日期不变）；5 个启动备份测试（测试/内存库跳过、仅已含 tasks 表的库才备份、备份内容一致、保留最新 5 份并忽略无关文件、备份目录推导）；15 个桥接测试（Bearer 令牌校验、会话任务幂等 upsert 与状态流转、执行开始/结束/历史/幂等、多插件实例重复事件去重、手动总结写回工作内容且不覆盖标题、多工作项拆分与完整重复跳过、taskId 定向与不完整记录补全、project 在会话同步/执行事件中写入与补写、首次总结创建任务并查重/补全/跳过、模型匹配编号与同项目规则兜底、summary-context 候选清单、拒绝外来 taskId、project 补写与占位标题完善、各桥接完成入口自动维护 `completedDate`、缺少开始事件的收尾容错、任务工具接口与 404、桥接创建/部分更新/执行记录查询）；1 个迁移升级测试（含数据的 0000 库一路升级到 0005 后保留旧任务并回填本地起始日期与项目名、实际完成日期列为空、移除会话唯一索引可存多条关联任务、外部键检查通过）；2 个工作内容记录接口测试（手动新增/列表/编辑/删除与描述同步、拆分记录为新任务并继承项目与实际完成日期/双侧描述同步/404）；4 个 OpenCode 总结请求工具测试（CLI 参数含 taskId/候选顺序/执行成功/非法会话与任务编号/失败与缺失提示）；1 个请求总结接口测试（仅 OpenCode 任务、202 受理并携带 taskId、400/404/502 ProblemDetails）。
- 桌面端 32 个测试（`apps/desktop`，happy-dom，`pnpm --filter @wintask/desktop test`）覆盖前端单测：`utils/date` 本地日期/逾期/临期/跨年/格式化边界（7）；`api/client` 基址（`get_api_base_url`）、超时、外部取消、网络失败、ProblemDetails、204（5）；`widgetStore` 初始化等待 ensure_api、快速添加、乐观勾选回滚、自身事件忽略、删除 404（9）；`managerStore` 懒加载、隐藏置脏、页码收敛、afterCreated/afterEdited、取消静默、300ms 防抖、定向通知、项目筛选与项目列表加载、批量删除（含 404 视为成功）与部分失败保留编号（11）。
- OpenCode 插件 12 个测试（`packages/opencode-plugin`，`node --test`）：标题提取、桥接信息校验与路径解析、桥接文件缺失降级、文本截断、项目名与占位会话标题过滤、**整会话**素材收集（多轮回复/文件并集/工具计数）、带已有任务清单的查重提示词与模型总结 JSON 解析（`items` 多工作项/旧单对象兼容/匹配编号校验）/兜底、`parseSummaryTaskId` 命令参数解析、不订阅事件且不实时写入 WinTask、`/wintask-summary` 手动命令拉取 summary-context 并携带匹配编号/项目/会话标题/taskId 写入、非 JSON 返回兜底、`wintask_*` 工具接口调用、WinTask 未运行时的友好提示。
- MCP 服务 5 个测试（`packages/wintask-mcp`，`node --test`）：桥接信息解析与路径、`initialize`/通知/`ping`/`tools/list` 与错误码、5 个工具的桥接请求与返回文本（含起始日期透传与展示）、WinTask 未运行时的友好错误、stdio 子进程逐行 JSON-RPC 与 stdin 关闭退出。
- Rust 11 个测试（`apps/desktop/src-tauri`，`cargo test`）：`settings.rs` 默认值与 camelCase 序列化、旧 `apiBaseUrl` 忽略与保存往返、损坏 JSON 备份 `.bak` 回默认；`api_launcher.rs` health JSON 严格校验、Node 主版本解析、内置 Node 优先与系统 Node 回退、首选端口被占用时选空闲端口、回环基址格式化；`desktop_host.rs` 窗口状态文件识别（完整 / 缺失 / 损坏 / 无 `widget` / 字段不完整）、Win11 24H2+ 挂靠目标选择（`SHELLDLL_DefView` 与旧宿主回退）。
- 质量门禁：`pnpm typecheck`、`pnpm test`、`pnpm build`、`cargo fmt --check`、`cargo clippy --all-targets --all-features -- -D warnings`、`cargo test`。

## 数据备份（自动）

- API 每次启动时，如果数据库文件已存在且不是测试/内存库，会使用 better-sqlite3 在线备份 API 导出到 `%APPDATA%\com.wintask.app\backups\wintask-YYYYMMDD-HHmmss-SSS.db`，并只保留最近 5 份；备份失败只记录日志，不阻塞启动。
- 开发环境数据库与备份位于 `apps/api/data/wintask.db` 与 `apps/api/data/backups/`（整个 `apps/api/data/` 已被 `.gitignore` 忽略）。
- 手动恢复：退出 WinTask 后，把选定的备份文件复制覆盖 `%APPDATA%\com.wintask.app\wintask.db`，删除同目录残留的 `wintask.db-wal`、`wintask.db-shm`，再启动应用。

## 日志与排障

- 手动运行 API（`pnpm dev:api`）日志输出到控制台；通过桌面端拉起时，pino 输出写入 `%LOCALAPPDATA%\com.wintask.app\logs\api.log`（5MB 轮转 1 份）；启动器日志会记录实际端口与使用的 Node 来源（内置/系统）。
- 桌面壳层日志写入 `%LOCALAPPDATA%\com.wintask.app\logs\wintask.log`（5MB 保留 3 份）；设置文件位于 `%APPDATA%\com.wintask.app\settings.json`。
- 数据库文件、备份与日志均不含（也不应写入）任何密码或密钥。

## 相关文档

- 内部设计、验收记录与使用手册仅保留在本地，不随本仓库发布。
