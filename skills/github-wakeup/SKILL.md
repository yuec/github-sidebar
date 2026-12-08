---
name: github-wakeup
description: Use when the user asks to open the GitHub Wakeup sidebar, inspect or triage GitHub Issues/PRs, configure repositories or wakeup rules, inspect Sidecar status and wakeup logs, reply to an Issue/PR, or export the standard GitHub Action agent-wake workflow template.
---

# GitHub Wakeup & Conversational Issue/PR Sidebar

Use the `github-wakeup_wakeup` MCP server tools to inspect and manage GitHub Wakeup projects, Issue/PR conversation timelines, Antigravity session bindings, Sidecar health, global/per-project wakeup toggles, and GitHub Action templates.

## Core Workflows

1. **Open or focus the GitHub Wakeup UI**:
   - Call `open_github_wakeup` (optionally with `projectId`, `sessionKey`, `conversationId`, or `workspacePath`) to open the responsive Issue/PR sidebar or full-page view and prioritize the active workspace repository. When opening the sidebar from inside an interactive conversation, pass its `conversationId` (and active `workspacePath` when bound to a workspace) so the side pane binds strictly to that conversation (`workspaceSource: 'conversation'`) and can auto-lock single-repo workspaces without cross-conversation interference.
2. **List projects and Issue/PR sessions**:
   - Call `gh_wakeup_list_projects` to view configured repositories (including read-only auto-detected workspace repos), agent IDs, route modes, `wakeupEnabled` status, and heartbeat health.
   - Call `gh_wakeup_list_sessions` (`filter`: `all` | `pending` | `unread` | `issue` | `pr` | `closed`, `query`, `projectId`) to locate active Issue/PR sessions (search covers numbers, titles, labels, and cached timeline bodies).
3. **Read full Issue/PR canonical timeline**:
   - Call `gh_wakeup_read_session` (`sessionKey` or `repo` + `number`, `refresh: true` for fresh GitHub data) whenever handling a `[GitHub Wakeup]` event or reviewing an Issue/PR.
   - Also update read/pin/mute/session-binding state via `gh_wakeup_mark_session`.
4. **Configure global/project wakeup toggles, repositories, and sync**:
   - Global automatic wakeup (`wakeupEnabled`) defaults to `false` on fresh install so polling and pending detection stay safe without auto-dispatching until explicitly enabled.
   - Workspace auto-registration (`autoRegisterWorkspace`, powered by `hooks.json` `SessionStart` / `PreInvocation` + `open_github_wakeup`) defaults to `true` and reads git `origin` URLs strictly read-only.
   - Call `gh_wakeup_update_config` to toggle `wakeupEnabled`, `autoRegisterWorkspace`, `defaultAgentId`, or other global defaults.
   - Call `gh_wakeup_upsert_project` / `gh_wakeup_remove_project` to manage monitored repositories, `wakeupEnabled` per project, polling intervals, routing modes (`active-pane` default, `per-project`, `notify-only`), and optional heartbeat settings (disabled by default). Issue/PR conversations stay organized inside the sidebar UI and the plugin never calls `agentapi new-conversation`.
   - `watchMentions` and `watchPinnedComments` default to `false` so only `叫醒:` / `评审:` labels, configured custom label mappings, `<!-- wake:{id}:{delivery} -->` markers, and optional inbox/workflow rules trigger automatic wakeups by default.
   - Call `gh_wakeup_sync_now` for an immediate ETag-aware sync, or `gh_wakeup_trigger_issue` (supports `dryRun: true`) to manually dispatch an Issue/PR wakeup even when global automatic wakeup is paused.
5. **Post comments safely**:
   - Call `gh_wakeup_reply` (`dryRun: true` to preview without posting). Always respect the target repository's SOP and confirm when unsure before posting publicly.
   - In the sidebar UI, use the two-mode composer to distinguish `发给 Agent` (local host injection) from `回复到 GitHub` (public `gh api` comment with confirmation).
6. **Diagnostics and GitHub Action setup**:
   - Call `gh_wakeup_status` to check global/project wakeup switches, Sidecar heartbeat, `gh auth status`, `agentapi` binary resolution, active workspace detection, and recent `wakeup_log` entries.
   - Call `gh_wakeup_workflow_template` to generate a ready-to-use `.github/workflows/agent-wake.yml` workflow compatible with `<!-- wake:{id}:{delivery} -->`.
