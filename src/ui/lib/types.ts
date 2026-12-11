export type RouteMode = 'active-pane' | 'per-project' | 'notify-only';

export interface LabelMapping {
  label?: string;
  pattern?: string;
  action: string;
  agentId: string;
}

export interface HeartbeatHealth {
  status: 'green' | 'yellow' | 'gray' | string;
  label: string;
  beatAt: string | null;
  beatCommentId: number | null;
}

export interface ProjectConfig {
  id: string;
  repo: string;
  alias: string;
  cwd: string;
  agentId: string;
  enabled: boolean;
  wakeupEnabled?: boolean;
  autoDetected?: boolean;
  sourceConversationId?: string;
  pollIntervalSec: number;
  routeMode: RouteMode | string;
  projectConversationId: string;
  model: string;
  cooldownSec: number;
  baselineOnlyOnFirstSync: boolean;
  customLabelMappings: LabelMapping[];
  prInboxNumber: number | null;
  watchWorkflows: boolean;
  watchMentions: boolean;
  watchAssignees?: boolean;
  watchPinnedComments: boolean;
  heartbeatEnabled: boolean;
  heartbeatIssue: number | null;
  heartbeatEveryMin: number;
  inheritedBeatCommentId?: number | null;
  resolvedLogin?: string;
  resolvedLoginSource?: string;
  effectiveAgentId?: string;
  gitLocalUserName?: string;
  isDemo?: boolean;
  isCurrentWorkspace?: boolean;
  syncState?: {
    syncedAt?: number;
    openCount?: number;
    lastError?: string;
    lastErrorRaw?: string;
    lastErrorTransient?: boolean;
  } | null;
  heartbeatHealth?: HeartbeatHealth;
}

export interface ProjectSyncError {
  projectId: string;
  repo: string;
  alias?: string;
  summary: string;
  raw?: string;
  transient?: boolean;
  syncedAt?: number;
}

export interface GitHubLabel {
  name: string;
  color?: string;
}

export interface SessionItem {
  session_key: string;
  project_id: string;
  repo: string;
  number: number;
  kind: 'issue' | 'pr' | string;
  title: string;
  body?: string;
  state: 'open' | 'closed' | string;
  is_draft?: boolean;
  is_merged?: boolean;
  author_login: string;
  html_url: string;
  labels: GitHubLabel[];
  assignees?: string[];
  reviewers?: string[];
  related_to_me?: boolean;
  last_actor?: string;
  last_preview?: string;
  last_event_at: number;
  updated_at_iso?: string;
  unread_count: number;
  pending_wakeup: boolean;
  pending_action?: string;
  pinned?: boolean;
  muted?: boolean;
  participated?: boolean;
  route_mode_override?: string;
  source?: 'demo' | 'github' | string;
  bound_conversation_id?: string;
  bound_route_mode?: string;
  match_source?: 'comment' | 'body' | 'title' | 'meta' | string;
  match_snippet?: string;
  match_author?: string;
  match_event_uid?: string;
  match_count?: number;
}

export interface WakeMarker {
  id: string;
  delivery: string;
}

export interface TimelineEvent {
  id?: number;
  session_key?: string;
  event_uid: string;
  event_type: 'comment' | 'review' | 'system_wake' | 'system_dispatch' | 'system_ci' | string;
  author_login: string;
  is_bot?: boolean;
  is_self?: boolean;
  review_state?: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | string;
  body: string;
  html_url?: string;
  wake_markers?: WakeMarker[];
  metadata?: Record<string, unknown>;
  created_at_ms: number;
  created_at_iso?: string;
  source?: string;
}

export interface WakeupLogEntry {
  id: number;
  event_key: string;
  project_id: string;
  session_key: string;
  repo: string;
  number: number;
  kind: string;
  matched_rule: string;
  route_mode: string;
  target_conversation_id: string;
  status: 'sent' | 'notified' | 'failed' | 'seeded' | 'pending_pane' | 'claiming_pane' | 'deferred' | 'merged' | 'skipped' | string;
  detail: string;
  prompt_preview?: string;
  retry_count?: number;
  next_retry_at?: number;
  created_at: number;
}

export interface SidecarHealth {
  pid?: number;
  running: boolean;
  stale?: boolean;
  status: string;
  mode: string;
  wakeupEnabled?: boolean;
  lastPollAt: number;
  lastError: string;
  lastErrorTransient?: boolean;
  projectErrors?: ProjectSyncError[];
  updatedAt: number;
}

export interface GhAuthInfo {
  ok: boolean;
  transient?: boolean;
  method?: string;
  userLogin?: string;
  accounts?: string[];
  summary: string;
  checkedAt?: number;
}

export interface AgentApiInfo {
  bin: string;
  found: boolean;
  source?: string;
}

export interface UnsupportedRepoInfo {
  rootDir: string;
  alias: string;
  remoteHost?: string;
  reason: 'non_github_remote' | 'no_remote' | string;
}

export interface WorkspaceContext {
  conversationId: string;
  workspacePaths: string[];
  detectedRepos: Array<{ repo: string; rootDir: string; alias: string }>;
  unsupportedRepos?: UnsupportedRepoInfo[];
  projectIds: string[];
  lastUserInputSig?: string;
  updatedAt: number;
}

export interface GlobalConfig {
  demoMode: boolean;
  demoCleared: boolean;
  wakeupEnabled: boolean;
  autoRegisterWorkspace: boolean;
  defaultAgentId: string;
  dismissedAutoRepos: string[];
  defaultPollIntervalSec: number;
  defaultModel: string;
  collapseBotNoise: boolean;
  notifyDesktop: boolean;
  projects: ProjectConfig[];
}

export interface PendingPaneWakeup {
  event_key: string;
  project_id: string;
  session_key: string;
  repo: string;
  number: number;
  kind: string;
  matched_rule: string;
  prompt_preview?: string;
}

export interface PaneWakeupOwner {
  projectId: string;
  paneId: string;
  sessionKey?: string;
  lastSeenAt: number;
  updatedAt: number;
}

export interface PaneScopeResult {
  owned: boolean;
  ownerPaneId: string | null;
  conflict: boolean;
  projectId: string;
  reason?: string;
}

export interface UiPayload {
  changed?: boolean;
  pluginVersion?: string;
  serverVersion?: string;
  config?: GlobalConfig;
  activeWorkspace?: WorkspaceContext | null;
  workspaceSource?: 'conversation' | 'global_active' | string;
  boundConversationId?: string;
  savedRepoScope?: string;
  lastDetectedWorkspace?: WorkspaceContext | null;
  hasLegacyWakeAgents?: boolean;
  legacyWakeAgentIds?: string[];
  projects?: ProjectConfig[];
  sessions?: SessionItem[];
  activeView?: { projectId: string | null; sessionKey: string | null };
  viewPaneId?: string;
  activeSession?: SessionItem | null;
  timeline?: TimelineEvent[];
  sidecar?: SidecarHealth;
  ghAuth?: GhAuthInfo | null;
  agentApi?: AgentApiInfo;
  wakeupLogs?: WakeupLogEntry[];
  paneWakeupOwners?: Record<string, PaneWakeupOwner>;
  pendingPaneCounts?: Record<string, number>;
  pendingPaneWakeups?: PendingPaneWakeup[];
  paneScope?: PaneScopeResult;
  savedProject?: ProjectConfig;
  seq?: number;
  triggerResult?: {
    triggered?: boolean;
    simulated?: boolean;
    routeMode?: string;
    reason?: string;
    detail?: string;
    conversationId?: string;
  };
  scanSummary?: {
    detectedRepos?: Array<{ repo: string; rootDir: string; alias: string }>;
    unsupportedRepos?: UnsupportedRepoInfo[];
    registeredCount?: number;
    projectIds?: string[];
    scanSource?: string;
    scannedPaths?: string[];
    reason?: string;
  };
  demoActionResult?: {
    routeMode?: string;
  };
  retryResult?: {
    triggered?: boolean;
    reason?: string;
  };
  markAllReadResult?: {
    updated: number;
  };
}

export interface DiagnosticsPayload {
  ghAuth?: GhAuthInfo;
  agentApi?: AgentApiInfo;
  sidecar?: SidecarHealth;
  dataDir?: string;
  configPath?: string;
  workflowYaml?: string;
  hostContext?: {
    hasConversationId: boolean;
    source: 'arg' | 'meta' | 'none';
    metaKeys: string[];
    supportsRoots: boolean;
  };
}

export interface GitHubAccessibleRepo {
  repo: string;
  name: string;
  owner: string;
  description: string;
  isPrivate: boolean;
  archived: boolean;
  pushedAt: string;
  htmlUrl: string;
  defaultBranch: string;
  openIssuesCount: number;
  permissions?: {
    pull?: boolean;
    push?: boolean;
    admin?: boolean;
  };
  configuredProjectId?: string;
  configuredWakeupEnabled?: boolean;
  suggestedCwd?: string;
}

export interface RepoCatalogPayload {
  ok: boolean;
  authRequired?: boolean;
  ghAuth?: GhAuthInfo | null;
  repos: GitHubAccessibleRepo[];
  total: number;
  fromCache?: boolean;
  fetchedAt?: number;
  error?: string;
  transient?: boolean;
  rawError?: string;
  platform?: string;
}

export interface PickFolderPayload {
  ok: boolean;
  supported: boolean;
  cancelled: boolean;
  reason?: string;
  error?: string;
  path: string;
}

export interface ImportPreviewPayload {
  found: boolean;
  id?: string;
  message?: string;
  legacyConfig?: { cwd?: string; heartbeat?: number | null };
  legacyState?: { handledCount?: number; beatComment?: number | null };
  suggestedProject?: ProjectConfig;
  safetyNote?: string;
}

export interface QuoteState {
  author: string;
  rawBody: string;
  snippet: string;
}

export interface HostCaps {
  message?: unknown;
  updateModelContext?: unknown;
  openLinks?: unknown;
}
