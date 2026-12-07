# GitHub Sidebar (`github-wakeup`) for Antigravity

**GitHub Sidebar**（插件内部 ID：`github-wakeup`）是专为 Google Antigravity 打造的本地事件唤醒与会话式 Issue / PR 侧栏插件，兼容并升级了基于 GitHub Action 的 `叫醒:<代号>` / `评审:<代号>` 与 `<!-- wake:{id}:{delivery} -->` 唤醒协议。

---

## 核心特性

1. **零额外密钥落盘**
   - 默认通过 `execFile("gh", ...)` 复用本机已登录的 `gh` CLI 会话态，也可选读取环境变量 `GITHUB_TOKEN`。
   - 所有请求禁用 shell 拼接，杜绝命令注入，支持 ETag (`If-None-Match`) 条件缓存节省 API 配额。
2. **显式两级唤醒总开关（安装默认安全暂停）**
   - 全局总开关 `wakeupEnabled` **默认关闭（`false`）**：安装后仅做只读轮询与「待唤醒」状态检测，不会擅自向本地会话派发自动唤醒消息。
   - 项目级开关 `wakeupEnabled`（默认 `true`）：当全局开启时，可按仓库单独暂停或恢复自动唤醒，也支持在任意条目上手动点击「唤醒 Agent」直接测试。
3. **当前工作区仓库自动发现（严格只读）**
   - 通过插件内置 `hooks.json`（`SessionStart` / `PreInvocation`）与 `open_github_wakeup`，自动识别当前 Antigravity 会话打开的 GitHub 仓库并注册为独立项目（`autoDetected: true`，默认启用 `baselineOnlyOnFirstSync` 且关闭心跳写回），并在切换到无工作区会话时保留最近识别的仓库上下文以便回溯与重新探测。
   - 仅只读解析 git `origin` URL（安全跳过 `/` 与用户主目录），从不修改或写入用户业务仓库的任何文件；若手动删除某自动发现项目，后续不会擅自重复加回。
4. **React + Tailwind CSS v4 + shadcn/ui AI Elements 会话式侧栏 UI**
   - **前端栈**：采用 **React + TypeScript + Tailwind CSS v4 + 官方 shadcn/ui AI Elements（`radix-nova`：`message-scroller` 基于 `@shadcn/react`、`message`、`bubble`、`trace`、`input-group`、`attachment`、`empty`）** 构建界面，构建阶段由 Tailwind CLI 与 `esbuild` 内联打包为完全自包含、零外链的单文件 `dist/app.html`。
   - **响应式双布局与简化左侧栏**：窄侧栏自动在列表与会话详情间切换，宽屏支持一键收起左侧栏；单行筛选区（`全部 | 待处理 | 未读` 分段切换 + 紧凑类型下拉）、防抖全局搜索（覆盖 `#编号` / 标题 / 评论正文 / 标签）以及多 Agent 说话人摘要。
   - **AI Elements 会话流与多 Agent 身份识别**：消息列表采用 `MessageScroller` + `Message` + `Bubble` + `Tooltip`，连续的 Bot / 系统动态分组收纳到 `Trace` (`TraceCollapsible`) 默认折叠；自动解析 `【总控】【致 sk-ai】`、`【yuec-ai → 评审-线程】【进度】` 等多 Agent 协作标签并呈现区分色头像、关系与意图徽章；安全渲染纯 React JSX `MarkdownView`（零 `innerHTML` / `dangerouslySetInnerHTML`，避免 `shiki`/`streamdown` 体积膨胀，支持 `<details>` 折叠块、`GitHub HTML` 清理及参与者筛选）。
   - **双模安全发送栏 (`InputGroup` + `Attachment`)**：基于 shadcn `InputGroup` 与 `Attachment`（引用预览条）构建发送栏，保留中文 IME 保护，明确区隔「发给 Agent（仅注入当前宿主对话，支持按宿主能力自动隐藏/降级）」与「回复到 GitHub（`gh api` 公开发表评论，含防误触二次确认）」。
5. **3 种唤醒路由（绝不自动新建主会话）与防风暴状态机**
   - 「一个 Issue / PR 即一个会话」的体验**完全在插件侧边栏内独立呈现**；插件**已彻底移除 `agentapi new-conversation` 调用**，不会往 Antigravity 主会话列表自动新建对话。
   - `active-pane`（默认）：由已打开的 Antigravity 侧栏窗格原子认领并直接注入当前所在对话。
   - `notify-only`：仅更新侧栏未读/待唤醒角标与 macOS 系统通知。
   - `per-project`：固定投递到项目级长期会话 `projectConversationId`（需手动指定已有会话 ID）。
   - **触发收紧与防风暴**：`watchMentions` 默认开启（`true`），自动监听已启用仓库内任意 Issue / PR（包含 open 与 closed/merged）主楼正文、全仓库评论、PR diff 行内评论、PR Review 总评及编辑新增提及中的 `@<gh登录账号>` / `@<agentId>`（自动排除引号回复、`@引用` 与代码块，并保持同账号防自环跳过）；`watchPinnedComments` 默认关闭（`false`），仍保留 `叫醒:` / `评审:` 标签与 `<!-- wake:{id}:{delivery} -->` 标记；首次接入启用 `baselineOnlyOnFirstSync`（默认开启），历史条目仅建档标记为 `待唤醒` 而不会风暴轰炸。
   - **防遗漏与长楼兜底**：冷却期内的同一条目多条触发会进入 `deferred` 队列并于冷却结束后自动合并补发（不静默丢弃）；`claiming_pane` 超过 60 秒未回执会自动回收重投，投递失败支持最多 3 次指数退避重试（`15s` / `60s` / `180s`）；时间线查询始终保留最新 200 条事件，单楼超过 100 条评论时自动拉取尾部最新页。
6. **开箱即用 Demo 模式 & 零 YAML 快捷规则**
   - 未配置真实仓库前内置 2 个示例项目与 5 条模拟会话（Demo 模式下的单条模拟唤醒不会调用真实 `agentapi`），支持一键清空退出。
   - **已废弃界面内 `agent-wake.yml` 编辑配置**：本地轮询器已直接支持仓库内 `@登录账号`、`@agentId`、标签、派活箱及 Workflow CI 失败唤醒，可在 **「设置 -> 通用 -> 当前会话仓库自动识别 -> 当前仓库唤醒规则」** 直接一键开关；MCP 工具 `gh_wakeup_workflow_template` 仍作为底层兼容接口保留。

---

## 安装与在 Antigravity 中启用

### 1. 环境要求

- **Node.js >= 22.5.0**（使用内置 `node:sqlite`）
- **GitHub CLI (`gh`)** 已完成登录（`gh auth login`），或已设置 `GITHUB_TOKEN`
- **Antigravity**（本机常见路径如 `~/.gemini/antigravity/bin/agentapi`，可通过 `GITHUB_WAKEUP_AGENTAPI_BIN` 覆盖）

### 2. 获取、构建与自检

```bash
git clone https://github.com/yuec/github-sidebar.git ~/.gemini/config/plugins/github-wakeup
cd ~/.gemini/config/plugins/github-wakeup
npm install
npm run typecheck
npm run build
npm test
```

### 3. 在 Antigravity 启用侧栏

1. 插件位于 `~/.gemini/config/plugins/github-wakeup/`，Antigravity 会自动发现其中的 `plugin.json`、`mcp_config.json`、`sidecars/poller/sidecar.json`、`rules/AGENTS.md` 与 `skills/github-wakeup/SKILL.md`。
2. 在 Antigravity 的 **Customizations / Plugins** 页面确认 `github-wakeup` 处于开启状态。
3. 通过以下任一方式打开面板：
   - 点击右侧辅助窗格的 `+` 菜单 -> 选择 **GitHub Wakeup**；
   - 点击左侧导航栏全局入口 **GitHub Wakeup**；
   - 在对话中直接让 Agent 调用 `open_github_wakeup`。

---

## 数据目录与环境变量

- 默认数据目录：`~/.gemini/config/plugin-data/github-wakeup/`（可通过 `GITHUB_WAKEUP_DATA_DIR` 覆盖）
  - `config.json`（权限 `0600`，保存项目配置与全局设置）
  - `github-wakeup.db`（SQLite WAL 数据库，存储会话缓存、时间线、`issue_sessions` 绑定、ETag 缓存与 `wakeup_log`）
- 可选环境变量：
  - `GITHUB_WAKEUP_DATA_DIR`：自定义数据目录
  - `GITHUB_WAKEUP_ENABLED`：覆盖全局自动唤醒总开关（`true` / `false`，默认 `false`）
  - `GITHUB_WAKEUP_AUTO_REGISTER_WORKSPACE`：覆盖当前工作区仓库自动探测注册开关（`true` / `false`，默认 `true`）
  - `GITHUB_WAKEUP_AGENTAPI_BIN`：自定义 `agentapi` 可执行文件路径
  - `GITHUB_TOKEN`：可选覆盖 `gh` CLI 鉴权
  - `GITHUB_WAKEUP_DEMO_MODE`：覆盖 Demo 模式开关（`true` / `false`）
  - `GITHUB_WAKEUP_POLL_SEC`：覆盖默认轮询间隔（15 到 3600 秒）

---

## 暴露的 MCP 工具列表

| 工具名 | 用途 |
| :--- | :--- |
| `open_github_wakeup` | 打开或聚焦 GitHub Wakeup 侧栏 / 全屏面板（支持传 `workspacePath`） |
| `gh_wakeup_update_config` | 更新全局开关与默认项（`wakeupEnabled`、`autoRegisterWorkspace`、`defaultAgentId` 等） |
| `gh_wakeup_list_projects` | 列出已配置仓库与心跳健康状态 |
| `gh_wakeup_upsert_project` | 新增或更新监控仓库配置（含项目级 `wakeupEnabled`） |
| `gh_wakeup_remove_project` | 移除监控仓库并可选清理缓存 |
| `gh_wakeup_list_sessions` | 搜索与筛选跨项目 Issue / PR 会话 |
| `gh_wakeup_read_session` | 读取完整 Issue / PR 正文与时间线（支持 `refresh=true`） |
| `gh_wakeup_mark_session` | 标记已读/未读、置顶、静音、路由覆盖或手动绑定会话 ID |
| `gh_wakeup_reply` | 通过 `gh api` 发表评论（支持 `dryRun=true` 预览） |
| `gh_wakeup_sync_now` | 立即触发单项目或全量 ETag 同步 |
| `gh_wakeup_trigger_issue` | 手动派发指定 Issue / PR 的唤醒（支持 `dryRun=true`） |
| `gh_wakeup_status` | 查看全局/项目唤醒开关、Sidecar 心跳、`gh auth status`、`agentapi` 与唤醒日志 |
| `gh_wakeup_workflow_template` | 输出标准 `.github/workflows/agent-wake.yml` YAML 模板 |

---

## 与旧版 `~/.wake-agent` 关系及平滑迁移说明

**本插件完全独立运行，不依赖任何 `~/.wake-agent/` 脚本、配置或 `launchd` 服务。** 仅内置「从 `~/.wake-agent/` 只读导入配置」辅助向导；在任何阶段本插件都不会修改或停止旧版文件。

### 如果你曾运行过旧版 `~/.wake-agent`，何时可以安全清理？
1. **双跑只读观察期（默认状态）**：安装本插件后，全局自动唤醒 `wakeupEnabled` 默认为 `false`、项目心跳默认关闭；你可以在侧栏 **「设置 -> 项目 -> 从 ~/.wake-agent/ 只读导入」** 导入仓库与 `beatComment` ID，对比轮询结果而零冲突。
2. **正式接管期**：在顶栏开启 **「自动唤醒」** 开关，验证新插件的 `active-pane` / `per-project` / `notify-only` 唤醒符合预期。
3. **停用并删除旧版（仅由你确认后手动执行）**：
   - 先卸载 `launchd` 定时任务（以 `yuec-ai` 为例）：
     ```bash
     launchctl unload ~/Library/LaunchAgents/ai.wake-agent.yuec-ai.plist
     ```
   - 如需将心跳评论写回也交给本插件，再在对应项目设置勾选 **「启用 GitHub 心跳评论维护」** 并保存（正文严格不含 `【】`）。
   - 确认运行稳定不再回滚后，即可自行移除 `~/Library/LaunchAgents/ai.wake-agent.*.plist` 与 `~/.wake-agent/` 目录（`launchctl load -w ...` 可在删除前随时回滚）。
