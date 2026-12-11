import * as React from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  FolderOpen,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Unlock,
  X,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatShortRelativeTime } from '@/lib/time';
import type {
  GhAuthInfo,
  GitHubAccessibleRepo,
  PaneWakeupOwner,
  ProjectConfig,
  RepoCatalogPayload,
} from '@/lib/types';
import { cn } from '@/lib/utils';

export type RepoPickerTab = 'github' | 'local' | 'configured';
export type RepoPickAccessMode = 'lock_wakeup' | 'read_only';

export interface RepoPickSelection {
  repo: string;
  existingProjectId?: string;
  suggestedCwd?: string;
  accessMode: RepoPickAccessMode;
  takeOver: boolean;
}

export interface RepoCatalogState {
  loaded: boolean;
  loading: boolean;
  authRequired: boolean;
  ghAuth?: GhAuthInfo | null;
  repos: GitHubAccessibleRepo[];
  total: number;
  error?: string;
  transient?: boolean;
  platform?: string;
}

const GH_OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/;
const GH_REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;

function validateOwnerRepoParts(ownerRaw = '', repoRaw = ''): string {
  const owner = String(ownerRaw || '').trim();
  const repo = String(repoRaw || '').trim().replace(/\.git$/i, '');
  if (!owner || !repo || repo === '.' || repo === '..') return '';
  if (!GH_OWNER_RE.test(owner) || !GH_REPO_RE.test(repo)) return '';
  return `${owner}/${repo}`;
}

export function parseGitHubRepoInputClient(raw = ''): string {
  const input = String(raw || '').trim();
  if (!input || /\s/.test(input)) return '';

  const scpMatch = input.match(/^git@([^:]+):(.+)$/i);
  if (scpMatch) {
    if (scpMatch[1].toLowerCase() !== 'github.com') return '';
    const segs = scpMatch[2].replace(/^\/+/, '').split('/').filter(Boolean);
    return segs.length >= 2 ? validateOwnerRepoParts(segs[0], segs[1]) : '';
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input)) {
    try {
      const u = new URL(input);
      if (u.hostname.toLowerCase() !== 'github.com') return '';
      const segs = u.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      return segs.length >= 2 ? validateOwnerRepoParts(segs[0], segs[1]) : '';
    } catch {
      return '';
    }
  }

  const trimmed = input.replace(/^\/+/, '');
  const segs = trimmed.split('/').filter(Boolean);
  if (segs.length < 2) return '';
  if (segs[0].toLowerCase() === 'github.com') {
    return segs.length >= 3 ? validateOwnerRepoParts(segs[1], segs[2]) : '';
  }
  if (segs[0].includes('.')) return '';
  if (segs.length > 2) return '';
  return validateOwnerRepoParts(segs[0], segs[1]);
}

export interface RepoPickerProps {
  mode: 'inline' | 'sheet' | 'gate';
  tab: RepoPickerTab;
  onTabChange: (tab: RepoPickerTab) => void;
  projects: ProjectConfig[];
  ghAuth: GhAuthInfo | null;
  catalog: RepoCatalogState;
  paneId: string;
  isConversationPane: boolean;
  paneWakeupOwners: Record<string, PaneWakeupOwner>;
  pickingFolder: boolean;
  folderPickSupported?: boolean;
  hasLegacyWakeAgents?: boolean;
  legacyWakeAgentIds?: string[];
  onLoadGitHubRepos: (opts?: { query?: string; force?: boolean }) => Promise<void>;
  onRefreshAuthAndLoad: () => Promise<void>;
  onPickLocalFolder: () => Promise<string>;
  onScanWorkspacePath: (scanPath?: string) => Promise<boolean>;
  onConfirmSelection: (sel: RepoPickSelection) => Promise<void>;
  onOpenExternalUrl: (url: string) => void;
  onCopyText: (text: string, msg?: string) => void;
  onOpenLegacyImport?: () => void;
  onRestoreDemo?: () => Promise<void>;
  onOpenAdvancedForm?: () => void;
  onBrowseAll?: () => void;
}

export function RepoPickerContent({
  mode,
  tab,
  onTabChange,
  projects,
  ghAuth,
  catalog,
  paneId,
  isConversationPane,
  paneWakeupOwners,
  pickingFolder,
  folderPickSupported = true,
  hasLegacyWakeAgents = false,
  legacyWakeAgentIds = [],
  onLoadGitHubRepos,
  onRefreshAuthAndLoad,
  onPickLocalFolder,
  onScanWorkspacePath,
  onConfirmSelection,
  onOpenExternalUrl,
  onCopyText,
  onOpenLegacyImport,
  onRestoreDemo,
  onOpenAdvancedForm,
  onBrowseAll,
}: RepoPickerProps) {
  const realProjects = React.useMemo(() => projects.filter((p) => !p.isDemo), [projects]);
  const [searchText, setSearchText] = React.useState('');
  const [selectedRepo, setSelectedRepo] = React.useState('');
  const [selectedProjectId, setSelectedProjectId] = React.useState('');
  const [selectedCwd, setSelectedCwd] = React.useState('');
  const [accessMode, setAccessMode] = React.useState<RepoPickAccessMode>(
    isConversationPane ? 'lock_wakeup' : 'read_only'
  );
  const [takeOver, setTakeOver] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [localPath, setLocalPath] = React.useState('');
  const [scanningLocal, setScanningLocal] = React.useState(false);

  React.useEffect(() => {
    if (!isConversationPane) {
      setAccessMode('read_only');
    }
  }, [isConversationPane]);

  const effectiveTab: RepoPickerTab =
    tab === 'configured' && realProjects.length === 0 ? 'github' : tab;

  const projectByRepo = React.useMemo(() => {
    const map = new Map<string, ProjectConfig>();
    for (const p of realProjects) {
      const k = String(p.repo || '').toLowerCase();
      if (k && !map.has(k)) map.set(k, p);
    }
    return map;
  }, [realProjects]);

  const pastedRepo = React.useMemo(() => parseGitHubRepoInputClient(searchText), [searchText]);

  const filteredRepos = React.useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const list = catalog.repos || [];
    if (!q) return list;
    return list.filter(
      (r) =>
        r.repo.toLowerCase().includes(q) ||
        r.owner.toLowerCase().includes(q) ||
        (r.description || '').toLowerCase().includes(q)
    );
  }, [catalog.repos, searchText]);

  const pastedMatchesLoaded = Boolean(
    pastedRepo &&
      (catalog.repos || []).some((r) => r.repo.toLowerCase() === pastedRepo.toLowerCase())
  );

  // Auto-select exact pasted repository when not yet selected or typing a direct slug/URL
  React.useEffect(() => {
    if (!pastedRepo) return;
    const matchedProj = projectByRepo.get(pastedRepo.toLowerCase());
    setSelectedRepo(pastedRepo);
    setSelectedProjectId(matchedProj?.id || '');
    setSelectedCwd(matchedProj?.cwd || '');
    setTakeOver(false);
  }, [pastedRepo, projectByRepo]);

  const activeCatalogAuth = catalog.ghAuth || ghAuth;
  const authReady = Boolean(activeCatalogAuth?.ok && !catalog.authRequired);

  const selectedProject = React.useMemo(() => {
    if (selectedProjectId) {
      return realProjects.find((p) => p.id === selectedProjectId) || null;
    }
    if (selectedRepo) {
      return projectByRepo.get(selectedRepo.toLowerCase()) || null;
    }
    return null;
  }, [projectByRepo, realProjects, selectedProjectId, selectedRepo]);

  const otherOwner = React.useMemo(() => {
    if (!selectedProject?.id) return null;
    const owner = paneWakeupOwners[selectedProject.id];
    if (!owner || (paneId && owner.paneId === paneId)) return null;
    return owner;
  }, [paneId, paneWakeupOwners, selectedProject]);

  const handleSelectCatalogRepo = (r: GitHubAccessibleRepo) => {
    const existing =
      (r.configuredProjectId
        ? realProjects.find((p) => p.id === r.configuredProjectId)
        : null) || projectByRepo.get(r.repo.toLowerCase());
    setSelectedRepo(r.repo);
    setSelectedProjectId(existing?.id || r.configuredProjectId || '');
    setSelectedCwd(existing?.cwd || r.suggestedCwd || '');
    setTakeOver(false);
    if (isConversationPane && existing && existing.wakeupEnabled === false) {
      setAccessMode('read_only');
    } else if (isConversationPane) {
      setAccessMode('lock_wakeup');
    }
  };

  const handleSelectConfiguredProject = (p: ProjectConfig) => {
    setSelectedRepo(p.repo);
    setSelectedProjectId(p.id);
    setSelectedCwd(p.cwd || '');
    setTakeOver(false);
    if (isConversationPane) {
      setAccessMode(p.wakeupEnabled === false ? 'read_only' : 'lock_wakeup');
    }
  };

  const handleConfirm = async () => {
    if (!selectedRepo || submitting) return;
    setSubmitting(true);
    try {
      await onConfirmSelection({
        repo: selectedRepo,
        existingProjectId: selectedProject?.id || selectedProjectId || undefined,
        suggestedCwd: selectedCwd || undefined,
        accessMode: isConversationPane ? accessMode : 'read_only',
        takeOver: Boolean(isConversationPane && accessMode === 'lock_wakeup' && otherOwner && takeOver),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleScanLocal = async (targetPath?: string) => {
    setScanningLocal(true);
    try {
      await onScanWorkspacePath(targetPath);
    } finally {
      setScanningLocal(false);
    }
  };

  const handleChooseFolder = async () => {
    const picked = await onPickLocalFolder();
    if (picked) {
      setLocalPath(picked);
      await handleScanLocal(picked);
    }
  };

  const confirmLabel = React.useMemo(() => {
    const effectiveMode = isConversationPane ? accessMode : 'read_only';
    if (!selectedProject) {
      return effectiveMode === 'lock_wakeup' ? '授权并锁定打开' : '授权只读查看';
    }
    return effectiveMode === 'lock_wakeup' ? '锁定并打开' : '只读打开';
  }, [accessMode, isConversationPane, selectedProject]);

  return (
    <div
      className={cn(
        'space-y-3',
        mode === 'inline' && 'm-1.5 rounded-xl border bg-background p-3.5',
        mode === 'gate' && 'rounded-xl border bg-background p-4 shadow-sm'
      )}
    >
      {(mode === 'inline' || mode === 'gate') && (
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-foreground">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <span>
              {mode === 'gate' ? '为当前会话选择 GitHub 仓库' : '选择要查看与授权的 GitHub 仓库'}
            </span>
          </div>
          <p className="text-[11.5px] leading-relaxed text-muted-foreground">
            {mode === 'gate'
              ? '不同会话的侧栏视图与唤醒相互独立。请先选择或授权本会话对应的仓库，确认后才会加载其 Issue / PR。'
              : '未关联到当前本地仓库。你可以只授权查看指定仓库，首次同步仅建基线，不触发历史唤醒。'}
          </p>
        </div>
      )}

      {mode === 'gate' && realProjects.length > 0 && (
        <div className="space-y-1.5 rounded-lg border bg-muted/20 p-2.5">
          <div className="text-[11px] font-medium text-muted-foreground">
            已授权仓库（点选即用）
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {realProjects.map((p) => {
              const isSelected =
                selectedProject?.id === p.id ||
                selectedRepo.toLowerCase() === p.repo.toLowerCase();
              const owner = paneWakeupOwners[p.id];
              const ownedHere = Boolean(owner && paneId && owner.paneId === paneId);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSelectConfiguredProject(p)}
                  className={cn(
                    'flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors',
                    isSelected
                      ? 'border-primary/70 bg-primary/8'
                      : 'bg-background hover:bg-muted/50'
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="truncate text-xs font-medium text-foreground">
                      {p.alias || p.repo}
                    </div>
                    <div className="truncate font-mono text-[10.5px] text-muted-foreground">
                      {p.repo}
                    </div>
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <Badge variant="outline" className="h-4 px-1 text-[10px]">
                        {p.wakeupEnabled === false ? '仅只读' : '可唤醒'}
                      </Badge>
                      {ownedHere && (
                        <Badge variant="info" className="h-4 px-1 text-[10px]">
                          本窗格接收中
                        </Badge>
                      )}
                      {owner && !ownedHere && (
                        <Badge variant="warning" className="h-4 px-1 text-[10px]">
                          其他窗格接收中
                        </Badge>
                      )}
                    </div>
                  </div>
                  <span
                    className={cn(
                      'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                      isSelected
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-muted-foreground/40'
                    )}
                  >
                    {isSelected && <Check className="h-2.5 w-2.5" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <Tabs
        value={effectiveTab}
        onValueChange={(v) => onTabChange(v as RepoPickerTab)}
        className="w-full"
      >
        <TabsList className="grid w-full grid-flow-col auto-cols-fr">
          <TabsTrigger value="github">GitHub 账号仓库</TabsTrigger>
          <TabsTrigger value="local">本地文件夹</TabsTrigger>
          {realProjects.length > 0 && (
            <TabsTrigger value="configured">已监控 ({realProjects.length})</TabsTrigger>
          )}
        </TabsList>

        <TabsContent value="github" className="mt-2.5 space-y-2.5">
          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="搜索仓库名，或直接粘贴 owner/repo / GitHub 链接..."
              className="h-8 bg-background pl-8 pr-7 text-xs"
            />
            {searchText && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setSearchText('')}
                className="absolute right-2 cursor-pointer text-muted-foreground hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {pastedRepo && !pastedMatchesLoaded && (
            <button
              type="button"
              onClick={() => {
                const matched = projectByRepo.get(pastedRepo.toLowerCase());
                setSelectedRepo(pastedRepo);
                setSelectedProjectId(matched?.id || '');
                setSelectedCwd(matched?.cwd || '');
                setTakeOver(false);
              }}
              className={cn(
                'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors',
                selectedRepo.toLowerCase() === pastedRepo.toLowerCase()
                  ? 'border-primary/60 bg-primary/8'
                  : 'bg-muted/30 hover:bg-muted/60'
              )}
            >
              <div className="flex min-w-0 items-center gap-2">
                <Plus className="h-3.5 w-3.5 shrink-0 text-primary" />
                <span className="truncate font-mono font-medium">
                  直接使用仓库: {pastedRepo}
                </span>
              </div>
              <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[10px]">
                {projectByRepo.has(pastedRepo.toLowerCase()) ? '已接入' : '直接添加'}
              </Badge>
            </button>
          )}

          {!authReady ? (
            <div className="space-y-2.5 rounded-lg border bg-muted/25 p-3 text-xs">
              <div className="flex items-start gap-2">
                <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="space-y-1">
                  <div className="font-medium text-foreground">
                    尚未检测到已登录的 gh CLI 账号
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {activeCatalogAuth?.summary ||
                      '你可以先用 gh 登录，或直接创建仅限单个仓库最小权限的 Fine-grained PAT；也可以在上方输入框直接粘贴公开仓库地址。'}
                  </p>
                </div>
              </div>

              <div className="space-y-1.5 rounded-md border bg-background p-2.5">
                <div className="text-[11px] font-medium text-foreground">
                  方式 1（快速）：本地浏览器设备码登录 gh CLI
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <code className="rounded bg-muted px-2 py-1 font-mono text-[11px]">
                    gh auth login -w
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => onCopyText('gh auth login -w', '已复制登录命令，请在终端运行')}
                  >
                    <Copy className="h-3 w-3" />
                    复制命令
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    disabled={catalog.loading}
                    onClick={() => void onRefreshAuthAndLoad()}
                  >
                    {catalog.loading ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3 w-3" />
                    )}
                    已完成，重新检测
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5 rounded-md border bg-background p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-foreground">
                    方式 2（单仓最小权限）：创建 Fine-grained PAT
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() =>
                      onOpenExternalUrl('https://github.com/settings/personal-access-tokens/new')
                    }
                  >
                    <ExternalLink className="h-3 w-3" />
                    创建单仓 PAT
                  </Button>
                </div>
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  在 GitHub 中选择 Only select repositories 仅勾选目标单个仓库，权限按需开启
                  Issues (Read)、Pull requests (Read)、Actions (Read)；如需在侧栏发评论再加 Write。配置为环境变量{' '}
                  <code className="font-mono">GITHUB_TOKEN</code> 后点击「已完成，重新检测」。
                </p>
              </div>
            </div>
          ) : !catalog.loaded && !catalog.loading ? (
            <div className="space-y-2.5 rounded-lg border border-dashed bg-muted/20 p-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>已检测到 GitHub 账号 @{activeCatalogAuth?.userLogin}</span>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    点击授权后，插件仅通过本地 gh CLI 只读拉取你可访问的仓库名称列表供选择，不会私自拉取或同步未选中的仓库。
                  </p>
                </div>
              </div>
              <Button
                id="gw-authorize-repo-list-btn"
                type="button"
                size="sm"
                className="w-full"
                onClick={() => void onLoadGitHubRepos({ query: '', force: false })}
              >
                授权读取仓库列表
              </Button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 px-0.5 text-[11px] text-muted-foreground">
                <span className="truncate font-medium">
                  GitHub 账号: @{activeCatalogAuth?.userLogin || '已登录'} ({filteredRepos.length})
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-5 px-1.5 text-[11px]"
                  disabled={catalog.loading}
                  onClick={() => void onLoadGitHubRepos({ query: '', force: true })}
                >
                  <RefreshCw className={cn('h-3 w-3', catalog.loading && 'animate-spin')} />
                  刷新列表
                </Button>
              </div>

              {catalog.loading ? (
                <div className="flex items-center justify-center gap-2 rounded-lg border py-6 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>正在读取可见 GitHub 仓库列表...</span>
                </div>
              ) : catalog.error ? (
                <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-500/8 p-2.5 text-xs">
                  <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="break-words">{catalog.error}</span>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void onLoadGitHubRepos({ query: '', force: true })}
                  >
                    重试读取
                  </Button>
                </div>
              ) : filteredRepos.length === 0 ? (
                <div className="rounded-lg border py-5 text-center text-xs text-muted-foreground">
                  {searchText.trim()
                    ? '未匹配到仓库，可直接粘贴 owner/repo 或 GitHub 仓库 URL 添加'
                    : '未获取到可访问仓库'}
                </div>
              ) : (
                <div
                  className={cn(
                    'space-y-1 overflow-y-auto pr-0.5',
                    mode === 'inline' ? 'max-h-[210px]' : 'max-h-[290px]'
                  )}
                >
                  {filteredRepos.map((r) => {
                    const isSelected = selectedRepo.toLowerCase() === r.repo.toLowerCase();
                    const existing =
                      (r.configuredProjectId
                        ? realProjects.find((p) => p.id === r.configuredProjectId)
                        : null) || projectByRepo.get(r.repo.toLowerCase());
                    const pushedLabel = formatShortRelativeTime(r.pushedAt);
                    return (
                      <button
                        key={r.repo}
                        type="button"
                        onClick={() => handleSelectCatalogRepo(r)}
                        className={cn(
                          'flex w-full cursor-pointer items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors',
                          isSelected
                            ? 'border-primary/70 bg-primary/8'
                            : 'bg-background hover:bg-muted/50'
                        )}
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate font-mono text-xs font-medium text-foreground">
                              {r.repo}
                            </span>
                            <Badge variant="outline" className="h-4 px-1 text-[10px]">
                              {r.isPrivate ? 'Private' : 'Public'}
                            </Badge>
                            {existing && (
                              <Badge variant="info" className="h-4 px-1 text-[10px]">
                                已接入
                              </Badge>
                            )}
                            {!existing && r.suggestedCwd && (
                              <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                                本机匹配
                              </Badge>
                            )}
                            {r.archived && (
                              <Badge variant="outline" className="h-4 px-1 text-[10px] opacity-70">
                                已归档
                              </Badge>
                            )}
                          </div>
                          {r.description && (
                            <p className="truncate text-[11px] text-muted-foreground">
                              {r.description}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5 pt-0.5 text-[10.5px] text-muted-foreground">
                          {pushedLabel && <span>{pushedLabel}</span>}
                          <span
                            className={cn(
                              'flex h-4 w-4 items-center justify-center rounded-full border',
                              isSelected
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-muted-foreground/40'
                            )}
                          >
                            {isSelected && <Check className="h-2.5 w-2.5" />}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </TabsContent>

        <TabsContent value="local" className="mt-2.5 space-y-2.5">
          <div className="space-y-2 rounded-lg border bg-muted/20 p-3 text-xs">
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              仅以只读方式解析目录或下一级子目录中的 <code className="font-mono">git origin</code>{' '}
              远程地址，自动匹配 GitHub 仓库与本机 git 账号身份。
            </p>
            <div className="flex flex-wrap items-center gap-1.5">
              {folderPickSupported !== false && (
                <Button
                  id="gw-pick-local-folder-btn"
                  type="button"
                  size="sm"
                  disabled={pickingFolder || scanningLocal}
                  onClick={() => void handleChooseFolder()}
                >
                  {pickingFolder ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <FolderOpen className="h-3.5 w-3.5" />
                  )}
                  选择本地文件夹
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={scanningLocal}
                onClick={() => void handleScanLocal(undefined)}
              >
                <RefreshCw className={cn('h-3.5 w-3.5', scanningLocal && 'animate-spin')} />
                重新探测当前工作区
              </Button>
            </div>
            <div className="flex items-center gap-1.5 pt-1">
              <Input
                value={localPath}
                onChange={(e) => setLocalPath(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && localPath.trim() && !scanningLocal) {
                    e.preventDefault();
                    void handleScanLocal(localPath.trim());
                  }
                }}
                placeholder="输入本地仓库或父目录路径..."
                className="h-8 bg-background text-xs"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!localPath.trim() || scanningLocal}
                onClick={() => void handleScanLocal(localPath.trim())}
              >
                扫描并识别
              </Button>
            </div>
          </div>
          {(mode === 'inline' || (mode === 'gate' && realProjects.length === 0)) && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs">
              {hasLegacyWakeAgents && onOpenLegacyImport && (
                <Button type="button" variant="ghost" size="xs" onClick={onOpenLegacyImport}>
                  导入旧配置 ({legacyWakeAgentIds.join(', ')})
                </Button>
              )}
              {onRestoreDemo && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => void onRestoreDemo()}
                >
                  查看示例 (Demo)
                </Button>
              )}
            </div>
          )}
        </TabsContent>

        {realProjects.length > 0 && (
          <TabsContent value="configured" className="mt-2.5 space-y-1.5">
            <div
              className={cn(
                'space-y-1 overflow-y-auto pr-0.5',
                mode === 'inline' ? 'max-h-[210px]' : 'max-h-[290px]'
              )}
            >
              {realProjects.map((p) => {
                const isSelected =
                  selectedProject?.id === p.id ||
                  selectedRepo.toLowerCase() === p.repo.toLowerCase();
                const owner = paneWakeupOwners[p.id];
                const ownedHere = Boolean(owner && paneId && owner.paneId === paneId);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleSelectConfiguredProject(p)}
                    className={cn(
                      'flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors',
                      isSelected
                        ? 'border-primary/70 bg-primary/8'
                        : 'bg-background hover:bg-muted/50'
                    )}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-foreground">
                          {p.alias || p.repo}
                        </span>
                        <span className="truncate font-mono text-[11px] text-muted-foreground">
                          ({p.repo})
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                        <Badge variant="outline" className="h-4 px-1 text-[10px]">
                          {p.wakeupEnabled === false ? '仅只读' : '可唤醒'}
                        </Badge>
                        {ownedHere && (
                          <Badge variant="info" className="h-4 px-1 text-[10px]">
                            本窗格接收中
                          </Badge>
                        )}
                        {owner && !ownedHere && (
                          <Badge variant="warning" className="h-4 px-1 text-[10px]">
                            其他窗格接收中
                          </Badge>
                        )}
                      </div>
                    </div>
                    <span
                      className={cn(
                        'flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
                        isSelected
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-muted-foreground/40'
                      )}
                    >
                      {isSelected && <Check className="h-2.5 w-2.5" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </TabsContent>
        )}
      </Tabs>

      {/* Scope & Consent Footer */}
      {effectiveTab !== 'local' && (
        <div className="space-y-2 rounded-lg border bg-muted/25 p-2.5 text-xs">
          {selectedRepo && (
            <div className="flex items-center justify-between gap-2 text-[11.5px]">
              <span className="text-muted-foreground">已选仓库</span>
              <span className="truncate font-mono font-semibold text-foreground">
                {selectedRepo}
              </span>
            </div>
          )}

          {isConversationPane ? (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setAccessMode('lock_wakeup')}
                className={cn(
                  'flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-[11px] transition-colors',
                  accessMode === 'lock_wakeup'
                    ? 'border-primary/70 bg-primary/8 font-medium text-foreground'
                    : 'bg-background text-muted-foreground hover:bg-muted/50'
                )}
              >
                <Lock className="h-3 w-3 shrink-0" />
                <span>查看并锁定本窗格接收唤醒</span>
              </button>
              <button
                type="button"
                onClick={() => setAccessMode('read_only')}
                className={cn(
                  'flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-[11px] transition-colors',
                  accessMode === 'read_only'
                    ? 'border-primary/70 bg-primary/8 font-medium text-foreground'
                    : 'bg-background text-muted-foreground hover:bg-muted/50'
                )}
              >
                <Unlock className="h-3 w-3 shrink-0" />
                <span>仅只读查看（不自动唤醒）</span>
              </button>
            </div>
          ) : (
            <div className="text-[11px] text-muted-foreground">
              全局侧栏模式：仅只读查看（首次同步只建基线）
            </div>
          )}

          {isConversationPane && accessMode === 'lock_wakeup' && otherOwner && (
            <div className="flex items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-amber-500/8 px-2 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
              <span>
                另一窗格 ({otherOwner.paneId.slice(0, 6)}) 正在接收唤醒，是否接管到本窗格？
              </span>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className="text-[10.5px]">接管</span>
                <Switch checked={takeOver} onCheckedChange={setTakeOver} />
              </div>
            </div>
          )}

          <p className="text-[10.5px] leading-relaxed text-muted-foreground">
            首次接入默认只建基线、不触发历史刷屏，可随时在设置中改为只读或移除。
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {(mode === 'inline' || (mode === 'gate' && realProjects.length === 0)) &&
                hasLegacyWakeAgents &&
                onOpenLegacyImport && (
                  <Button type="button" variant="ghost" size="xs" onClick={onOpenLegacyImport}>
                    导入旧配置 ({legacyWakeAgentIds.join(', ')})
                  </Button>
                )}
              {(mode === 'inline' || (mode === 'gate' && realProjects.length === 0)) &&
                onRestoreDemo && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => void onRestoreDemo()}
                  >
                    查看示例 (Demo)
                  </Button>
                )}
              {mode === 'gate' && realProjects.length > 0 && onBrowseAll && (
                <Button
                  id="gw-gate-browse-all-btn"
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="text-muted-foreground"
                  onClick={onBrowseAll}
                >
                  先浏览全部已接入仓库 ({realProjects.length})
                </Button>
              )}
              {mode === 'sheet' && onOpenAdvancedForm && (
                <Button type="button" variant="ghost" size="xs" onClick={onOpenAdvancedForm}>
                  高级表单
                </Button>
              )}
            </div>

            <Button
              id="gw-confirm-repo-pick-btn"
              type="button"
              size="sm"
              disabled={!selectedRepo || submitting}
              onClick={() => void handleConfirm()}
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {confirmLabel}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface RepoPickerSheetProps extends Omit<RepoPickerProps, 'mode'> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function RepoPickerSheet({
  open,
  onOpenChange,
  ...rest
}: RepoPickerSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex flex-col p-0 sm:max-w-[540px]">
        <div className="flex items-start justify-between gap-2 border-b px-4 py-3">
          <div className="space-y-0.5">
            <SheetTitle>选择要查看的 GitHub 仓库</SheetTitle>
            <SheetDescription>
              仅读取你明确授权的仓库，首次同步只建基线，不触发历史刷屏
            </SheetDescription>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            aria-label="关闭选仓窗口"
            onClick={() => onOpenChange(false)}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          <RepoPickerContent mode="sheet" {...rest} />
        </div>
      </SheetContent>
    </Sheet>
  );
}

export type { RepoCatalogPayload };
