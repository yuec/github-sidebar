import * as React from 'react';
import { AlertTriangle, Plus, RefreshCw, RotateCcw, Trash2, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatClock } from '@/lib/time';
import { cn } from '@/lib/utils';
import type {
  AgentApiInfo,
  DiagnosticsPayload,
  GhAuthInfo,
  GlobalConfig,
  ImportPreviewPayload,
  LabelMapping,
  PaneWakeupOwner,
  ProjectConfig,
  SidecarHealth,
  WakeupLogEntry,
  WorkspaceContext,
} from '@/lib/types';

export type SettingsTab = 'general' | 'projects' | 'logs';

export interface SettingsSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  config: GlobalConfig | null;
  activeWorkspace: WorkspaceContext | null;
  workspaceSource?: string;
  lastDetectedWorkspace: WorkspaceContext | null;
  repoScope: string;
  onRepoScopeChange: (scope: string) => void;
  paneId?: string;
  isConversationPane?: boolean;
  isDemoActive?: boolean;
  effectiveLockedProjectId?: string;
  paneWakeupOwners?: Record<string, PaneWakeupOwner>;
  pendingPaneCounts?: Record<string, number>;
  onTogglePaneReceive?: (projectId: string, enable: boolean) => void;
  serverOutdated?: boolean;
  serverVersion?: string | null;
  clientVersion?: string;
  sidecar: SidecarHealth | null;
  ghAuth: GhAuthInfo | null;
  agentApi: AgentApiInfo | null;
  diagnostics: DiagnosticsPayload | null;
  wakeupLogs: WakeupLogEntry[];
  editingProject: ProjectConfig | null;
  projectFormOpen: boolean;
  onOpenProjectForm: (proj: ProjectConfig | null) => void;
  onCloseProjectForm: () => void;
  legacyOpenByDefault?: boolean;
  importPreview: ImportPreviewPayload | null;
  onClearImportPreview: () => void;
  onSaveGlobal: (patch: Partial<GlobalConfig>) => Promise<boolean | void>;
  onScanWorkspace: (scanPath?: string) => Promise<boolean | void>;
  onQuickPatchProject?: (
    project: Partial<ProjectConfig> & { id: string; repo: string },
    okMsg?: string
  ) => Promise<boolean | void>;
  onRefreshDiagnostics: (tplOpts?: {
    agentId?: string;
    defaultReviewer?: string;
    prInboxNumber?: number;
    watchWorkflow?: boolean;
  }) => Promise<void>;
  onUpsertProject: (project: Partial<ProjectConfig>) => Promise<void>;
  onRemoveProject: (projectId: string, repo: string) => Promise<void>;
  onToggleProjectWakeup: (projectId: string, wakeupEnabled: boolean) => Promise<void>;
  onSyncProject: (proj: ProjectConfig) => Promise<void>;
  onPreviewImport: (agentId: string) => Promise<void>;
  onApplyImport: (agentId: string) => Promise<void>;
  onRetryWakeupLog: (logId: number) => Promise<void>;
  onClearWakeupLogs: () => Promise<void>;
  onCopyText: (text: string, msg?: string) => void;
}

export function SettingsSheet({
  open,
  onOpenChange,
  tab,
  onTabChange,
  config,
  activeWorkspace,
  workspaceSource = 'global_active',
  lastDetectedWorkspace,
  repoScope,
  onRepoScopeChange,
  paneId = '',
  isConversationPane = false,
  isDemoActive = false,
  effectiveLockedProjectId = '',
  paneWakeupOwners = {},
  pendingPaneCounts = {},
  onTogglePaneReceive,
  serverOutdated = false,
  serverVersion = null,
  clientVersion = '1.6.16',
  sidecar,
  ghAuth,
  agentApi,
  diagnostics,
  wakeupLogs,
  editingProject,
  projectFormOpen,
  onOpenProjectForm,
  onCloseProjectForm,
  legacyOpenByDefault = false,
  importPreview,
  onClearImportPreview,
  onSaveGlobal,
  onScanWorkspace,
  onQuickPatchProject,
  onRefreshDiagnostics,
  onUpsertProject,
  onRemoveProject,
  onToggleProjectWakeup,
  onSyncProject,
  onPreviewImport,
  onApplyImport,
  onRetryWakeupLog,
  onClearWakeupLogs,
  onCopyText,
}: SettingsSheetProps) {
  // General form local state
  const [wsScanPath, setWsScanPath] = React.useState('');
  const [savingGlobal, setSavingGlobal] = React.useState(false);
  const [scanningWs, setScanningWs] = React.useState(false);
  const [defaultAgentId, setDefaultAgentId] = React.useState('');
  const [defaultPollSec, setDefaultPollSec] = React.useState('30');
  const [defaultModel, setDefaultModel] = React.useState('inherit');
  const [collapseNoise, setCollapseNoise] = React.useState(true);
  const [notifyDesktop, setNotifyDesktop] = React.useState(true);

  // Project form local state
  const [pfId, setPfId] = React.useState('');
  const [pfRepo, setPfRepo] = React.useState('');
  const [pfAlias, setPfAlias] = React.useState('');
  const [pfAgentId, setPfAgentId] = React.useState('');
  const [pfRouteMode, setPfRouteMode] = React.useState('active-pane');
  const [pfProjectConv, setPfProjectConv] = React.useState('');
  const [pfCwd, setPfCwd] = React.useState('');
  const [pfPollSec, setPfPollSec] = React.useState('30');
  const [pfModel, setPfModel] = React.useState('inherit');
  const [pfEnabled, setPfEnabled] = React.useState(true);
  const [pfWakeupEnabled, setPfWakeupEnabled] = React.useState(true);
  const [pfCooldown, setPfCooldown] = React.useState('30');
  const [pfPrInbox, setPfPrInbox] = React.useState('');
  const [pfBaseline, setPfBaseline] = React.useState(true);
  const [pfWatchWf, setPfWatchWf] = React.useState(false);
  const [pfWatchMentions, setPfWatchMentions] = React.useState(false);
  const [pfWatchAssignees, setPfWatchAssignees] = React.useState(false);
  const [pfWatchPinned, setPfWatchPinned] = React.useState(false);
  const [pfHbEnabled, setPfHbEnabled] = React.useState(false);
  const [pfHbIssue, setPfHbIssue] = React.useState('');
  const [pfHbEvery, setPfHbEvery] = React.useState('60');
  const [pfLabelMappings, setPfLabelMappings] = React.useState<LabelMapping[]>([]);
  const [pfAdvOpen, setPfAdvOpen] = React.useState(false);

  // Legacy import, logs, and quick per-repo wakeup rules
  const [legacyOpen, setLegacyOpen] = React.useState(legacyOpenByDefault);
  const [importAgentId, setImportAgentId] = React.useState('');
  const [logFilter, setLogFilter] = React.useState<'all' | 'sent' | 'failed' | 'seeded'>('all');
  const [qrAgentId, setQrAgentId] = React.useState('');
  const [qrPrInbox, setQrPrInbox] = React.useState('');
  const [savingQuickRule, setSavingQuickRule] = React.useState(false);

  React.useEffect(() => {
    if (legacyOpenByDefault) setLegacyOpen(true);
  }, [legacyOpenByDefault]);

  React.useEffect(() => {
    if (!config) return;
    setDefaultAgentId(config.defaultAgentId || '');
    setDefaultPollSec(String(config.defaultPollIntervalSec || 30));
    setDefaultModel(config.defaultModel || 'inherit');
    setCollapseNoise(config.collapseBotNoise !== false);
    setNotifyDesktop(config.notifyDesktop !== false);
  }, [config]);

  React.useEffect(() => {
    if (!projectFormOpen) return;
    const p = editingProject;
    setPfId(p?.id || '');
    setPfRepo(p?.repo || '');
    setPfAlias(p?.alias || '');
    setPfAgentId(p?.agentId || '');
    setPfRouteMode(
      ['active-pane', 'per-project', 'notify-only'].includes(String(p?.routeMode))
        ? String(p?.routeMode)
        : 'active-pane'
    );
    setPfProjectConv(p?.projectConversationId || '');
    setPfCwd(p?.cwd || '');
    setPfPollSec(String(p?.pollIntervalSec || config?.defaultPollIntervalSec || 30));
    setPfModel(p?.model || 'inherit');
    setPfEnabled(p ? Boolean(p.enabled) : true);
    setPfWakeupEnabled(p ? p.wakeupEnabled !== false : true);
    setPfCooldown(String(p?.cooldownSec ?? 30));
    setPfPrInbox(p?.prInboxNumber ? String(p.prInboxNumber) : '');
    setPfBaseline(p ? p.baselineOnlyOnFirstSync !== false : true);
    setPfWatchWf(Boolean(p?.watchWorkflows));
    setPfWatchMentions(p ? Boolean(p.watchMentions) : true);
    setPfWatchAssignees(Boolean(p?.watchAssignees));
    setPfWatchPinned(Boolean(p?.watchPinnedComments));
    setPfHbEnabled(Boolean(p?.heartbeatEnabled));
    setPfHbIssue(p?.heartbeatIssue ? String(p.heartbeatIssue) : '');
    setPfHbEvery(String(p?.heartbeatEveryMin || 60));
    setPfLabelMappings(Array.isArray(p?.customLabelMappings) ? p.customLabelMappings.map((m) => ({ ...m })) : []);
  }, [projectFormOpen, editingProject, config?.defaultAgentId, config?.defaultPollIntervalSec]);

  const diagGh = diagnostics?.ghAuth || ghAuth;
  const diagApi = diagnostics?.agentApi || agentApi;
  const diagSidecar = diagnostics?.sidecar || sidecar;
  const realProjects = React.useMemo(() => config?.projects || [], [config?.projects]);
  const currentWsIds = new Set(activeWorkspace?.projectIds || []);

  const primaryRepoProject = React.useMemo(() => {
    if (repoScope && repoScope !== 'auto' && repoScope !== 'all') {
      const pinned = realProjects.find((p) => p.id === repoScope);
      if (pinned) return pinned;
    }
    const idCandidates = [
      ...(activeWorkspace?.projectIds || []),
      ...(lastDetectedWorkspace?.projectIds || []),
    ];
    for (const id of idCandidates) {
      const hit = realProjects.find((p) => p.id === id);
      if (hit) return hit;
    }
    const repoCandidates = [
      ...(activeWorkspace?.detectedRepos || []).map((r) => r.repo.toLowerCase()),
      ...(lastDetectedWorkspace?.detectedRepos || []).map((r) => r.repo.toLowerCase()),
    ];
    for (const repoLower of repoCandidates) {
      const hit = realProjects.find((p) => p.repo.toLowerCase() === repoLower);
      if (hit) return hit;
    }
    return realProjects[0] || null;
  }, [realProjects, repoScope, activeWorkspace, lastDetectedWorkspace]);

  React.useEffect(() => {
    setQrAgentId(primaryRepoProject?.agentId || '');
    setQrPrInbox(primaryRepoProject?.prInboxNumber ? String(primaryRepoProject.prInboxNumber) : '');
  }, [
    primaryRepoProject?.id,
    primaryRepoProject?.agentId,
    primaryRepoProject?.prInboxNumber,
  ]);

  const triggerDiagnosticsRefresh = () => {
    onRefreshDiagnostics({
      agentId:
        primaryRepoProject?.agentId ||
        config?.defaultAgentId ||
        primaryRepoProject?.resolvedLogin ||
        ghAuth?.userLogin ||
        'your-agent',
      defaultReviewer: '',
      prInboxNumber: primaryRepoProject?.prInboxNumber || undefined,
      watchWorkflow: Boolean(primaryRepoProject?.watchWorkflows),
    });
  };

  React.useEffect(() => {
    if (open && tab === 'general') {
      triggerDiagnosticsRefresh();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab]);

  const handleToggleGlobalFlag = async (patch: Partial<GlobalConfig>) => {
    setSavingGlobal(true);
    try {
      await onSaveGlobal(patch);
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleRunWorkspaceScan = async (manualPath?: string) => {
    setScanningWs(true);
    try {
      const ok = await onScanWorkspace(manualPath);
      if (ok && manualPath) {
        setWsScanPath('');
      }
    } finally {
      setScanningWs(false);
    }
  };

  const handleQuickPatch = async (patch: Partial<ProjectConfig>, okMsg?: string) => {
    if (!primaryRepoProject || !onQuickPatchProject) return;
    setSavingQuickRule(true);
    try {
      await onQuickPatchProject(
        { id: primaryRepoProject.id, repo: primaryRepoProject.repo, ...patch },
        okMsg
      );
    } finally {
      setSavingQuickRule(false);
    }
  };

  const filteredLogs = wakeupLogs.filter((w) => {
    if (logFilter === 'sent') return w.status === 'sent' || w.status === 'notified';
    if (logFilter === 'failed') return w.status === 'failed';
    if (logFilter === 'seeded') return w.status === 'seeded';
    return true;
  });

  const handleSubmitProject = async (e: React.FormEvent) => {
    e.preventDefault();
    const mappings = pfLabelMappings
      .filter((m) => String(m.label || m.pattern || '').trim())
      .map((m) => ({
        label: String(m.label || '').trim(),
        pattern: String(m.pattern || '').trim(),
        action: String(m.action || '派活').trim() || '派活',
        agentId: String(m.agentId || '*').trim() || '*',
      }));

    await onUpsertProject({
      id: pfId.trim() || undefined,
      repo: pfRepo.trim(),
      alias: pfAlias.trim(),
      agentId: pfAgentId.trim(),
      cwd: pfCwd.trim(),
      routeMode: pfRouteMode,
      projectConversationId: pfProjectConv.trim(),
      pollIntervalSec: Number(pfPollSec || 30),
      model: pfModel,
      enabled: pfEnabled,
      wakeupEnabled: pfWakeupEnabled,
      cooldownSec: Number(pfCooldown || 30),
      prInboxNumber: Number(pfPrInbox) || null,
      baselineOnlyOnFirstSync: pfBaseline,
      watchWorkflows: pfWatchWf,
      watchMentions: pfWatchMentions,
      watchAssignees: pfWatchAssignees,
      watchPinnedComments: pfWatchPinned,
      customLabelMappings: mappings,
      heartbeatEnabled: pfHbEnabled,
      heartbeatIssue: Number(pfHbIssue) || null,
      heartbeatEveryMin: Number(pfHbEvery || 60),
    });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="p-0">
        <SheetTitle className="sr-only">GitHub Wakeup 设置</SheetTitle>
        <SheetDescription className="sr-only">管理监控项目、唤醒开关与运行日志</SheetDescription>

        <Tabs
          value={tab}
          onValueChange={(v) => onTabChange(v as SettingsTab)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="flex h-11 shrink-0 items-center justify-between border-b bg-muted/40 px-3">
            <TabsList>
              <TabsTrigger value="general">通用</TabsTrigger>
              <TabsTrigger value="projects">项目</TabsTrigger>
              <TabsTrigger value="logs">日志</TabsTrigger>
            </TabsList>
            <Button
              variant="ghost"
              size="icon"
              aria-label="关闭设置"
              onClick={() => onOpenChange(false)}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
            {/* Tab 1: General */}
            <TabsContent value="general" className="mt-0 space-y-3">
              {serverOutdated && (
                <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-[11.5px] text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div className="space-y-0.5">
                    <div className="font-semibold">
                      后台 MCP 服务进程仍为旧版本{serverVersion ? ` (v${serverVersion})` : ''}，界面为 v{clientVersion}
                    </div>
                    <p className="text-[11px] opacity-90">
                      插件更新后宿主可能保留旧的后端进程，导致切换总开关或工作区扫描无法生效。请到 Antigravity 插件管理中停用「GitHub Wakeup」再重新启用（或重启 Antigravity）。
                    </p>
                  </div>
                </div>
              )}

              <div className="rounded-xl border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <label htmlFor="gw-master-wakeup-switch" className="cursor-pointer text-[12.5px] font-semibold">
                        自动唤醒总开关
                      </label>
                      <Badge variant={config?.wakeupEnabled ? 'success' : 'secondary'}>
                        {config?.wakeupEnabled ? '已开启' : '已关闭'}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                      默认关闭。开启后，Sidecar 轮询到 @登录账号 提及、匹配规则的标签、派活箱评论或 CI 告警时自动投递唤醒；关闭后仍保留同步与手动唤醒。
                    </p>
                  </div>
                  <Switch
                    id="gw-master-wakeup-switch"
                    checked={Boolean(config?.wakeupEnabled)}
                    disabled={savingGlobal}
                    onCheckedChange={(checked) => void handleToggleGlobalFlag({ wakeupEnabled: checked })}
                    aria-label="自动唤醒总开关"
                  />
                </div>
              </div>

              <div className="space-y-2.5 rounded-xl border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <label htmlFor="gw-auto-ws-switch" className="cursor-pointer text-[12.5px] font-semibold">
                      当前会话仓库自动识别
                    </label>
                    <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                      进入工作区对话时自动只读探测 Git 仓库（默认关闭心跳写回，首次同步只建基线不轰炸）。
                    </p>
                  </div>
                  <Switch
                    id="gw-auto-ws-switch"
                    checked={config?.autoRegisterWorkspace !== false}
                    disabled={savingGlobal}
                    onCheckedChange={(checked) => void handleToggleGlobalFlag({ autoRegisterWorkspace: checked })}
                    aria-label="自动识别工作区仓库"
                  />
                </div>
                {(() => {
                  const hasActiveRepos = Boolean(activeWorkspace?.detectedRepos?.length);
                  const hasActivePaths = Boolean(activeWorkspace?.workspacePaths?.length);
                  const recentRepos = lastDetectedWorkspace?.detectedRepos?.length
                    ? lastDetectedWorkspace.detectedRepos
                    : [];

                  if (hasActiveRepos) {
                    const isExactConv = workspaceSource === 'conversation';
                    const shortConv = activeWorkspace?.conversationId
                      ? activeWorkspace.conversationId.slice(0, 8)
                      : '';
                    return (
                      <div className="space-y-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-2 text-[11.5px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex flex-wrap items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                            <span>
                              {isExactConv
                                ? `当前会话已识别仓库 (${activeWorkspace?.detectedRepos.length})`
                                : `最近活跃会话已识别仓库 (${activeWorkspace?.detectedRepos.length})`}
                            </span>
                            {shortConv && (
                              <Badge variant="outline" className="h-4 px-1.5 font-mono text-[10px]">
                                会话 {shortConv}
                              </Badge>
                            )}
                          </span>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={scanningWs}
                            onClick={() => void handleRunWorkspaceScan()}
                          >
                            <RefreshCw className="h-3 w-3" />
                            重新探测
                          </Button>
                        </div>
                        <div className="space-y-1 text-muted-foreground">
                          {activeWorkspace?.detectedRepos.map((r) => (
                            <div key={r.repo} className="truncate font-mono text-[11px]">
                              {r.repo} ({r.rootDir})
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  }

                  if (!hasActivePaths && (recentRepos.length > 0 || realProjects.length > 0)) {
                    return (
                      <div className="space-y-1.5 rounded-lg border bg-background px-2.5 py-2 text-[11.5px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-foreground">
                            当前会话未关联 GitHub 代码仓库（仅支持 GitHub 仓库）
                          </span>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={scanningWs}
                            onClick={() => void handleRunWorkspaceScan()}
                          >
                            <RefreshCw className="h-3 w-3" />
                            重新探测
                          </Button>
                        </div>
                        <div className="space-y-1 text-muted-foreground">
                          {recentRepos.length > 0
                            ? recentRepos.map((r) => (
                                <div key={r.repo} className="truncate font-mono text-[11px]">
                                  最近识别：{r.repo} ({r.rootDir})
                                </div>
                              ))
                            : realProjects.slice(0, 3).map((p) => (
                                <div key={p.id} className="truncate font-mono text-[11px]">
                                  已配置：{p.repo}
                                  {p.cwd ? ` (${p.cwd})` : ''}
                                </div>
                              ))}
                        </div>
                        <p className="text-[11px] text-muted-foreground">
                          仅自动识别仓库归属，绝不会向未锁仓的对话投递唤醒；切换到 GitHub 仓库对话或锁定单仓后才会开启当前窗格接收。
                        </p>
                      </div>
                    );
                  }

                  if (hasActivePaths) {
                    const unsupported = activeWorkspace?.unsupportedRepos || [];
                    const unsupportedHosts = unsupported
                      .map((u) => (u.remoteHost ? u.remoteHost : '未配置远程地址'))
                      .filter(Boolean);
                    return (
                      <div className="space-y-1.5 rounded-lg border border-amber-500/30 bg-amber-500/8 px-2.5 py-2 text-[11.5px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-amber-800 dark:text-amber-300">
                            仅支持 GitHub 代码仓库
                          </span>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={scanningWs}
                            onClick={() => void handleRunWorkspaceScan()}
                          >
                            <RefreshCw className="h-3 w-3" />
                            重新探测
                          </Button>
                        </div>
                        <p className="text-[11px] leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                          {unsupported.length > 0
                            ? `检测到非 GitHub 仓库（${Array.from(new Set(unsupportedHosts)).join(' / ')}）。本插件仅支持 github.com 代码仓库的同步与自动唤醒。`
                            : '当前工作区目录不是 GitHub 代码仓库（含普通非代码文件夹，支持目录本身或其下一级子目录）。'}
                        </p>
                        <div className="truncate font-mono text-[11px] text-muted-foreground">
                          目录：{activeWorkspace?.workspacePaths.join(' | ')}
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div className="flex items-center justify-between gap-2 rounded-lg border bg-background px-2.5 py-2 text-[11.5px] text-muted-foreground">
                      <span>尚未探测到 GitHub 代码仓库（本插件仅支持 GitHub 仓库）。打开 GitHub 仓库对话后会自动识别，或在下方输入本地路径扫描。</span>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="shrink-0"
                        disabled={scanningWs}
                        onClick={() => void handleRunWorkspaceScan()}
                      >
                        <RefreshCw className="h-3 w-3" />
                        探测
                      </Button>
                    </div>
                  );
                })()}
                <div className="flex items-center gap-2">
                  <Input
                    value={wsScanPath}
                    onChange={(e) => setWsScanPath(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !scanningWs) {
                        e.preventDefault();
                        void handleRunWorkspaceScan(wsScanPath.trim() || undefined);
                      }
                    }}
                    placeholder="输入本地仓库或项目文件夹路径进行只读扫描..."
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={scanningWs}
                    onClick={() => void handleRunWorkspaceScan(wsScanPath.trim() || undefined)}
                  >
                    {scanningWs ? '扫描中...' : '扫描添加'}
                  </Button>
                </div>

                {realProjects.length > 0 && (
                  <div className="space-y-1.5 rounded-lg border bg-background/70 px-2.5 py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        当前面板锁定仓库
                      </span>
                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          variant={repoScope === 'auto' ? 'default' : 'outline'}
                          size="xs"
                          onClick={() => onRepoScopeChange('auto')}
                        >
                          跟随活跃会话
                        </Button>
                        {realProjects.map((p) => (
                          <Button
                            key={p.id}
                            variant={repoScope === p.id ? 'default' : 'outline'}
                            size="xs"
                            className="font-mono"
                            onClick={() => onRepoScopeChange(p.id)}
                          >
                            {p.alias || p.repo}
                          </Button>
                        ))}
                        {realProjects.length > 1 && (
                          <Button
                            variant={repoScope === 'all' ? 'default' : 'outline'}
                            size="xs"
                            onClick={() => onRepoScopeChange('all')}
                          >
                            全部 ({realProjects.length})
                          </Button>
                        )}
                      </div>
                    </div>
                    {isConversationPane && !isDemoActive && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 bg-muted/35 px-2 py-1.5 text-[11px]">
                        {(() => {
                          if (!effectiveLockedProjectId) {
                            return (
                              <span className="text-muted-foreground">
                                {workspaceSource !== 'conversation' && repoScope === 'auto'
                                  ? '当前为只读浏览模式：宿主未透传本窗格所属会话 ID（当前展示的是最近活跃会话的参考仓库），为防跨对话误投递不会自动锁仓。请点击上方仓库按钮手动锁定，或在对话中让 Agent 打开侧栏以绑定当前会话。'
                                  : '当前为只读浏览模式，不会认领或注入任何仓库的唤醒消息；点击上方某个仓库即可锁定并由本窗格独占接收。'}
                              </span>
                            );
                          }
                          const owner = paneWakeupOwners[effectiveLockedProjectId];
                          const pendingCnt = Number(pendingPaneCounts[effectiveLockedProjectId] || 0);
                          if (owner?.paneId === paneId) {
                            return (
                              <>
                                <span className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                  本窗格正在独占接收该仓库的 active-pane 唤醒
                                </span>
                                {onTogglePaneReceive && (
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => onTogglePaneReceive(effectiveLockedProjectId, false)}
                                  >
                                    暂停接收
                                  </Button>
                                )}
                              </>
                            );
                          }
                          if (owner) {
                            return (
                              <>
                                <span className="text-amber-800 dark:text-amber-300">
                                  另一侧栏窗格 ({owner.paneId.slice(0, 6)}) 正在接收该仓库唤醒
                                  {pendingCnt > 0 ? `，当前有 ${pendingCnt} 条待投递` : ''}
                                </span>
                                {onTogglePaneReceive && (
                                  <Button
                                    variant="outline"
                                    size="xs"
                                    onClick={() => onTogglePaneReceive(effectiveLockedProjectId, true)}
                                  >
                                    切到此窗格接收
                                  </Button>
                                )}
                              </>
                            );
                          }
                          return (
                            <>
                              <span className="text-muted-foreground">
                                本窗格已锁定该仓库（当前暂停接收，仅浏览）
                                {pendingCnt > 0 ? `，有 ${pendingCnt} 条待投递` : ''}
                              </span>
                              {onTogglePaneReceive && (
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={() => onTogglePaneReceive(effectiveLockedProjectId, true)}
                                >
                                  开启接收
                                </Button>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}
                    <p className="text-[11px] leading-snug text-muted-foreground">
                      严格锁仓模式：Hook 仅自动发现仓库；active-pane 唤醒必须在本窗格显式锁定单仓并成为独占接收者后才会投递，绝不跨仓抢单。
                    </p>
                  </div>
                )}

                <div className="space-y-2.5 border-t pt-2.5">
                  {primaryRepoProject ? (
                    (() => {
                      const mentionLogin = primaryRepoProject.resolvedLogin || diagGh?.userLogin || '';
                      const mentionAgent = primaryRepoProject.agentId || config?.defaultAgentId || '';
                      const mentionDesc =
                        mentionLogin &&
                        mentionAgent &&
                        mentionLogin.toLowerCase() !== mentionAgent.toLowerCase()
                          ? `@${mentionLogin} / @${mentionAgent}`
                          : mentionLogin || mentionAgent
                            ? `@${mentionLogin || mentionAgent}`
                            : '当前登录 GitHub 账号（未检测到）';
                      const nextAgentId = qrAgentId.trim();
                      const nextInbox = Number(qrPrInbox) > 0 ? Math.round(Number(qrPrInbox)) : null;
                      const quickRuleDirty =
                        nextAgentId !== (primaryRepoProject.agentId || '') ||
                        nextInbox !== (primaryRepoProject.prInboxNumber || null);

                      return (
                        <div className="space-y-2.5 rounded-lg border bg-background p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold">当前仓库唤醒规则</span>
                              <Badge variant="outline" className="h-4 px-1.5 font-mono text-[10px]">
                                {primaryRepoProject.alias || primaryRepoProject.repo}
                              </Badge>
                              <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                                无需 yml
                              </Badge>
                            </div>
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => {
                                onOpenProjectForm(primaryRepoProject);
                                onTabChange('projects');
                              }}
                            >
                              更多规则
                            </Button>
                          </div>

                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <label htmlFor="gw-qr-mentions" className="cursor-pointer text-xs font-medium">
                                  @提及自动唤醒
                                </label>
                                <p className="text-[11px] text-muted-foreground">
                                  任意 Issue / PR 正文、评论与 Review 中出现 {mentionDesc} 即触发唤醒
                                </p>
                              </div>
                              <Switch
                                id="gw-qr-mentions"
                                checked={Boolean(primaryRepoProject.watchMentions)}
                                disabled={savingQuickRule}
                                onCheckedChange={(checked) =>
                                  void handleQuickPatch(
                                    { watchMentions: checked },
                                    checked ? '已开启 @提及自动唤醒' : '已关闭 @提及自动唤醒'
                                  )
                                }
                              />
                            </div>

                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <label htmlFor="gw-qr-assignees" className="cursor-pointer text-xs font-medium">
                                  指派给我自动唤醒
                                </label>
                                <p className="text-[11px] text-muted-foreground">
                                  Issue / PR 新增指派给 {mentionDesc} 时触发一次（支持自己指派给自己，首次开启只建基线）
                                </p>
                              </div>
                              <Switch
                                id="gw-qr-assignees"
                                checked={Boolean(primaryRepoProject.watchAssignees)}
                                disabled={savingQuickRule}
                                onCheckedChange={(checked) =>
                                  void handleQuickPatch(
                                    { watchAssignees: checked },
                                    checked
                                      ? '已开启指派给我自动唤醒（首次同步仅建基线）'
                                      : '已关闭指派给我自动唤醒'
                                  )
                                }
                              />
                            </div>

                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <label htmlFor="gw-qr-workflows" className="cursor-pointer text-xs font-medium">
                                  Workflow CI 失败自动唤醒
                                </label>
                                <p className="text-[11px] text-muted-foreground">
                                  本地直连轮询 GitHub Actions 失败状态，无需在仓库配置 agent-wake.yml
                                </p>
                              </div>
                              <Switch
                                id="gw-qr-workflows"
                                checked={Boolean(primaryRepoProject.watchWorkflows)}
                                disabled={savingQuickRule}
                                onCheckedChange={(checked) =>
                                  void handleQuickPatch(
                                    { watchWorkflows: checked },
                                    checked ? '已开启 Workflow CI 失败自动唤醒' : '已关闭 Workflow CI 失败自动唤醒'
                                  )
                                }
                              />
                            </div>

                            <div className="flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <label htmlFor="gw-qr-pinned" className="cursor-pointer text-xs font-medium">
                                  派活箱 / 置顶评论唤醒
                                </label>
                                <p className="text-[11px] text-muted-foreground">
                                  监听指定派活箱 PR 新评论或已置顶条目的后续评论
                                </p>
                              </div>
                              <Switch
                                id="gw-qr-pinned"
                                checked={Boolean(primaryRepoProject.watchPinnedComments)}
                                disabled={savingQuickRule}
                                onCheckedChange={(checked) =>
                                  void handleQuickPatch(
                                    { watchPinnedComments: checked },
                                    checked ? '已开启派活箱 / 置顶评论唤醒' : '已关闭派活箱 / 置顶评论唤醒'
                                  )
                                }
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <Label>执行者代号 (agentId)</Label>
                                {!primaryRepoProject.agentId ? (
                                  <Badge
                                    id="gw-account-sync-badge"
                                    variant="secondary"
                                    className="h-4 px-1.5 text-[10px]"
                                  >
                                    {primaryRepoProject.resolvedLoginSource?.startsWith('git_')
                                      ? '自动同步 (仓库 git)'
                                      : primaryRepoProject.resolvedLoginSource === 'gh_cli'
                                        ? '自动同步 (gh 登录)'
                                        : '自动同步 (待登录)'}
                                  </Badge>
                                ) : (
                                  <button
                                    id="gw-account-sync-badge"
                                    type="button"
                                    disabled={savingQuickRule}
                                    onClick={() =>
                                      void handleQuickPatch(
                                        { agentId: '' },
                                        '已切换为自动跟随当前仓库登录账号'
                                      )
                                    }
                                    className="cursor-pointer text-[10.5px] font-medium text-primary hover:underline"
                                  >
                                    恢复自动同步
                                  </button>
                                )}
                              </div>
                              <Input
                                value={qrAgentId}
                                onChange={(e) => setQrAgentId(e.target.value)}
                                placeholder={
                                  mentionLogin
                                    ? `自动同步: ${mentionLogin}`
                                    : '留空自动跟随 git / gh 账号'
                                }
                              />
                            </div>
                            <div className="space-y-1">
                              <Label>派活箱 PR 号（可选）</Label>
                              <Input
                                type="number"
                                min={1}
                                value={qrPrInbox}
                                onChange={(e) => setQrPrInbox(e.target.value)}
                                placeholder="留空不限定"
                              />
                            </div>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={savingQuickRule || !quickRuleDirty}
                              onClick={() =>
                                void handleQuickPatch(
                                  {
                                    agentId: nextAgentId,
                                    prInboxNumber: nextInbox,
                                  },
                                  '已更新仓库代号与派活箱配置'
                                )
                              }
                            >
                              {savingQuickRule ? '保存中...' : '保存规则'}
                            </Button>
                          </div>

                          {primaryRepoProject.gitLocalUserName &&
                            primaryRepoProject.gitLocalUserName.toLowerCase() !==
                              mentionLogin.toLowerCase() &&
                            primaryRepoProject.gitLocalUserName.toLowerCase() !==
                              mentionAgent.toLowerCase() && (
                              <p className="text-[11px] text-muted-foreground">
                                检测到仓库 git user.name 为 {primaryRepoProject.gitLocalUserName}
                                （如为 GitHub 账号可填入或通过{' '}
                                <code>git config --local github.user</code> 指定）
                              </p>
                            )}

                          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-muted-foreground">
                            <span>已废弃界面内 agent-wake.yml 代码配置（标签 叫醒:/评审: 与 @提及 均开箱即用）。</span>
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                onCopyText(diagnostics?.workflowYaml || '', '已复制旧版 agent-wake.yml 模板')
                              }
                            >
                              复制旧版 YAML
                            </Button>
                          </div>
                        </div>
                      );
                    })()
                  ) : (
                    <div className="text-[11px] text-muted-foreground">
                      无需编写 .github/workflows/agent-wake.yml，识别或添加仓库后可直接在此开关 @提及 与 CI 唤醒规则。
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-3 rounded-xl border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between">
                  <strong className="text-[12.5px]">常规偏好</strong>
                  <Button
                    size="sm"
                    onClick={() =>
                      onSaveGlobal({
                        wakeupEnabled: Boolean(config?.wakeupEnabled),
                        autoRegisterWorkspace: config?.autoRegisterWorkspace !== false,
                        defaultAgentId: defaultAgentId.trim(),
                        defaultPollIntervalSec: Number(defaultPollSec || 30),
                        defaultModel,
                        collapseBotNoise: collapseNoise,
                        notifyDesktop,
                      })
                    }
                  >
                    保存偏好
                  </Button>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div className="space-y-1">
                    <Label>自动识别默认代号 (defaultAgentId)</Label>
                    <Input
                      value={defaultAgentId}
                      onChange={(e) => setDefaultAgentId(e.target.value)}
                      placeholder="留空自动跟随各仓库 git / gh 登录账号"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>默认轮询间隔 (秒，15-3600，默认 30)</Label>
                    <Input
                      type="number"
                      min={15}
                      max={3600}
                      value={defaultPollSec}
                      onChange={(e) => setDefaultPollSec(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label>默认模型档位</Label>
                    <Select value={defaultModel} onValueChange={setDefaultModel}>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="inherit">inherit (跟随默认)</SelectItem>
                        <SelectItem value="flash_lite">flash_lite</SelectItem>
                        <SelectItem value="flash">flash</SelectItem>
                        <SelectItem value="pro">pro</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>默认折叠 HTML 注释与模板噪声</span>
                    <Switch checked={collapseNoise} onCheckedChange={setCollapseNoise} />
                  </div>
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>启用 macOS 系统通知 (notify-only 模式)</span>
                    <Switch checked={notifyDesktop} onCheckedChange={setNotifyDesktop} />
                  </div>
                </div>
              </div>

              <div className="space-y-2 rounded-xl border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between">
                  <strong className="text-[12.5px]">运行环境诊断</strong>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={triggerDiagnosticsRefresh}
                  >
                    <RefreshCw className="h-3 w-3" />
                    重新检测
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-xs">
                    <span className="shrink-0 whitespace-nowrap">gh CLI 鉴权</span>
                    <span
                      className={cn(
                        'min-w-0 truncate font-mono text-[11px]',
                        diagGh && !diagGh.ok
                          ? diagGh.transient
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-red-600 dark:text-red-400'
                          : 'text-muted-foreground'
                      )}
                      title={diagGh ? diagGh.summary || '' : ''}
                    >
                      {diagGh
                        ? diagGh.ok
                          ? `已登录 (${diagGh.userLogin || diagGh.method})`
                          : diagGh.transient
                            ? diagGh.summary
                            : `异常: ${diagGh.summary}`
                        : '未检测'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-xs">
                    <span className="shrink-0 whitespace-nowrap">agentapi 路径</span>
                    <span
                      className="min-w-0 truncate font-mono text-[11px] text-muted-foreground"
                      title={diagApi ? `${diagApi.bin} (${diagApi.found ? '可用' : '未探测到'})` : '未知'}
                    >
                      {diagApi ? `${diagApi.bin} (${diagApi.found ? '可用' : '未探测到'})` : '未知'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-xs">
                    <span className="shrink-0 whitespace-nowrap">Sidecar Poller</span>
                    <span
                      className={cn(
                        'min-w-0 truncate font-mono text-[11px]',
                        diagSidecar?.lastError &&
                          !(
                            diagGh?.ok &&
                            /Failed to log in to github\.com|gh auth status|gh auth check failed|本地 gh 令牌/i.test(
                              diagSidecar.lastError
                            )
                          )
                          ? 'text-amber-700 dark:text-amber-300'
                          : 'text-muted-foreground'
                      )}
                      title={diagSidecar ? `${diagSidecar.status} (PID ${diagSidecar.pid || '-'})` : '未启动'}
                    >
                      {diagSidecar ? `${diagSidecar.status} (PID ${diagSidecar.pid || '-'})` : '未启动'}
                    </span>
                  </div>
                  {(() => {
                    const hostCtx = diagnostics?.hostContext;
                    const exactConv = workspaceSource === 'conversation' || Boolean(hostCtx?.hasConversationId);
                    const shortDiagConv =
                      workspaceSource === 'conversation' && activeWorkspace?.conversationId
                        ? activeWorkspace.conversationId.slice(0, 8)
                        : '';
                    const metaSummary = `metaKeys: ${
                      hostCtx?.metaKeys?.length ? hostCtx.metaKeys.join(', ') : 'none'
                    }`;
                    return (
                      <div
                        id="gw-host-context-diag"
                        className="flex items-center justify-between gap-2 rounded-lg border bg-background px-2.5 py-1.5 text-xs"
                      >
                        <span className="shrink-0 whitespace-nowrap">会话上下文透传</span>
                        <span
                          className={cn(
                            'min-w-0 truncate font-mono text-[11px]',
                            exactConv
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-muted-foreground'
                          )}
                          title={metaSummary}
                        >
                          {exactConv
                            ? `精确绑定 (${shortDiagConv || hostCtx?.source || 'conversation'})`
                            : `未透传 (global_active, roots:${hostCtx ? (hostCtx.supportsRoots ? '支持' : '无') : '待检'})`}
                        </span>
                      </div>
                    );
                  })()}
                  {(() => {
                    const suppressedAuthErr =
                      diagSidecar?.lastError &&
                      diagGh?.ok &&
                      /Failed to log in to github\.com|gh auth status|gh auth check failed|本地 gh 令牌/i.test(
                        diagSidecar.lastError
                      );
                    const projectErrs = suppressedAuthErr ? [] : diagSidecar?.projectErrors || [];
                    if (projectErrs.length > 0) {
                      return (
                        <div className="gw-diag-error-box space-y-1.5">
                          {projectErrs.map((item) => (
                            <div
                              key={item.projectId}
                              className={cn(
                                'break-words whitespace-pre-wrap rounded-md border px-2.5 py-1.5 text-[11px]',
                                item.transient
                                  ? 'border-amber-500/30 bg-amber-500/8 text-amber-800 dark:text-amber-300'
                                  : 'border-red-500/30 bg-red-500/8 text-red-700 dark:text-red-300'
                              )}
                            >
                              <div className="flex flex-wrap items-center gap-1.5 font-medium">
                                <span>{item.transient ? '网络抖动' : '同步失败'}</span>
                                <span className="font-mono">{item.repo}</span>
                                <span>：</span>
                                <span>{item.summary}</span>
                              </div>
                              {item.raw && item.raw !== item.summary && (
                                <details className="mt-1">
                                  <summary className="cursor-pointer select-none text-[10.5px] opacity-80 hover:opacity-100">
                                    查看原始详情
                                  </summary>
                                  <div className="mt-1 break-all font-mono text-[10px] opacity-85">
                                    {item.raw}
                                  </div>
                                </details>
                              )}
                            </div>
                          ))}
                        </div>
                      );
                    }
                    if (!diagSidecar?.lastError || suppressedAuthErr) return null;
                    const transientDiag =
                      Boolean(diagSidecar.lastErrorTransient) ||
                      /网络临时中断|连接 GitHub 临时中断|unexpected EOF|\bEOF\b|timeout|timed out|i\/o timeout|TLS handshake|connection reset|connection refused/i.test(
                        diagSidecar.lastError
                      );
                    return (
                      <div
                        className={cn(
                          'gw-diag-error-box break-words whitespace-pre-wrap rounded-md border px-2.5 py-1.5 text-[11px]',
                          transientDiag
                            ? 'border-amber-500/30 bg-amber-500/8 text-amber-800 dark:text-amber-300'
                            : 'border-red-500/30 bg-red-500/8 text-red-700 dark:text-red-300'
                        )}
                      >
                        {transientDiag ? '最近网络抖动：' : '最近错误：'}
                        {diagSidecar.lastError}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </TabsContent>

            {/* Tab 2: Projects */}
            <TabsContent value="projects" className="mt-0 space-y-3">
              <div className="space-y-2.5 rounded-xl border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between">
                  <strong className="text-[12.5px]">监控仓库 ({realProjects.length})</strong>
                  <Button size="sm" onClick={() => onOpenProjectForm(null)}>
                    <Plus className="h-3.5 w-3.5" />
                    添加项目
                  </Button>
                </div>

                {realProjects.length === 0 ? (
                  <p className="text-[11.5px] text-muted-foreground">
                    尚未接入真实仓库。可点击「+ 添加项目」或到「通用」扫描本地代码目录。
                  </p>
                ) : (
                  <div className="space-y-2">
                    {realProjects.map((p) => (
                      <div key={p.id} className="space-y-1.5 rounded-lg border bg-background p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <strong className="text-xs">
                              {p.alias} ({p.repo})
                            </strong>
                            <Badge
                              variant={p.wakeupEnabled === false ? 'outline' : 'secondary'}
                              className="h-4 px-1.5 text-[10px]"
                            >
                              {p.wakeupEnabled === false ? '仅只读' : '可唤醒'}
                            </Badge>
                            {currentWsIds.has(p.id) && (
                              <Badge variant="info" className="h-4 px-1.5 text-[10px]">
                                当前仓库
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <div className="flex items-center gap-1.5 pr-1 text-[11px] text-muted-foreground">
                              <span>唤醒</span>
                              <Switch
                                checked={p.wakeupEnabled !== false}
                                onCheckedChange={(c) => onToggleProjectWakeup(p.id, c)}
                              />
                            </div>
                            <Button variant="outline" size="xs" onClick={() => onSyncProject(p)}>
                              同步
                            </Button>
                            <Button variant="outline" size="xs" onClick={() => onOpenProjectForm(p)}>
                              编辑
                            </Button>
                            <Button
                              variant="ghost"
                              size="xs"
                              className="text-muted-foreground hover:text-destructive"
                              onClick={() => onRemoveProject(p.id, p.repo)}
                            >
                              移除
                            </Button>
                          </div>
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          代号{' '}
                          {p.agentId ||
                            (p.resolvedLogin ? `自动(${p.resolvedLogin})` : '自动')}{' '}
                          | 路由 {p.routeMode} | 轮询 {p.pollIntervalSec}s | 心跳{' '}
                          {p.heartbeatEnabled ? `#${p.heartbeatIssue}` : '关闭'}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {projectFormOpen && (
                <form onSubmit={handleSubmitProject} className="space-y-3 rounded-xl border bg-muted/30 p-3.5">
                  <div className="flex items-center justify-between">
                    <strong className="text-[12.5px]">
                      {editingProject ? `编辑：${editingProject.repo}` : '添加监控仓库'}
                    </strong>
                    <Button variant="ghost" size="sm" onClick={onCloseProjectForm}>
                      取消
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label>GitHub 仓库 (owner/repo)</Label>
                      <Input
                        required
                        value={pfRepo}
                        onChange={(e) => setPfRepo(e.target.value)}
                        placeholder="octocat/hello-world"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>显示别名</Label>
                      <Input
                        value={pfAlias}
                        onChange={(e) => setPfAlias(e.target.value)}
                        placeholder="核心服务"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>执行者代号 (agentId)</Label>
                      <Input
                        value={pfAgentId}
                        onChange={(e) => setPfAgentId(e.target.value)}
                        placeholder="留空自动跟随仓库 git / gh 账号"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>路由模式</Label>
                      <Select value={pfRouteMode} onValueChange={setPfRouteMode}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="active-pane">active-pane (当前侧栏对话，默认)</SelectItem>
                          <SelectItem value="notify-only">notify-only (仅侧栏提醒与通知)</SelectItem>
                          <SelectItem value="per-project">per-project (项目固定主会话)</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {pfRouteMode === 'per-project' && (
                      <div className="space-y-1 sm:col-span-2">
                        <Label>固定项目会话 ID (per-project)</Label>
                        <Input
                          value={pfProjectConv}
                          onChange={(e) => setPfProjectConv(e.target.value)}
                          placeholder="输入 conversationId"
                        />
                      </div>
                    )}
                    <div className="space-y-1">
                      <Label>本地仓库路径 (cwd)</Label>
                      <Input
                        value={pfCwd}
                        onChange={(e) => setPfCwd(e.target.value)}
                        placeholder="/Users/..."
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>轮询间隔 (秒)</Label>
                      <Input
                        type="number"
                        min={15}
                        max={3600}
                        value={pfPollSec}
                        onChange={(e) => setPfPollSec(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label>模型档位</Label>
                      <Select value={pfModel} onValueChange={setPfModel}>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="inherit">inherit (跟随全局)</SelectItem>
                          <SelectItem value="flash_lite">flash_lite</SelectItem>
                          <SelectItem value="flash">flash</SelectItem>
                          <SelectItem value="pro">pro</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>启用项目轮询</span>
                      <Switch checked={pfEnabled} onCheckedChange={setPfEnabled} />
                    </div>
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span>允许自动唤醒该项目</span>
                      <Switch checked={pfWakeupEnabled} onCheckedChange={setPfWakeupEnabled} />
                    </div>
                  </div>

                  <Collapsible
                    open={pfAdvOpen}
                    onOpenChange={setPfAdvOpen}
                    className="rounded-lg border bg-background"
                  >
                    <CollapsibleTrigger asChild>
                      <button
                        type="button"
                        className="w-full cursor-pointer px-3 py-2 text-left text-xs font-semibold hover:bg-muted/50"
                      >
                        高级触发规则、自定义标签映射与心跳设置
                      </button>
                    </CollapsibleTrigger>
                    <CollapsibleContent className="space-y-3 border-t p-3">
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        <div className="space-y-1">
                          <Label>冷却时间 (秒)</Label>
                          <Input
                            type="number"
                            min={0}
                            max={86400}
                            value={pfCooldown}
                            onChange={(e) => setPfCooldown(e.target.value)}
                          />
                        </div>
                        <div className="space-y-1">
                          <Label>派活箱 PR 号 (可选)</Label>
                          <Input
                            type="number"
                            min={1}
                            value={pfPrInbox}
                            onChange={(e) => setPfPrInbox(e.target.value)}
                            placeholder="如 99"
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>首次接入只建基线，不自动触发历史待办</span>
                          <Switch checked={pfBaseline} onCheckedChange={setPfBaseline} />
                        </div>
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>监听 Workflow CI 失败与恢复</span>
                          <Switch checked={pfWatchWf} onCheckedChange={setPfWatchWf} />
                        </div>
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>监听任意 Issue / PR 的 @登录账号 / @agentId 提及（含主楼、评论与代码行内评论）</span>
                          <Switch checked={pfWatchMentions} onCheckedChange={setPfWatchMentions} />
                        </div>
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>监听 Issue / PR 指派给我（含自己指派给自己，边沿触发不自环）</span>
                          <Switch checked={pfWatchAssignees} onCheckedChange={setPfWatchAssignees} />
                        </div>
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>监听置顶/已参与会话的新评论</span>
                          <Switch checked={pfWatchPinned} onCheckedChange={setPfWatchPinned} />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <Label>自定义标签映射</Label>
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() =>
                              setPfLabelMappings((prev) => [
                                ...prev,
                                { label: '', pattern: '', action: '派活', agentId: '*' },
                              ])
                            }
                          >
                            + 添加规则
                          </Button>
                        </div>
                        {pfLabelMappings.map((row, idx) => (
                          <div key={idx} className="grid grid-cols-[1fr_1fr_1fr_auto] items-center gap-1.5">
                            <Input
                              value={row.label || row.pattern || ''}
                              placeholder="标签名或正则"
                              onChange={(e) => {
                                const val = e.target.value;
                                setPfLabelMappings((prev) =>
                                  prev.map((m, i) => (i === idx ? { ...m, label: val, pattern: '' } : m))
                                );
                              }}
                            />
                            <Input
                              value={row.action}
                              placeholder="动作 (如 派活)"
                              onChange={(e) => {
                                const val = e.target.value;
                                setPfLabelMappings((prev) =>
                                  prev.map((m, i) => (i === idx ? { ...m, action: val } : m))
                                );
                              }}
                            />
                            <Input
                              value={row.agentId}
                              placeholder="代号 (*=当前项目)"
                              onChange={(e) => {
                                const val = e.target.value;
                                setPfLabelMappings((prev) =>
                                  prev.map((m, i) => (i === idx ? { ...m, agentId: val } : m))
                                );
                              }}
                            />
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                setPfLabelMappings((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        ))}
                      </div>

                      <div className="space-y-2 rounded-lg border bg-muted/30 p-2.5">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>启用 GitHub 心跳评论维护（默认关闭，切勿与旧 launchd 并行）</span>
                          <Switch checked={pfHbEnabled} onCheckedChange={setPfHbEnabled} />
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label>看板 Issue 号</Label>
                            <Input
                              type="number"
                              min={1}
                              value={pfHbIssue}
                              onChange={(e) => setPfHbIssue(e.target.value)}
                              placeholder="如 442"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label>心跳更新间隔 (分钟)</Label>
                            <Input
                              type="number"
                              min={5}
                              max={1440}
                              value={pfHbEvery}
                              onChange={(e) => setPfHbEvery(e.target.value)}
                            />
                          </div>
                        </div>
                      </div>
                    </CollapsibleContent>
                  </Collapsible>

                  <div className="flex justify-end">
                    <Button type="submit">保存项目</Button>
                  </div>
                </form>
              )}

              <Collapsible
                open={legacyOpen}
                onOpenChange={setLegacyOpen}
                className="rounded-xl border bg-muted/30"
              >
                <CollapsibleTrigger asChild>
                  <button
                    type="button"
                    className="w-full cursor-pointer px-3.5 py-2.5 text-left text-xs font-semibold hover:bg-muted/50"
                  >
                    从旧版 ~/.wake-agent/ 只读导入配置
                  </button>
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-2.5 border-t p-3.5">
                  <p className="text-[11.5px] text-muted-foreground">
                    只读扫描本机 <code>~/.wake-agent/*.json</code> 与 <code>.state.json</code>
                    ，可继承 <code>beatComment</code> ID 与已处理记录；默认保持{' '}
                    <code>heartbeatEnabled = false</code>，绝不改动原文件。
                  </p>
                  <div className="flex items-center gap-2">
                    <Input
                      value={importAgentId}
                      onChange={(e) => setImportAgentId(e.target.value)}
                      placeholder="代号（可选，留空自动同步）"
                    />
                    <Button variant="outline" size="sm" onClick={() => onPreviewImport(importAgentId.trim())}>
                      只读预览
                    </Button>
                  </div>
                  {importPreview && (
                    <div className="space-y-2 rounded-lg border bg-background p-2.5 text-xs">
                      {!importPreview.found ? (
                        <div className="text-muted-foreground">{importPreview.message || '未找到配置'}</div>
                      ) : (
                        <>
                          <strong>
                            只读配置：{importPreview.id} ({importPreview.suggestedProject?.repo || 'unknown'})
                          </strong>
                          <div className="text-[11.5px] text-muted-foreground">
                            目录 {importPreview.legacyConfig?.cwd || '-'} | 看板 #
                            {importPreview.legacyConfig?.heartbeat || '-'} | 已处理{' '}
                            {importPreview.legacyState?.handledCount || 0} 条 | beatComment{' '}
                            {importPreview.legacyState?.beatComment || '无'}
                          </div>
                          {importPreview.safetyNote && (
                            <div className="text-[11.5px] text-amber-600 dark:text-amber-400">
                              {importPreview.safetyNote}
                            </div>
                          )}
                          <div className="flex items-center gap-2">
                            <Button size="xs" onClick={() => onApplyImport(importPreview.id || '')}>
                              导入配置（不改原文件）
                            </Button>
                            <Button variant="outline" size="xs" onClick={onClearImportPreview}>
                              收起
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </CollapsibleContent>
              </Collapsible>
            </TabsContent>

            {/* Tab 3: Logs */}
            <TabsContent value="logs" className="mt-0 space-y-3">
              <div className="space-y-3 rounded-xl border bg-muted/30 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <Tabs
                    value={logFilter}
                    onValueChange={(v) => setLogFilter(v as 'all' | 'sent' | 'failed' | 'seeded')}
                  >
                    <TabsList>
                      <TabsTrigger value="all">全部</TabsTrigger>
                      <TabsTrigger value="sent">成功</TabsTrigger>
                      <TabsTrigger value="failed">失败</TabsTrigger>
                      <TabsTrigger value="seeded">基线</TabsTrigger>
                    </TabsList>
                  </Tabs>
                  <Button variant="ghost" size="sm" onClick={onClearWakeupLogs}>
                    <Trash2 className="h-3.5 w-3.5" />
                    清空
                  </Button>
                </div>

                {filteredLogs.length === 0 ? (
                  <div className="py-4 text-center text-xs text-muted-foreground">暂无匹配的唤醒记录</div>
                ) : (
                  <div className="space-y-2">
                    {filteredLogs.map((w) => (
                      <div key={w.id} className="space-y-1 rounded-lg border bg-background p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <Badge
                              variant={
                                w.status === 'sent' || w.status === 'notified'
                                  ? 'success'
                                  : w.status === 'failed'
                                    ? 'destructive'
                                    : w.status === 'merged' || w.status === 'skipped'
                                      ? 'secondary'
                                      : 'warning'
                              }
                            >
                              {w.status}
                            </Badge>
                            <strong className="text-xs">
                              {w.session_key} | {w.matched_rule}
                            </strong>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] tabular-nums text-muted-foreground">
                              {formatClock(w.created_at)}
                            </span>
                            {(w.status === 'failed' ||
                              w.status === 'deferred' ||
                              w.status === 'claiming_pane') && (
                              <Button
                                variant="outline"
                                size="xs"
                                onClick={() => onRetryWakeupLog(w.id)}
                              >
                                <RotateCcw className="h-3 w-3" />
                                重试
                              </Button>
                            )}
                          </div>
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          路由 {w.route_mode} | 会话 {w.target_conversation_id || '-'}
                          {w.retry_count && w.retry_count > 0 ? ` | 重试 ${w.retry_count} 次` : ''} |{' '}
                          {w.detail || ''}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </TabsContent>
          </div>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}
