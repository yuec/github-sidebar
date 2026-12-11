import * as React from 'react';
import {
  BellOff,
  CheckCheck,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Link2,
  Loader2,
  Mail,
  MailOpen,
  Pin,
  RefreshCw,
  Search,
  Settings2,
  UserCheck,
  X,
} from 'lucide-react';
import { parseMessageIdentity, stripHtmlAndMarkdownToPlain } from '../message-parser.mjs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { highlightPlainText } from '@/lib/highlight';
import { formatShortRelativeTime } from '@/lib/time';
import type { PaneWakeupOwner, ProjectConfig, SessionItem } from '@/lib/types';
import { cn } from '@/lib/utils';

function SessionKindIcon({ session }: { session: SessionItem }) {
  if (session.kind === 'pr') {
    if (session.is_merged) {
      return <GitMerge className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />;
    }
    if (session.state === 'closed') {
      return <GitPullRequestClosed className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />;
    }
    if (session.is_draft) {
      return <GitPullRequestDraft className="h-3.5 w-3.5 text-muted-foreground" />;
    }
    return <GitPullRequest className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />;
  }
  if (session.state === 'closed') {
    return <CheckCircle2 className="h-3.5 w-3.5 text-violet-600 dark:text-violet-400" />;
  }
  return <CircleDot className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />;
}

export interface SessionSidebarProps {
  visible: boolean;
  projects: ProjectConfig[];
  scopedProjects: ProjectConfig[];
  allSourceSessions: SessionItem[];
  filteredSessions: SessionItem[];
  activeSessionKey: string | null;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  searching?: boolean;
  repoScope: string;
  onRepoScopeChange: (scope: string) => void;
  isUnboundWorkspace?: boolean;
  workspaceSource?: string;
  showQuickBindBar?: boolean;
  onDismissQuickBind?: () => void;
  onOpenRepoPicker?: (tab?: 'github' | 'local' | 'configured') => void;
  inlineRepoPicker?: React.ReactNode;
  paneId?: string;
  isConversationPane?: boolean;
  isDemoActive?: boolean;
  wakeupEnabled?: boolean;
  effectiveLockedProjectId?: string;
  paneWakeupOwners?: Record<string, PaneWakeupOwner>;
  pendingPaneCounts?: Record<string, number>;
  onTogglePaneReceive?: (projectId: string, enable: boolean) => void;
  unsupportedNotice?: {
    title: string;
    detail: string;
    paths: string[];
  } | null;
  filterChip: 'all' | 'pending' | 'unread';
  onFilterChipChange: (chip: 'all' | 'pending' | 'unread') => void;
  typeFilter: 'all' | 'pr' | 'issue' | 'closed';
  onTypeFilterChange: (tf: 'all' | 'pr' | 'issue' | 'closed') => void;
  hasLegacyWakeAgents: boolean;
  legacyWakeAgentIds: string[];
  onlyMine?: boolean;
  onToggleOnlyMine?: (next: boolean) => void;
  resolvedAccountLabel?: string;
  hasResolvedAccount?: boolean;
  onSelectSession: (sessionKey: string) => void;
  onSyncProject: (proj: ProjectConfig) => void;
  onMarkAllRead?: (proj?: ProjectConfig | null) => void;
  markingAllRead?: boolean;
  onConfigureProject: (proj: ProjectConfig) => void;
  onTogglePin: (session: SessionItem) => void;
  onToggleRead: (session: SessionItem) => void;
  onToggleMute: (session: SessionItem) => void;
  onScanWorkspace: () => void;
  onAddManualRepo: () => void;
  onOpenLegacyImport: () => void;
  onRestoreDemo: () => void;
}

export function SessionSidebar({
  visible,
  projects,
  scopedProjects,
  allSourceSessions,
  filteredSessions,
  activeSessionKey,
  searchQuery,
  onSearchChange,
  searching = false,
  repoScope,
  onRepoScopeChange,
  isUnboundWorkspace = false,
  workspaceSource = 'global_active',
  showQuickBindBar = false,
  onDismissQuickBind,
  onOpenRepoPicker,
  inlineRepoPicker,
  paneId = '',
  isConversationPane = false,
  isDemoActive = false,
  wakeupEnabled = false,
  effectiveLockedProjectId = '',
  paneWakeupOwners = {},
  pendingPaneCounts = {},
  onTogglePaneReceive,
  unsupportedNotice = null,
  filterChip,
  onFilterChipChange,
  typeFilter,
  onTypeFilterChange,
  hasLegacyWakeAgents,
  legacyWakeAgentIds,
  onlyMine = true,
  onToggleOnlyMine,
  resolvedAccountLabel = '',
  hasResolvedAccount = false,
  onSelectSession,
  onSyncProject,
  onMarkAllRead,
  markingAllRead = false,
  onConfigureProject,
  onTogglePin,
  onToggleRead,
  onToggleMute,
  onScanWorkspace,
  onAddManualRepo,
  onOpenLegacyImport,
  onRestoreDemo,
}: SessionSidebarProps) {
  const [collapsedProjects, setCollapsedProjects] = React.useState<Record<string, boolean>>({});

  const hasCurrent = projects.some((p) => p.isCurrentWorkspace);
  const currentProject = projects.find((p) => p.isCurrentWorkspace);
  const showScope =
    projects.length > 0 &&
    (isConversationPane || projects.length > 1 || Boolean(unsupportedNotice));
  const effectiveScope =
    repoScope === 'auto' || repoScope === 'all' || projects.some((p) => p.id === repoScope)
      ? repoScope
      : 'auto';
  const activeOwner = effectiveLockedProjectId
    ? paneWakeupOwners[effectiveLockedProjectId]
    : undefined;
  const isThisPaneOwner = Boolean(
    effectiveLockedProjectId && paneId && activeOwner?.paneId === paneId
  );
  const viewedPendingCount = effectiveLockedProjectId
    ? Number(pendingPaneCounts[effectiveLockedProjectId] || 0)
    : 0;
  const lockQuickTarget = currentProject || (projects.length === 1 ? projects[0] : null);

  const scopedIds = React.useMemo(() => new Set(scopedProjects.map((p) => p.id)), [scopedProjects]);
  const repoScopedSessions = React.useMemo(
    () => allSourceSessions.filter((s) => scopedIds.has(s.project_id)),
    [allSourceSessions, scopedIds]
  );
  const mineScopedSessions = React.useMemo(
    () => repoScopedSessions.filter((s) => s.related_to_me !== false),
    [repoScopedSessions]
  );
  const effectiveOnlyMine = Boolean(onlyMine && !isDemoActive && hasResolvedAccount);
  const scopedSessions = effectiveOnlyMine ? mineScopedSessions : repoScopedSessions;
  const hiddenByOnlyMineCount = effectiveOnlyMine
    ? Math.max(0, repoScopedSessions.length - mineScopedSessions.length)
    : 0;

  const typedSessions = React.useMemo(
    () =>
      scopedSessions.filter((s) => {
        if (typeFilter === 'pr') return s.kind === 'pr';
        if (typeFilter === 'issue') return s.kind === 'issue';
        if (typeFilter === 'closed') return s.state === 'closed';
        return true;
      }),
    [scopedSessions, typeFilter]
  );

  const pendingCount = typedSessions.filter((s) => s.pending_wakeup && s.state === 'open').length;
  const unreadCount = typedSessions.filter((s) => s.unread_count > 0).length;
  const scopedUnreadSessionCount = scopedSessions.filter((s) => s.unread_count > 0).length;

  const typeCounts = React.useMemo(
    () => ({
      all: scopedSessions.length,
      pr: scopedSessions.filter((s) => s.kind === 'pr').length,
      issue: scopedSessions.filter((s) => s.kind === 'issue').length,
      closed: scopedSessions.filter((s) => s.state === 'closed').length,
    }),
    [scopedSessions]
  );

  const toggleProjectCollapsed = (projectId: string) => {
    setCollapsedProjects((prev) => ({ ...prev, [projectId]: !prev[projectId] }));
  };

  let renderedProjectCount = 0;

  return (
    <aside
      className={cn(
        'min-h-0 w-full shrink-0 flex-col border-sidebar-border bg-sidebar min-[780px]:w-[280px] min-[780px]:border-r',
        visible ? 'flex' : 'hidden'
      )}
    >
      {/* Controls */}
      <div className="shrink-0 space-y-2 border-b border-sidebar-border p-2.5">
        <div className="relative flex items-center">
          {searching ? (
            <Loader2 className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 animate-spin text-muted-foreground" />
          ) : (
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" />
          )}
          <Input
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="搜索 #编号、标题、评论..."
            className="h-8 bg-background pl-8 pr-7 text-xs"
          />
          {searchQuery.trim() && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => onSearchChange('')}
              className="absolute right-2 cursor-pointer text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {showScope && (
          <Select value={effectiveScope} onValueChange={onRepoScopeChange}>
            <SelectTrigger className="h-7 w-full bg-background px-2 text-[11px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">
                {workspaceSource !== 'conversation'
                  ? '重新选择当前会话仓库...'
                  : hasCurrent
                    ? `自动跟随: ${currentProject?.alias || currentProject?.repo}`
                    : isUnboundWorkspace
                      ? '自动跟随（未绑定，浏览全部）'
                      : '自动跟随（当前无绑定）'}
              </SelectItem>
              {projects.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {`${p.alias || p.repo}${p.isCurrentWorkspace ? ' (最近活跃)' : ''}`}
                </SelectItem>
              ))}
              <SelectItem value="all">全部仓库 ({projects.length})</SelectItem>
            </SelectContent>
          </Select>
        )}

        {isConversationPane && !isDemoActive && projects.length > 0 && !unsupportedNotice && (
          <div className="gw-pane-lock-bar flex items-center justify-between gap-1.5 rounded-md border border-sidebar-border/80 bg-background/80 px-2 py-1 text-[11px]">
            {effectiveLockedProjectId ? (
              isThisPaneOwner ? (
                <>
                  <span className="flex min-w-0 items-center gap-1.5 truncate font-medium text-foreground">
                    <span
                      className={cn(
                        'h-1.5 w-1.5 shrink-0 rounded-full',
                        wakeupEnabled ? 'bg-emerald-500' : 'bg-zinc-400'
                      )}
                    />
                    <span className="truncate">
                      {wakeupEnabled ? '本窗格接收唤醒' : '已锁仓 (总开关关)'}
                    </span>
                  </span>
                  {onTogglePaneReceive && (
                    <Button
                      variant="ghost"
                      size="xs"
                      className="h-5 shrink-0 px-1.5 text-[10.5px]"
                      onClick={() => onTogglePaneReceive(effectiveLockedProjectId, false)}
                    >
                      暂停
                    </Button>
                  )}
                </>
              ) : activeOwner ? (
                <>
                  <span
                    className="flex min-w-0 items-center gap-1.5 truncate text-amber-800 dark:text-amber-300"
                    title={`当前由窗格 ${activeOwner.paneId} 接收该仓库唤醒`}
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                    <span className="truncate">
                      其他窗格接收中 ({activeOwner.paneId.slice(0, 6)})
                    </span>
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {viewedPendingCount > 0 && (
                      <Badge variant="warning" className="h-4 px-1 text-[10px]">
                        待投 {viewedPendingCount}
                      </Badge>
                    )}
                    {onTogglePaneReceive && (
                      <Button
                        variant="outline"
                        size="xs"
                        className="h-5 shrink-0 px-1.5 text-[10.5px]"
                        onClick={() => onTogglePaneReceive(effectiveLockedProjectId, true)}
                      >
                        切到此窗格
                      </Button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400" />
                    <span className="truncate">已锁仓 (仅浏览)</span>
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    {viewedPendingCount > 0 && (
                      <Badge variant="warning" className="h-4 px-1 text-[10px]">
                        待投 {viewedPendingCount}
                      </Badge>
                    )}
                    {onTogglePaneReceive && (
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-5 shrink-0 px-1.5 text-[10.5px]"
                        onClick={() => onTogglePaneReceive(effectiveLockedProjectId, true)}
                      >
                        开启接收
                      </Button>
                    )}
                  </div>
                </>
              )
            ) : effectiveScope === 'all' ? (
              <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400" />
                <span className="truncate">全部模式仅浏览，锁单仓可唤醒</span>
              </span>
            ) : (
              <>
                <span className="flex min-w-0 items-center gap-1.5 truncate text-muted-foreground">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-zinc-400" />
                  {isUnboundWorkspace ? (
                    <span id="gw-unbound-workspace-hint" className="truncate">
                      当前会话无工作区 (仅浏览)
                    </span>
                  ) : (
                    <span className="truncate">未锁仓 (仅浏览)</span>
                  )}
                </span>
                {lockQuickTarget && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="h-5 shrink-0 px-1.5 text-[10.5px]"
                    onClick={() => onRepoScopeChange(lockQuickTarget.id)}
                  >
                    锁定
                  </Button>
                )}
              </>
            )}
          </div>
        )}

        {showQuickBindBar &&
          isConversationPane &&
          !isDemoActive &&
          projects.length > 0 &&
          !effectiveLockedProjectId &&
          effectiveScope === 'auto' &&
          workspaceSource !== 'conversation' &&
          !unsupportedNotice && (
            <div
              id="gw-quick-bind-bar"
              className="space-y-1.5 rounded-md border border-dashed border-sidebar-border bg-muted/40 px-2 py-1.5 text-[11px]"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="truncate font-medium text-foreground">
                  未自动识别当前项目，点选本窗格仓库
                </span>
                {onDismissQuickBind && (
                  <button
                    type="button"
                    aria-label="本次仅浏览"
                    title="仅浏览本次"
                    onClick={onDismissQuickBind}
                    className="cursor-pointer text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {projects.slice(0, 4).map((p) => (
                  <Button
                    key={p.id}
                    type="button"
                    variant="outline"
                    size="xs"
                    className="h-5 max-w-[130px] truncate px-1.5 font-mono text-[10.5px]"
                    onClick={() => onRepoScopeChange(p.id)}
                  >
                    {p.alias || p.repo}
                  </Button>
                ))}
                {onOpenRepoPicker && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-5 px-1.5 text-[10.5px]"
                    onClick={() => onOpenRepoPicker('github')}
                  >
                    + 其他仓库
                  </Button>
                )}
                {projects.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-5 px-1.5 text-[10.5px] text-muted-foreground"
                    onClick={() => onRepoScopeChange('all')}
                  >
                    全部浏览
                  </Button>
                )}
              </div>
            </div>
          )}

        {!isDemoActive && scopedProjects.length > 0 && onToggleOnlyMine && (
          <div
            id="gw-only-mine-bar"
            className="flex items-center justify-between gap-2 rounded-md border bg-muted/35 px-2 py-1 text-[11px]"
          >
            {hasResolvedAccount ? (
              <>
                <span className="flex min-w-0 items-center gap-1.5 truncate text-foreground/85">
                  <UserCheck className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="truncate font-medium">
                    {onlyMine
                      ? `与我相关${resolvedAccountLabel ? ` (${resolvedAccountLabel})` : ''}`
                      : '全部成员条目'}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {onlyMine
                      ? `${mineScopedSessions.length}/${repoScopedSessions.length}`
                      : String(repoScopedSessions.length)}
                  </span>
                </span>
                <Button
                  id="gw-only-mine-toggle"
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-5 shrink-0 px-1.5 text-[10.5px] font-medium"
                  onClick={() => onToggleOnlyMine(!onlyMine)}
                >
                  {onlyMine ? '看全部' : '仅看我的'}
                </Button>
              </>
            ) : (
              <span className="truncate text-muted-foreground">
                未检测到 git / gh 账号，暂显示全部
              </span>
            )}
          </div>
        )}

        {/* Single-row Filter Bar */}
        <div className="flex items-center justify-between gap-1.5">
          <Tabs
            value={filterChip}
            onValueChange={(v) => onFilterChipChange(v as 'all' | 'pending' | 'unread')}
            className="min-w-0 flex-1"
          >
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="all" className="px-1.5 text-[11px]">
                全部
              </TabsTrigger>
              <TabsTrigger value="pending" className="px-1.5 text-[11px]">
                {pendingCount > 0 ? `待处理 ${pendingCount}` : '待处理'}
              </TabsTrigger>
              <TabsTrigger value="unread" className="px-1.5 text-[11px]">
                {unreadCount > 0 ? `未读 ${unreadCount}` : '未读'}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          <Select
            value={typeFilter}
            onValueChange={(v) => onTypeFilterChange(v as 'all' | 'pr' | 'issue' | 'closed')}
          >
            <SelectTrigger className="h-7 w-auto min-w-[78px] shrink-0 px-2 text-[11px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              <SelectItem value="all">
                {typeCounts.all > 0 ? `全部 (${typeCounts.all})` : '全部'}
              </SelectItem>
              <SelectItem value="pr">PR ({typeCounts.pr})</SelectItem>
              <SelectItem value="issue">Issue ({typeCounts.issue})</SelectItem>
              <SelectItem value="closed">已关闭 ({typeCounts.closed})</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {filterChip === 'unread' && scopedUnreadSessionCount > 0 && onMarkAllRead && (
          <div className="flex items-center justify-between gap-2 rounded-md bg-muted/45 px-2 py-1 text-[11px]">
            <span className="text-muted-foreground">共 {scopedUnreadSessionCount} 条未读会话</span>
            <Button
              variant="ghost"
              size="xs"
              className="h-5 px-1.5 text-[11px] font-medium"
              disabled={markingAllRead}
              onClick={() => onMarkAllRead(null)}
            >
              <CheckCheck className="h-3 w-3" />
              {markingAllRead ? '处理中...' : '全部标为已读'}
            </Button>
          </div>
        )}
      </div>

      {/* Session Groups */}
      <div className="flex-1 overflow-y-auto px-1.5 pb-4 pt-1.5">
        {projects.length === 0 ? (
          inlineRepoPicker ?? (
            <div className="m-1.5 space-y-2.5 rounded-xl border bg-background p-3.5">
              <div className="text-[13px] font-semibold text-foreground">开始监控 GitHub 仓库</div>
              <p className="text-[11.5px] leading-relaxed text-muted-foreground">
                可扫描本地代码目录、手动输入仓库，或导入旧版配置。首次接入默认只建基线且关闭自动唤醒。
              </p>
              <div className="flex flex-col gap-1.5">
                <Button size="sm" onClick={onScanWorkspace}>
                  扫描当前工作区或本地文件夹
                </Button>
                <Button variant="outline" size="sm" onClick={onAddManualRepo}>
                  手动添加仓库 (owner/repo)
                </Button>
                {hasLegacyWakeAgents && (
                  <Button variant="outline" size="sm" onClick={onOpenLegacyImport}>
                    从 ~/.wake-agent 导入 ({legacyWakeAgentIds.join(', ')})
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={onRestoreDemo}>
                  查看示例数据 (Demo)
                </Button>
              </div>
            </div>
          )
        ) : scopedProjects.length === 0 && unsupportedNotice ? (
          <div className="m-1.5 space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/8 p-3 text-xs">
            <div className="font-semibold text-amber-800 dark:text-amber-300">
              {unsupportedNotice.title}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {unsupportedNotice.detail}
            </p>
            {unsupportedNotice.paths.length > 0 && (
              <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                {unsupportedNotice.paths.join(' | ')}
              </div>
            )}
            <Button
              variant="outline"
              size="sm"
              className="w-full"
              onClick={() => onRepoScopeChange('all')}
            >
              查看全部 GitHub 仓库 ({projects.length})
            </Button>
          </div>
        ) : (
          scopedProjects.map((proj) => {
            const projSessions = filteredSessions
              .filter((s) => s.project_id === proj.id)
              .sort(
                (a, b) =>
                  Number(b.last_event_at || 0) - Number(a.last_event_at || 0) ||
                  Number(b.number || 0) - Number(a.number || 0)
              );
            if (
              (searchQuery.trim() || filterChip !== 'all' || typeFilter !== 'all') &&
              projSessions.length === 0
            ) {
              return null;
            }
            renderedProjectCount += 1;
            const isOpen = !collapsedProjects[proj.id];
            const allProj = scopedSessions.filter((s) => s.project_id === proj.id);
            const repoProjTotal = repoScopedSessions.filter((s) => s.project_id === proj.id).length;
            const projUnread = allProj.reduce((acc, s) => acc + (s.unread_count || 0), 0);
            const projPending = allProj.filter((s) => s.pending_wakeup && s.state === 'open').length;
            const hbStatus = proj.heartbeatHealth?.status;

            return (
              <Collapsible
                key={proj.id}
                open={isOpen}
                onOpenChange={() => toggleProjectCollapsed(proj.id)}
                className="mb-1.5"
              >
                <div className="group/proj sticky top-0 z-10 flex h-8 items-center justify-between gap-1.5 rounded-md bg-sidebar/95 px-2 backdrop-blur-xs">
                  <CollapsibleTrigger asChild>
                    <button
                      type="button"
                      title={`${proj.repo} | 代号: ${proj.agentId || proj.resolvedLogin || '自动'}`}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                    >
                      <ChevronRight
                        className={cn(
                          'h-3 w-3 shrink-0 text-muted-foreground transition-transform',
                          isOpen && 'rotate-90'
                        )}
                      />
                      <span className="truncate text-[11.5px] font-semibold text-muted-foreground group-hover/proj:text-foreground">
                        {proj.alias || proj.repo}
                      </span>
                      {proj.isCurrentWorkspace && (
                        <Badge variant="info" className="h-4 px-1 text-[10px]">
                          当前
                        </Badge>
                      )}
                      {hbStatus && hbStatus !== 'gray' && (
                        <span
                          className={cn(
                            'h-1.5 w-1.5 shrink-0 rounded-full',
                            hbStatus === 'green' ? 'bg-emerald-500' : 'bg-amber-500'
                          )}
                          title={`心跳灯: ${proj.heartbeatHealth?.label || ''}`}
                        />
                      )}
                    </button>
                  </CollapsibleTrigger>

                  <div className="flex shrink-0 items-center gap-1">
                    <div className="hidden items-center gap-0.5 group-hover/proj:inline-flex">
                      {projUnread > 0 && onMarkAllRead && (
                        <Button
                          variant="ghost"
                          size="xs"
                          className="h-5 w-5 p-0 text-muted-foreground"
                          title={`将 ${proj.alias || proj.repo} 全部标为已读`}
                          disabled={markingAllRead}
                          onClick={() => onMarkAllRead(proj)}
                        >
                          <CheckCheck className="h-3 w-3" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-5 w-5 p-0 text-muted-foreground"
                        title="立即同步"
                        onClick={() => onSyncProject(proj)}
                      >
                        <RefreshCw className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="h-5 w-5 p-0 text-muted-foreground"
                        title="项目配置"
                        onClick={() => onConfigureProject(proj)}
                      >
                        <Settings2 className="h-3 w-3" />
                      </Button>
                    </div>
                    <span
                      className={cn(
                        'text-[11px] font-semibold tabular-nums',
                        projUnread > 0 ? 'text-blue-600 dark:text-blue-400' : 'text-muted-foreground'
                      )}
                    >
                      {projUnread > 0 ? projUnread : projPending || projSessions.length}
                    </span>
                  </div>
                </div>

                <CollapsibleContent className="space-y-0.5 pt-0.5">
                  {projSessions.length === 0 ? (
                    effectiveOnlyMine && repoProjTotal > 0 ? (
                      <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                        <span>
                          暂无与{resolvedAccountLabel ? ` ${resolvedAccountLabel} ` : '当前账号'}
                          相关的条目（共 {repoProjTotal} 条）
                        </span>
                        {onToggleOnlyMine && (
                          <Button
                            type="button"
                            variant="link"
                            size="xs"
                            className="ml-1 h-auto px-1 py-0 text-[11px]"
                            onClick={() => onToggleOnlyMine(false)}
                          >
                            查看全部
                          </Button>
                        )}
                      </div>
                    ) : (
                      <div className="px-3 py-4 text-center text-xs text-muted-foreground">
                        暂无缓存条目，点击同步拉取仓库动态
                      </div>
                    )
                  ) : (
                    projSessions.map((s) => {
                      const active = activeSessionKey === s.session_key;
                      const parsed = parseMessageIdentity({
                        authorLogin: s.last_actor || '',
                        body: s.last_preview || '',
                        projectAgentId:
                          proj.agentId || proj.effectiveAgentId || proj.resolvedLogin || '',
                      });
                      const speakerText =
                        parsed.displayName && parsed.displayName !== 'unknown'
                          ? parsed.recipient
                            ? `${parsed.displayName} → ${parsed.recipient}`
                            : parsed.displayName
                          : '';
                      const previewText =
                        parsed.summary || stripHtmlAndMarkdownToPlain(s.last_preview || '', 72);
                      const showActionBadge =
                        Boolean(s.pending_wakeup && s.state === 'open') &&
                        Boolean(s.pending_action && s.pending_action !== '新评论');

                      return (
                        <div
                          key={s.session_key}
                          role="button"
                          tabIndex={0}
                          onClick={() => onSelectSession(s.session_key)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectSession(s.session_key);
                            }
                          }}
                          className={cn(
                            'group/row relative flex cursor-pointer items-start gap-2 rounded-lg px-2.5 py-2 transition-colors',
                            active
                              ? 'bg-background shadow-xs ring-1 ring-border'
                              : 'hover:bg-accent/70',
                            s.muted && 'opacity-50'
                          )}
                        >
                          <div className="flex w-4 shrink-0 flex-col items-center gap-1 pt-0.5">
                            <SessionKindIcon session={s} />
                            {s.unread_count > 0 && (
                              <span className="h-1.5 w-1.5 rounded-full bg-blue-600 dark:bg-blue-400" />
                            )}
                          </div>

                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex items-baseline justify-between gap-1.5">
                              <span
                                className={cn(
                                  'min-w-0 flex-1 truncate text-[12.5px] text-foreground',
                                  s.unread_count > 0 ? 'font-semibold' : 'font-medium'
                                )}
                              >
                                {searchQuery.trim()
                                  ? highlightPlainText(s.title, searchQuery, `sb-t-${s.session_key}`)
                                  : s.title}
                              </span>
                              <span className="shrink-0 text-[10.5px] tabular-nums text-muted-foreground">
                                {formatShortRelativeTime(s.last_event_at)}
                              </span>
                            </div>

                            <div className="flex items-center justify-between gap-1.5">
                              <div className="flex min-w-0 flex-1 items-center gap-1 text-[11px]">
                                {s.pinned && (
                                  <Pin className="h-2.5 w-2.5 shrink-0 text-foreground" />
                                )}
                                <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
                                  #{s.number}
                                </span>
                                {speakerText && (
                                  <span className="shrink-0 font-semibold text-foreground/75">
                                    {speakerText}
                                  </span>
                                )}
                                <span className="truncate text-muted-foreground">
                                  {searchQuery.trim()
                                    ? highlightPlainText(previewText, searchQuery, `sb-p-${s.session_key}`)
                                    : previewText}
                                </span>
                              </div>

                              <div className="flex shrink-0 items-center gap-1">
                                {showActionBadge && (
                                  <Badge
                                    variant={
                                      s.pending_action === 'CI 失败'
                                        ? 'destructive'
                                        : s.pending_action === '评审'
                                          ? 'info'
                                          : 'warning'
                                    }
                                    className="h-4 rounded px-1 text-[10px]"
                                  >
                                    {s.pending_action}
                                  </Badge>
                                )}
                                {s.bound_conversation_id && (
                                  <Link2
                                    className="h-3 w-3 text-emerald-600 dark:text-emerald-400"
                                    aria-label={`已关联会话 ${s.bound_conversation_id}`}
                                  />
                                )}
                              </div>
                            </div>

                            {Boolean(
                              searchQuery.trim() &&
                                s.match_snippet &&
                                (s.match_source === 'comment' || s.match_source === 'body')
                            ) && (
                              <div className="gw-search-snippet mt-0.5 line-clamp-2 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] leading-snug text-foreground/85">
                                <span className="mr-1 font-medium text-amber-700 dark:text-amber-300">
                                  {s.match_source === 'body' ? '[正文]' : '[评论]'}
                                  {s.match_source === 'comment' && s.match_author
                                    ? ` ${s.match_author}`
                                    : ''}
                                  {(s.match_count || 0) > 1 ? ` (${s.match_count} 处)` : ''}
                                </span>
                                {highlightPlainText(
                                  s.match_snippet || '',
                                  searchQuery,
                                  `sb-s-${s.session_key}`
                                )}
                              </div>
                            )}
                          </div>

                          {/* Floating Hover Actions */}
                          <div className="absolute right-1.5 top-1 hidden items-center gap-0.5 rounded-md border bg-background px-1 py-0.5 shadow-xs group-hover/row:inline-flex">
                            <button
                              type="button"
                              title={s.pinned ? '取消置顶' : '置顶'}
                              className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                              onClick={(e) => {
                                e.stopPropagation();
                                onTogglePin(s);
                              }}
                            >
                              <Pin className={cn('h-3 w-3', s.pinned && 'text-foreground')} />
                            </button>
                            <button
                              type="button"
                              title={s.unread_count > 0 ? '标为已读' : '标为未读'}
                              className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleRead(s);
                              }}
                            >
                              {s.unread_count > 0 ? (
                                <MailOpen className="h-3 w-3" />
                              ) : (
                                <Mail className="h-3 w-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              title={s.muted ? '解除静音' : '静音自动唤醒'}
                              className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleMute(s);
                              }}
                            >
                              <BellOff className={cn('h-3 w-3', s.muted && 'text-amber-600')} />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </CollapsibleContent>
              </Collapsible>
            );
          })
        )}

        {projects.length > 0 && renderedProjectCount === 0 && (
          <div className="px-4 py-8 text-center text-xs text-muted-foreground">
            {searchQuery.trim() && hiddenByOnlyMineCount > 0 ? (
              <div className="space-y-1.5">
                <p>与当前账号相关的条目暂无命中（另有 {hiddenByOnlyMineCount} 条其他成员命中结果）</p>
                {onToggleOnlyMine && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => onToggleOnlyMine(false)}
                  >
                    查看全部成员结果
                  </Button>
                )}
              </div>
            ) : (
              '没有匹配的 Issue 或 PR'
            )}
          </div>
        )}

        {searchQuery.trim() && renderedProjectCount > 0 && hiddenByOnlyMineCount > 0 && (
          <div className="mt-1 flex items-center justify-between gap-2 rounded-md border border-dashed bg-muted/25 px-2.5 py-1.5 text-[11px] text-muted-foreground">
            <span className="truncate">另有 {hiddenByOnlyMineCount} 条其他成员命中结果</span>
            {onToggleOnlyMine && (
              <button
                type="button"
                className="shrink-0 cursor-pointer font-medium text-primary hover:underline"
                onClick={() => onToggleOnlyMine(false)}
              >
                查看全部
              </button>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
