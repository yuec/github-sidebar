import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  applyWakeAgentImport,
  CONFIG_SCHEMA_DOCS,
  listLegacyWakeAgents,
  loadConfig,
  normalizeRepoSlug,
  previewWakeAgentImport,
  removeProjectConfig,
  ROUTE_MODES,
  saveConfig,
  upsertProjectConfig,
} from '../shared/config.mjs';
import { closeDb, getDb, PANE_OWNER_TTL_MS } from '../shared/db.mjs';
import { ensureDemoData, getDemoProjects, injectDemoWakeupEvent } from '../shared/demo-seed.mjs';
import { dispatchWakeupEvent, scheduleFailedWakeupRetry } from '../shared/dispatcher.mjs';
import {
  checkGhAuth,
  formatGhApiError,
  listAccessibleGitHubRepos,
  postGitHubComment,
  resolveProjectIdentity,
  syncSessionDetail,
} from '../shared/github-client.mjs';
import { getAgentApiResolution, getConfigPath, getDataDir } from '../shared/paths.mjs';
import {
  buildSessionKey,
  getWorkflowYamlTemplate,
  parseAgentApiConversationId,
} from '../shared/protocol.mjs';
import {
  getAggregatedSyncError,
  handleSyncTriggers,
  resolveGhAuthCached,
  syncAllProjects,
} from '../shared/sync-engine.mjs';
import { ensureWorkspaceProjectsRegistered, isSafeScanDir } from '../shared/workspace.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const execFileAsync = promisify(execFile);
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');
const DIST_APP_HTML = path.join(PLUGIN_ROOT, 'dist', 'app.html');
const APP_URI = 'ui://github-wakeup/app.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';

function getPluginVersion() {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8'));
    return String(manifest?.version || '1.0.0');
  } catch {
    return '1.0.0';
  }
}

const SERVER_BOOT_VERSION = getPluginVersion();

function readBuiltAppHtml() {
  const overridePath = process.env.GITHUB_WAKEUP_APP_HTML?.trim();
  const target = overridePath ? path.resolve(overridePath) : DIST_APP_HTML;
  if (fs.existsSync(target)) {
    return fs.readFileSync(target, 'utf8');
  }
  return `<!doctype html><html><body style="font-family:system-ui;padding:16px"><h3>GitHub Wakeup UI not built yet</h3><p>Run <code>npm run build</code> in <code>${PLUGIN_ROOT}</code>.</p></body></html>`;
}

function computeHeartbeatHealth(project, hbState) {
  if (!project?.heartbeatEnabled) {
    return {
      status: 'gray',
      label: '未启用心跳',
      beatAt: hbState?.beatAt || null,
      beatCommentId: hbState?.beatCommentId || null,
    };
  }
  const beatAt = hbState?.beatAt || project.demoHeartbeatAt || null;
  const beatMs = beatAt ? Date.parse(beatAt) : 0;
  const twoHoursMs = 2 * 60 * 60 * 1000;
  if (beatMs && Date.now() - beatMs <= twoHoursMs) {
    return {
      status: 'green',
      label: '2 小时内已更新',
      beatAt,
      beatCommentId: hbState?.beatCommentId || null,
    };
  }
  return {
    status: 'yellow',
    label: beatAt ? '心跳超时 (>2h)' : '等待首次心跳',
    beatAt,
    beatCommentId: hbState?.beatCommentId || null,
  };
}

function normalizeConversationId(raw) {
  const value = String(raw || '').trim();
  if (!value || value.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(value)) return '';
  return value;
}

function inspectCallConversationId(extra, args = null) {
  const argConvId = normalizeConversationId(args?.conversationId);
  const meta = extra?._meta && typeof extra._meta === 'object' ? extra._meta : null;
  const metaKeys = meta ? Object.keys(meta).slice(0, 20) : [];
  if (argConvId) {
    return { conversationId: argConvId, source: 'arg', metaKeys };
  }
  const metaConvId =
    normalizeConversationId(meta?.conversationId) ||
    normalizeConversationId(meta?.['com.google.antigravity/conversationId']) ||
    normalizeConversationId(meta?.['com.google.antigravity/message']?.conversationId);
  if (metaConvId) {
    return { conversationId: metaConvId, source: 'meta', metaKeys };
  }
  return { conversationId: '', source: 'none', metaKeys };
}

function extractCallConversationId(extra, args = null) {
  return inspectCallConversationId(extra, args).conversationId;
}

function normalizeUiScope(raw) {
  const value = String(raw || '').trim();
  if (!value || value.length > 128 || /[\r\n\0]/.test(value)) return '';
  return value;
}

function resolveSavedRepoScope(db, cfg, { extra = null, conversationId = '' } = {}) {
  const realProjects = Array.isArray(cfg?.projects) ? cfg.projects : [];
  const isValidScope = (scope) =>
    scope === 'auto' || scope === 'all' || realProjects.some((p) => p.id === scope);
  const callConvId = extractCallConversationId(extra, { conversationId });
  if (callConvId) {
    const convScope = normalizeUiScope(db.getKv(`pane_ui_scope:${callConvId}`, ''));
    if (convScope && isValidScope(convScope)) {
      return convScope;
    }
  }
  return '';
}

function resolveWorkspaceContext(db, extra, conversationId = '') {
  const callConvId = extractCallConversationId(extra, { conversationId });
  if (callConvId) {
    const perConv = db.getKv(`workspace_context:${callConvId}`, null);
    if (perConv) {
      return { activeWorkspace: perConv, workspaceSource: 'conversation', boundConversationId: callConvId };
    }
  }
  return {
    activeWorkspace: db.getKv('active_workspace_context', null),
    workspaceSource: 'global_active',
    boundConversationId: callConvId,
  };
}

function getEffectiveProjects(
  db,
  cfg,
  activeWorkspaceOverride = undefined,
  { workspaceSource = 'global_active' } = {}
) {
  const real = Array.isArray(cfg.projects) ? cfg.projects : [];
  const rawList = real.length > 0 ? real : cfg.demoMode && !cfg.demoCleared ? getDemoProjects() : [];
  const activeWorkspace =
    activeWorkspaceOverride !== undefined
      ? activeWorkspaceOverride
      : db.getKv('active_workspace_context', null);
  const isExactConv = workspaceSource === 'conversation';
  const currentIds = new Set(
    isExactConv && Array.isArray(activeWorkspace?.projectIds) ? activeWorkspace.projectIds : []
  );
  const cachedAuth = db.getKv('gh_auth_cache', null);
  const mapped = rawList.map((p) => {
    const rawSyncState = db.getKv(`project_sync:${p.id}`, null);
    let syncState = rawSyncState;
    if (
      rawSyncState?.lastError &&
      (typeof rawSyncState.lastErrorTransient !== 'boolean' || rawSyncState.lastErrorRaw === undefined)
    ) {
      const formatted = formatGhApiError(rawSyncState.lastError);
      syncState = {
        ...rawSyncState,
        lastErrorRaw: String(rawSyncState.lastErrorRaw || rawSyncState.lastError),
        lastError: formatted.summary || rawSyncState.lastError,
        lastErrorTransient: formatted.transient,
      };
    }
    const hbState = db.getKv(`heartbeat_state:${p.id}`, null);
    const ident = p.isDemo
      ? { login: '', source: 'demo', gitLocalUserName: '', effectiveAgentId: p.agentId || '' }
      : resolveProjectIdentity(p, cachedAuth, { defaultAgentId: cfg?.defaultAgentId || '' });
    return {
      ...p,
      resolvedLogin: ident.login,
      resolvedLoginSource: ident.source,
      gitLocalUserName: ident.gitLocalUserName,
      effectiveAgentId: ident.effectiveAgentId,
      isCurrentWorkspace: currentIds.has(p.id),
      syncState,
      heartbeatHealth: computeHeartbeatHealth(p, hbState),
    };
  });
  return mapped.sort((a, b) => Number(b.isCurrentWorkspace) - Number(a.isCurrentWorkspace));
}

function getSidecarHealth(db, cfg = null) {
  const hb = db.getKv('sidecar_heartbeat', null);
  if (!hb) {
    return {
      running: false,
      status: 'not_started',
      mode: 'unknown',
      lastPollAt: 0,
      lastError: '',
      lastErrorTransient: false,
      projectErrors: [],
      updatedAt: 0,
    };
  }
  const stale = Date.now() - Number(hb.updatedAt || 0) > 25000;
  if (hb.status === 'auth_error' || hb.status === 'network_retry') {
    return {
      ...hb,
      lastErrorTransient: hb.status === 'network_retry' || Boolean(hb.lastErrorTransient),
      projectErrors: [],
      running: !stale && hb.status !== 'stopped',
      stale,
    };
  }
  if (Array.isArray(cfg?.projects)) {
    const enabled = cfg.demoMode ? [] : cfg.projects.filter((p) => p.enabled);
    const agg = getAggregatedSyncError(db, enabled);
    return {
      ...hb,
      lastError: agg.lastError,
      lastErrorTransient: agg.lastErrorTransient,
      projectErrors: agg.errors,
      running: !stale && hb.status !== 'stopped',
      stale,
    };
  }
  return {
    ...hb,
    lastErrorTransient: Boolean(hb.lastErrorTransient),
    projectErrors: Array.isArray(hb.projectErrors) ? hb.projectErrors : [],
    running: !stale && hb.status !== 'stopped',
    stale,
  };
}

function compactSessionListItem(s) {
  return {
    session_key: s.session_key,
    project_id: s.project_id,
    repo: s.repo,
    number: s.number,
    kind: s.kind,
    title: s.title,
    state: s.state,
    is_draft: s.is_draft,
    is_merged: s.is_merged,
    author_login: s.author_login,
    html_url: s.html_url,
    labels: s.labels,
    assignees: Array.isArray(s.assignees) ? s.assignees : [],
    reviewers: Array.isArray(s.reviewers) ? s.reviewers : [],
    last_actor: s.last_actor,
    last_preview: s.last_preview,
    last_event_at: s.last_event_at,
    updated_at_iso: s.updated_at_iso,
    unread_count: s.unread_count,
    pending_wakeup: s.pending_wakeup,
    pending_action: s.pending_action,
    pinned: s.pinned,
    muted: s.muted,
    participated: s.participated,
    route_mode_override: s.route_mode_override,
    source: s.source,
    bound_conversation_id: s.bound_conversation_id,
    bound_route_mode: s.bound_route_mode,
    ...(typeof s.related_to_me === 'boolean' ? { related_to_me: s.related_to_me } : {}),
  };
}

function formatSessionTranscript(session, timeline = []) {
  if (!session) return '(No GitHub Issue/PR session selected.)';
  const kindLabel = session.kind === 'pr' ? `PR #${session.number}` : `Issue #${session.number}`;
  const stateLabel = session.is_merged
    ? 'merged'
    : session.is_draft
      ? 'draft'
      : session.state;
  const labels = (session.labels || []).map((l) => l.name).join(', ') || 'none';
  const lines = [
    `GitHub ${kindLabel}: ${session.title} [${stateLabel}]`,
    `Repo: ${session.repo} | URL: ${session.html_url}`,
    `Author: ${session.author_login} | Labels: ${labels}`,
    `Bound Conversation: ${session.bound_conversation_id || 'unbound'}`,
    '',
    '--- Body ---',
    session.body || '(empty body)',
    '',
    `--- Timeline (${timeline.length} events) ---`,
  ];

  for (const ev of timeline) {
    const time = ev.created_at_iso || new Date(ev.created_at_ms).toISOString();
    const tag =
      ev.event_type === 'review'
        ? `[REVIEW:${ev.review_state}]`
        : `[${ev.event_type.toUpperCase()}]`;
    lines.push(`${tag} ${ev.author_login} (${time}):`);
    lines.push(ev.body);
    lines.push('');
  }
  return lines.join('\n');
}

function buildUiState(db, cfg, { paneId = null, projectId = null, extra = null, conversationId = '' } = {}) {
  if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) {
    ensureDemoData(db);
  }

  const { activeWorkspace, workspaceSource, boundConversationId } = resolveWorkspaceContext(
    db,
    extra,
    conversationId
  );
  const savedRepoScope = resolveSavedRepoScope(db, cfg, { extra, conversationId });
  const projects = getEffectiveProjects(db, cfg, activeWorkspace, { workspaceSource });
  const cachedAuth = db.getKv('gh_auth_cache', null);
  const rawSessions = db.listSessions({ limit: 300 });
  const sessions = db.annotateSessionsRelation(rawSessions, projects, {
    ghLogin: cachedAuth?.userLogin || '',
    defaultAgentId: cfg?.defaultAgentId || '',
  });
  const cleanPane = String(paneId || '').trim();
  const lockedPid = String(projectId || '').trim();
  let activeView = null;

  if (cleanPane) {
    const candidates = lockedPid ? sessions.filter((s) => s.project_id === lockedPid) : sessions;
    const savedPaneView = db.getKv(`pane_active_view:${cleanPane}`, null);
    if (
      savedPaneView?.sessionKey &&
      candidates.some((s) => s.session_key === savedPaneView.sessionKey)
    ) {
      activeView = savedPaneView;
    } else {
      const first = candidates.find((s) => s.related_to_me !== false) || candidates[0] || null;
      activeView = first
        ? { projectId: first.project_id, sessionKey: first.session_key, updatedAt: Date.now() }
        : { projectId: lockedPid || projects[0]?.id || null, sessionKey: null, updatedAt: Date.now() };
    }
    db.touchPaneSession(cleanPane, activeView.sessionKey || '');
  } else {
    activeView = db.getActiveView();
    if (!activeView?.sessionKey || !sessions.some((s) => s.session_key === activeView.sessionKey)) {
      const first = sessions.find((s) => s.related_to_me !== false) || sessions[0] || null;
      activeView = first
        ? db.setActiveView(first.project_id, first.session_key)
        : { projectId: projects[0]?.id || null, sessionKey: null, updatedAt: Date.now() };
    }
  }

  const rawActiveSession = activeView.sessionKey ? db.getSession(activeView.sessionKey) : null;
  const activeSession = rawActiveSession
    ? sessions.find((s) => s.session_key === rawActiveSession.session_key) ||
      db.annotateSessionsRelation([rawActiveSession], projects, {
        ghLogin: cachedAuth?.userLogin || '',
        defaultAgentId: cfg?.defaultAgentId || '',
      })[0]
    : null;
  const timeline = activeSession ? db.listTimelineEvents(activeSession.session_key, { limit: 200 }) : [];

  return {
    pluginVersion: getPluginVersion(),
    serverVersion: SERVER_BOOT_VERSION,
    config: {
      demoMode: cfg.demoMode,
      demoCleared: cfg.demoCleared,
      wakeupEnabled: Boolean(cfg.wakeupEnabled),
      autoRegisterWorkspace: cfg.autoRegisterWorkspace !== false,
      defaultAgentId: cfg.defaultAgentId || '',
      dismissedAutoRepos: cfg.dismissedAutoRepos || [],
      defaultPollIntervalSec: cfg.defaultPollIntervalSec,
      defaultModel: cfg.defaultModel,
      collapseBotNoise: cfg.collapseBotNoise,
      notifyDesktop: cfg.notifyDesktop,
      projects: cfg.projects,
    },
    activeWorkspace,
    workspaceSource,
    boundConversationId,
    savedRepoScope,
    lastDetectedWorkspace: db.getKv('last_detected_workspace_context', null),
    hasLegacyWakeAgents: listLegacyWakeAgents().length > 0,
    legacyWakeAgentIds: listLegacyWakeAgents(),
    projects,
    sessions: sessions.map(compactSessionListItem),
    activeView,
    viewPaneId: cleanPane,
    activeSession,
    timeline,
    sidecar: getSidecarHealth(db, cfg),
    ghAuth: db.getKv('gh_auth_cache', null),
    agentApi: getAgentApiResolution(),
    wakeupLogs: db.listWakeupLogs(30),
    paneWakeupOwners: db.getPaneWakeupOwners({ maxAgeMs: PANE_OWNER_TTL_MS }),
    pendingPaneCounts: db.countPendingPaneWakeupsByProject(),
    pendingPaneWakeups:
      cleanPane && lockedPid
        ? db.listPendingPaneWakeups(10, {
            projectId: lockedPid,
            paneId: cleanPane,
            requireOwner: true,
            ownerMaxAgeMs: PANE_OWNER_TTL_MS,
          })
        : [],
    seq: db.getSyncSeq(),
  };
}

function resolveSessionArg(db, { sessionKey, repo, number } = {}) {
  if (sessionKey) {
    const byKey = db.getSession(sessionKey);
    if (byKey) return byKey;
  }
  if (repo && number) {
    const norm = normalizeRepoSlug(repo) || repo;
    return db.findSessionByRepoNumber(norm, Number(number));
  }
  const active = db.getActiveView();
  if (active?.sessionKey) {
    return db.getSession(active.sessionKey);
  }
  return null;
}

function findProjectForSession(db, cfg, session) {
  const projects = getEffectiveProjects(db, cfg);
  return (
    projects.find((p) => p.id === session.project_id) ||
    projects.find((p) => p.repo.toLowerCase() === session.repo.toLowerCase()) ||
    null
  );
}

const SERVER_INSTRUCTIONS = [
  'Messages starting with `[GitHub Wakeup]` and ending with `ref: repo=<owner/repo> number=<N> kind=<issue|pr> action=<action> event=<key>` are wakeup events dispatched by the GitHub Wakeup plugin:',
  '1. Call `gh_wakeup_read_session` with `repo` and `number` (and `refresh=true`) to inspect the full canonical Issue/PR body, comments, and reviews before acting.',
  '2. Follow the target repository CLAUDE.md, AGENTS.md, and SOP conventions.',
  '3. Never post GitHub comments unless explicitly intended or required by the repository SOP; use `gh_wakeup_reply` with `dryRun=true` when previewing.',
].join('\n');

const server = new McpServer(
  {
    name: 'github-wakeup',
    version: getPluginVersion(),
  },
  {
    capabilities: {
      resources: {},
      tools: {},
    },
    instructions: SERVER_INSTRUCTIONS,
  }
);

// 1. MCP App UI Resource
server.registerResource(
  'github-wakeup-app',
  APP_URI,
  {
    title: 'GitHub Wakeup App',
    description: 'Interactive project-grouped Issue/PR conversation sidebar and wakeup console.',
    mimeType: APP_MIME_TYPE,
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME_TYPE,
        text: readBuiltAppHtml(),
      },
    ],
  })
);

// 2. Context Resources
server.registerResource(
  'github-wakeup-active',
  'github-wakeup://active',
  {
    title: 'Active GitHub Issue/PR Session',
    description: 'Plain-text transcript of the Issue or PR currently selected in the GitHub Wakeup sidebar.',
    mimeType: 'text/plain',
  },
  async () => {
    const db = getDb();
    const cfg = loadConfig();
    if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) ensureDemoData(db);
    const active = db.getActiveView();
    const session = active?.sessionKey
      ? db.getSession(active.sessionKey)
      : db.listSessions({ limit: 1 })[0] || null;
    const timeline = session ? db.listTimelineEvents(session.session_key) : [];
    return {
      contents: [
        {
          uri: 'github-wakeup://active',
          mimeType: 'text/plain',
          text: formatSessionTranscript(session, timeline),
        },
      ],
    };
  }
);

server.registerResource(
  'github-wakeup-session',
  new ResourceTemplate('github-wakeup://session/{owner}/{repo}/{number}', { list: undefined }),
  {
    title: 'GitHub Issue/PR Session Transcript',
    description: 'Plain-text transcript of a cached GitHub Issue or Pull Request.',
    mimeType: 'text/plain',
  },
  async (uri, variables) => {
    const db = getDb();
    const cfg = loadConfig();
    if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) ensureDemoData(db);
    const repoSlug = `${variables?.owner || ''}/${variables?.repo || ''}`;
    const num = Number(variables?.number || 0);
    const session = db.findSessionByRepoNumber(repoSlug, num);
    const timeline = session ? db.listTimelineEvents(session.session_key) : [];
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: 'text/plain',
          text: formatSessionTranscript(session, timeline),
        },
      ],
    };
  }
);

server.registerResource(
  'github-wakeup-status',
  'github-wakeup://status',
  {
    title: 'GitHub Wakeup Status & Config',
    description: 'Current projects, Sidecar health, agentapi resolution, and recent wakeup logs.',
    mimeType: 'application/json',
  },
  async () => {
    const db = getDb();
    const cfg = loadConfig();
    const state = buildUiState(db, cfg);
    return {
      contents: [
        {
          uri: 'github-wakeup://status',
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              dataDir: getDataDir(),
              configPath: getConfigPath(),
              demoMode: cfg.demoMode,
              projects: state.projects,
              sidecar: state.sidecar,
              ghAuth: state.ghAuth,
              agentApi: state.agentApi,
              recentWakeups: state.wakeupLogs.slice(0, 15),
              schema: CONFIG_SCHEMA_DOCS,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// 3. Model-Visible Tools (12 required tools)

async function collectCallWorkspacePaths({ workspacePath, extra } = {}) {
  const candidatePaths = [];
  if (workspacePath && String(workspacePath).trim()) {
    candidatePaths.push(String(workspacePath).trim());
  }
  const meta = extra?._meta;
  if (Array.isArray(meta?.workspacePaths)) {
    candidatePaths.push(...meta.workspacePaths);
  } else if (typeof meta?.workspacePath === 'string' && meta.workspacePath.trim()) {
    candidatePaths.push(meta.workspacePath.trim());
  }
  if (candidatePaths.length === 0) {
    try {
      if (server.server.getClientCapabilities?.()?.roots) {
        const rootsRes = await Promise.race([
          server.server.listRoots(),
          new Promise((resolve) => setTimeout(() => resolve(null), 600)),
        ]);
        const roots = Array.isArray(rootsRes?.roots) ? rootsRes.roots : [];
        for (const r of roots) {
          if (typeof r?.uri === 'string' && r.uri.startsWith('file://')) {
            try {
              candidatePaths.push(fileURLToPath(r.uri));
            } catch {
              // ignore malformed URI
            }
          }
        }
      }
    } catch {
      // ignore if host does not provide roots
    }
  }
  return Array.from(new Set(candidatePaths.map((p) => String(p || '').trim()).filter(Boolean)));
}

async function detectWorkspaceFromCall(db, { workspacePath, extra, conversationId = '' } = {}) {
  const candidatePaths = await collectCallWorkspacePaths({ workspacePath, extra });
  if (candidatePaths.length === 0) return null;
  const convId =
    extractCallConversationId(extra, { conversationId }) ||
    String(process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim();
  return ensureWorkspaceProjectsRegistered(db, candidatePaths, { conversationId: convId });
}

server.registerTool(
  'open_github_wakeup',
  {
    title: 'GitHub Wakeup',
    description:
      'Open or focus the GitHub Wakeup conversational Issue/PR sidebar UI in Antigravity.',
    inputSchema: {
      projectId: z.string().optional().describe('Optional project ID to focus.'),
      sessionKey: z.string().optional().describe('Optional session key (owner/repo#number) to focus.'),
      workspacePath: z.string().optional().describe('Optional local workspace path to auto-detect and register git repository.'),
      conversationId: z.string().optional().describe('Optional current Antigravity conversationId to bind this side pane to its own workspace.'),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'GitHub Wakeup' },
          { type: 'global', title: 'GitHub Wakeup' },
        ],
      },
    },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    await detectWorkspaceFromCall(db, {
      workspacePath: args.workspacePath,
      extra,
      conversationId: args.conversationId,
    }).catch(() => {});
    const cfg = loadConfig();
    if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) {
      ensureDemoData(db);
    }

    if (args.sessionKey) {
      const s = db.getSession(args.sessionKey);
      if (s) {
        db.setActiveView(s.project_id, s.session_key);
        db.updateSessionFlags(s.session_key, { unread_count: 0 });
      }
    } else if (args.projectId) {
      const projSessions = db.listSessions({ projectId: args.projectId, limit: 1 });
      db.setActiveView(args.projectId, projSessions[0]?.session_key || null);
    }

    const state = buildUiState(db, cfg, { extra, conversationId: args.conversationId });
    const summary = [
      `GitHub Wakeup ready (${cfg.demoMode && cfg.projects.length === 0 ? 'Demo Mode' : 'Live Mode'}, wakeupEnabled=${cfg.wakeupEnabled}).`,
      `Projects: ${state.projects.length} | Cached sessions: ${state.sessions.length}.`,
      state.activeSession
        ? `Active: ${state.activeSession.repo}#${state.activeSession.number} (${state.activeSession.title})`
        : 'Active: none',
    ].join('\n');

    return {
      content: [{ type: 'text', text: summary }],
      structuredContent: state,
    };
  }
);

const customLabelMappingSchema = z.object({
  label: z.string().optional().describe('Exact label name to match.'),
  pattern: z.string().optional().describe('Optional regex pattern to match labels.'),
  action: z.string().optional().describe('Wakeup action name (e.g. 派活, 评审, CI 失败).'),
  agentId: z.string().optional().describe('Target agent ID or * for project agentId.'),
});

server.registerTool(
  'gh_wakeup_list_projects',
  {
    title: 'List GitHub Wakeup Projects',
    description:
      'List all monitored GitHub repositories (or Demo projects when unconfigured), including route modes, polling intervals, and heartbeat health.',
    inputSchema: {
      includeDemo: z.boolean().optional().describe('Include demo projects if demoMode is active (default true).'),
    },
  },
  async (args = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    if (args.includeDemo !== false && cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) {
      ensureDemoData(db);
    }
    const projects = getEffectiveProjects(db, cfg);
    const text =
      projects.length === 0
        ? 'No projects configured.'
        : projects
            .map(
              (p) =>
                `- [${p.id}] ${p.alias} (${p.repo}) agent=${p.agentId || p.effectiveAgentId || 'auto'} route=${p.routeMode} poll=${p.pollIntervalSec}s hb=${p.heartbeatHealth.status}${p.isDemo ? ' [DEMO]' : ''}`
            )
            .join('\n');
    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        demoMode: cfg.demoMode,
        projects,
      },
    };
  }
);

server.registerTool(
  'gh_wakeup_upsert_project',
  {
    title: 'Add or Update GitHub Wakeup Project',
    description:
      'Create or update a monitored GitHub repository configuration with independent agentId, routeMode, polling interval, and optional heartbeat settings.',
    inputSchema: {
      id: z.string().optional().describe('Optional stable project ID.'),
      repo: z.string().min(3).describe('GitHub repository in owner/name format or URL.'),
      alias: z.string().optional().describe('Display alias for UI grouping.'),
      cwd: z.string().optional().describe('Local working directory path for the repository.'),
      agentId: z.string().optional().describe('Agent identifier used in labels like 叫醒:<agentId>.'),
      enabled: z.boolean().optional().describe('Enable polling for this project (default true).'),
      wakeupEnabled: z.boolean().optional().describe('Enable automatic wakeup dispatch for this project (default true).'),
      pollIntervalSec: z.number().int().min(15).max(3600).optional().describe('Polling interval in seconds (default 30, min 15).'),
      routeMode: z.enum(ROUTE_MODES).optional().describe('Wakeup route mode: active-pane | per-project | notify-only.'),
      projectConversationId: z.string().optional().describe('Fixed Antigravity conversation ID for per-project mode.'),
      model: z.string().optional().describe('Model tier passed to agentapi (inherit | flash_lite | flash | pro | model_id).'),
      cooldownSec: z.number().int().min(0).max(86400).optional().describe('Cooldown seconds between wakeups per Issue/PR.'),
      baselineOnlyOnFirstSync: z.boolean().optional().describe('Seed existing items on first sync without triggering storm (default true).'),
      customLabelMappings: z.array(customLabelMappingSchema).optional().describe('Optional custom label mapping rules.'),
      prInboxNumber: z.number().int().positive().nullable().optional().describe('Optional PR number monitored as an inbox.'),
      watchWorkflows: z.boolean().optional().describe('Monitor GitHub Actions workflow_run failures and recoveries.'),
      watchMentions: z.boolean().optional().describe('Monitor @<ghLogin> / @agentId mentions across all repo Issues and PRs (default true).'),
      watchAssignees: z.boolean().optional().describe('Trigger wakeup once when an open Issue/PR is assigned to @<ghLogin> / @agentId, including self-assignment (default false).'),
      watchPinnedComments: z.boolean().optional().describe('Monitor new comments on pinned/participated issues.'),
      heartbeatEnabled: z.boolean().optional().describe('Enable heartbeat comment updates (default false).'),
      heartbeatIssue: z.number().int().positive().nullable().optional().describe('Issue number for heartbeat comment updates.'),
      heartbeatEveryMin: z.number().int().min(5).max(1440).optional().describe('Heartbeat update interval in minutes (default 60).'),
    },
  },
  async (args) => {
    const db = getDb();
    const { config, project } = upsertProjectConfig(args);
    db.deleteDemoData();
    db.bumpSyncSeq();
    return {
      content: [
        {
          type: 'text',
          text: `Saved project ${project.alias} (${project.repo}) [id=${project.id}, route=${project.routeMode}, agent=${project.agentId || 'auto'}, heartbeatEnabled=${project.heartbeatEnabled}].`,
        },
      ],
      structuredContent: { project, projects: getEffectiveProjects(db, config) },
    };
  }
);

server.registerTool(
  'gh_wakeup_remove_project',
  {
    title: 'Remove GitHub Wakeup Project',
    description: 'Remove a monitored repository by projectId or owner/repo and optionally purge its cached sessions.',
    inputSchema: {
      projectId: z.string().describe('Project ID or owner/repo string.'),
      purgeCache: z.boolean().optional().describe('Delete cached sessions and logs for this project (default true).'),
    },
  },
  async (args) => {
    const db = getDb();
    const { config, removed } = removeProjectConfig(args.projectId);
    if (!removed) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Project not found: ${args.projectId}` }],
      };
    }
    if (args.purgeCache !== false) {
      db.deleteProjectData(removed.id);
    }
    db.bumpSyncSeq();
    return {
      content: [{ type: 'text', text: `Removed project ${removed.alias} (${removed.repo}).` }],
      structuredContent: { removed, projects: getEffectiveProjects(db, config) },
    };
  }
);

server.registerTool(
  'gh_wakeup_list_sessions',
  {
    title: 'List GitHub Issue/PR Sessions',
    description: 'Search and list Issue and PR sessions across projects with status, pending wakeup, unread, and binding metadata.',
    inputSchema: {
      projectId: z.string().optional().describe('Filter by project ID.'),
      filter: z.enum(['all', 'pending', 'unread', 'issue', 'pr', 'closed']).optional().describe('Filter chip (default all).'),
      query: z.string().optional().describe('Search by #number, title, comment text, or label.'),
      onlyMine: z.boolean().optional().describe('Only return sessions related to the resolved account (default false).'),
      limit: z.number().int().min(1).max(200).optional().describe('Max sessions to return (default 50).'),
    },
  },
  async (args = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) ensureDemoData(db);
    const rawSessions = db.listSessions({
      projectId: args.projectId || null,
      filter: args.filter || 'all',
      query: args.query || '',
      limit: args.onlyMine ? Math.max(200, args.limit || 50) : args.limit || 50,
    });
    const projects = getEffectiveProjects(db, cfg);
    const cachedAuth = db.getKv('gh_auth_cache', null);
    let sessions = db.annotateSessionsRelation(rawSessions, projects, {
      ghLogin: cachedAuth?.userLogin || '',
      defaultAgentId: cfg?.defaultAgentId || '',
    });
    if (args.onlyMine) {
      sessions = sessions.filter((s) => s.related_to_me !== false).slice(0, args.limit || 50);
    }
    const text =
      sessions.length === 0
        ? 'No matching Issue/PR sessions found.'
        : sessions
            .map((s) => {
              const tags = [];
              if (s.pinned) tags.push('pinned');
              if (s.pending_wakeup) tags.push(`pending:${s.pending_action || 'wakeup'}`);
              if (s.unread_count > 0) tags.push(`unread=${s.unread_count}`);
              if (s.bound_conversation_id) tags.push(`bound=${s.bound_conversation_id.slice(0, 8)}`);
              return `- [${s.session_key}] (${s.kind}/${s.state}) ${s.title}${tags.length ? ` [${tags.join(', ')}]` : ''}`;
            })
            .join('\n');
    return {
      content: [{ type: 'text', text }],
      structuredContent: { sessions: sessions.map(compactSessionListItem) },
    };
  }
);

server.registerTool(
  'gh_wakeup_read_session',
  {
    title: 'Read GitHub Issue/PR Session Timeline',
    description:
      'Read the canonical Issue or PR body, labels, Antigravity conversation binding, and full comment/review/system timeline. Set refresh=true to fetch live updates from GitHub via gh CLI.',
    inputSchema: {
      sessionKey: z.string().optional().describe('Session key in owner/repo#number format.'),
      repo: z.string().optional().describe('Repository in owner/name format.'),
      number: z.number().int().positive().optional().describe('Issue or PR number.'),
      refresh: z.boolean().optional().describe('Fetch fresh comments and reviews via gh CLI (skipped for Demo sessions).'),
    },
  },
  async (args = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) ensureDemoData(db);
    let session = resolveSessionArg(db, args);
    if (!session) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Issue/PR session not found. Call gh_wakeup_list_sessions first.' }],
      };
    }

    if (args.refresh && session.source !== 'demo') {
      const project = findProjectForSession(db, cfg, session);
      if (project) {
        const auth = await resolveGhAuthCached(db);
        const ident = resolveProjectIdentity(project, auth, {
          defaultAgentId: cfg?.defaultAgentId || '',
        });
        const prevBaseline = db.getKv(`project_baseline:${project.id}`, null);
        const dRes = await syncSessionDetail(db, project, session.number, {
          isPr: session.kind === 'pr',
          selfLogin: ident.login || auth.userLogin || '',
          force: true,
          baselineOnly: project.baselineOnlyOnFirstSync !== false,
          isProjectSeeded: Boolean(prevBaseline),
          projectBaselineMs: prevBaseline ? Number(prevBaseline.baselineMs || 0) : null,
          updatedIso: session.updated_at_iso || '',
        });
        if (dRes?.triggers?.length > 0) {
          await handleSyncTriggers(db, cfg, project, { detailTriggers: dRes.triggers });
        }
        session = db.getSession(session.session_key);
      }
    }

    const timeline = db.listTimelineEvents(session.session_key);
    return {
      content: [{ type: 'text', text: formatSessionTranscript(session, timeline) }],
      structuredContent: { session, timeline },
    };
  }
);

server.registerTool(
  'gh_wakeup_mark_session',
  {
    title: 'Update Issue/PR Session State or Binding',
    description:
      'Mark an Issue/PR session as read/unread, pinned/unpinned, muted/unmuted, set routeMode override, or bind/unbind an Antigravity conversationId reference.',
    inputSchema: {
      sessionKey: z.string().optional().describe('Session key (owner/repo#number).'),
      repo: z.string().optional().describe('Repository owner/name.'),
      number: z.number().int().positive().optional().describe('Issue or PR number.'),
      markRead: z.boolean().optional().describe('true clears unread_count, false sets unread_count=1.'),
      pinned: z.boolean().optional().describe('Pin or unpin session at top of list.'),
      muted: z.boolean().optional().describe('Mute or unmute automatic wakeup notifications for this session.'),
      routeModeOverride: z.enum(['', ...ROUTE_MODES]).optional().describe('Route mode override for this Issue/PR (empty string resets to project default).'),
      bindConversationId: z.string().nullable().optional().describe('Bind a specific Antigravity conversationId, or null/empty to unbind.'),
    },
  },
  async (args) => {
    const db = getDb();
    const session = resolveSessionArg(db, args);
    if (!session) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Session not found.' }],
      };
    }

    const patch = {};
    if (args.markRead === true) patch.unread_count = 0;
    else if (args.markRead === false) patch.unread_count = Math.max(1, session.unread_count || 1);
    if (typeof args.pinned === 'boolean') patch.pinned = args.pinned;
    if (typeof args.muted === 'boolean') patch.muted = args.muted;
    if (typeof args.routeModeOverride === 'string') patch.route_mode_override = args.routeModeOverride;

    let updated = Object.keys(patch).length > 0 ? db.updateSessionFlags(session.session_key, patch) : session;

    if (args.bindConversationId !== undefined) {
      const cleanId = String(args.bindConversationId || '').trim();
      if (cleanId) {
        db.bindIssueSession({
          sessionKey: session.session_key,
          conversationId: cleanId,
          routeMode: args.routeModeOverride || session.route_mode_override || 'active-pane',
          title: session.title,
        });
      } else {
        db.unbindIssueSession(session.session_key);
      }
      updated = db.getSession(session.session_key);
    }

    return {
      content: [
        {
          type: 'text',
          text: `Updated ${updated.session_key}: pinned=${updated.pinned}, muted=${updated.muted}, unread=${updated.unread_count}, bound=${updated.bound_conversation_id || 'none'}.`,
        },
      ],
      structuredContent: { session: updated },
    };
  }
);

server.registerTool(
  'gh_wakeup_reply',
  {
    title: 'Reply to GitHub Issue or PR',
    description:
      'Post a comment to a GitHub Issue or PR via gh CLI. Supports dryRun=true to preview the exact payload without touching GitHub.',
    inputSchema: {
      sessionKey: z.string().optional().describe('Session key (owner/repo#number).'),
      repo: z.string().optional().describe('Repository owner/name.'),
      number: z.number().int().positive().optional().describe('Issue or PR number.'),
      body: z.string().min(1).describe('Markdown comment body.'),
      dryRun: z.boolean().optional().describe('If true, return preview only without sending to GitHub.'),
    },
  },
  async (args) => {
    const db = getDb();
    const session = resolveSessionArg(db, args);
    const repo = normalizeRepoSlug(args.repo || session?.repo || '');
    const number = Number(args.number || session?.number || 0);
    if (!repo || !number) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Must specify a valid sessionKey or repo + number.' }],
      };
    }

    if (session?.source === 'demo' && !args.dryRun) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Demo 会话不允许向真实 GitHub 发评论；请使用 dryRun=true 预览，或切换到真实仓库。' }],
      };
    }

    const auth = args.dryRun ? { userLogin: '' } : await resolveGhAuthCached(db);
    const cfg = loadConfig();
    const project = session
      ? findProjectForSession(db, cfg, session)
      : (cfg.projects || []).find((p) => p.repo.toLowerCase() === repo.toLowerCase()) || null;
    const replySelfLogin = args.dryRun
      ? ''
      : project
        ? resolveProjectIdentity(project, auth, { defaultAgentId: cfg?.defaultAgentId || '' }).login ||
          auth.userLogin ||
          ''
        : auth.userLogin || '';
    const res = await postGitHubComment(db, {
      repo,
      number,
      body: args.body,
      selfLogin: replySelfLogin,
      dryRun: Boolean(args.dryRun),
    });

    return {
      content: [
        {
          type: 'text',
          text: res.dryRun
            ? `[DryRun] Would post comment to ${repo}#${number}:\n\n${res.body}`
            : `Posted comment to ${repo}#${number} (id=${res.comment?.id || 'ok'}).`,
        },
      ],
      structuredContent: res,
    };
  }
);

server.registerTool(
  'gh_wakeup_sync_now',
  {
    title: 'Sync GitHub Wakeup Projects Now',
    description:
      'Trigger an immediate ETag-aware sync for one project or all enabled projects.',
    inputSchema: {
      projectId: z.string().optional().describe('Optional project ID or owner/repo to sync (omit for all enabled projects).'),
      force: z.boolean().optional().describe('Bypass ETag cache (default false).'),
    },
  },
  async (args = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    if (cfg.projects.length === 0) {
      return {
        content: [{ type: 'text', text: 'No real projects configured (currently in Demo mode).' }],
        structuredContent: { synced: false, demoMode: cfg.demoMode, results: [], errors: [] },
      };
    }
    const res = await syncAllProjects(db, cfg, {
      projectId: args.projectId || null,
      force: Boolean(args.force),
    });
    const text = [
      `Auth: ${res.auth.ok ? `OK (${res.auth.userLogin || res.auth.method})` : `FAILED (${res.auth.summary})`}`,
      ...res.results.map(
        (r) =>
          `- ${r.repo}: open=${r.openCount}, matched=${r.matchedOpenCount}, notModified=${r.notModified}, dispatched=${r.dispatched.length}`
      ),
      ...res.errors.map((e) => `- ERROR ${e.repo}: ${e.error}`),
    ].join('\n');
    return {
      content: [{ type: 'text', text }],
      structuredContent: res,
    };
  }
);

server.registerTool(
  'gh_wakeup_trigger_issue',
  {
    title: 'Trigger Wakeup Dispatch for an Issue/PR',
    description:
      'Manually dispatch a wakeup notification for a specific Issue or PR using its configured or overridden routeMode. Supports dryRun=true.',
    inputSchema: {
      sessionKey: z.string().optional().describe('Session key (owner/repo#number).'),
      repo: z.string().optional().describe('Repository owner/name.'),
      number: z.number().int().positive().optional().describe('Issue or PR number.'),
      action: z.string().optional().describe('Action label such as 派活 or 评审.'),
      routeMode: z.enum(ROUTE_MODES).optional().describe('Optional routeMode override for this trigger.'),
      dryRun: z.boolean().optional().describe('Preview wakeup prompt and routing without calling agentapi.'),
    },
  },
  async (args = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) ensureDemoData(db);
    const session = resolveSessionArg(db, args);
    if (!session) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Session not found.' }],
      };
    }
    const project = findProjectForSession(db, cfg, session);
    if (!project) {
      return {
        isError: true,
        content: [{ type: 'text', text: `No project configuration found for ${session.repo}` }],
      };
    }

    const res = await dispatchWakeupEvent(db, cfg, {
      project,
      session,
      action: args.action || session.pending_action || '派活',
      matchedRule: 'manual_trigger',
      routeModeOverride: args.routeMode || '',
      ignoreCooldown: true,
      dryRun: Boolean(args.dryRun),
    });

    return {
      content: [
        {
          type: 'text',
          text: res.dryRun
            ? `[DryRun] routeMode=${res.routeMode}\n\n${res.prompt}`
            : `Triggered ${session.session_key} via ${res.routeMode}: status=${res.status || res.reason}${res.conversationId ? ` conv=${res.conversationId}` : ''}.`,
        },
      ],
      structuredContent: res,
    };
  }
);

server.registerTool(
  'gh_wakeup_status',
  {
    title: 'Get GitHub Wakeup Sidecar & Diagnostics Status',
    description:
      'Inspect Sidecar poller heartbeat, gh CLI auth status, agentapi resolution, project heartbeat health, and recent wakeup_log records.',
    inputSchema: {
      checkAuthNow: z.boolean().optional().describe('Re-run gh auth status check immediately.'),
    },
  },
  async (args = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) ensureDemoData(db);
    const ghAuth = args.checkAuthNow
      ? await resolveGhAuthCached(db, { force: true })
      : db.getKv('gh_auth_cache', null) || (await resolveGhAuthCached(db));
    const sidecar = getSidecarHealth(db, cfg);
    const agentApi = getAgentApiResolution();
    const projects = getEffectiveProjects(db, cfg);
    const wakeupLogs = db.listWakeupLogs(20);
    const activeWorkspace = db.getKv('active_workspace_context', null);

    const text = [
      `Wakeup enabled: ${cfg.wakeupEnabled} | Auto-register workspace: ${cfg.autoRegisterWorkspace}`,
      `Sidecar: ${sidecar.status} (running=${sidecar.running}, mode=${sidecar.mode})`,
      `gh CLI auth: ${ghAuth.ok ? `OK (${ghAuth.userLogin || ghAuth.method})` : `ERROR (${ghAuth.summary})`}`,
      `agentapi: ${agentApi.bin} (found=${agentApi.found}, source=${agentApi.source})`,
      `Active workspace repos: ${(activeWorkspace?.detectedRepos || []).map((r) => r.repo).join(', ') || 'none'}`,
      `Projects (${projects.length}): ${projects.map((p) => `${p.repo}[${p.routeMode}/wake:${p.wakeupEnabled}/hb:${p.heartbeatHealth.status}]`).join(', ') || 'none'}`,
      `Recent wakeups (${wakeupLogs.length}): ${wakeupLogs.slice(0, 5).map((w) => `${w.session_key}:${w.status}`).join(', ') || 'none'}`,
    ].join('\n');

    return {
      content: [{ type: 'text', text }],
      structuredContent: {
        dataDir: getDataDir(),
        configPath: getConfigPath(),
        wakeupEnabled: cfg.wakeupEnabled,
        autoRegisterWorkspace: cfg.autoRegisterWorkspace,
        activeWorkspace,
        sidecar,
        ghAuth,
        agentApi,
        projects,
        wakeupLogs,
      },
    };
  }
);

server.registerTool(
  'gh_wakeup_workflow_template',
  {
    title: 'Generate GitHub Action Wakeup Workflow Template',
    description:
      'Optional helper: generate a .github/workflows/agent-wake.yml YAML template for auto-writing <!-- wake:{id}:{delivery} --> markers and auto-labeling PRs/CI failures (not required for @mention or label polling).',
    inputSchema: {
      agentId: z.string().optional().describe('Default agent identifier (optional; leave empty to auto-sync with repo git / gh login).'),
      defaultReviewer: z.string().optional().describe('Optional default PR reviewer agent ID.'),
      prInboxNumber: z.number().int().positive().optional().describe('Optional派活箱 PR number for forwarding notifications.'),
      watchWorkflow: z.boolean().optional().describe('Include workflow_run CI failure notification job (default true).'),
    },
  },
  async (args = {}) => {
    const yaml = getWorkflowYamlTemplate(args);
    return {
      content: [{ type: 'text', text: yaml }],
      structuredContent: {
        filename: '.github/workflows/agent-wake.yml',
        yaml,
      },
    };
  }
);

server.registerTool(
  'gh_wakeup_update_config',
  {
    title: 'Update GitHub Wakeup Global Settings',
    description:
      'Update global GitHub Wakeup settings such as wakeupEnabled (master automatic wakeup switch), autoRegisterWorkspace, defaultAgentId, defaultPollIntervalSec, defaultModel, collapseBotNoise, notifyDesktop, and demoMode.',
    inputSchema: {
      wakeupEnabled: z.boolean().optional().describe('Master switch for automatic wakeup dispatch during polling.'),
      autoRegisterWorkspace: z.boolean().optional().describe('Automatically register the current conversation git repository as a project.'),
      defaultAgentId: z.string().optional().describe('Default agent identifier for auto-registered repositories.'),
      defaultPollIntervalSec: z.number().int().min(15).max(3600).optional().describe('Default polling interval in seconds (default 30, min 15).'),
      defaultModel: z.string().optional().describe('Default model tier passed to agentapi.'),
      collapseBotNoise: z.boolean().optional().describe('Collapse HTML comments and bot noise in timeline views.'),
      notifyDesktop: z.boolean().optional().describe('Enable macOS system notifications in notify-only mode.'),
      demoMode: z.boolean().optional().describe('Enable or disable Demo mode.'),
    },
  },
  async (args = {}) => {
    const db = getDb();
    const patch = {};
    if (typeof args.wakeupEnabled === 'boolean') patch.wakeupEnabled = args.wakeupEnabled;
    if (typeof args.autoRegisterWorkspace === 'boolean') patch.autoRegisterWorkspace = args.autoRegisterWorkspace;
    if (typeof args.defaultAgentId === 'string') patch.defaultAgentId = args.defaultAgentId.trim();
    if (args.defaultPollIntervalSec !== undefined) patch.defaultPollIntervalSec = args.defaultPollIntervalSec;
    if (typeof args.defaultModel === 'string') patch.defaultModel = args.defaultModel;
    if (typeof args.collapseBotNoise === 'boolean') patch.collapseBotNoise = args.collapseBotNoise;
    if (typeof args.notifyDesktop === 'boolean') patch.notifyDesktop = args.notifyDesktop;
    if (typeof args.demoMode === 'boolean') {
      patch.demoMode = args.demoMode;
      patch.demoCleared = !args.demoMode;
      if (!args.demoMode) db.deleteDemoData();
    }
    const nextCfg = saveConfig(patch);
    db.bumpSyncSeq();
    return {
      content: [
        {
          type: 'text',
          text: `Updated config: wakeupEnabled=${nextCfg.wakeupEnabled}, autoRegisterWorkspace=${nextCfg.autoRegisterWorkspace}, demoMode=${nextCfg.demoMode}.`,
        },
      ],
      structuredContent: {
        config: {
          wakeupEnabled: nextCfg.wakeupEnabled,
          autoRegisterWorkspace: nextCfg.autoRegisterWorkspace,
          defaultAgentId: nextCfg.defaultAgentId,
          defaultPollIntervalSec: nextCfg.defaultPollIntervalSec,
          defaultModel: nextCfg.defaultModel,
          collapseBotNoise: nextCfg.collapseBotNoise,
          notifyDesktop: nextCfg.notifyDesktop,
          demoMode: nextCfg.demoMode,
        },
      },
    };
  }
);

// 4. App-Only Tools (UI internal RPCs)

server.registerTool(
  'app_bootstrap',
  {
    title: 'App Bootstrap',
    description: 'Internal UI bootstrap payload.',
    inputSchema: {
      paneId: z.string().optional(),
      projectId: z.string().optional(),
      refreshAuth: z.boolean().optional(),
      workspacePath: z.string().optional(),
      conversationId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    const cachedWs = db.getKv('active_workspace_context', null);
    const hasFreshWs = Boolean(cachedWs && Date.now() - Number(cachedWs.updatedAt || 0) < 60_000);
    if (!args.workspacePath && hasFreshWs) {
      void detectWorkspaceFromCall(db, {
        workspacePath: args.workspacePath,
        extra,
        conversationId: args.conversationId,
      }).catch(() => {});
    } else {
      await detectWorkspaceFromCall(db, {
        workspacePath: args.workspacePath,
        extra,
        conversationId: args.conversationId,
      }).catch(() => {});
    }
    const cfg = loadConfig();
    if (args.refreshAuth) {
      await resolveGhAuthCached(db, { force: true }).catch(() => {});
    }
    const state = buildUiState(db, cfg, {
      paneId: args.paneId || null,
      projectId: args.projectId || null,
      extra,
      conversationId: args.conversationId,
    });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: state,
    };
  }
);

server.registerTool(
  'app_set_pane_scope',
  {
    title: 'App Set Pane Repo Scope & Exclusive Wakeup Ownership',
    description:
      'Internal UI binding that locks a pane to at most one real repository and manages exclusive active-pane wakeup ownership.',
    inputSchema: {
      paneId: z.string().min(1),
      projectId: z.string().optional(),
      sessionKey: z.string().optional(),
      conversationId: z.string().optional(),
      uiScope: z.string().optional(),
      receiveWakeup: z.boolean().optional(),
      claimIfUnowned: z.boolean().optional(),
      forceTakeover: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    const rawPid = String(args.projectId || '').trim();
    const realProjects = Array.isArray(cfg.projects) ? cfg.projects : [];
    const validReal = rawPid ? realProjects.some((p) => p.id === rawPid) : true;
    const targetPid = validReal ? rawPid : '';

    const rawUiScope = typeof args.uiScope === 'string' ? normalizeUiScope(args.uiScope) : '';
    const validUiScope =
      rawUiScope === 'auto' ||
      rawUiScope === 'all' ||
      (rawUiScope && realProjects.some((p) => p.id === rawUiScope))
        ? rawUiScope
        : '';
    if (validUiScope) {
      const callConvId = extractCallConversationId(extra, args);
      if (callConvId) {
        db.setKv(`pane_ui_scope:${callConvId}`, validUiScope);
      }
      db.setKv('last_manual_repo_scope', validUiScope);
    }

    const paneScope = db.configurePaneScope({
      paneId: args.paneId,
      projectId: targetPid,
      sessionKey: args.sessionKey || '',
      receiveWakeup: validReal ? args.receiveWakeup : false,
      claimIfUnowned: validReal ? Boolean(args.claimIfUnowned) : false,
      forceTakeover: validReal ? Boolean(args.forceTakeover) : false,
      maxAgeMs: PANE_OWNER_TTL_MS,
    });
    if (!validReal) {
      paneScope.reason = 'unknown_project';
    }

    const pendingPaneWakeups =
      paneScope.owned && paneScope.projectId
        ? db.listPendingPaneWakeups(10, {
            projectId: paneScope.projectId,
            paneId: args.paneId,
            requireOwner: true,
            ownerMaxAgeMs: PANE_OWNER_TTL_MS,
          })
        : [];

    return {
      content: [{ type: 'text', text: paneScope.owned ? 'owned' : 'standby' }],
      structuredContent: {
        paneScope,
        ...(validUiScope ? { savedRepoScope: validUiScope } : {}),
        paneWakeupOwners: db.getPaneWakeupOwners({ maxAgeMs: PANE_OWNER_TTL_MS }),
        pendingPaneCounts: db.countPendingPaneWakeupsByProject(),
        pendingPaneWakeups,
        seq: db.getSyncSeq(),
      },
    };
  }
);

server.registerTool(
  'app_poll_updates',
  {
    title: 'App Poll Updates',
    description: 'Internal UI incremental sync & repo-locked active-pane wakeup check.',
    inputSchema: {
      lastSeq: z.number().optional(),
      paneId: z.string().optional(),
      projectId: z.string().optional(),
      sessionKey: z.string().optional(),
      conversationId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    const cleanPane = String(args.paneId || '').trim();
    const lockedPid = String(args.projectId || '').trim();
    if (cleanPane) {
      const active = db.getActiveView();
      db.touchPaneSession(cleanPane, args.sessionKey || active?.sessionKey || '');
    }

    const currentSeq = db.getSyncSeq();
    const sidecar = getSidecarHealth(db, cfg);
    const paneWakeupOwners = db.getPaneWakeupOwners({ maxAgeMs: PANE_OWNER_TTL_MS });
    const pendingPaneCounts = db.countPendingPaneWakeupsByProject();
    const pendingPaneWakeups =
      cleanPane && lockedPid
        ? db.listPendingPaneWakeups(10, {
            projectId: lockedPid,
            paneId: cleanPane,
            requireOwner: true,
            ownerMaxAgeMs: PANE_OWNER_TTL_MS,
          })
        : [];
    const changed = args.lastSeq === undefined || Number(args.lastSeq) !== currentSeq;

    if (!changed) {
      return {
        content: [{ type: 'text', text: 'unchanged' }],
        structuredContent: {
          changed: false,
          pluginVersion: getPluginVersion(),
          serverVersion: SERVER_BOOT_VERSION,
          seq: currentSeq,
          sidecar,
          paneWakeupOwners,
          pendingPaneCounts,
          pendingPaneWakeups,
        },
      };
    }

    const state = buildUiState(db, cfg, {
      paneId: cleanPane || null,
      projectId: lockedPid || null,
      extra,
      conversationId: args.conversationId,
    });
    return {
      content: [{ type: 'text', text: 'updated' }],
      structuredContent: {
        changed: true,
        ...state,
      },
    };
  }
);

server.registerTool(
  'app_select_session',
  {
    title: 'App Select Session',
    description: 'Internal UI handler to select an Issue/PR session and optionally refresh its timeline.',
    inputSchema: {
      sessionKey: z.string(),
      refresh: z.boolean().optional(),
      paneId: z.string().optional(),
      conversationId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    let session = db.getSession(args.sessionKey);
    if (!session) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Session not found: ${args.sessionKey}` }],
      };
    }

    const cleanPane = String(args.paneId || '').trim();
    db.updateSessionFlags(session.session_key, { unread_count: 0 });
    if (cleanPane) {
      db.setKv(`pane_active_view:${cleanPane}`, {
        projectId: session.project_id,
        sessionKey: session.session_key,
        updatedAt: Date.now(),
      });
      db.touchPaneSession(cleanPane, session.session_key);
    } else {
      db.setActiveView(session.project_id, session.session_key);
    }

    let syncWarning = '';
    if (args.refresh && session.source !== 'demo') {
      const project = findProjectForSession(db, cfg, session);
      if (project) {
        try {
          const auth = await resolveGhAuthCached(db);
          const ident = resolveProjectIdentity(project, auth, {
            defaultAgentId: cfg?.defaultAgentId || '',
          });
          const prevBaseline = db.getKv(`project_baseline:${project.id}`, null);
          const dRes = await syncSessionDetail(db, project, session.number, {
            isPr: session.kind === 'pr',
            selfLogin: ident.login || auth.userLogin || '',
            force: true,
            baselineOnly: project.baselineOnlyOnFirstSync !== false,
            isProjectSeeded: Boolean(prevBaseline),
            projectBaselineMs: prevBaseline ? Number(prevBaseline.baselineMs || 0) : null,
            updatedIso: session.updated_at_iso || '',
          });
          if (dRes?.triggers?.length > 0) {
            await handleSyncTriggers(db, cfg, project, { detailTriggers: dRes.triggers });
          }
        } catch (err) {
          syncWarning = err.message;
        }
      }
    }

    const state = buildUiState(db, cfg, {
      paneId: cleanPane || null,
      projectId: session.project_id,
      extra,
      conversationId: args.conversationId,
    });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        ...state,
        ...(syncWarning ? { syncWarning } : {}),
      },
    };
  }
);

server.registerTool(
  'app_sync_now',
  {
    title: 'App Sync Now',
    description: 'Internal UI action to sync one project or all projects immediately.',
    inputSchema: {
      projectId: z.string().optional(),
      force: z.boolean().optional(),
      paneId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    const syncRes = await syncAllProjects(db, cfg, {
      projectId: args.projectId || null,
      force: args.force !== false,
    });
    const state = buildUiState(db, cfg, { paneId: args.paneId || null });
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        ...state,
        syncSummary: syncRes,
      },
    };
  }
);

server.registerTool(
  'app_mark_session',
  {
    title: 'App Mark Session',
    description: 'Internal UI action to pin, mute, mark read/unread, or update route override.',
    inputSchema: {
      sessionKey: z.string(),
      markRead: z.boolean().optional(),
      pinned: z.boolean().optional(),
      muted: z.boolean().optional(),
      pendingWakeup: z.boolean().optional(),
      routeModeOverride: z.enum(['', ...ROUTE_MODES]).optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args) => {
    const db = getDb();
    const cfg = loadConfig();
    const session = db.getSession(args.sessionKey);
    if (!session) {
      return { isError: true, content: [{ type: 'text', text: 'Session not found' }] };
    }
    const patch = {};
    if (args.markRead === true) patch.unread_count = 0;
    else if (args.markRead === false) patch.unread_count = Math.max(1, session.unread_count || 1);
    if (typeof args.pinned === 'boolean') patch.pinned = args.pinned;
    if (typeof args.muted === 'boolean') patch.muted = args.muted;
    if (typeof args.pendingWakeup === 'boolean') {
      patch.pending_wakeup = args.pendingWakeup;
      if (!args.pendingWakeup) patch.pending_action = '';
    }
    if (typeof args.routeModeOverride === 'string') patch.route_mode_override = args.routeModeOverride;
    db.updateSessionFlags(args.sessionKey, patch);

    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: buildUiState(db, cfg),
    };
  }
);

server.registerTool(
  'app_mark_all_read',
  {
    title: 'App Mark All Sessions Read',
    description: 'Internal UI action to mark all unread sessions as read within the specified repo scope.',
    inputSchema: {
      projectId: z.string().optional(),
      projectIds: z.array(z.string()).optional(),
      paneId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    const markAllReadResult = db.markAllSessionsRead({
      projectId: args.projectId || null,
      projectIds: args.projectIds || null,
    });
    return {
      content: [{ type: 'text', text: `marked ${markAllReadResult.updated} read` }],
      structuredContent: {
        ...buildUiState(db, cfg, { paneId: args.paneId || null, extra }),
        markAllReadResult,
      },
    };
  }
);

server.registerTool(
  'app_bind_issue_session',
  {
    title: 'App Bind Issue Session',
    description: 'Internal UI action to manually bind, unbind, or adjust route mode for an Issue/PR.',
    inputSchema: {
      sessionKey: z.string(),
      conversationId: z.string().nullable().optional(),
      routeMode: z.enum(['', ...ROUTE_MODES]).optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args) => {
    const db = getDb();
    const cfg = loadConfig();
    const session = db.getSession(args.sessionKey);
    if (!session) {
      return { isError: true, content: [{ type: 'text', text: 'Session not found' }] };
    }

    if (args.conversationId !== undefined) {
      const cleanId = String(args.conversationId || '').trim();
      if (cleanId) {
        db.bindIssueSession({
          sessionKey: session.session_key,
          conversationId: cleanId,
          routeMode: args.routeMode || 'active-pane',
          title: session.title,
        });
      } else {
        db.unbindIssueSession(session.session_key);
      }
    }

    if (typeof args.routeMode === 'string') {
      db.updateSessionFlags(session.session_key, { route_mode_override: args.routeMode });
    }

    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: buildUiState(db, cfg),
    };
  }
);

server.registerTool(
  'app_trigger_issue',
  {
    title: 'App Trigger Issue Wakeup',
    description: 'Internal UI button to immediately dispatch wakeup for an Issue/PR.',
    inputSchema: {
      sessionKey: z.string(),
      routeMode: z.enum(ROUTE_MODES).optional(),
      dryRun: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args) => {
    const db = getDb();
    const cfg = loadConfig();
    const session = db.getSession(args.sessionKey);
    if (!session) {
      return { isError: true, content: [{ type: 'text', text: 'Session not found' }] };
    }
    const project = findProjectForSession(db, cfg, session);
    if (!project) {
      return { isError: true, content: [{ type: 'text', text: '未找到所属项目配置' }] };
    }
    const res = await dispatchWakeupEvent(db, cfg, {
      project,
      session,
      action: session.pending_action || '派活',
      matchedRule: 'ui_manual_wakeup',
      routeModeOverride: args.routeMode || '',
      ignoreCooldown: true,
      dryRun: Boolean(args.dryRun),
    });
    const state = buildUiState(db, cfg);
    return {
      content: [{ type: 'text', text: res.triggered ? 'triggered' : res.reason || 'done' }],
      structuredContent: {
        ...state,
        triggerResult: res,
      },
    };
  }
);

server.registerTool(
  'app_reply_github',
  {
    title: 'App Reply to GitHub',
    description: 'Internal UI action to post a comment to GitHub Issue/PR (blocks real posts on demo items).',
    inputSchema: {
      sessionKey: z.string(),
      body: z.string().min(1),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args) => {
    const db = getDb();
    const cfg = loadConfig();
    const session = db.getSession(args.sessionKey);
    if (!session) {
      return { isError: true, content: [{ type: 'text', text: 'Session not found' }] };
    }
    if (session.source === 'demo') {
      const now = Date.now();
      db.upsertTimelineEvents(session.session_key, [
        {
          event_uid: `comment:demo-self:${now}`,
          event_type: 'comment',
          author_login: 'you (demo)',
          is_self: true,
          body: args.body,
          created_at_ms: now,
          source: 'demo',
        },
      ]);
      db.updateSessionFlags(session.session_key, {
        participated: true,
        last_actor: 'you (demo)',
        last_preview: args.body.replace(/\s+/g, ' ').slice(0, 140),
        last_event_at: now,
      });
      return {
        content: [{ type: 'text', text: 'demo_replied' }],
        structuredContent: buildUiState(db, cfg),
      };
    }

    const auth = await resolveGhAuthCached(db);
    const project = findProjectForSession(db, cfg, session);
    const selfLogin = project
      ? resolveProjectIdentity(project, auth, { defaultAgentId: cfg?.defaultAgentId || '' }).login ||
        auth.userLogin ||
        ''
      : auth.userLogin || '';
    await postGitHubComment(db, {
      repo: session.repo,
      number: session.number,
      body: args.body,
      selfLogin,
      dryRun: false,
    });
    return {
      content: [{ type: 'text', text: 'posted' }],
      structuredContent: buildUiState(db, cfg),
    };
  }
);

server.registerTool(
  'app_upsert_project',
  {
    title: 'App Save Project',
    description: 'Internal UI CRUD for project configuration.',
    inputSchema: {
      project: z.record(z.any()),
      conversationId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    const { config, project } = upsertProjectConfig(args.project);
    const finalConfig =
      !args.project?.autoDetected && (!config.demoCleared || config.demoMode)
        ? saveConfig({ demoMode: false, demoCleared: true })
        : config;
    db.deleteDemoData();
    db.bumpSyncSeq();
    const state = buildUiState(db, finalConfig, { extra, conversationId: args.conversationId });
    return {
      content: [{ type: 'text', text: `saved:${project.id}` }],
      structuredContent: {
        ...state,
        savedProject: project,
      },
    };
  }
);

function collectLocalRepoPathMap(db, cfg) {
  const map = new Map();
  const recordRepoPath = (repoSlug, dirPath) => {
    const cleanRepo = normalizeRepoSlug(repoSlug || '').toLowerCase();
    const cleanDir = String(dirPath || '').trim();
    if (!cleanRepo || !cleanDir || !isSafeScanDir(cleanDir)) return;
    if (!fs.existsSync(cleanDir)) return;
    map.set(cleanRepo, cleanDir);
  };

  try {
    const rows = db.raw
      .prepare(
        "SELECT value_json FROM kv_state WHERE key LIKE 'workspace_context:%' ORDER BY updated_at DESC LIMIT 30"
      )
      .all();
    for (const row of rows.reverse()) {
      try {
        const ctx = JSON.parse(row.value_json);
        for (const r of ctx?.detectedRepos || []) {
          recordRepoPath(r?.repo, r?.rootDir);
        }
      } catch {
        // ignore malformed row
      }
    }
  } catch {
    // ignore kv scan failure
  }

  for (const key of ['last_detected_workspace_context', 'active_workspace_context']) {
    const ctx = db.getKv(key, null);
    for (const r of ctx?.detectedRepos || []) {
      recordRepoPath(r?.repo, r?.rootDir);
    }
  }

  for (const p of cfg?.projects || []) {
    recordRepoPath(p?.repo, p?.cwd);
  }
  return map;
}

server.registerTool(
  'app_list_github_repos',
  {
    title: 'App List Accessible GitHub Repositories',
    description:
      'Internal UI action triggered by explicit user authorization to list accessible GitHub repositories via local gh CLI.',
    inputSchema: {
      query: z.string().optional(),
      limit: z.number().optional(),
      force: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    const ghAuth = await resolveGhAuthCached(db, { force: Boolean(args.force) });
    if (!ghAuth?.ok) {
      return {
        content: [{ type: 'text', text: 'auth_required' }],
        structuredContent: {
          ok: false,
          authRequired: true,
          ghAuth,
          repos: [],
          total: 0,
          platform: process.platform,
        },
      };
    }

    const res = await listAccessibleGitHubRepos(db, {
      query: args.query || '',
      limit: args.limit || 50,
      force: Boolean(args.force),
    });
    const localPathMap = collectLocalRepoPathMap(db, cfg);
    const byRepo = new Map();
    for (const p of cfg.projects || []) {
      const k = String(p.repo || '').toLowerCase();
      if (k && !byRepo.has(k)) byRepo.set(k, p);
    }
    const enriched = (res.repos || []).map((r) => {
      const existing = byRepo.get(r.repo.toLowerCase()) || null;
      return {
        ...r,
        configuredProjectId: existing?.id || '',
        configuredWakeupEnabled: existing ? existing.wakeupEnabled !== false : false,
        suggestedCwd: existing?.cwd || localPathMap.get(r.repo.toLowerCase()) || '',
      };
    });

    return {
      content: [{ type: 'text', text: res.ok ? `repos:${enriched.length}` : 'error' }],
      structuredContent: {
        ...res,
        repos: enriched,
        authRequired: false,
        ghAuth,
        platform: process.platform,
      },
    };
  }
);

server.registerTool(
  'app_pick_local_folder',
  {
    title: 'App Pick Local Folder',
    description:
      'Internal UI action on macOS to open a read-only native folder chooser and return a safe selected path.',
    inputSchema: {},
    _meta: { ui: { visibility: ['app'] } },
  },
  async () => {
    if (process.platform !== 'darwin') {
      return {
        content: [{ type: 'text', text: 'unsupported_platform' }],
        structuredContent: {
          ok: false,
          supported: false,
          cancelled: false,
          reason: 'unsupported_platform',
          path: '',
        },
      };
    }

    try {
      const res = await execFileAsync(
        'osascript',
        ['-e', 'POSIX path of (choose folder with prompt "选择包含 GitHub 仓库的本地文件夹")'],
        { timeout: 60000 }
      );
      let picked = String(res?.stdout || '').trim();
      if (picked.length > 1 && picked.endsWith('/')) {
        picked = picked.replace(/\/+$/, '') || '/';
      }
      if (!picked || !isSafeScanDir(picked)) {
        return {
          content: [{ type: 'text', text: 'invalid_path' }],
          structuredContent: {
            ok: false,
            supported: true,
            cancelled: false,
            reason: 'invalid_path',
            path: '',
          },
        };
      }
      return {
        content: [{ type: 'text', text: `picked:${picked}` }],
        structuredContent: {
          ok: true,
          supported: true,
          cancelled: false,
          path: picked,
        },
      };
    } catch (err) {
      const detail = [err?.stderr, err?.message].filter(Boolean).join('\n');
      if (/-128\b|User canceled/i.test(detail)) {
        return {
          content: [{ type: 'text', text: 'cancelled' }],
          structuredContent: {
            ok: false,
            supported: true,
            cancelled: true,
            path: '',
          },
        };
      }
      return {
        content: [{ type: 'text', text: 'dialog_failed' }],
        structuredContent: {
          ok: false,
          supported: true,
          cancelled: false,
          reason: 'dialog_failed',
          error: detail.slice(0, 200),
          path: '',
        },
      };
    }
  }
);

server.registerTool(
  'app_remove_project',
  {
    title: 'App Remove Project',
    description: 'Internal UI action to delete a project configuration.',
    inputSchema: {
      projectId: z.string(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args) => {
    const db = getDb();
    const { config, removed } = removeProjectConfig(args.projectId);
    if (removed) {
      db.deleteProjectData(removed.id);
    }
    return {
      content: [{ type: 'text', text: removed ? `removed:${removed.id}` : 'not_found' }],
      structuredContent: buildUiState(db, config),
    };
  }
);

server.registerTool(
  'app_save_global_settings',
  {
    title: 'App Save Global Settings',
    description: 'Internal UI action to update global plugin settings.',
    inputSchema: {
      wakeupEnabled: z.boolean().optional(),
      autoRegisterWorkspace: z.boolean().optional(),
      defaultAgentId: z.string().optional(),
      defaultPollIntervalSec: z.number().optional(),
      defaultModel: z.string().optional(),
      collapseBotNoise: z.boolean().optional(),
      notifyDesktop: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}) => {
    const db = getDb();
    const patch = {};
    if (typeof args.wakeupEnabled === 'boolean') patch.wakeupEnabled = args.wakeupEnabled;
    if (typeof args.autoRegisterWorkspace === 'boolean') patch.autoRegisterWorkspace = args.autoRegisterWorkspace;
    if (typeof args.defaultAgentId === 'string') patch.defaultAgentId = args.defaultAgentId.trim();
    if (args.defaultPollIntervalSec !== undefined) patch.defaultPollIntervalSec = args.defaultPollIntervalSec;
    if (typeof args.defaultModel === 'string') patch.defaultModel = args.defaultModel;
    if (typeof args.collapseBotNoise === 'boolean') patch.collapseBotNoise = args.collapseBotNoise;
    if (typeof args.notifyDesktop === 'boolean') patch.notifyDesktop = args.notifyDesktop;
    const cfg = saveConfig(patch);
    db.bumpSyncSeq();
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: buildUiState(db, cfg),
    };
  }
);

server.registerTool(
  'app_search_sessions',
  {
    title: 'App Search Sessions',
    description: 'Internal UI search across Issue/PR metadata and timeline comment bodies.',
    inputSchema: {
      query: z.string().optional(),
      filter: z.enum(['all', 'pending', 'unread', 'issue', 'pr', 'closed']).optional(),
      projectId: z.string().optional(),
      limit: z.number().int().min(1).max(300).optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) {
      ensureDemoData(db);
    }
    const rawSessions = db.searchSessionsWithSnippets({
      projectId: args.projectId || null,
      filter: args.filter || 'all',
      query: args.query || '',
      limit: args.limit || 200,
    });
    const projects = getEffectiveProjects(db, cfg);
    const cachedAuth = db.getKv('gh_auth_cache', null);
    const sessions = db.annotateSessionsRelation(rawSessions, projects, {
      ghLogin: cachedAuth?.userLogin || '',
      defaultAgentId: cfg?.defaultAgentId || '',
    });
    return {
      content: [{ type: 'text', text: `found:${sessions.length}` }],
      structuredContent: {
        sessions: sessions.map((s) => ({
          ...compactSessionListItem(s),
          ...(s.match_source
            ? {
                match_source: s.match_source,
                match_snippet: s.match_snippet || '',
                match_author: s.match_author || '',
                match_event_uid: s.match_event_uid || '',
                match_count: Number(s.match_count || 0),
              }
            : {}),
        })),
      },
    };
  }
);

server.registerTool(
  'app_scan_workspace',
  {
    title: 'App Scan Workspace Repositories',
    description: 'Internal UI action to scan a local directory (or current workspace paths) for GitHub repositories in read-only mode.',
    inputSchema: {
      workspacePath: z.string().optional(),
      force: z.boolean().optional(),
      conversationId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    const cfgBefore = loadConfig();
    const callConvId = extractCallConversationId(extra, args);
    const perConvCtx = callConvId ? db.getKv(`workspace_context:${callConvId}`, null) : null;
    const activeCtx = db.getKv('active_workspace_context', null);
    const primaryCtx = perConvCtx || activeCtx;
    const lastDetectedCtx = db.getKv('last_detected_workspace_context', null);
    const manualPath = String(args.workspacePath || '').trim();

    if (manualPath) {
      if (!isSafeScanDir(manualPath)) {
        return {
          content: [{ type: 'text', text: 'invalid_path' }],
          structuredContent: {
            ...buildUiState(db, cfgBefore, { extra, conversationId: callConvId }),
            scanSummary: {
              detectedRepos: [],
              registeredCount: 0,
              projectIds: [],
              scanSource: 'manual',
              scannedPaths: [manualPath],
              reason: 'invalid_path',
            },
          },
        };
      }
      const scanRes = ensureWorkspaceProjectsRegistered(db, [manualPath], {
        conversationId: String(callConvId || activeCtx?.conversationId || ''),
        force: Boolean(args.force),
        updateActive: true,
      });
      const cfg = loadConfig();
      return {
        content: [{ type: 'text', text: `detected:${scanRes.detectedRepos.length}` }],
        structuredContent: {
          ...buildUiState(db, cfg, { extra, conversationId: callConvId }),
          scanSummary: {
            detectedRepos: scanRes.detectedRepos,
            unsupportedRepos: scanRes.context?.unsupportedRepos || [],
            registeredCount: scanRes.registeredProjects.length,
            projectIds: scanRes.projectIds,
            scanSource: 'manual',
            scannedPaths: [manualPath],
            reason: scanRes.detectedRepos.length > 0 ? 'ok' : 'no_github_repo',
          },
        },
      };
    }

    let paths = [];
    let scanSource = 'none';
    const callPaths = (await collectCallWorkspacePaths({ extra })).filter((p) => isSafeScanDir(p));
    if (callPaths.length > 0) {
      paths = callPaths;
      scanSource = 'call';
    } else if (Array.isArray(primaryCtx?.workspacePaths)) {
      const activePaths = primaryCtx.workspacePaths.filter((p) => isSafeScanDir(p));
      if (activePaths.length > 0) {
        paths = activePaths;
        scanSource = 'active';
      }
    }
    if (paths.length === 0 && Array.isArray(lastDetectedCtx?.workspacePaths)) {
      const recentPaths = lastDetectedCtx.workspacePaths.filter((p) => isSafeScanDir(p));
      if (recentPaths.length > 0) {
        paths = recentPaths;
        scanSource = 'recent';
      }
    }
    if (paths.length === 0) {
      const configuredPaths = Array.from(
        new Set(
          (cfgBefore.projects || [])
            .map((p) => String(p.cwd || '').trim())
            .filter((p) => isSafeScanDir(p))
        )
      );
      if (configuredPaths.length > 0) {
        paths = configuredPaths;
        scanSource = 'configured';
      }
    }

    if (paths.length === 0) {
      return {
        content: [{ type: 'text', text: 'detected:0' }],
        structuredContent: {
          ...buildUiState(db, cfgBefore, { extra, conversationId: callConvId }),
          scanSummary: {
            detectedRepos: [],
            registeredCount: 0,
            projectIds: [],
            scanSource: 'none',
            scannedPaths: [],
            reason: 'no_workspace_paths',
          },
        },
      };
    }

    const scanRes = ensureWorkspaceProjectsRegistered(db, paths, {
      conversationId: String(
        callConvId ||
          (scanSource === 'recent' ? lastDetectedCtx?.conversationId : primaryCtx?.conversationId) ||
          ''
      ),
      force: Boolean(args.force),
      updateActive: scanSource === 'call' || scanSource === 'active',
    });
    const cfg = loadConfig();
    return {
      content: [{ type: 'text', text: `detected:${scanRes.detectedRepos.length}` }],
      structuredContent: {
        ...buildUiState(db, cfg, { extra, conversationId: callConvId }),
        scanSummary: {
          detectedRepos: scanRes.detectedRepos,
          unsupportedRepos: scanRes.context?.unsupportedRepos || [],
          registeredCount: scanRes.registeredProjects.length,
          projectIds: scanRes.projectIds,
          scanSource,
          scannedPaths: paths,
          reason: scanRes.detectedRepos.length > 0 ? 'ok' : 'no_github_repo',
        },
      },
    };
  }
);

server.registerTool(
  'app_toggle_project_flag',
  {
    title: 'App Toggle Project Flag',
    description: 'Internal UI action to quickly toggle project enabled or wakeupEnabled without submitting the full form.',
    inputSchema: {
      projectId: z.string(),
      enabled: z.boolean().optional(),
      wakeupEnabled: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args) => {
    const db = getDb();
    const cfg = loadConfig();
    const existing = cfg.projects.find((p) => p.id === args.projectId);
    if (!existing) {
      return { isError: true, content: [{ type: 'text', text: 'Project not found' }] };
    }
    const patch = { id: existing.id, repo: existing.repo };
    if (typeof args.enabled === 'boolean') patch.enabled = args.enabled;
    if (typeof args.wakeupEnabled === 'boolean') patch.wakeupEnabled = args.wakeupEnabled;
    const { config } = upsertProjectConfig(patch);
    db.bumpSyncSeq();
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: buildUiState(db, config),
    };
  }
);

server.registerTool(
  'app_preview_wake_agent_import',
  {
    title: 'App Preview Legacy wake-agent Import',
    description: 'Read-only preview of ~/.wake-agent/<id>.json and <id>.state.json without touching legacy files.',
    inputSchema: {
      agentId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}) => {
    const preview = previewWakeAgentImport(args.agentId || '');
    return {
      content: [{ type: 'text', text: preview.found ? `preview:${preview.id}` : 'not_found' }],
      structuredContent: preview,
    };
  }
);

server.registerTool(
  'app_apply_wake_agent_import',
  {
    title: 'App Apply Legacy wake-agent Import',
    description: 'Read-only import of ~/.wake-agent/<id>.json + state into github-wakeup config and SQLite.',
    inputSchema: {
      agentId: z.string(),
      routeMode: z.enum(ROUTE_MODES).optional(),
      enableHeartbeat: z.boolean().optional(),
      inheritHandled: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args) => {
    const db = getDb();
    const res = applyWakeAgentImport(db, args.agentId, {
      routeMode: args.routeMode,
      enableHeartbeat: Boolean(args.enableHeartbeat),
      inheritHandled: args.inheritHandled !== false,
    });
    const state = buildUiState(db, res.config);
    return {
      content: [{ type: 'text', text: `imported:${res.project.id}` }],
      structuredContent: {
        ...state,
        importedProject: res.project,
      },
    };
  }
);

server.registerTool(
  'app_claim_pane_wakeup',
  {
    title: 'App Claim Pane Wakeup',
    description: 'Internal atomic claim for repo-locked active-pane wakeup delivery.',
    inputSchema: {
      eventKey: z.string(),
      paneId: z.string(),
      projectId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}) => {
    const db = getDb();
    const lockedPid = String(args.projectId || '').trim();
    if (!lockedPid) {
      return {
        content: [{ type: 'text', text: 'missing_project_lock' }],
        structuredContent: { claimed: false, reason: 'missing_project_lock' },
      };
    }
    const claimed = db.claimPendingPaneWakeup(args.eventKey, args.paneId, {
      projectId: lockedPid,
      requireOwner: true,
      ownerMaxAgeMs: PANE_OWNER_TTL_MS,
    });
    return {
      content: [{ type: 'text', text: claimed ? 'claimed' : 'not_owner_or_already_claimed' }],
      structuredContent: {
        claimed,
        reason: claimed ? 'claimed' : 'not_owner_or_already_claimed',
      },
    };
  }
);

server.registerTool(
  'app_finish_pane_wakeup',
  {
    title: 'App Finish Pane Wakeup',
    description: 'Internal UI completion update for active-pane wakeup.',
    inputSchema: {
      eventKey: z.string(),
      status: z.enum(['sent', 'failed']),
      detail: z.string().optional(),
      paneId: z.string().optional(),
      projectId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    if (args.status === 'failed') {
      scheduleFailedWakeupRetry(db, args.eventKey, args.detail || '宿主拒绝 sendMessage', {
        retryable: true,
      });
    } else {
      db.updateWakeupStatus(args.eventKey, 'sent', {
        detail: args.detail || '',
        nextRetryAt: 0,
      });
    }
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: buildUiState(db, cfg, {
        paneId: args.paneId || null,
        projectId: args.projectId || null,
        extra,
      }),
    };
  }
);

server.registerTool(
  'app_retry_wakeup_log',
  {
    title: 'App Retry Wakeup Log Entry',
    description: 'Internal UI retry button for a wakeup_log entry.',
    inputSchema: {
      logId: z.number().int().positive(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args) => {
    const db = getDb();
    const cfg = loadConfig();
    const row = db.getWakeupLogById(args.logId);
    if (!row) {
      return { isError: true, content: [{ type: 'text', text: 'Wakeup log record not found' }] };
    }
    const session = db.getSession(row.session_key);
    const project = session ? findProjectForSession(db, cfg, session) : null;
    if (!session || !project) {
      return { isError: true, content: [{ type: 'text', text: 'Associated session or project not found' }] };
    }
    db.updateWakeupStatus(row.event_key, 'pending', {
      detail: '手动重试中',
      retryCount: 0,
      nextRetryAt: 0,
    });
    const res = await dispatchWakeupEvent(db, cfg, {
      project,
      session,
      action: session.pending_action || '派活',
      matchedRule: row.matched_rule,
      eventKey: row.event_key,
      routeModeOverride: ROUTE_MODES.includes(row.route_mode) ? row.route_mode : 'active-pane',
      promptOverride: row.prompt_preview || '',
      ignoreCooldown: true,
      forceReclaim: true,
    });
    return {
      content: [{ type: 'text', text: res.triggered ? 'retried' : res.reason || 'failed' }],
      structuredContent: {
        ...buildUiState(db, cfg),
        retryResult: res,
      },
    };
  }
);

server.registerTool(
  'app_clear_wakeup_logs',
  {
    title: 'App Clear Wakeup Logs',
    description: 'Clear wakeup_log table.',
    inputSchema: {},
    _meta: { ui: { visibility: ['app'] } },
  },
  async () => {
    const db = getDb();
    const cfg = loadConfig();
    db.clearWakeupLogs();
    return {
      content: [{ type: 'text', text: 'cleared' }],
      structuredContent: buildUiState(db, cfg),
    };
  }
);

server.registerTool(
  'app_demo_action',
  {
    title: 'App Demo Mode Actions',
    description: 'Simulate a Demo wakeup event, clear Demo mode, or restore Demo sample data.',
    inputSchema: {
      action: z.enum(['simulate_wakeup', 'clear_demo', 'restore_demo']),
      sessionKey: z.string().optional(),
      wakeAction: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args) => {
    const db = getDb();
    let cfg = loadConfig();
    let extra = {};
    if (args.action === 'clear_demo') {
      db.deleteDemoData();
      cfg = saveConfig({ demoMode: false, demoCleared: true });
    } else if (args.action === 'restore_demo') {
      cfg = saveConfig({ demoMode: true, demoCleared: false });
      ensureDemoData(db);
    } else if (args.action === 'simulate_wakeup') {
      extra = injectDemoWakeupEvent(db, args.sessionKey, { action: args.wakeAction || '派活' });
    }
    return {
      content: [{ type: 'text', text: args.action }],
      structuredContent: {
        ...buildUiState(db, cfg),
        demoActionResult: extra,
      },
    };
  }
);

server.registerTool(
  'app_get_diagnostics',
  {
    title: 'App Get Diagnostics & Workflow Template',
    description: 'Run live gh auth check, inspect agentapi path, and generate parameterized GitHub Action YAML.',
    inputSchema: {
      agentId: z.string().optional(),
      defaultReviewer: z.string().optional(),
      prInboxNumber: z.number().optional(),
      watchWorkflow: z.boolean().optional(),
      conversationId: z.string().optional(),
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async (args = {}, extra = {}) => {
    const db = getDb();
    const cfg = loadConfig();
    const ghAuth = await checkGhAuth({ db });
    db.setKv('gh_auth_cache', { ...ghAuth, checkedAt: Date.now() });
    const convInfo = inspectCallConversationId(extra, args);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        ghAuth,
        agentApi: getAgentApiResolution(),
        sidecar: getSidecarHealth(db, cfg),
        dataDir: getDataDir(),
        configPath: getConfigPath(),
        workflowYaml: getWorkflowYamlTemplate(args),
        hostContext: {
          hasConversationId: Boolean(convInfo.conversationId),
          source: convInfo.source,
          metaKeys: convInfo.metaKeys,
          supportsRoots: Boolean(server.server.getClientCapabilities?.()?.roots),
        },
      },
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

process.on('SIGINT', () => {
  closeDb();
  process.exit(0);
});

process.on('SIGTERM', () => {
  closeDb();
  process.exit(0);
});

main().catch((err) => {
  process.stderr.write(`[github-wakeup-mcp] fatal error: ${err?.stack || err?.message}\n`);
  closeDb();
  process.exit(1);
});
