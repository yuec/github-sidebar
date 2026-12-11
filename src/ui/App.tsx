import * as React from 'react';
import {
  App as McpExtApp,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps';
import {
  AlertTriangle,
  CheckCheck,
  GitBranch,
  Loader2,
  MessageSquareDashed,
  PanelLeft,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
} from 'lucide-react';
import { parseMessageIdentity, stripHtmlAndMarkdownToPlain } from './message-parser.mjs';
import {
  ChatMessageRow,
  OpeningContextCard,
  PromptInput,
  ToolTraceRow,
} from '@/components/ai-conversation';
import { ConversationHeader, type ParticipantItem } from '@/components/conversation-header';
import {
  RepoPickerContent,
  RepoPickerSheet,
  type RepoCatalogState,
  type RepoPickerTab,
  type RepoPickSelection,
} from '@/components/repo-picker';
import { SessionSidebar } from '@/components/session-sidebar';
import { SettingsSheet, type SettingsTab } from '@/components/settings-sheet';
import { StartupSkeleton } from '@/components/startup-skeleton';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/components/ui/message-scroller';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Trace } from '@/components/ui/trace';
import { matchesSearchTerms, tokenizeSearchTerms } from '@/lib/highlight';
import { formatRelativeTime } from '@/lib/time';
import type {
  AgentApiInfo,
  DiagnosticsPayload,
  GhAuthInfo,
  GlobalConfig,
  HostCaps,
  ImportPreviewPayload,
  PaneWakeupOwner,
  PendingPaneWakeup,
  PickFolderPayload,
  ProjectConfig,
  QuoteState,
  RepoCatalogPayload,
  SessionItem,
  SidecarHealth,
  TimelineEvent,
  UiPayload,
  WakeupLogEntry,
  WorkspaceContext,
} from '@/lib/types';
import { cn } from '@/lib/utils';

const CLIENT_UI_VERSION =
  typeof __GITHUB_WAKEUP_UI_VERSION__ !== 'undefined' ? __GITHUB_WAKEUP_UI_VERSION__ : '1.6.17';

function compareSemver(a: string, b: string): number {
  const pa = String(a || '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '')
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const PANE_ID =
  globalThis.crypto?.randomUUID?.() ||
  `pane-${Math.random().toString(36).slice(2)}-${Date.now()}`;

const VALID_MODES = ['active-pane', 'per-project', 'notify-only'];
const REPO_SCOPE_STORAGE_KEY = 'gw:repoScope';

function readStoredRepoScope(): string {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return '';
    const val = String(window.localStorage.getItem(REPO_SCOPE_STORAGE_KEY) || '').trim();
    return val && val.length <= 128 ? val : '';
  } catch {
    return '';
  }
}

function writeStoredRepoScope(scope: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const val = String(scope || '').trim();
    if (val) {
      window.localStorage.setItem(REPO_SCOPE_STORAGE_KEY, val);
    } else {
      window.localStorage.removeItem(REPO_SCOPE_STORAGE_KEY);
    }
  } catch {
    // ignore storage restriction
  }
}

function applyThemeContext(ctx?: McpUiHostContext | null) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    const isDark = ctx.theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

export default function WakeupApp() {
  const mcpAppRef = React.useRef<McpExtApp | null>(null);
  if (!mcpAppRef.current) {
    mcpAppRef.current = new McpExtApp({ name: 'GitHub Wakeup', version: CLIENT_UI_VERSION }, {});
  }
  const mcpApp = mcpAppRef.current;

  const [config, setConfig] = React.useState<GlobalConfig | null>(null);
  const [projects, setProjects] = React.useState<ProjectConfig[]>([]);
  const [sessions, setSessions] = React.useState<SessionItem[]>([]);
  const [activeWorkspace, setActiveWorkspace] = React.useState<WorkspaceContext | null>(null);
  const [workspaceSource, setWorkspaceSource] = React.useState<string>('global_active');
  const [lastDetectedWorkspace, setLastDetectedWorkspace] = React.useState<WorkspaceContext | null>(null);
  const [hasLegacyWakeAgents, setHasLegacyWakeAgents] = React.useState(false);
  const [legacyWakeAgentIds, setLegacyWakeAgentIds] = React.useState<string[]>([]);
  const [activeSession, setActiveSession] = React.useState<SessionItem | null>(null);
  const [timeline, setTimeline] = React.useState<TimelineEvent[]>([]);
  const [sidecar, setSidecar] = React.useState<SidecarHealth | null>(null);
  const [ghAuth, setGhAuth] = React.useState<GhAuthInfo | null>(null);
  const [agentApi, setAgentApi] = React.useState<AgentApiInfo | null>(null);
  const [wakeupLogs, setWakeupLogs] = React.useState<WakeupLogEntry[]>([]);
  const [paneWakeupOwners, setPaneWakeupOwners] = React.useState<Record<string, PaneWakeupOwner>>({});
  const [pendingPaneCounts, setPendingPaneCounts] = React.useState<Record<string, number>>({});
  const [serverPluginVersion, setServerPluginVersion] = React.useState<string | null>(null);
  const [serverBootVersion, setServerBootVersion] = React.useState<string | null>(null);
  const [legacyServerDetected, setLegacyServerDetected] = React.useState(false);
  const [capabilities, setCapabilities] = React.useState<HostCaps | null>(null);
  const [diagnostics, setDiagnostics] = React.useState<DiagnosticsPayload | null>(null);
  const [importPreview, setImportPreview] = React.useState<ImportPreviewPayload | null>(null);
  const [initError, setInitError] = React.useState<string | null>(null);

  // Filter & navigation state
  const [searchQuery, setSearchQuery] = React.useState('');
  const [searchResults, setSearchResults] = React.useState<SessionItem[] | null>(null);
  const [searchingSidebar, setSearchingSidebar] = React.useState(false);
  const searchReqSeqRef = React.useRef(0);
  const [repoScope, setRepoScope] = React.useState<string>('auto');
  const [onlyMine, setOnlyMine] = React.useState(true);
  const [filterChip, setFilterChip] = React.useState<'all' | 'pending' | 'unread'>('all');
  const [typeFilter, setTypeFilter] = React.useState<'all' | 'pr' | 'issue' | 'closed'>('all');

  // Layout & thread view state
  const [isMobile, setIsMobile] = React.useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 780 : false
  );
  const [mobileView, setMobileView] = React.useState<'list' | 'detail'>('list');
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [collapseBots, setCollapseBots] = React.useState(true);
  const [expandedBotIds, setExpandedBotIds] = React.useState<Record<string, boolean>>({});
  const [speakerFilter, setSpeakerFilter] = React.useState('');
  const [threadSearchOpen, setThreadSearchOpen] = React.useState(false);
  const [threadSearchQuery, setThreadSearchQuery] = React.useState('');
  const [threadSearchIndex, setThreadSearchIndex] = React.useState(0);
  const [threadSearchFilterOnly, setThreadSearchFilterOnly] = React.useState(false);
  const threadSearchInputRef = React.useRef<HTMLInputElement | null>(null);
  const pendingJumpRef = React.useRef<{
    sessionKey: string;
    query: string;
    eventUid: string;
    targetOpen: boolean;
  } | null>(null);
  const [syncingAll, setSyncingAll] = React.useState(false);
  const [markingAllRead, setMarkingAllRead] = React.useState(false);
  const [bootPhase, setBootPhase] = React.useState<'connecting' | 'loading' | 'ready' | 'error'>(
    'connecting'
  );
  const [bootSlow, setBootSlow] = React.useState(false);
  const [loadingSession, setLoadingSession] = React.useState(false);

  // Composer state
  const [composerMode, setComposerMode] = React.useState<'agent' | 'github'>('agent');
  const [composerValue, setComposerValue] = React.useState('');
  const [composerQuote, setComposerQuote] = React.useState<QuoteState | null>(null);
  const [ghConfirmPending, setGhConfirmPending] = React.useState(false);
  const ghConfirmTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // Settings Sheet state
  const [sheetOpen, setSheetOpen] = React.useState(false);
  const [sheetTab, setSheetTab] = React.useState<SettingsTab>('general');
  const [projectFormOpen, setProjectFormOpen] = React.useState(false);
  const [editingProject, setEditingProject] = React.useState<ProjectConfig | null>(null);
  const [legacyOpenDefault, setLegacyOpenDefault] = React.useState(false);

  // Repo Picker & Quick-Bind state
  const [repoPickerOpen, setRepoPickerOpen] = React.useState(false);
  const [repoPickerTab, setRepoPickerTab] = React.useState<RepoPickerTab>('github');
  const [paneRepoConfirmed, setPaneRepoConfirmed] = React.useState(false);
  const [quickBindDismissed, setQuickBindDismissed] = React.useState(false);
  const [pickingFolder, setPickingFolder] = React.useState(false);
  const [repoCatalog, setRepoCatalog] = React.useState<RepoCatalogState>({
    loaded: false,
    loading: false,
    authRequired: false,
    ghAuth: null,
    repos: [],
    total: 0,
  });

  // Toast state
  const [toastMsg, setToastMsg] = React.useState<string | null>(null);
  const toastTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fresh refs for poll loop
  const seqRef = React.useRef(0);
  const pollingRef = React.useRef(false);
  const connectedRef = React.useRef(false);
  const bootPhaseRef = React.useRef(bootPhase);
  bootPhaseRef.current = bootPhase;
  const workspaceSourceRef = React.useRef(workspaceSource);
  workspaceSourceRef.current = workspaceSource;
  const activeSessionRef = React.useRef<SessionItem | null>(null);
  const projectsRef = React.useRef<ProjectConfig[]>([]);
  const capabilitiesRef = React.useRef<HostCaps | null>(null);
  const autoSelectScopeRef = React.useRef<string>('');
  const lockedWakeupProjectIdRef = React.useRef<string>('');
  const lastSyncedServerProjectRef = React.useRef<string>('');
  const autoLockedConvProjectRef = React.useRef<string>('');
  const userPausedProjectsRef = React.useRef<Set<string>>(new Set());
  const scopeEpochRef = React.useRef(0);
  const hydratedScopeRef = React.useRef(false);
  const userChangedScopeRef = React.useRef(false);
  const boundConversationIdRef = React.useRef<string>('');

  const captureBoundConversationId = React.useCallback((raw: unknown) => {
    const val = String(raw || '').trim();
    if (val && val.length <= 128 && /^[a-zA-Z0-9._:-]+$/.test(val)) {
      boundConversationIdRef.current = val;
    }
  }, []);

  activeSessionRef.current = activeSession;
  projectsRef.current = projects;
  capabilitiesRef.current = capabilities;

  const showToast = React.useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2600);
  }, []);

  const copyTextSafe = React.useCallback(
    async (text: string, okMsg = '已复制到剪贴板') => {
      const val = String(text || '');
      if (!val) return false;
      try {
        await navigator.clipboard?.writeText?.(val);
        if (okMsg) showToast(okMsg);
        return true;
      } catch {
        showToast('复制失败，请手动选中复制');
        return false;
      }
    },
    [showToast]
  );

  const openExternalUrl = React.useCallback(
    async (url: string) => {
      const target = String(url || '').trim();
      if (!target) return false;
      try {
        if (capabilitiesRef.current?.openLinks && typeof mcpApp.openLink === 'function') {
          const res = await mcpApp.openLink({ url: target });
          if (!res?.isError) return true;
        }
      } catch {
        // fallback
      }
      try {
        const win = window.open(target, '_blank', 'noopener,noreferrer');
        if (win) return true;
      } catch {
        // fallback
      }
      return copyTextSafe(target, '已复制链接，请在浏览器打开');
    },
    [mcpApp, copyTextSafe]
  );

  const mergePayload = React.useCallback((data?: UiPayload | null) => {
    if (!data || typeof data !== 'object') return;
    if (data.config) {
      setConfig(data.config);
      if (typeof (data.config as unknown as Record<string, unknown>).wakeupEnabled !== 'boolean') {
        setLegacyServerDetected(true);
      } else if (data.serverVersion && data.serverVersion === CLIENT_UI_VERSION) {
        setLegacyServerDetected(false);
      }
    }
    const nextProjectsList = Array.isArray(data.projects) ? data.projects : null;
    if (nextProjectsList) {
      setProjects(nextProjectsList);
    }
    if (Array.isArray(data.sessions)) setSessions(data.sessions);
    const incomingBoundConv =
      typeof data.boundConversationId === 'string' ? data.boundConversationId.trim() : '';
    if (incomingBoundConv) {
      captureBoundConversationId(incomingBoundConv);
    }
    const ignoreGlobalWorkspaceOverwrite = Boolean(
      boundConversationIdRef.current &&
        !incomingBoundConv &&
        data.workspaceSource === 'global_active'
    );
    if (!ignoreGlobalWorkspaceOverwrite) {
      if ('activeWorkspace' in data) setActiveWorkspace(data.activeWorkspace ?? null);
      if (typeof data.workspaceSource === 'string') setWorkspaceSource(data.workspaceSource);
    }
    const effectiveWsSource = ignoreGlobalWorkspaceOverwrite
      ? 'conversation'
      : typeof data.workspaceSource === 'string'
        ? data.workspaceSource
        : workspaceSourceRef.current;

    if (
      typeof data.savedRepoScope === 'string' &&
      !hydratedScopeRef.current &&
      !userChangedScopeRef.current &&
      (capabilitiesRef.current !== null || effectiveWsSource === 'conversation')
    ) {
      hydratedScopeRef.current = true;
      const rawSaved = data.savedRepoScope.trim();
      const candidateProjects = nextProjectsList ?? projectsRef.current;
      const isConvPane = capabilitiesRef.current?.message !== false;
      let resolved = '';
      if (isConvPane) {
        if (effectiveWsSource === 'conversation') {
          if (
            rawSaved === 'all' ||
            (rawSaved && candidateProjects.some((p) => p.id === rawSaved))
          ) {
            resolved = rawSaved;
            setPaneRepoConfirmed(true);
          } else {
            resolved = 'auto';
          }
        } else {
          resolved = 'auto';
          setPaneRepoConfirmed(false);
        }
      } else {
        if (
          rawSaved === 'all' ||
          (rawSaved && candidateProjects.some((p) => p.id === rawSaved))
        ) {
          resolved = rawSaved;
        } else {
          const localSaved = readStoredRepoScope();
          resolved =
            localSaved === 'all' ||
            (localSaved && candidateProjects.some((p) => p.id === localSaved))
              ? localSaved
              : 'all';
        }
        if (resolved) {
          writeStoredRepoScope(resolved);
        }
      }
      if (resolved) {
        setRepoScope(resolved);
      }
    } else if (nextProjectsList) {
      setRepoScope((prev) =>
        prev === 'auto' || prev === 'all' || nextProjectsList.some((p) => p.id === prev)
          ? prev
          : 'auto'
      );
    }
    if ('lastDetectedWorkspace' in data) setLastDetectedWorkspace(data.lastDetectedWorkspace ?? null);
    if (typeof data.hasLegacyWakeAgents === 'boolean') setHasLegacyWakeAgents(data.hasLegacyWakeAgents);
    if (Array.isArray(data.legacyWakeAgentIds)) setLegacyWakeAgentIds(data.legacyWakeAgentIds);
    const shouldApplyViewPayload =
      Boolean(data.viewPaneId) ||
      !activeSessionRef.current ||
      data.activeSession?.session_key === activeSessionRef.current.session_key;
    if (shouldApplyViewPayload) {
      if ('activeSession' in data) setActiveSession(data.activeSession ?? null);
      if (Array.isArray(data.timeline)) setTimeline(data.timeline);
    }
    if (data.sidecar) setSidecar(data.sidecar);
    if ('ghAuth' in data && data.ghAuth) setGhAuth(data.ghAuth);
    if (data.agentApi) setAgentApi(data.agentApi);
    if (Array.isArray(data.wakeupLogs)) setWakeupLogs(data.wakeupLogs);
    if (data.paneWakeupOwners && typeof data.paneWakeupOwners === 'object') {
      setPaneWakeupOwners(data.paneWakeupOwners);
    }
    if (data.pendingPaneCounts && typeof data.pendingPaneCounts === 'object') {
      setPendingPaneCounts(data.pendingPaneCounts);
    }
    if (data.pluginVersion) setServerPluginVersion(data.pluginVersion);
    if (data.serverVersion) setServerBootVersion(data.serverVersion);
    if (typeof data.seq === 'number') seqRef.current = data.seq;
  }, [captureBoundConversationId]);

  const callAppTool = React.useCallback(
    async (
      name: string,
      args: Record<string, unknown> = {},
      { applyPayload = true }: { applyPayload?: boolean } = {}
    ): Promise<UiPayload | undefined> => {
      const res = await mcpApp.callServerTool({ name, arguments: args });
      if (res?.isError) {
        const contentArr = res.content as Array<{ text?: string }> | undefined;
        throw new Error(contentArr?.[0]?.text || '操作失败');
      }
      const structured = res?.structuredContent as UiPayload | undefined;
      if (applyPayload && structured) {
        mergePayload(structured);
      }
      return structured;
    },
    [mcpApp, mergePayload]
  );

  const dispatchPendingPaneWakeups = React.useCallback(
    async (items: PendingPaneWakeup[], expectedProjectId: string) => {
      const targetPid = String(expectedProjectId || '').trim();
      if (!targetPid) return;
      if (!Array.isArray(items) || items.length === 0) return;
      if (!capabilitiesRef.current?.message) return;
      if (lockedWakeupProjectIdRef.current !== targetPid) return;

      for (const item of items) {
        if (item.project_id !== targetPid) continue;
        if (lockedWakeupProjectIdRef.current !== targetPid) break;
        try {
          const claim = (await callAppTool(
            'app_claim_pane_wakeup',
            { eventKey: item.event_key, paneId: PANE_ID, projectId: targetPid },
            { applyPayload: false }
          )) as { claimed?: boolean } | undefined;
          if (!claim?.claimed) continue;

          const text =
            item.prompt_preview ||
            `[GitHub Wakeup] ${item.repo} #${item.number} | ${item.matched_rule}\nref: repo=${item.repo} number=${item.number} kind=${item.kind} action=wakeup event=${item.event_key}`;

          const res = await mcpApp.sendMessage({
            role: 'user',
            content: [{ type: 'text', text }],
          });
          const ok = !res?.isError;
          await callAppTool('app_finish_pane_wakeup', {
            eventKey: item.event_key,
            paneId: PANE_ID,
            projectId: targetPid,
            status: ok ? 'sent' : 'failed',
            detail: ok ? '已通过 active-pane 锁仓投递至当前对话' : '宿主拒绝 sendMessage',
          });
          if (ok) showToast(`已投递 active-pane 唤醒: #${item.number}`);
        } catch (err) {
          await callAppTool('app_finish_pane_wakeup', {
            eventKey: item.event_key,
            paneId: PANE_ID,
            projectId: targetPid,
            status: 'failed',
            detail: err instanceof Error ? err.message : 'dispatch error',
          }).catch(() => {});
        }
      }
    },
    [callAppTool, mcpApp, showToast]
  );

  const pollLoop = React.useCallback(async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    try {
      const targetProjectId = lockedWakeupProjectIdRef.current;
      const res = await callAppTool(
        'app_poll_updates',
        {
          lastSeq: seqRef.current,
          paneId: PANE_ID,
          projectId: targetProjectId || undefined,
          sessionKey: activeSessionRef.current?.session_key || undefined,
          ...(boundConversationIdRef.current
            ? { conversationId: boundConversationIdRef.current }
            : {}),
        },
        { applyPayload: false }
      );
      if (res) {
        if (res.changed) {
          mergePayload(res);
          if (bootPhaseRef.current !== 'ready' && (res.config || Array.isArray(res.sessions))) {
            setInitError(null);
            setBootPhase('ready');
          }
        } else {
          if (res.sidecar) setSidecar(res.sidecar);
          if (res.paneWakeupOwners && typeof res.paneWakeupOwners === 'object') {
            setPaneWakeupOwners(res.paneWakeupOwners);
          }
          if (res.pendingPaneCounts && typeof res.pendingPaneCounts === 'object') {
            setPendingPaneCounts(res.pendingPaneCounts);
          }
          if (res.pluginVersion) setServerPluginVersion(res.pluginVersion);
          if (res.serverVersion) setServerBootVersion(res.serverVersion);
        }
        if (
          targetProjectId &&
          Array.isArray(res.pendingPaneWakeups) &&
          res.pendingPaneWakeups.length > 0
        ) {
          await dispatchPendingPaneWakeups(res.pendingPaneWakeups, targetProjectId);
        }
      }
    } catch {
      // ignore transient poll failures
    } finally {
      pollingRef.current = false;
    }
  }, [callAppTool, dispatchPendingPaneWakeups, mergePayload]);

  // Responsive listener
  React.useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 780);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Slow-boot hint after 6 seconds in connecting/loading
  React.useEffect(() => {
    if (bootPhase !== 'connecting' && bootPhase !== 'loading') {
      setBootSlow(false);
      return;
    }
    const timer = setTimeout(() => setBootSlow(true), 6000);
    return () => clearTimeout(timer);
  }, [bootPhase]);

  // Connect MCP host & start poll timer
  React.useEffect(() => {
    let alive = true;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (!alive) return;
      const delay = document.visibilityState === 'visible' ? 2500 : 5000;
      pollTimer = setTimeout(async () => {
        await pollLoop();
        scheduleNext();
      }, delay);
    };

    (async () => {
      mcpApp.ontoolinput = (params) => {
        captureBoundConversationId(params?.arguments?.conversationId);
      };
      mcpApp.ontoolresult = (result) => {
        const structured = result?.structuredContent as UiPayload | undefined;
        if (structured) {
          mergePayload(structured);
          if (structured.config || Array.isArray(structured.sessions)) {
            setInitError(null);
            setBootPhase('ready');
          }
        }
      };
      mcpApp.onhostcontextchanged = (ctx) => applyThemeContext(ctx);

      await mcpApp.connect();
      if (!alive) return;

      connectedRef.current = true;
      setBootPhase((prev) => (prev === 'ready' ? 'ready' : 'loading'));

      const hostCaps = (mcpApp.getHostCapabilities() || {}) as HostCaps;
      capabilitiesRef.current = hostCaps;
      setCapabilities(hostCaps);
      if (!hostCaps?.message) {
        setComposerMode('github');
        setRepoScope((prev) => (prev === 'auto' ? 'all' : prev));
      }
      applyThemeContext(mcpApp.getHostContext());

      try {
        await callAppTool('app_bootstrap', {
          paneId: PANE_ID,
          refreshAuth: false,
          ...(boundConversationIdRef.current
            ? { conversationId: boundConversationIdRef.current }
            : {}),
        });
        if (!alive) return;
        setInitError(null);
        setBootPhase('ready');
      } catch (err) {
        if (!alive) return;
        const msg = err instanceof Error ? err.message : String(err);
        setInitError(msg);
        setBootPhase((prev) => (prev === 'ready' ? 'ready' : 'error'));
        showToast(`初始化失败: ${msg}`);
      }

      scheduleNext();
    })().catch((err) => {
      if (!alive) return;
      setInitError(err instanceof Error ? err.message : String(err));
      setBootPhase((prev) => (prev === 'ready' ? 'ready' : 'error'));
    });

    return () => {
      alive = false;
      if (pollTimer) clearTimeout(pollTimer);
      if (connectedRef.current && capabilitiesRef.current?.message) {
        void mcpApp
          .callServerTool({
            name: 'app_set_pane_scope',
            arguments: {
              paneId: PANE_ID,
              projectId: '',
              receiveWakeup: false,
              ...(boundConversationIdRef.current
                ? { conversationId: boundConversationIdRef.current }
                : {}),
            },
          })
          .catch(() => {});
      }
    };
  }, [callAppTool, captureBoundConversationId, mcpApp, mergePayload, pollLoop, showToast]);

  const handleRetryBootstrap = React.useCallback(async () => {
    if (!connectedRef.current) {
      window.location.reload();
      return;
    }
    setInitError(null);
    setBootSlow(false);
    setBootPhase('loading');
    try {
      await callAppTool('app_bootstrap', {
        paneId: PANE_ID,
        refreshAuth: false,
        ...(boundConversationIdRef.current
          ? { conversationId: boundConversationIdRef.current }
          : {}),
      });
      setBootPhase('ready');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setInitError(msg);
      setBootPhase('error');
      showToast(`初始化失败: ${msg}`);
    }
  }, [callAppTool, showToast]);

  // Derived collections
  const isBooting = bootPhase === 'connecting' || bootPhase === 'loading';
  const isDemoActive = Boolean(
    config?.demoMode &&
      !config?.demoCleared &&
      (!config?.projects || config.projects.length === 0)
  );

  const isConversationPane = Boolean(capabilities?.message);
  const needsInitialRepoSelection = Boolean(
    !isBooting &&
      !isDemoActive &&
      isConversationPane &&
      !paneRepoConfirmed &&
      workspaceSource !== 'conversation'
  );
  const hasExplicitWorkspacePaths = Boolean(
    activeWorkspace &&
      ((activeWorkspace.workspacePaths?.length || 0) > 0 ||
        (activeWorkspace.unsupportedRepos?.length || 0) > 0)
  );
  const isUnsupportedAutoScope = Boolean(
    !isDemoActive &&
      isConversationPane &&
      workspaceSource === 'conversation' &&
      repoScope === 'auto' &&
      activeWorkspace &&
      (!activeWorkspace.detectedRepos || activeWorkspace.detectedRepos.length === 0) &&
      hasExplicitWorkspacePaths
  );
  const isUnboundWorkspaceBrowse = Boolean(
    !isDemoActive &&
      isConversationPane &&
      workspaceSource === 'conversation' &&
      repoScope === 'auto' &&
      !hasExplicitWorkspacePaths &&
      (!activeWorkspace?.detectedRepos || activeWorkspace.detectedRepos.length === 0) &&
      projects.length > 0
  );

  const unsupportedWorkspaceInfo = React.useMemo(() => {
    if (!isUnsupportedAutoScope || !activeWorkspace || !hasExplicitWorkspacePaths) return null;
    const paths = activeWorkspace.workspacePaths || [];
    const unsupported = activeWorkspace.unsupportedRepos || [];
    const hosts = unsupported
      .map((u) => (u.remoteHost ? u.remoteHost : '未配置远程地址'))
      .filter(Boolean);
    if (unsupported.length > 0) {
      return {
        title: '仅支持 GitHub 代码仓库',
        detail: `当前工作区检测到非 GitHub 仓库（${Array.from(new Set(hosts)).join(' / ')}）。本插件仅支持 github.com 代码仓库的 Issue / PR 同步与自动唤醒。`,
        paths,
        hosts,
      };
    }
    return {
      title: '仅支持 GitHub 代码仓库',
      detail:
        '当前工作区目录不是 GitHub 代码仓库（含普通非代码文件夹或未配置 github.com 远程地址）。本插件仅支持 GitHub 代码仓库（支持目录本身或其下一级子目录）。',
      paths,
      hosts: [] as string[],
    };
  }, [hasExplicitWorkspacePaths, isUnsupportedAutoScope, activeWorkspace]);

  const scopedProjects = React.useMemo(() => {
    if (needsInitialRepoSelection || isUnsupportedAutoScope) {
      return [];
    }
    if (repoScope === 'all' || projects.length <= 1) {
      return projects;
    }
    if (repoScope === 'auto') {
      if (workspaceSource === 'conversation') {
        const current = projects.filter((p) => p.isCurrentWorkspace);
        if (current.length > 0) return current;
      }
      return projects;
    }
    const pinned = projects.filter((p) => p.id === repoScope);
    return pinned.length > 0 ? pinned : projects;
  }, [isUnsupportedAutoScope, needsInitialRepoSelection, projects, repoScope, workspaceSource]);

  const scopedProjectIds = React.useMemo(
    () => new Set(scopedProjects.map((p) => p.id)),
    [scopedProjects]
  );

  const searchProjectId =
    repoScope !== 'all' && scopedProjects.length === 1 ? scopedProjects[0].id : undefined;

  // Debounced server-side timeline search
  React.useEffect(() => {
    const q = searchQuery.trim();
    const reqSeq = ++searchReqSeqRef.current;
    if (!q) {
      setSearchResults(null);
      setSearchingSidebar(false);
      return;
    }
    let cancelled = false;
    setSearchingSidebar(true);
    const timer = setTimeout(async () => {
      try {
        const res = await callAppTool(
          'app_search_sessions',
          {
            query: q,
            filter: 'all',
            ...(searchProjectId ? { projectId: searchProjectId } : {}),
            limit: 200,
          },
          { applyPayload: false }
        );
        if (cancelled || reqSeq !== searchReqSeqRef.current) return;
        if (Array.isArray(res?.sessions)) {
          setSearchResults(res.sessions);
        }
      } catch {
        // fallback to client filter
      } finally {
        if (!cancelled && reqSeq === searchReqSeqRef.current) {
          setSearchingSidebar(false);
        }
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [callAppTool, searchProjectId, searchQuery]);

  const effectiveLockedProjectId = React.useMemo(() => {
    if (!isConversationPane || isDemoActive) return '';
    if (repoScope !== 'auto' && repoScope !== 'all') {
      return projects.some((p) => p.id === repoScope && !p.isDemo) ? repoScope : '';
    }
    if (
      repoScope === 'auto' &&
      workspaceSource === 'conversation' &&
      activeWorkspace?.projectIds?.length === 1
    ) {
      const exactPid = activeWorkspace.projectIds[0];
      return projects.some((p) => p.id === exactPid && !p.isDemo) ? exactPid : '';
    }
    return '';
  }, [
    activeWorkspace?.projectIds,
    isConversationPane,
    isDemoActive,
    projects,
    repoScope,
    workspaceSource,
  ]);
  lockedWakeupProjectIdRef.current = effectiveLockedProjectId;

  const syncPaneScope = React.useCallback(
    async (
      nextProjectId: string,
      opts: {
        claimIfUnowned?: boolean;
        forceTakeover?: boolean;
        receiveWakeup?: boolean;
        uiScope?: string;
      } = {}
    ): Promise<UiPayload | undefined> => {
      if (!connectedRef.current || !capabilitiesRef.current?.message) return undefined;
      const cleanPid = String(nextProjectId || '').trim();
      const { uiScope, ...scopeOpts } = opts;
      lockedWakeupProjectIdRef.current = cleanPid;
      lastSyncedServerProjectRef.current = cleanPid;
      const epoch = ++scopeEpochRef.current;
      try {
        const res = await callAppTool('app_set_pane_scope', {
          paneId: PANE_ID,
          projectId: cleanPid,
          sessionKey: activeSessionRef.current?.session_key || undefined,
          ...(boundConversationIdRef.current
            ? { conversationId: boundConversationIdRef.current }
            : {}),
          ...(uiScope ? { uiScope } : {}),
          ...scopeOpts,
        });
        if (
          epoch === scopeEpochRef.current &&
          cleanPid &&
          res?.paneScope?.owned &&
          Array.isArray(res.pendingPaneWakeups) &&
          res.pendingPaneWakeups.length > 0
        ) {
          await dispatchPendingPaneWakeups(res.pendingPaneWakeups, cleanPid);
        }
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/app_set_pane_scope|unknown tool|not found/i.test(msg)) {
          setLegacyServerDetected(true);
        }
        return undefined;
      }
    },
    [callAppTool, dispatchPendingPaneWakeups]
  );

  const handleRepoScopeChange = React.useCallback(
    async (nextScope: string) => {
      userChangedScopeRef.current = true;
      if (nextScope === 'auto' && isConversationPane && workspaceSource !== 'conversation') {
        setPaneRepoConfirmed(false);
        setRepoScope('auto');
        autoLockedConvProjectRef.current = '';
        await syncPaneScope('', { receiveWakeup: false });
        return;
      }
      setRepoScope(nextScope);
      if (!isConversationPane || workspaceSource === 'conversation') {
        writeStoredRepoScope(nextScope);
      }
      if (!isConversationPane || isDemoActive) return;

      if (nextScope === 'all') {
        setPaneRepoConfirmed(true);
        autoLockedConvProjectRef.current = '';
        await syncPaneScope('', { receiveWakeup: false, uiScope: 'all' });
        return;
      }

      if (nextScope === 'auto') {
        if (
          workspaceSource === 'conversation' &&
          activeWorkspace?.projectIds?.length === 1
        ) {
          const exactPid = activeWorkspace.projectIds[0];
          if (!userPausedProjectsRef.current.has(exactPid)) {
            autoLockedConvProjectRef.current = exactPid;
            await syncPaneScope(exactPid, { claimIfUnowned: true, uiScope: 'auto' });
            return;
          }
        }
        await syncPaneScope('', { receiveWakeup: false, uiScope: 'auto' });
        return;
      }

      setPaneRepoConfirmed(true);
      userPausedProjectsRef.current.delete(nextScope);
      const res = await syncPaneScope(nextScope, { claimIfUnowned: true, uiScope: nextScope });
      const proj = projects.find((p) => p.id === nextScope);
      const label = proj?.alias || proj?.repo || nextScope;
      if (res?.paneScope?.conflict) {
        showToast(`已锁定 ${label}（另一窗格正在接收唤醒，可点击切到此窗格）`);
      } else if (res?.paneScope?.owned) {
        showToast(`已锁定 ${label}，由本窗格接收该仓唤醒`);
      }
    },
    [
      activeWorkspace?.projectIds,
      isConversationPane,
      isDemoActive,
      projects,
      showToast,
      syncPaneScope,
      workspaceSource,
    ]
  );

  const handleTogglePaneReceive = React.useCallback(
    async (projectId: string, enable: boolean) => {
      const pid = String(projectId || '').trim();
      if (!pid || !isConversationPane || isDemoActive) return;
      if (enable) {
        userPausedProjectsRef.current.delete(pid);
        userChangedScopeRef.current = true;
        setPaneRepoConfirmed(true);
        setRepoScope(pid);
        if (workspaceSource === 'conversation') {
          writeStoredRepoScope(pid);
        }
        const res = await syncPaneScope(pid, {
          forceTakeover: true,
          receiveWakeup: true,
          uiScope: pid,
        });
        if (res?.paneScope?.owned) {
          showToast('已由本窗格接管该仓库唤醒');
        }
      } else {
        userPausedProjectsRef.current.add(pid);
        await syncPaneScope(pid, { receiveWakeup: false });
        showToast('已暂停本窗格接收唤醒（仅浏览）');
      }
    },
    [isConversationPane, isDemoActive, showToast, syncPaneScope]
  );

  React.useEffect(() => {
    if (!connectedRef.current || !isConversationPane || bootPhase !== 'ready') return;
    if (isDemoActive || !effectiveLockedProjectId) {
      if (lastSyncedServerProjectRef.current !== '') {
        autoLockedConvProjectRef.current = '';
        void syncPaneScope('', { receiveWakeup: false });
      }
      return;
    }
    if (
      repoScope === 'auto' &&
      workspaceSource === 'conversation' &&
      autoLockedConvProjectRef.current !== effectiveLockedProjectId &&
      !userPausedProjectsRef.current.has(effectiveLockedProjectId)
    ) {
      autoLockedConvProjectRef.current = effectiveLockedProjectId;
      void syncPaneScope(effectiveLockedProjectId, { claimIfUnowned: true });
    }
  }, [
    bootPhase,
    effectiveLockedProjectId,
    isConversationPane,
    isDemoActive,
    repoScope,
    syncPaneScope,
    workspaceSource,
  ]);

  const primaryScopedProject = React.useMemo(
    () =>
      scopedProjects.length === 1
        ? scopedProjects[0]
        : scopedProjects.find((p) => p.isCurrentWorkspace) || scopedProjects[0] || null,
    [scopedProjects]
  );

  const resolvedAccountHandles = React.useMemo(() => {
    const set = new Set<string>();
    for (const p of scopedProjects) {
      for (const candidate of [
        p.resolvedLogin || ghAuth?.userLogin || '',
        p.agentId || '',
        config?.defaultAgentId || '',
      ]) {
        const clean = String(candidate || '').trim().replace(/^@/, '');
        if (clean) set.add(clean);
      }
    }
    return Array.from(set);
  }, [config?.defaultAgentId, ghAuth?.userLogin, scopedProjects]);

  const hasResolvedAccount = !isDemoActive && resolvedAccountHandles.length > 0;
  const primaryResolvedHandle = primaryScopedProject
    ? String(
        primaryScopedProject.resolvedLogin ||
          ghAuth?.userLogin ||
          primaryScopedProject.agentId ||
          config?.defaultAgentId ||
          ''
      )
        .trim()
        .replace(/^@/, '')
    : String(ghAuth?.userLogin || config?.defaultAgentId || '')
        .trim()
        .replace(/^@/, '');
  const resolvedAccountLabel = primaryResolvedHandle ? `@${primaryResolvedHandle}` : '';
  const effectiveOnlyMine = Boolean(onlyMine && hasResolvedAccount);
  const hasRepoSessionsInScope = React.useMemo(
    () => sessions.some((s) => scopedProjectIds.has(s.project_id)),
    [scopedProjectIds, sessions]
  );

  const visibleActiveSession = React.useMemo(() => {
    if (
      !activeSession ||
      scopedProjects.length === 0 ||
      !scopedProjectIds.has(activeSession.project_id)
    ) {
      return null;
    }
    if (effectiveOnlyMine && activeSession.related_to_me === false) {
      return null;
    }
    return activeSession;
  }, [activeSession, effectiveOnlyMine, scopedProjects.length, scopedProjectIds]);

  const allSourceSessions = React.useMemo(() => {
    const q = searchQuery.trim();
    if (q && Array.isArray(searchResults)) return searchResults;
    if (!q) return sessions;
    const terms = tokenizeSearchTerms(q);
    if (terms.length === 0) return sessions;
    return sessions.filter((s) => {
      const labels = (s.labels || []).map((l) => l.name).join(' ');
      const hay = [
        s.title || '',
        s.body || '',
        s.repo || '',
        s.author_login || '',
        s.last_preview || '',
        labels,
        `#${s.number}`,
        String(s.number),
      ]
        .join('\n')
        .toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [searchQuery, searchResults, sessions]);

  const searchQueryRef = React.useRef(searchQuery);
  searchQueryRef.current = searchQuery;
  const allSourceSessionsRef = React.useRef(allSourceSessions);
  allSourceSessionsRef.current = allSourceSessions;

  const filteredSessions = React.useMemo(() => {
    return allSourceSessions.filter((s) => {
      if (effectiveOnlyMine && s.related_to_me === false) return false;
      if (filterChip === 'pending' && !(s.pending_wakeup && s.state === 'open')) return false;
      if (filterChip === 'unread' && !(s.unread_count > 0)) return false;
      if (typeFilter === 'pr' && s.kind !== 'pr') return false;
      if (typeFilter === 'issue' && s.kind !== 'issue') return false;
      if (typeFilter === 'closed' && s.state !== 'closed') return false;
      return true;
    });
  }, [allSourceSessions, effectiveOnlyMine, filterChip, typeFilter]);

  const activeProject = React.useMemo(
    () =>
      visibleActiveSession
        ? projects.find((p) => p.id === visibleActiveSession.project_id)
        : undefined,
    [visibleActiveSession, projects]
  );

  const parsedThread = React.useMemo(() => {
    if (!visibleActiveSession) {
      return {
        openParsed: null,
        items: [] as Array<{
          ev: TimelineEvent;
          evKey: string;
          kind: 'system' | 'bot' | 'chat';
          parsed: ReturnType<typeof parseMessageIdentity> | null;
        }>,
        botCount: 0,
        participants: [] as ParticipantItem[],
      };
    }

    const openParsed = parseMessageIdentity({
      authorLogin: visibleActiveSession.author_login || 'author',
      body: visibleActiveSession.body || '',
      projectAgentId:
        activeProject?.agentId ||
        activeProject?.effectiveAgentId ||
        activeProject?.resolvedLogin ||
        '',
    });

    const participantMap = new Map<string, string>();
    if (!openParsed.isBotMessage && openParsed.displayName && openParsed.displayName !== 'unknown') {
      participantMap.set(openParsed.displayName, openParsed.visual.tone);
    }

    let botCount = 0;
    const items = timeline.map((ev, idx) => {
      const evKey = String(ev.event_uid || `ev-${idx}`);
      const isSystem =
        ev.event_type === 'system_wake' ||
        ev.event_type === 'system_dispatch' ||
        ev.event_type === 'system_ci';
      if (isSystem) {
        botCount += 1;
        return { ev, evKey, kind: 'system' as const, parsed: null };
      }
      const parsed = parseMessageIdentity({
        authorLogin: ev.author_login || 'unknown',
        isBot: Boolean(ev.is_bot),
        isSelf: Boolean(ev.is_self),
        body: ev.body || '',
        projectAgentId:
          activeProject?.agentId ||
          activeProject?.effectiveAgentId ||
          activeProject?.resolvedLogin ||
          '',
      });
      if (parsed.isBotMessage) {
        botCount += 1;
        return { ev, evKey, kind: 'bot' as const, parsed };
      }
      if (parsed.displayName && parsed.displayName !== 'unknown' && !participantMap.has(parsed.displayName)) {
        participantMap.set(parsed.displayName, parsed.visual.tone);
      }
      return { ev, evKey, kind: 'chat' as const, parsed };
    });

    const participants: ParticipantItem[] = Array.from(participantMap.entries())
      .slice(0, 6)
      .map(([name, tone]) => ({ name, tone }));

    return { openParsed, items, botCount, participants };
  }, [
    activeProject?.agentId,
    activeProject?.effectiveAgentId,
    activeProject?.resolvedLogin,
    visibleActiveSession,
    timeline,
  ]);

  const collapseCommentsRef = React.useRef(config?.collapseBotNoise !== false);
  collapseCommentsRef.current = config?.collapseBotNoise !== false;
  const activeThreadQuery = threadSearchOpen ? threadSearchQuery.trim() : '';

  const threadMatches = React.useMemo(() => {
    if (!visibleActiveSession || !parsedThread.openParsed || !activeThreadQuery) {
      return [] as Array<{ id: string; eventUid: string }>;
    }
    const terms = tokenizeSearchTerms(activeThreadQuery);
    if (terms.length === 0) return [] as Array<{ id: string; eventUid: string }>;

    const hits: Array<{ id: string; eventUid: string }> = [];
    const openBody = collapseCommentsRef.current
      ? parsedThread.openParsed.cleanBody
      : visibleActiveSession.body || '';
    const openHay = [
      visibleActiveSession.title || '',
      visibleActiveSession.author_login || '',
      parsedThread.openParsed.displayName || '',
      openBody,
    ].join('\n');
    if (matchesSearchTerms(openHay, terms)) {
      hits.push({ id: `open-${visibleActiveSession.session_key}`, eventUid: '' });
    }

    for (const item of parsedThread.items) {
      const body =
        collapseCommentsRef.current && item.parsed ? item.parsed.cleanBody : item.ev.body || '';
      const hay = [
        item.ev.author_login || '',
        item.parsed?.displayName || '',
        item.parsed?.recipient || '',
        item.parsed?.summary || '',
        body,
        item.ev.event_uid || '',
      ].join('\n');
      if (matchesSearchTerms(hay, terms)) {
        hits.push({ id: item.evKey, eventUid: String(item.ev.event_uid || '') });
      }
    }
    return hits;
  }, [activeThreadQuery, config?.collapseBotNoise, parsedThread, visibleActiveSession]);

  const matchedIdSet = React.useMemo(
    () => new Set(threadMatches.map((m) => m.id)),
    [threadMatches]
  );

  const openAndFocusThreadSearch = React.useCallback((initialQuery?: string) => {
    setThreadSearchOpen(true);
    if (typeof initialQuery === 'string') {
      setThreadSearchQuery(initialQuery);
      setThreadSearchIndex(0);
    }
    requestAnimationFrame(() => {
      threadSearchInputRef.current?.focus();
      threadSearchInputRef.current?.select();
    });
  }, []);

  const handleCloseThreadSearch = React.useCallback(() => {
    pendingJumpRef.current = null;
    setThreadSearchOpen(false);
    setThreadSearchQuery('');
    setThreadSearchIndex(0);
    setThreadSearchFilterOnly(false);
  }, []);

  const handlePrevThreadMatch = React.useCallback(() => {
    if (threadMatches.length === 0) return;
    setThreadSearchIndex((prev) => (prev - 1 + threadMatches.length) % threadMatches.length);
  }, [threadMatches.length]);

  const handleNextThreadMatch = React.useCallback(() => {
    if (threadMatches.length === 0) return;
    setThreadSearchIndex((prev) => (prev + 1) % threadMatches.length);
  }, [threadMatches.length]);

  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!visibleActiveSession || sheetOpen) return;
      if (!e.altKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        openAndFocusThreadSearch();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openAndFocusThreadSearch, sheetOpen, visibleActiveSession]);

  React.useEffect(() => {
    setThreadSearchIndex((prev) => {
      if (threadMatches.length === 0) return 0;
      return prev >= threadMatches.length ? 0 : Math.max(0, prev);
    });
  }, [threadMatches.length]);

  React.useEffect(() => {
    const pending = pendingJumpRef.current;
    if (!pending || loadingSession || visibleActiveSession?.session_key !== pending.sessionKey) {
      return;
    }
    if (threadMatches.length > 0) {
      const openId = `open-${pending.sessionKey}`;
      const foundIdx = pending.targetOpen
        ? threadMatches.findIndex((m) => m.id === openId)
        : pending.eventUid
          ? threadMatches.findIndex((m) => m.eventUid === pending.eventUid)
          : 0;
      setThreadSearchIndex(foundIdx >= 0 ? foundIdx : 0);
    } else {
      setThreadSearchIndex(0);
    }
    pendingJumpRef.current = null;
  }, [loadingSession, threadMatches, visibleActiveSession?.session_key]);

  const activeMatchId =
    activeThreadQuery && threadMatches.length > 0
      ? threadMatches[Math.min(threadSearchIndex, threadMatches.length - 1)]?.id || ''
      : '';

  React.useEffect(() => {
    if (!activeThreadQuery || !activeMatchId) return;
    const raf = requestAnimationFrame(() => {
      const nodes = document.querySelectorAll('[data-thread-msg-id]');
      for (const el of nodes) {
        if (el.getAttribute('data-thread-msg-id') === activeMatchId) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          break;
        }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [activeMatchId, activeThreadQuery]);

  // Actions
  const handleSelectSession = React.useCallback(
    async (sessionKey: string) => {
      const sidebarQ = searchQueryRef.current.trim();
      const clicked = allSourceSessionsRef.current.find((s) => s.session_key === sessionKey);
      if (
        sidebarQ &&
        clicked &&
        (clicked.match_source === 'comment' || clicked.match_source === 'body')
      ) {
        pendingJumpRef.current = {
          sessionKey,
          query: sidebarQ,
          eventUid: clicked.match_event_uid || '',
          targetOpen: clicked.match_source === 'body',
        };
        setThreadSearchOpen(true);
        setThreadSearchQuery(sidebarQ);
        setThreadSearchIndex(0);
        setThreadSearchFilterOnly(false);
      } else if (activeSessionRef.current?.session_key !== sessionKey) {
        pendingJumpRef.current = null;
        setThreadSearchOpen(false);
        setThreadSearchQuery('');
        setThreadSearchIndex(0);
        setThreadSearchFilterOnly(false);
      }

      if (activeSessionRef.current?.session_key !== sessionKey) {
        setSpeakerFilter('');
        setExpandedBotIds({});
      }
      setGhConfirmPending(false);
      setMobileView('detail');
      setLoadingSession(true);
      try {
        await callAppTool('app_select_session', {
          sessionKey,
          refresh: false,
          paneId: PANE_ID,
          ...(boundConversationIdRef.current
            ? { conversationId: boundConversationIdRef.current }
            : {}),
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingSession(false);
      }
    },
    [callAppTool, showToast]
  );

  React.useEffect(() => {
    const scopeSig = `${repoScope}:${scopedProjects.map((p) => p.id).join(',')}:${effectiveOnlyMine ? 'mine' : 'all'}`;
    if (visibleActiveSession) {
      autoSelectScopeRef.current = '';
      return;
    }
    if (bootPhase !== 'ready' || loadingSession || scopedProjects.length === 0) return;
    if (autoSelectScopeRef.current === scopeSig) return;
    const firstInScope = sessions.find(
      (s) => scopedProjectIds.has(s.project_id) && (!effectiveOnlyMine || s.related_to_me !== false)
    );
    if (firstInScope) {
      autoSelectScopeRef.current = scopeSig;
      void handleSelectSession(firstInScope.session_key);
    }
  }, [
    bootPhase,
    effectiveOnlyMine,
    handleSelectSession,
    loadingSession,
    repoScope,
    scopedProjectIds,
    scopedProjects,
    sessions,
    visibleActiveSession,
  ]);

  const handleTriggerIssueWakeup = async (sessionKey: string) => {
    try {
      const res = await callAppTool('app_trigger_issue', { sessionKey });
      const tr = res?.triggerResult;
      if (tr?.routeMode === 'active-pane') {
        const targetSess = sessions.find((s) => s.session_key === sessionKey);
        const targetPid = targetSess?.project_id || '';
        if (targetPid && lockedWakeupProjectIdRef.current === targetPid) {
          showToast('已入队 active-pane，正在尝试投递到当前对话...');
          await pollLoop();
        } else if (targetPid && paneWakeupOwners[targetPid]?.paneId) {
          showToast('已入队，将投递到当前接收该仓库的侧栏窗格');
        } else {
          showToast('已入队待投递：请先在本侧栏锁定该仓库并开启接收');
        }
      } else if (tr?.triggered) {
        const modeTag = tr.simulated ? '示例模拟' : tr.routeMode;
        showToast(`已唤醒 (${modeTag})${tr.conversationId ? ` -> ${tr.conversationId.slice(0, 8)}` : ''}`);
      } else {
        showToast(`未触发: ${tr?.detail || tr?.reason || 'unknown'}`);
      }
    } catch (err) {
      showToast(`唤醒失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const saveGlobalSettings = React.useCallback(
    async (patch: Partial<GlobalConfig>): Promise<boolean> => {
      try {
        const res = await callAppTool('app_save_global_settings', patch as Record<string, unknown>);
        const hasWakePatch = typeof patch.wakeupEnabled === 'boolean';
        const hasAutoWsPatch = typeof patch.autoRegisterWorkspace === 'boolean';
        if (
          (hasWakePatch && res?.config?.wakeupEnabled !== patch.wakeupEnabled) ||
          (hasAutoWsPatch && res?.config?.autoRegisterWorkspace !== patch.autoRegisterWorkspace)
        ) {
          setLegacyServerDetected(true);
          showToast('设置未生效：后台 MCP 服务进程仍为旧版本，请在插件管理中关闭再重新启用插件');
          return false;
        }
        const keys = Object.keys(patch);
        if (keys.length === 1 && hasWakePatch) {
          showToast(patch.wakeupEnabled ? '已开启后台自动唤醒' : '已关闭自动唤醒（保留同步与手动唤醒）');
        } else if (keys.length === 1 && hasAutoWsPatch) {
          showToast(patch.autoRegisterWorkspace ? '已开启会话仓库自动识别' : '已关闭会话仓库自动识别');
        } else {
          showToast('偏好设置已保存');
        }
        return true;
      } catch (err) {
        showToast(`保存失败: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    },
    [callAppTool, showToast]
  );

  const handleToggleMasterWakeup = async () => {
    const next = !config?.wakeupEnabled;
    await saveGlobalSettings({ wakeupEnabled: next });
  };

  const handleSyncAll = async () => {
    setSyncingAll(true);
    try {
      await callAppTool('app_sync_now', { force: true, paneId: PANE_ID });
      showToast('同步完成');
    } catch (err) {
      showToast(`同步失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSyncingAll(false);
    }
  };

  const handleSyncProject = async (proj: ProjectConfig) => {
    if (proj.isDemo) {
      showToast('示例项目不可同步真实 GitHub');
      return;
    }
    setSyncingAll(true);
    try {
      await callAppTool('app_sync_now', { projectId: proj.id, force: true, paneId: PANE_ID });
      showToast(`已同步 ${proj.repo}`);
    } catch (err) {
      showToast(`同步失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSyncingAll(false);
    }
  };

  const handleMarkAllRead = async (project?: ProjectConfig | null) => {
    setMarkingAllRead(true);
    try {
      const payload: Record<string, unknown> = { paneId: PANE_ID };
      if (project?.id) {
        payload.projectId = project.id;
      } else if (scopedProjects.length === 1) {
        payload.projectId = scopedProjects[0].id;
      } else if (repoScope !== 'all') {
        payload.projectIds = scopedProjects.map((p) => p.id);
      }
      const res = await callAppTool('app_mark_all_read', payload);
      const updated = Number(res?.markAllReadResult?.updated || 0);
      showToast(updated > 0 ? `已将 ${updated} 条会话标为已读` : '当前没有未读会话');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/app_mark_all_read|unknown tool|not found/i.test(msg)) {
        setLegacyServerDetected(true);
        showToast('当前后台 MCP 服务为旧版，请在插件管理中停用再启用 GitHub Wakeup 后重试');
      } else {
        showToast(`标记已读失败: ${msg}`);
      }
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleAttachContextOnly = async () => {
    if (!capabilities?.updateModelContext || !visibleActiveSession) return;
    const recent = timeline
      .slice(-8)
      .map(
        (ev) =>
          `- [${ev.event_type}] ${ev.author_login}: ${String(ev.body || '').replace(/\s+/g, ' ').slice(0, 180)}`
      )
      .join('\n');
    const brief = [
      `GitHub ${visibleActiveSession.kind === 'pr' ? 'PR' : 'Issue'} ${visibleActiveSession.repo}#${visibleActiveSession.number}: ${visibleActiveSession.title}`,
      `URL: ${visibleActiveSession.html_url}`,
      `Labels: ${(visibleActiveSession.labels || []).map((l) => l.name).join(', ') || 'none'}`,
      '',
      recent || '(暂无评论)',
    ].join('\n');
    await mcpApp.updateModelContext({
      content: [
        { type: 'text', text: brief },
        {
          type: 'resource_link',
          uri: `github-wakeup://session/${visibleActiveSession.repo}/${visibleActiveSession.number}`,
          name: `${visibleActiveSession.repo}#${visibleActiveSession.number}`,
          mimeType: 'text/plain',
        },
      ],
    });
    showToast(`已附带 ${visibleActiveSession.repo}#${visibleActiveSession.number} 上下文`);
  };

  const buildPayloadWithQuote = (text: string) => {
    const clean = text.trim();
    if (!composerQuote) return clean;
    const quoted = composerQuote.rawBody
      .split(/\r?\n/)
      .slice(0, 3)
      .map((l) => `> ${l}`)
      .join('\n');
    return `> @${composerQuote.author}：\n${quoted}\n\n${clean}`;
  };

  const handleSubmitComposer = async () => {
    if (!visibleActiveSession) return;
    const raw = composerValue.trim();
    if (!raw) return;

    if (composerMode === 'agent') {
      if (!capabilities?.message) {
        showToast('当前视图未关联左侧对话，请切换至「GitHub 评论」');
        return;
      }
      const payload = buildPayloadWithQuote(raw);
      const fullMsg = `[GitHub Wakeup] ${visibleActiveSession.repo} ${
        visibleActiveSession.kind === 'pr' ? `PR #${visibleActiveSession.number}` : `#${visibleActiveSession.number}`
      } | 本地讨论\n${payload}\n\nref: repo=${visibleActiveSession.repo} number=${visibleActiveSession.number} kind=${visibleActiveSession.kind} action=local_chat event=ui:${Date.now()}`;

      if (capabilities?.updateModelContext) {
        const recent = timeline
          .slice(-8)
          .map(
            (ev) =>
              `- [${ev.event_type}] ${ev.author_login}: ${String(ev.body || '').replace(/\s+/g, ' ').slice(0, 180)}`
          )
          .join('\n');
        await mcpApp.updateModelContext({
          content: [
            {
              type: 'text',
              text: [
                `GitHub ${visibleActiveSession.kind === 'pr' ? 'PR' : 'Issue'} ${visibleActiveSession.repo}#${visibleActiveSession.number}: ${visibleActiveSession.title}`,
                `URL: ${visibleActiveSession.html_url}`,
                recent || '(暂无评论)',
              ].join('\n'),
            },
          ],
        });
      }
      await mcpApp.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: fullMsg }],
      });
      setComposerValue('');
      setComposerQuote(null);
      showToast('已发送给左侧对话 Agent（仅本地）');
      return;
    }

    if (visibleActiveSession.source !== 'demo' && !ghConfirmPending) {
      setGhConfirmPending(true);
      if (ghConfirmTimerRef.current) clearTimeout(ghConfirmTimerRef.current);
      ghConfirmTimerRef.current = setTimeout(() => setGhConfirmPending(false), 3500);
      return;
    }

    if (ghConfirmTimerRef.current) clearTimeout(ghConfirmTimerRef.current);
    setGhConfirmPending(false);
    const body = buildPayloadWithQuote(raw);
    try {
      await callAppTool('app_reply_github', { sessionKey: visibleActiveSession.session_key, body });
      setComposerValue('');
      setComposerQuote(null);
      showToast(visibleActiveSession.source === 'demo' ? '已在示例时间线添加评论' : '已发表评论到 GitHub');
    } catch (err) {
      showToast(`发送失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSetQuote = (author: string, rawBody: string) => {
    const flat = stripHtmlAndMarkdownToPlain(rawBody, 72);
    setComposerQuote({ author: author || 'author', rawBody, snippet: flat });
  };

  const handleScanWorkspace = async (scanPath?: string): Promise<boolean> => {
    try {
      const res = await callAppTool('app_scan_workspace', {
        workspacePath: scanPath,
        force: true,
        ...(boundConversationIdRef.current
          ? { conversationId: boundConversationIdRef.current }
          : {}),
      });
      const summary = res?.scanSummary;
      if (summary?.reason === 'invalid_path') {
        showToast('路径不存在、非目录，或禁止扫描根目录与主目录');
        return false;
      }
      const cnt = summary?.detectedRepos?.length || 0;
      const reg = summary?.registeredCount || 0;
      if (cnt > 0) {
        setRepoPickerOpen(false);
        setQuickBindDismissed(true);
        setPaneRepoConfirmed(true);
        const targetPid = summary?.projectIds?.[0];
        if (
          targetPid &&
          (summary?.scanSource === 'manual' ||
            (isConversationPane && workspaceSource !== 'conversation'))
        ) {
          void handleRepoScopeChange(targetPid);
        }
        showToast(
          reg > 0
            ? `已扫描并新增 ${reg} 个 GitHub 仓库（共探测 ${cnt} 个）`
            : `已确认 ${cnt} 个 GitHub 仓库（已在监控列表中）`
        );
        return true;
      }
      if (!scanPath) {
        setSheetTab('general');
        setSheetOpen(true);
        showToast(
          summary?.unsupportedRepos?.length
            ? '仅支持 GitHub 代码仓库：检测到非 GitHub 或无 remote 仓库'
            : '当前未探测到 GitHub 代码仓库（仅支持 GitHub 仓库）'
        );
      } else {
        showToast(
          summary?.unsupportedRepos?.length
            ? '仅支持 GitHub 代码仓库：检测到非 GitHub 远程地址或未配置 remote 的 Git 仓库'
            : '仅支持 GitHub 代码仓库：该目录不是 GitHub 代码仓库（支持目录本身或其下一级子目录）'
        );
      }
      return false;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/app_scan_workspace|unknown tool|not found/i.test(msg)) {
        setLegacyServerDetected(true);
        showToast('当前后台 MCP 服务为旧版，请在插件管理中停用再启用 GitHub Wakeup 后重试');
      } else {
        showToast(`扫描失败: ${msg}`);
      }
      return false;
    }
  };

  const handleQuickPatchProject = async (
    project: Partial<ProjectConfig> & { id: string; repo: string },
    okMsg = '仓库唤醒规则已更新'
  ): Promise<boolean> => {
    try {
      await callAppTool('app_upsert_project', { project });
      showToast(okMsg);
      return true;
    } catch (err) {
      showToast(`保存失败: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };

  const handleRefreshDiagnostics = React.useCallback(
    async (
      tplOpts: {
        agentId?: string;
        defaultReviewer?: string;
        prInboxNumber?: number;
        watchWorkflow?: boolean;
      } = {}
    ) => {
      try {
        const res = (await callAppTool(
          'app_get_diagnostics',
          {
            ...tplOpts,
            ...(boundConversationIdRef.current
              ? { conversationId: boundConversationIdRef.current }
              : {}),
          },
          {
            applyPayload: false,
          }
        )) as DiagnosticsPayload | undefined;
        if (res) {
          setDiagnostics(res);
          if (res.ghAuth) setGhAuth(res.ghAuth);
          if (res.agentApi) setAgentApi(res.agentApi);
          if (res.sidecar) setSidecar(res.sidecar);
        }
      } catch (err) {
        showToast(`检测失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [callAppTool, showToast]
  );

  const openRepoPicker = React.useCallback((nextTab: RepoPickerTab = 'github') => {
    setRepoPickerTab(nextTab);
    setRepoPickerOpen(true);
  }, []);

  const handleLoadGitHubRepos = React.useCallback(
    async (opts: { query?: string; force?: boolean } = {}) => {
      setRepoCatalog((prev) => ({ ...prev, loading: true, error: undefined }));
      try {
        const res = (await callAppTool(
          'app_list_github_repos',
          { query: opts.query || '', force: Boolean(opts.force), limit: 60 },
          { applyPayload: false }
        )) as RepoCatalogPayload | undefined;
        if (!res) {
          setRepoCatalog((prev) => ({
            ...prev,
            loading: false,
            error: '未收到服务器响应',
          }));
          return;
        }
        if (res.ghAuth) setGhAuth(res.ghAuth);
        setRepoCatalog({
          loaded: true,
          loading: false,
          authRequired: Boolean(res.authRequired),
          ghAuth: res.ghAuth ?? null,
          repos: Array.isArray(res.repos) ? res.repos : [],
          total: Number(res.total || 0),
          error: res.ok === false && !res.authRequired ? res.error || '读取仓库列表失败' : undefined,
          transient: Boolean(res.transient),
          platform: res.platform,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/app_list_github_repos|unknown tool|not found/i.test(msg)) {
          setLegacyServerDetected(true);
        }
        setRepoCatalog((prev) => ({
          ...prev,
          loading: false,
          error: msg,
        }));
      }
    },
    [callAppTool]
  );

  const handleRefreshAuthAndLoad = React.useCallback(async () => {
    await handleLoadGitHubRepos({ force: true });
  }, [handleLoadGitHubRepos]);

  const handlePickLocalFolder = React.useCallback(async (): Promise<string> => {
    setPickingFolder(true);
    try {
      const res = (await callAppTool(
        'app_pick_local_folder',
        {},
        { applyPayload: false }
      )) as PickFolderPayload | undefined;
      if (!res) return '';
      if (!res.supported) {
        setRepoCatalog((prev) => ({ ...prev, platform: 'unsupported' }));
        showToast('当前系统不支持弹窗选目录，请直接输入本地路径扫描');
        return '';
      }
      if (res.cancelled) return '';
      if (!res.ok) {
        showToast(
          res.reason === 'invalid_path'
            ? '所选路径受限（不可为根目录或用户主目录），请选择具体代码仓库目录'
            : `选择文件夹失败: ${res.error || res.reason || '未知错误'}`
        );
        return '';
      }
      return res.path || '';
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`无法打开目录选择器: ${msg}`);
      return '';
    } finally {
      setPickingFolder(false);
    }
  }, [callAppTool, showToast]);

  const handleConfirmRepoPick = React.useCallback(
    async ({
      repo,
      existingProjectId,
      suggestedCwd,
      accessMode,
      takeOver,
    }: RepoPickSelection) => {
      const existingProj =
        (existingProjectId
          ? projectsRef.current.find((p) => p.id === existingProjectId && !p.isDemo)
          : null) ||
        projectsRef.current.find(
          (p) => !p.isDemo && p.repo.toLowerCase() === repo.toLowerCase()
        ) ||
        null;
      let pid = existingProj?.id || '';
      let isNewlyAdded = false;
      const boundConv = boundConversationIdRef.current;

      if (!existingProj) {
        const alias = repo.split('/')[1] || repo;
        const res = await callAppTool('app_upsert_project', {
          project: {
            repo,
            alias,
            cwd: suggestedCwd || '',
            enabled: true,
            wakeupEnabled: isConversationPane ? accessMode === 'lock_wakeup' : false,
            routeMode: 'active-pane',
          },
          ...(boundConv ? { conversationId: boundConv } : {}),
        });
        pid =
          res?.savedProject?.id ||
          res?.projects?.find((p) => !p.isDemo && p.repo.toLowerCase() === repo.toLowerCase())?.id ||
          '';
        isNewlyAdded = true;
      }

      if (!pid) {
        showToast(`未能保存仓库 ${repo}`);
        return;
      }

      userChangedScopeRef.current = true;
      setRepoScope(pid);
      if (!isConversationPane || workspaceSource === 'conversation') {
        writeStoredRepoScope(pid);
      }
      setPaneRepoConfirmed(true);
      setRepoPickerOpen(false);
      setQuickBindDismissed(true);

      const effectiveMode = isConversationPane ? accessMode : 'read_only';
      if (isConversationPane) {
        if (effectiveMode === 'lock_wakeup') {
          userPausedProjectsRef.current.delete(pid);
          if (existingProj && existingProj.wakeupEnabled === false) {
            await callAppTool('app_toggle_project_flag', {
              projectId: pid,
              wakeupEnabled: true,
            });
          }
          const scopeRes = await syncPaneScope(
            pid,
            takeOver
              ? { forceTakeover: true, receiveWakeup: true, uiScope: pid }
              : { claimIfUnowned: true, uiScope: pid }
          );
          if (scopeRes?.paneScope?.conflict) {
            showToast(`已切换到 ${repo}（另一窗格正在接收唤醒，可点击切换接管）`);
          } else {
            showToast(`已锁定 ${repo} 并开启本窗格唤醒接收`);
          }
        } else {
          userPausedProjectsRef.current.add(pid);
          await syncPaneScope(pid, { receiveWakeup: false, uiScope: pid });
          showToast(`已授权只读查看 ${repo}（暂不接收自动唤醒）`);
        }
      } else {
        showToast(`已切换到 ${repo}（仅浏览）`);
      }

      const hasCachedSessions = sessions.some((s) => s.project_id === pid);
      if (isNewlyAdded || !hasCachedSessions) {
        void callAppTool('app_sync_now', { projectId: pid, force: true }).catch(() => {});
      }
    },
    [callAppTool, isConversationPane, sessions, showToast, syncPaneScope]
  );

  // Derived flags for banners & status dot
  const wakeOn = Boolean(config?.wakeupEnabled);
  const hasAuthErr = Boolean(ghAuth && ghAuth.ok === false);
  const isTransientAuthErr = Boolean(hasAuthErr && ghAuth?.transient);
  const isAuthLikeError = (msg?: string) =>
    /Failed to log in to github\.com|gh auth status|gh auth check failed|本地 gh 令牌/i.test(
      String(msg || '')
    );
  const isTransientNetworkText = (msg?: string) =>
    /网络临时中断|连接 GitHub 临时中断|unexpected EOF|\bEOF\b|timeout|timed out|i\/o timeout|TLS handshake|connection reset|connection refused|dial tcp|no such host|temporary failure in name resolution|proxyconnect|context deadline exceeded|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up/i.test(
      String(msg || '')
    );
  const compactSyncErrorDisplay = (msg?: string) => {
    const raw = String(msg || '').trim();
    if (!raw) return '';
    if (!isTransientNetworkText(raw)) return raw;
    const prefixMatch = raw.match(/^([^\s:]+:\s*)/);
    const repoPrefix =
      prefixMatch && prefixMatch[1].includes('/') && !/^gh\s/i.test(prefixMatch[1])
        ? prefixMatch[1]
        : '';
    const quotedMatch = raw.match(/"https?:\/\/[^"]+"\s*:\s*([^\n]+)/i);
    const tail = quotedMatch?.[1]?.trim() || '';
    if (tail) {
      return `${repoPrefix}网络临时中断 (${tail})，将自动重试`;
    }
    return raw;
  };

  let rawScopedSidecarErr = '';
  let effectiveSidecarErr = '';
  let isTransientSidecarErr = false;

  if (!isDemoActive && projects.length > 0) {
    if (scopedProjects.length === 1) {
      const singleProj = scopedProjects[0];
      const pSync = singleProj.syncState;
      if (pSync?.lastError) {
        effectiveSidecarErr = `${singleProj.alias || singleProj.repo}: ${compactSyncErrorDisplay(pSync.lastError)}`;
        rawScopedSidecarErr = pSync.lastErrorRaw || pSync.lastError;
        isTransientSidecarErr = Boolean(
          pSync.lastErrorTransient ?? isTransientNetworkText(pSync.lastError)
        );
      } else if (sidecar?.lastError && isAuthLikeError(sidecar.lastError) && !ghAuth?.ok) {
        effectiveSidecarErr = sidecar.lastError;
        rawScopedSidecarErr = sidecar.lastError;
        isTransientSidecarErr = Boolean(
          sidecar.lastErrorTransient ?? isTransientNetworkText(sidecar.lastError)
        );
      }
    } else if (scopedProjects.length > 1) {
      if (sidecar?.lastError && !(ghAuth?.ok && isAuthLikeError(sidecar.lastError))) {
        effectiveSidecarErr = compactSyncErrorDisplay(sidecar.lastError);
        rawScopedSidecarErr = sidecar.lastError;
        isTransientSidecarErr = Boolean(
          sidecar.lastErrorTransient ?? isTransientNetworkText(sidecar.lastError)
        );
      }
    }
  }

  const hasDiagErr = Boolean(!isDemoActive && projects.length > 0 && (effectiveSidecarErr || hasAuthErr));
  const diagBannerTransient = hasAuthErr ? isTransientAuthErr : isTransientSidecarErr;
  const serverOutdated =
    legacyServerDetected ||
    Boolean(serverBootVersion && serverPluginVersion && serverBootVersion !== serverPluginVersion) ||
    Boolean(serverBootVersion && compareSemver(serverBootVersion, CLIENT_UI_VERSION) < 0);
  const uiOutdated =
    !serverOutdated &&
    Boolean(
      (serverPluginVersion && compareSemver(CLIENT_UI_VERSION, serverPluginVersion) < 0) ||
        (serverBootVersion && compareSemver(CLIENT_UI_VERSION, serverBootVersion) < 0)
    );
  const pollNote = sidecar?.lastPollAt
    ? `上次同步 ${formatRelativeTime(sidecar.lastPollAt)}`
    : sidecar?.status || '待机';

  const sidebarVisible = isMobile ? mobileView === 'list' : !sidebarCollapsed;
  const detailVisible = isMobile ? mobileView === 'detail' : true;
  const collapseComments = config?.collapseBotNoise !== false;
  const viewedSingleProject =
    !isDemoActive && isConversationPane && scopedProjects.length === 1 ? scopedProjects[0] : null;
  const viewedPendingPaneCount = viewedSingleProject
    ? Number(pendingPaneCounts[viewedSingleProject.id] || 0)
    : 0;
  const isOwningViewedSingle = Boolean(
    viewedSingleProject && paneWakeupOwners[viewedSingleProject.id]?.paneId === PANE_ID
  );
  const viewedOtherOwner =
    viewedSingleProject && !isOwningViewedSingle
      ? paneWakeupOwners[viewedSingleProject.id]
      : undefined;

  const showTopProgress = isBooting || syncingAll || loadingSession || markingAllRead;
  const scopedUnreadSessionsCount = sessions.filter(
    (s) => scopedProjectIds.has(s.project_id) && s.unread_count > 0
  ).length;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-screen w-full flex-col overflow-hidden bg-background text-foreground">
        {/* Topbar (44px single row) */}
        <header className="relative flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background px-3">
          <div className="flex min-w-0 items-center gap-2">
            {!isMobile && (
              <Button
                variant="ghost"
                size="icon"
                title="收起或展开左侧列表"
                aria-label="收起或展开左侧列表"
                onClick={() => setSidebarCollapsed((prev) => !prev)}
              >
                <PanelLeft className="h-4 w-4" />
              </Button>
            )}
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border bg-muted text-foreground">
              <GitBranch className="h-3.5 w-3.5" />
            </span>
            <span className="truncate text-[13px] font-semibold tracking-tight">GitHub Wakeup</span>
            {isBooting ? (
              <span className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-full border border-border bg-muted/50 px-2.5 text-[11.5px] font-medium text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>{bootPhase === 'connecting' ? '连接中...' : '加载中...'}</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={handleToggleMasterWakeup}
                title={`点击切换全局自动唤醒开关 | Sidecar: ${sidecar?.running ? '在线' : '未运行'} (${pollNote})`}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11.5px] font-medium transition-colors',
                  wakeOn
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 font-semibold dark:text-emerald-300'
                    : 'border-border bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    effectiveSidecarErr
                      ? isTransientSidecarErr
                        ? 'bg-amber-500'
                        : 'bg-red-500'
                      : wakeOn && sidecar?.running
                        ? 'bg-emerald-500'
                        : wakeOn
                          ? 'bg-amber-500'
                          : 'bg-zinc-400'
                  )}
                />
                <span>{wakeOn ? '自动唤醒: 开' : '自动唤醒: 关'}</span>
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              id="gw-mark-all-read-btn"
              variant="ghost"
              size="icon"
              disabled={markingAllRead || scopedUnreadSessionsCount === 0}
              title={
                scopedUnreadSessionsCount > 0
                  ? `一键全部已读 (${scopedUnreadSessionsCount} 条未读会话)`
                  : '当前无未读会话'
              }
              aria-label="全部标为已读"
              onClick={() => void handleMarkAllRead(null)}
            >
              <CheckCheck className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              title="立即同步全部启用项目"
              aria-label="立即同步"
              onClick={handleSyncAll}
            >
              <RefreshCw className={cn('h-4 w-4', syncingAll && 'animate-spin')} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              title="选择或添加 GitHub 仓库"
              aria-label="添加项目"
              onClick={() => openRepoPicker('github')}
            >
              <Plus className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="relative"
              title="设置、唤醒规则与诊断"
              aria-label="设置"
              onClick={() => {
                setSheetTab('general');
                setSheetOpen(true);
              }}
            >
              <Settings className="h-4 w-4" />
              {hasDiagErr && (
                <span
                  className={cn(
                    'absolute right-1 top-1 h-1.5 w-1.5 rounded-full ring-1 ring-background',
                    diagBannerTransient ? 'bg-amber-500' : 'bg-red-500'
                  )}
                />
              )}
            </Button>
          </div>
          {showTopProgress && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-muted/60">
              <div className="gw-progress-bar h-full w-2/5 rounded-full bg-foreground/55" />
            </div>
          )}
        </header>

        {/* Conditional Slim Banners */}
        {!isBooting && (serverOutdated || uiOutdated) && (
          <div className="flex min-h-[30px] shrink-0 items-center justify-between gap-2 border-b bg-amber-500/12 px-3 py-1 text-[11.5px] text-amber-800 dark:text-amber-300">
            <span className="truncate">
              {serverOutdated
                ? `后台 MCP 服务进程仍为旧版本${serverBootVersion ? ` (v${serverBootVersion})` : ''}，当前界面为 v${CLIENT_UI_VERSION}；请在插件管理中停用后再重新启用「GitHub Wakeup」（或重启 Antigravity）以刷新后端。`
                : `插件已更新至 v${serverPluginVersion || serverBootVersion}（当前页面为 v${CLIENT_UI_VERSION}），请关闭标签后重新打开以加载最新界面。`}
            </span>
          </div>
        )}

        {!isBooting && hasDiagErr && (
          <div
            className={cn(
              'flex min-h-[30px] shrink-0 items-center justify-between gap-2 border-b px-3 py-1 text-[11.5px]',
              diagBannerTransient
                ? 'bg-amber-500/12 text-amber-800 dark:text-amber-300'
                : 'bg-red-500/10 text-red-700 dark:text-red-300'
            )}
          >
            <span
              className="truncate"
              title={
                hasAuthErr ? ghAuth?.summary || '' : rawScopedSidecarErr || effectiveSidecarErr
              }
            >
              {hasAuthErr
                ? isTransientAuthErr
                  ? ghAuth?.summary
                  : `gh CLI 鉴权异常：${ghAuth?.summary}`
                : isTransientSidecarErr
                  ? `网络抖动（自动重试中）：${effectiveSidecarErr}`
                  : `Sidecar 同步告警：${effectiveSidecarErr}`}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              {!hasAuthErr && (
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={syncingAll}
                  onClick={() => {
                    if (scopedProjects.length === 1) {
                      void handleSyncProject(scopedProjects[0]);
                    } else {
                      void handleSyncAll();
                    }
                  }}
                >
                  {syncingAll ? '重试中...' : '立即重试'}
                </Button>
              )}
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setSheetTab('general');
                  setSheetOpen(true);
                }}
              >
                查看诊断
              </Button>
            </div>
          </div>
        )}

        {!isBooting &&
          !needsInitialRepoSelection &&
          !isDemoActive &&
          viewedSingleProject &&
          viewedPendingPaneCount > 0 &&
          !isOwningViewedSingle && (
          <div className="flex min-h-[30px] shrink-0 items-center justify-between gap-2 border-b bg-amber-500/12 px-3 py-1 text-[11.5px] text-amber-800 dark:text-amber-300">
            <span className="truncate">
              {`「${viewedSingleProject.alias || viewedSingleProject.repo}」有 ${viewedPendingPaneCount} 条待投递唤醒（本窗格未接管接收）`}
            </span>
            <Button
              variant="outline"
              size="xs"
              className="h-5 shrink-0 px-2 text-[11px]"
              onClick={() => void handleTogglePaneReceive(viewedSingleProject.id, true)}
            >
              {viewedOtherOwner ? '接管并投递' : '锁定并接收'}
            </Button>
          </div>
        )}

        {!isBooting && isDemoActive && (
          <div className="flex min-h-[30px] shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-3 py-1 text-[11.5px] text-muted-foreground">
            <span className="truncate">
              示例数据（仅本地预览，不会触发真实 GitHub 或 Agent 调用）
            </span>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="xs"
                onClick={async () => {
                  const res = await callAppTool('app_demo_action', {
                    action: 'simulate_wakeup',
                    sessionKey: activeSession?.session_key,
                  });
                  if (res?.demoActionResult?.routeMode === 'active-pane') await pollLoop();
                  showToast('已模拟一次示例唤醒事件');
                }}
              >
                模拟唤醒
              </Button>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => openRepoPicker('github')}
              >
                选择真实仓库
              </Button>
              <Button
                variant="ghost"
                size="xs"
                onClick={async () => {
                  await callAppTool('app_demo_action', { action: 'clear_demo' });
                  showToast('已退出示例模式');
                }}
              >
                退出示例
              </Button>
            </div>
          </div>
        )}

        {/* Main Workspace Split */}
        {isBooting ? (
          <StartupSkeleton
            phase={bootPhase === 'connecting' ? 'connecting' : 'loading'}
            slow={bootSlow}
            isMobile={isMobile}
            onRetry={handleRetryBootstrap}
          />
        ) : bootPhase === 'error' && !config ? (
          <Empty className="m-auto border-none">
            <EmptyHeader>
              <EmptyMedia variant="icon" className="bg-destructive/10 text-destructive">
                <AlertTriangle />
              </EmptyMedia>
              <EmptyTitle className="text-destructive">初始化异常</EmptyTitle>
              <EmptyDescription className="text-xs">{initError || '无法连接插件服务'}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" size="sm" onClick={handleRetryBootstrap}>
                <RotateCcw className="h-3.5 w-3.5" />
                重新连接
              </Button>
            </EmptyContent>
          </Empty>
        ) : needsInitialRepoSelection ? (
          <div
            id="gw-initial-repo-gate"
            className="gw-content-reveal flex min-h-0 flex-1 overflow-y-auto bg-muted/20 p-3 sm:p-6"
          >
            <div className="m-auto w-full max-w-[540px]">
              <RepoPickerContent
                mode="gate"
                tab={repoPickerTab}
                onTabChange={setRepoPickerTab}
                projects={projects}
                ghAuth={ghAuth}
                catalog={repoCatalog}
                paneId={PANE_ID}
                isConversationPane={isConversationPane}
                paneWakeupOwners={paneWakeupOwners}
                pickingFolder={pickingFolder}
                folderPickSupported={repoCatalog.platform !== 'unsupported'}
                hasLegacyWakeAgents={hasLegacyWakeAgents}
                legacyWakeAgentIds={legacyWakeAgentIds}
                onLoadGitHubRepos={handleLoadGitHubRepos}
                onRefreshAuthAndLoad={handleRefreshAuthAndLoad}
                onPickLocalFolder={handlePickLocalFolder}
                onScanWorkspacePath={(p) => handleScanWorkspace(p)}
                onConfirmSelection={handleConfirmRepoPick}
                onOpenExternalUrl={(url) => {
                  void openExternalUrl(url);
                }}
                onCopyText={copyTextSafe}
                onOpenLegacyImport={() => {
                  setSheetTab('projects');
                  setLegacyOpenDefault(true);
                  setSheetOpen(true);
                }}
                onRestoreDemo={async () => {
                  await callAppTool('app_demo_action', { action: 'restore_demo' });
                  showToast('已恢复示例数据');
                }}
                onBrowseAll={() => {
                  setPaneRepoConfirmed(true);
                  void handleRepoScopeChange('all');
                }}
              />
            </div>
          </div>
        ) : (
        <div className="gw-content-reveal relative flex min-h-0 flex-1 overflow-hidden">
          <SessionSidebar
            visible={sidebarVisible}
            projects={projects}
            scopedProjects={scopedProjects}
            allSourceSessions={allSourceSessions}
            filteredSessions={filteredSessions}
            activeSessionKey={visibleActiveSession?.session_key || null}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            searching={searchingSidebar}
            repoScope={repoScope}
            onRepoScopeChange={(scope) => void handleRepoScopeChange(scope)}
            isUnboundWorkspace={isUnboundWorkspaceBrowse}
            workspaceSource={workspaceSource}
            showQuickBindBar={!quickBindDismissed && !isUnsupportedAutoScope}
            onDismissQuickBind={() => setQuickBindDismissed(true)}
            onOpenRepoPicker={openRepoPicker}
            inlineRepoPicker={
              <RepoPickerContent
                mode="inline"
                tab={repoPickerTab}
                onTabChange={setRepoPickerTab}
                projects={projects}
                ghAuth={ghAuth}
                catalog={repoCatalog}
                paneId={PANE_ID}
                isConversationPane={isConversationPane}
                paneWakeupOwners={paneWakeupOwners}
                pickingFolder={pickingFolder}
                folderPickSupported={repoCatalog.platform !== 'unsupported'}
                hasLegacyWakeAgents={hasLegacyWakeAgents}
                legacyWakeAgentIds={legacyWakeAgentIds}
                onLoadGitHubRepos={handleLoadGitHubRepos}
                onRefreshAuthAndLoad={handleRefreshAuthAndLoad}
                onPickLocalFolder={handlePickLocalFolder}
                onScanWorkspacePath={(p) => handleScanWorkspace(p)}
                onConfirmSelection={handleConfirmRepoPick}
                onOpenExternalUrl={(url) => {
                  void openExternalUrl(url);
                }}
                onCopyText={copyTextSafe}
                onOpenLegacyImport={() => {
                  setSheetTab('projects');
                  setLegacyOpenDefault(true);
                  setSheetOpen(true);
                }}
                onRestoreDemo={async () => {
                  await callAppTool('app_demo_action', { action: 'restore_demo' });
                  showToast('已恢复示例数据');
                }}
              />
            }
            paneId={PANE_ID}
            isConversationPane={isConversationPane}
            isDemoActive={isDemoActive}
            wakeupEnabled={wakeOn}
            effectiveLockedProjectId={effectiveLockedProjectId}
            paneWakeupOwners={paneWakeupOwners}
            pendingPaneCounts={pendingPaneCounts}
            onTogglePaneReceive={(pid, enable) => void handleTogglePaneReceive(pid, enable)}
            unsupportedNotice={unsupportedWorkspaceInfo}
            filterChip={filterChip}
            onFilterChipChange={setFilterChip}
            typeFilter={typeFilter}
            onTypeFilterChange={setTypeFilter}
            hasLegacyWakeAgents={hasLegacyWakeAgents}
            legacyWakeAgentIds={legacyWakeAgentIds}
            onlyMine={onlyMine}
            onToggleOnlyMine={setOnlyMine}
            resolvedAccountLabel={resolvedAccountLabel}
            hasResolvedAccount={hasResolvedAccount}
            onSelectSession={handleSelectSession}
            onSyncProject={handleSyncProject}
            onMarkAllRead={(proj) => void handleMarkAllRead(proj ?? null)}
            markingAllRead={markingAllRead}
            onConfigureProject={(proj) => {
              setSheetTab('projects');
              if (!proj.isDemo) {
                setEditingProject(proj);
                setProjectFormOpen(true);
              } else {
                setProjectFormOpen(false);
                showToast('示例项目不可编辑，请添加真实仓库');
              }
              setSheetOpen(true);
            }}
            onTogglePin={(s) => callAppTool('app_mark_session', { sessionKey: s.session_key, pinned: !s.pinned })}
            onToggleRead={(s) =>
              callAppTool('app_mark_session', { sessionKey: s.session_key, markRead: s.unread_count > 0 })
            }
            onToggleMute={(s) => callAppTool('app_mark_session', { sessionKey: s.session_key, muted: !s.muted })}
            onScanWorkspace={() => handleScanWorkspace(undefined)}
            onAddManualRepo={() => openRepoPicker('github')}
            onOpenLegacyImport={() => {
              setSheetTab('projects');
              setLegacyOpenDefault(true);
              setSheetOpen(true);
            }}
            onRestoreDemo={async () => {
              await callAppTool('app_demo_action', { action: 'restore_demo' });
              showToast('已恢复示例数据');
            }}
          />

          {/* Right Conversation Panel */}
          <section
            className={cn(
              'min-h-0 min-w-0 flex-1 flex-col bg-background',
              detailVisible ? 'flex' : 'hidden'
            )}
          >
            {!visibleActiveSession || !parsedThread.openParsed ? (
              <Empty className="m-auto border-none">
                {initError ? (
                  <EmptyHeader>
                    <EmptyMedia variant="icon" className="bg-destructive/10 text-destructive">
                      <AlertTriangle />
                    </EmptyMedia>
                    <EmptyTitle className="text-destructive">初始化异常</EmptyTitle>
                    <EmptyDescription className="text-xs">{initError}</EmptyDescription>
                  </EmptyHeader>
                ) : unsupportedWorkspaceInfo ? (
                  <>
                    <EmptyHeader>
                      <EmptyMedia variant="icon" className="bg-amber-500/10 text-amber-600 dark:text-amber-400">
                        <GitBranch />
                      </EmptyMedia>
                      <EmptyTitle>{unsupportedWorkspaceInfo.title}</EmptyTitle>
                      <EmptyDescription className="max-w-[420px] text-xs leading-relaxed">
                        {unsupportedWorkspaceInfo.detail}
                      </EmptyDescription>
                    </EmptyHeader>
                    {unsupportedWorkspaceInfo.paths.length > 0 && (
                      <div className="max-w-[420px] truncate rounded-md border bg-muted/40 px-2.5 py-1 font-mono text-[11px] text-muted-foreground">
                        工作区目录：{unsupportedWorkspaceInfo.paths.join(' | ')}
                      </div>
                    )}
                    <EmptyContent>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {projects.length > 0 && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void handleRepoScopeChange('all')}
                          >
                            查看已监控的 GitHub 仓库 ({projects.length})
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setSheetTab('general');
                            setSheetOpen(true);
                          }}
                        >
                          手动扫描 / 添加 GitHub 仓库
                        </Button>
                      </div>
                    </EmptyContent>
                  </>
                ) : scopedProjects.length === 1 ? (
                  <>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <GitBranch />
                      </EmptyMedia>
                      <EmptyTitle>
                        {effectiveOnlyMine && hasRepoSessionsInScope
                          ? `${scopedProjects[0].alias || scopedProjects[0].repo} 暂无与 ${resolvedAccountLabel || '当前账号'} 相关的 Issue / PR`
                          : `${scopedProjects[0].alias || scopedProjects[0].repo} 暂无 Issue / PR`}
                      </EmptyTitle>
                      <EmptyDescription className="text-xs">
                        {effectiveOnlyMine && hasRepoSessionsInScope
                          ? '当前默认仅展示与登录账号相关的条目；可点击下方按钮查看本仓库全部成员条目。'
                          : '该仓库尚未同步到 Issue 或 Pull Request（不会混入其他仓库的会话）。'}
                      </EmptyDescription>
                    </EmptyHeader>
                    <EmptyContent>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        {effectiveOnlyMine && hasRepoSessionsInScope && (
                          <Button
                            variant="default"
                            size="sm"
                            onClick={() => setOnlyMine(false)}
                          >
                            查看仓库全部条目
                          </Button>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void handleSyncProject(scopedProjects[0])}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          立即同步
                        </Button>
                        {projects.length > 1 && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleRepoScopeChange('all')}
                          >
                            查看全部仓库 ({projects.length})
                          </Button>
                        )}
                      </div>
                    </EmptyContent>
                  </>
                ) : (
                  <>
                    <EmptyHeader>
                      <EmptyMedia variant="icon">
                        <MessageSquareDashed />
                      </EmptyMedia>
                      <EmptyTitle>
                        {effectiveOnlyMine && hasRepoSessionsInScope
                          ? `暂无与 ${resolvedAccountLabel || '当前账号'} 相关的条目`
                          : '选择一个 Issue 或 Pull Request'}
                      </EmptyTitle>
                      <EmptyDescription className="text-xs">
                        {effectiveOnlyMine && hasRepoSessionsInScope
                          ? '当前默认仅展示与登录账号相关的条目，可切换为查看全部成员动态。'
                          : '在左侧列表查看最近动态，或添加当前工作区的 GitHub 仓库开始同步。'}
                      </EmptyDescription>
                    </EmptyHeader>
                    {effectiveOnlyMine && hasRepoSessionsInScope ? (
                      <EmptyContent>
                        <Button variant="outline" size="sm" onClick={() => setOnlyMine(false)}>
                          查看全部成员条目
                        </Button>
                      </EmptyContent>
                    ) : (
                      !isDemoActive &&
                      (!config?.projects || config.projects.length === 0) && (
                        <EmptyContent>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={async () => {
                              await callAppTool('app_demo_action', { action: 'restore_demo' });
                              showToast('已恢复示例数据');
                            }}
                          >
                            恢复示例数据
                          </Button>
                        </EmptyContent>
                      )
                    )}
                  </>
                )}
              </Empty>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                <ConversationHeader
                  session={visibleActiveSession}
                  project={activeProject}
                  totalProjects={projects.length}
                  participants={parsedThread.participants}
                  speakerFilter={speakerFilter}
                  onToggleSpeakerFilter={(name) =>
                    setSpeakerFilter((prev) => (prev === name ? '' : name))
                  }
                  botCount={parsedThread.botCount}
                  collapseBots={collapseBots}
                  onToggleBots={() => {
                    setCollapseBots((prev) => !prev);
                    setExpandedBotIds({});
                  }}
                  collapseHtmlComments={collapseComments}
                  onToggleHtmlComments={(checked) =>
                    callAppTool('app_save_global_settings', { collapseBotNoise: checked }).then(() => {})
                  }
                  onBackMobile={() => setMobileView('list')}
                  onCopyText={copyTextSafe}
                  onWakeIssue={() => handleTriggerIssueWakeup(visibleActiveSession.session_key)}
                  onOpenGitHub={() => {
                    if (visibleActiveSession.html_url) openExternalUrl(visibleActiveSession.html_url);
                  }}
                  onRefreshSession={async () => {
                    setLoadingSession(true);
                    try {
                      await callAppTool('app_select_session', {
                        sessionKey: visibleActiveSession.session_key,
                        refresh: true,
                        paneId: PANE_ID,
                      });
                      showToast('已同步最新详情');
                    } catch (err) {
                      showToast(`同步失败: ${err instanceof Error ? err.message : String(err)}`);
                    } finally {
                      setLoadingSession(false);
                    }
                  }}
                  onTogglePin={() =>
                    callAppTool('app_mark_session', {
                      sessionKey: visibleActiveSession.session_key,
                      pinned: !visibleActiveSession.pinned,
                    }).then(() => {})
                  }
                  onToggleRead={() =>
                    callAppTool('app_mark_session', {
                      sessionKey: visibleActiveSession.session_key,
                      markRead: visibleActiveSession.unread_count > 0,
                    }).then(() => {})
                  }
                  onToggleMute={() =>
                    callAppTool('app_mark_session', {
                      sessionKey: visibleActiveSession.session_key,
                      muted: !visibleActiveSession.muted,
                    }).then(() => {})
                  }
                  onSaveBinding={async (convId) => {
                    await callAppTool('app_bind_issue_session', {
                      sessionKey: visibleActiveSession.session_key,
                      conversationId: convId,
                    });
                    showToast('会话关联已更新');
                  }}
                  onChangeRouteOverride={async (routeMode) => {
                    await callAppTool('app_mark_session', {
                      sessionKey: visibleActiveSession.session_key,
                      routeModeOverride: VALID_MODES.includes(routeMode) ? routeMode : '',
                    });
                    showToast('已更新该条目路由策略');
                  }}
                  threadSearchOpen={threadSearchOpen}
                  onToggleThreadSearch={() => {
                    if (threadSearchOpen) handleCloseThreadSearch();
                    else openAndFocusThreadSearch();
                  }}
                  threadSearchQuery={threadSearchQuery}
                  onThreadSearchQueryChange={(q) => {
                    pendingJumpRef.current = null;
                    setThreadSearchQuery(q);
                    setThreadSearchIndex(0);
                  }}
                  threadSearchInputRef={threadSearchInputRef}
                  threadMatchCount={threadMatches.length}
                  threadMatchIndex={threadSearchIndex}
                  onPrevThreadMatch={handlePrevThreadMatch}
                  onNextThreadMatch={handleNextThreadMatch}
                  threadSearchFilterOnly={threadSearchFilterOnly}
                  onToggleThreadSearchFilterOnly={() =>
                    setThreadSearchFilterOnly((prev) => !prev)
                  }
                  onCloseThreadSearch={handleCloseThreadSearch}
                />

                {/* shadcn/ui AI Elements MessageScroller Viewport */}
                <MessageScrollerProvider
                  key={visibleActiveSession.session_key}
                  autoScroll
                  defaultScrollPosition="start"
                  scrollEdgeThreshold={48}
                >
                  <MessageScroller className="min-h-0 flex-1">
                    <MessageScrollerViewport
                      aria-label="GitHub 会话消息"
                      className="px-4 pb-8 pt-4 sm:px-6"
                    >
                      <MessageScrollerContent className="mx-auto w-full max-w-[780px] gap-4">
                        {(() => {
                          const openId = `open-${visibleActiveSession.session_key}`;
                          const openMatched = Boolean(activeThreadQuery && matchedIdSet.has(openId));
                          const openActive = Boolean(activeThreadQuery && activeMatchId === openId);
                          const showOpenCard = !(
                            threadSearchFilterOnly &&
                            activeThreadQuery &&
                            !openMatched
                          );
                          if (!showOpenCard) return null;
                          return (
                            <MessageScrollerItem messageId={openId}>
                              <div data-thread-msg-id={openId}>
                                <OpeningContextCard
                                  session={visibleActiveSession}
                                  openParsed={parsedThread.openParsed!}
                                  collapseHtmlComments={collapseComments}
                                  highlightQuery={activeThreadQuery}
                                  searchMatched={openMatched}
                                  searchActive={openActive}
                                  onOpenLink={openExternalUrl}
                                  onQuote={handleSetQuote}
                                  onCopy={copyTextSafe}
                                />
                              </div>
                            </MessageScrollerItem>
                          );
                        })()}

                        {(() => {
                          type ParsedItem = (typeof parsedThread.items)[number];
                          const blocks: React.ReactNode[] = [];
                          let prevChatSig = '';
                          let traceRun: ParsedItem[] = [];

                          const renderToolRow = (item: ParsedItem) => {
                            const { ev, evKey, kind, parsed } = item;
                            const isMatched = Boolean(activeThreadQuery && matchedIdSet.has(evKey));
                            const isActiveMatch = Boolean(activeThreadQuery && activeMatchId === evKey);
                            if (kind === 'system') {
                              const meta = (ev.metadata || {}) as Record<string, unknown>;
                              const sysTarget =
                                ev.wake_markers?.[0]?.id || String(meta.targetId || '');
                              const sev =
                                ev.event_type === 'system_ci' && meta.conclusion === 'failure'
                                  ? 'err'
                                  : ev.event_type === 'system_wake'
                                    ? 'warn'
                                    : meta.status === 'sent' || meta.conclusion === 'success'
                                      ? 'ok'
                                      : 'neutral';
                              const pillCode = ev.wake_markers?.[0]
                                ? `${ev.wake_markers[0].id}:${ev.wake_markers[0].delivery}`
                                : meta.conversationId
                                  ? String(meta.conversationId).slice(0, 12)
                                  : '';
                              const sysName =
                                ev.event_type === 'system_wake'
                                  ? 'GitHub Action'
                                  : ev.event_type === 'system_ci'
                                    ? 'CI Workflow'
                                    : 'Wakeup 投递';
                              const isOpen =
                                !collapseBots || Boolean(expandedBotIds[evKey]) || isMatched;

                              return (
                                <div key={evKey} data-thread-msg-id={evKey}>
                                  <ToolTraceRow
                                    eventType={ev.event_type}
                                    name={sysName}
                                    recipient={sysTarget}
                                    severity={sev}
                                    summary={stripHtmlAndMarkdownToPlain(ev.body || '', 96)}
                                    bodyText={ev.body || ''}
                                    rawBodyForCopy={ev.body || ''}
                                    htmlUrl={ev.html_url}
                                    pillCode={pillCode}
                                    createdAtMs={ev.created_at_ms}
                                    isOpen={isOpen}
                                    onToggleOpen={(open) =>
                                      setExpandedBotIds((prev) => ({ ...prev, [evKey]: open }))
                                    }
                                    collapseHtmlComments={collapseComments}
                                    highlightQuery={activeThreadQuery}
                                    searchMatched={isMatched}
                                    searchActive={isActiveMatch}
                                    onOpenLink={openExternalUrl}
                                    onCopy={copyTextSafe}
                                  />
                                </div>
                              );
                            }

                            if (kind === 'bot' && parsed) {
                              const isOpen =
                                !collapseBots || Boolean(expandedBotIds[evKey]) || isMatched;
                              return (
                                <div key={evKey} data-thread-msg-id={evKey}>
                                  <ToolTraceRow
                                    eventType={ev.event_type}
                                    name={parsed.displayName}
                                    recipient={parsed.recipient}
                                    intent={parsed.intent}
                                    intentTone={parsed.intentTone}
                                    severity={parsed.botSeverity}
                                    summary={parsed.summary}
                                    bodyText={collapseComments ? parsed.cleanBody : ev.body || ''}
                                    rawBodyForCopy={ev.body || ''}
                                    htmlUrl={ev.html_url}
                                    createdAtMs={ev.created_at_ms}
                                    isOpen={isOpen}
                                    onToggleOpen={(open) =>
                                      setExpandedBotIds((prev) => ({ ...prev, [evKey]: open }))
                                    }
                                    collapseHtmlComments={collapseComments}
                                    highlightQuery={activeThreadQuery}
                                    searchMatched={isMatched}
                                    searchActive={isActiveMatch}
                                    onOpenLink={openExternalUrl}
                                    onQuote={() => handleSetQuote(parsed.displayName, ev.body || '')}
                                    onCopy={copyTextSafe}
                                  />
                                </div>
                              );
                            }
                            return null;
                          };

                          const flushTraceRun = () => {
                            if (traceRun.length === 0) return;
                            const firstKey = traceRun[0].evKey;
                            const runItems = traceRun;
                            traceRun = [];
                            blocks.push(
                              <MessageScrollerItem
                                key={`trace-${firstKey}`}
                                messageId={`trace-${firstKey}`}
                              >
                                <Trace className="gap-1.5">{runItems.map(renderToolRow)}</Trace>
                              </MessageScrollerItem>
                            );
                          };

                          for (const item of parsedThread.items) {
                            if (
                              threadSearchFilterOnly &&
                              activeThreadQuery &&
                              !matchedIdSet.has(item.evKey)
                            ) {
                              continue;
                            }
                            if (item.kind === 'system' || item.kind === 'bot') {
                              prevChatSig = '';
                              traceRun.push(item);
                              continue;
                            }
                            flushTraceRun();
                            const { ev, evKey, parsed } = item;
                            if (!parsed) continue;
                            const sig = `${parsed.isMine ? '1' : '0'}:${parsed.displayName}:${parsed.recipient}`;
                            const grouped = prevChatSig === sig;
                            prevChatSig = sig;
                            const dimmed =
                              Boolean(speakerFilter) &&
                              parsed.displayName !== speakerFilter &&
                              parsed.recipient !== speakerFilter;
                            const isMatched = Boolean(activeThreadQuery && matchedIdSet.has(evKey));
                            const isActiveMatch = Boolean(activeThreadQuery && activeMatchId === evKey);

                            blocks.push(
                              <MessageScrollerItem
                                key={evKey}
                                messageId={evKey}
                                scrollAnchor={Boolean(parsed.isMine)}
                                className={grouped ? '-mt-2.5' : undefined}
                              >
                                <div data-thread-msg-id={evKey}>
                                  <ChatMessageRow
                                    event={ev}
                                    parsed={parsed}
                                    grouped={grouped}
                                    dimmed={dimmed}
                                    collapseHtmlComments={collapseComments}
                                    highlightQuery={activeThreadQuery}
                                    searchMatched={isMatched}
                                    searchActive={isActiveMatch}
                                    onOpenLink={openExternalUrl}
                                    onQuote={handleSetQuote}
                                    onCopy={copyTextSafe}
                                  />
                                </div>
                              </MessageScrollerItem>
                            );
                          }
                          flushTraceRun();
                          return blocks;
                        })()}

                        {threadSearchFilterOnly &&
                          activeThreadQuery &&
                          threadMatches.length === 0 && (
                            <div className="my-6 flex flex-col items-center gap-2 rounded-xl border border-dashed bg-muted/25 px-4 py-6 text-center">
                              <p className="text-xs text-muted-foreground">
                                没有匹配「{activeThreadQuery}」的消息
                              </p>
                              <div className="flex items-center gap-2">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  onClick={() => setThreadSearchFilterOnly(false)}
                                >
                                  取消仅看命中
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  onClick={() => {
                                    setThreadSearchQuery('');
                                    setThreadSearchFilterOnly(false);
                                  }}
                                >
                                  清空搜索词
                                </Button>
                              </div>
                            </div>
                          )}
                      </MessageScrollerContent>
                    </MessageScrollerViewport>
                    <MessageScrollerButton
                      direction="end"
                      variant="outline"
                      size="icon-sm"
                      className="rounded-full shadow-md"
                      aria-label="滚动到底部"
                      title="滚动到最新消息"
                    />
                  </MessageScroller>
                </MessageScrollerProvider>

                {/* Floating PromptInput */}
                <PromptInput
                  activeSession={visibleActiveSession}
                  mode={composerMode}
                  onModeChange={(m) => {
                    setComposerMode(m);
                    setGhConfirmPending(false);
                  }}
                  value={composerValue}
                  onChange={setComposerValue}
                  quote={composerQuote}
                  onClearQuote={() => setComposerQuote(null)}
                  canMessageHost={Boolean(capabilities?.message)}
                  canUpdateContext={Boolean(capabilities?.updateModelContext)}
                  ghConfirmPending={ghConfirmPending}
                  onAttachContext={handleAttachContextOnly}
                  onSubmit={handleSubmitComposer}
                />
              </div>
            )}
          </section>
        </div>
        )}

        {/* Radix Sheet Settings Drawer */}
        <SettingsSheet
          open={sheetOpen}
          onOpenChange={(v) => {
            setSheetOpen(v);
            if (!v) setLegacyOpenDefault(false);
          }}
          tab={sheetTab}
          onTabChange={setSheetTab}
          config={config}
          activeWorkspace={activeWorkspace}
          workspaceSource={workspaceSource}
          lastDetectedWorkspace={lastDetectedWorkspace}
          repoScope={repoScope}
          onRepoScopeChange={(scope) => void handleRepoScopeChange(scope)}
          paneId={PANE_ID}
          isConversationPane={isConversationPane}
          isDemoActive={isDemoActive}
          effectiveLockedProjectId={effectiveLockedProjectId}
          paneWakeupOwners={paneWakeupOwners}
          pendingPaneCounts={pendingPaneCounts}
          onTogglePaneReceive={(pid, enable) => void handleTogglePaneReceive(pid, enable)}
          serverOutdated={serverOutdated}
          serverVersion={serverBootVersion}
          clientVersion={CLIENT_UI_VERSION}
          sidecar={sidecar}
          ghAuth={ghAuth}
          agentApi={agentApi}
          diagnostics={diagnostics}
          wakeupLogs={wakeupLogs}
          editingProject={editingProject}
          projectFormOpen={projectFormOpen}
          onOpenProjectForm={(proj) => {
            setEditingProject(proj);
            setProjectFormOpen(true);
          }}
          onCloseProjectForm={() => {
            setProjectFormOpen(false);
            setEditingProject(null);
          }}
          legacyOpenByDefault={legacyOpenDefault}
          importPreview={importPreview}
          onClearImportPreview={() => setImportPreview(null)}
          onSaveGlobal={saveGlobalSettings}
          onScanWorkspace={handleScanWorkspace}
          onQuickPatchProject={handleQuickPatchProject}
          onRefreshDiagnostics={handleRefreshDiagnostics}
          onUpsertProject={async (project) => {
            try {
              await callAppTool('app_upsert_project', { project });
              setProjectFormOpen(false);
              setEditingProject(null);
              showToast('项目配置已保存');
            } catch (err) {
              showToast(`保存失败: ${err instanceof Error ? err.message : String(err)}`);
            }
          }}
          onRemoveProject={async (projectId, repo) => {
            await callAppTool('app_remove_project', { projectId });
            showToast(`已移除 ${repo}`);
          }}
          onToggleProjectWakeup={async (projectId, wakeupEnabled) => {
            await callAppTool('app_toggle_project_flag', { projectId, wakeupEnabled });
          }}
          onSyncProject={handleSyncProject}
          onPreviewImport={async (agentId) => {
            const preview = (await callAppTool(
              'app_preview_wake_agent_import',
              { agentId },
              { applyPayload: false }
            )) as unknown as ImportPreviewPayload;
            setImportPreview(preview);
          }}
          onApplyImport={async (agentId) => {
            try {
              await callAppTool('app_apply_wake_agent_import', {
                agentId,
                routeMode: 'active-pane',
                enableHeartbeat: false,
                inheritHandled: true,
              });
              setImportPreview(null);
              showToast('已导入配置（未改动原文件）');
            } catch (err) {
              showToast(`导入失败: ${err instanceof Error ? err.message : String(err)}`);
            }
          }}
          onRetryWakeupLog={async (logId) => {
            try {
              await callAppTool('app_retry_wakeup_log', { logId });
              showToast('已重试投递');
            } catch (err) {
              showToast(`重试失败: ${err instanceof Error ? err.message : String(err)}`);
            }
          }}
          onClearWakeupLogs={async () => {
            await callAppTool('app_clear_wakeup_logs', {});
            showToast('已清空日志');
          }}
          onCopyText={copyTextSafe}
        />

        <RepoPickerSheet
          open={repoPickerOpen}
          onOpenChange={setRepoPickerOpen}
          tab={repoPickerTab}
          onTabChange={setRepoPickerTab}
          projects={projects}
          ghAuth={ghAuth}
          catalog={repoCatalog}
          paneId={PANE_ID}
          isConversationPane={isConversationPane}
          paneWakeupOwners={paneWakeupOwners}
          pickingFolder={pickingFolder}
          folderPickSupported={repoCatalog.platform !== 'unsupported'}
          hasLegacyWakeAgents={hasLegacyWakeAgents}
          legacyWakeAgentIds={legacyWakeAgentIds}
          onLoadGitHubRepos={handleLoadGitHubRepos}
          onRefreshAuthAndLoad={handleRefreshAuthAndLoad}
          onPickLocalFolder={handlePickLocalFolder}
          onScanWorkspacePath={(p) => handleScanWorkspace(p)}
          onConfirmSelection={handleConfirmRepoPick}
          onOpenExternalUrl={(url) => {
            void openExternalUrl(url);
          }}
          onCopyText={copyTextSafe}
          onOpenAdvancedForm={() => {
            setRepoPickerOpen(false);
            setSheetTab('projects');
            setEditingProject(null);
            setProjectFormOpen(true);
            setSheetOpen(true);
          }}
        />

        {toastMsg && (
          <div className="pointer-events-none fixed bottom-4 right-4 z-[60] rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground shadow-lg">
            {toastMsg}
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
