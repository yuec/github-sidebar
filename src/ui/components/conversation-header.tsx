import * as React from 'react';
import {
  ArrowLeft,
  BellOff,
  Bot,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Link2,
  Mail,
  MailOpen,
  MoreHorizontal,
  Pin,
  RefreshCw,
  Search,
  X,
  Zap,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { highlightPlainText } from '@/lib/highlight';
import { getParticipantDotClass } from '@/lib/tones';
import type { ProjectConfig, SessionItem } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface ParticipantItem {
  name: string;
  tone: string;
}

export interface ConversationHeaderProps {
  session: SessionItem;
  project: ProjectConfig | undefined;
  totalProjects: number;
  participants: ParticipantItem[];
  speakerFilter: string;
  onToggleSpeakerFilter: (name: string) => void;
  botCount: number;
  collapseBots: boolean;
  onToggleBots: () => void;
  collapseHtmlComments: boolean;
  onToggleHtmlComments: (checked: boolean) => void;
  onBackMobile: () => void;
  onCopyText: (text: string, msg?: string) => void;
  onWakeIssue: () => void;
  onOpenGitHub: () => void;
  onRefreshSession: () => void;
  onTogglePin: () => void;
  onToggleRead: () => void;
  onToggleMute: () => void;
  onSaveBinding: (conversationId: string) => Promise<void>;
  onChangeRouteOverride: (routeMode: string) => Promise<void>;
  threadSearchOpen?: boolean;
  onToggleThreadSearch?: () => void;
  threadSearchQuery?: string;
  onThreadSearchQueryChange?: (q: string) => void;
  threadSearchInputRef?: React.RefObject<HTMLInputElement | null>;
  threadMatchCount?: number;
  threadMatchIndex?: number;
  onPrevThreadMatch?: () => void;
  onNextThreadMatch?: () => void;
  threadSearchFilterOnly?: boolean;
  onToggleThreadSearchFilterOnly?: () => void;
  onCloseThreadSearch?: () => void;
}

const VALID_MODES = ['active-pane', 'per-project', 'notify-only'] as const;

export function ConversationHeader({
  session,
  project,
  totalProjects,
  participants,
  speakerFilter,
  onToggleSpeakerFilter,
  botCount,
  collapseBots,
  onToggleBots,
  collapseHtmlComments,
  onToggleHtmlComments,
  onBackMobile,
  onCopyText,
  onWakeIssue,
  onOpenGitHub,
  onRefreshSession,
  onTogglePin,
  onToggleRead,
  onToggleMute,
  onSaveBinding,
  onChangeRouteOverride,
  threadSearchOpen = false,
  onToggleThreadSearch,
  threadSearchQuery = '',
  onThreadSearchQueryChange,
  threadSearchInputRef,
  threadMatchCount = 0,
  threadMatchIndex = 0,
  onPrevThreadMatch,
  onNextThreadMatch,
  threadSearchFilterOnly = false,
  onToggleThreadSearchFilterOnly,
  onCloseThreadSearch,
}: ConversationHeaderProps) {
  const [bindingOpen, setBindingOpen] = React.useState(false);
  const [bindInput, setBindInput] = React.useState(session.bound_conversation_id || '');

  React.useEffect(() => {
    setBindInput(session.bound_conversation_id || '');
    setBindingOpen(false);
  }, [session.session_key, session.bound_conversation_id]);

  const alias = project?.alias || session.repo;
  const breadcrumb = totalProjects <= 1 ? `#${session.number}` : `${alias} / #${session.number}`;

  const validOverride = VALID_MODES.includes(session.route_mode_override as (typeof VALID_MODES)[number])
    ? (session.route_mode_override as string)
    : '';
  const effRoute =
    validOverride ||
    (VALID_MODES.includes(project?.routeMode as (typeof VALID_MODES)[number])
      ? String(project?.routeMode)
      : 'active-pane');

  const boundId = session.bound_conversation_id || '';
  const showBindingTrigger = Boolean(boundId || validOverride);

  const stateBadge = session.is_merged ? (
    <Badge variant="purple">Merged</Badge>
  ) : session.is_draft ? (
    <Badge variant="secondary">Draft</Badge>
  ) : session.state === 'closed' ? (
    <Badge variant="purple">Closed</Badge>
  ) : (
    <Badge variant="success">{session.kind === 'pr' ? 'Open PR' : 'Open Issue'}</Badge>
  );

  const showParticipants = participants.length > 1 || Boolean(speakerFilter);

  return (
    <header className="shrink-0 border-b bg-background px-4 py-2.5 sm:px-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="hidden h-7 px-2 max-[779px]:inline-flex"
            onClick={onBackMobile}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回
          </Button>
          <button
            type="button"
            title="点击复制 owner/repo#number"
            onClick={() => onCopyText(session.session_key, `已复制 ${session.session_key}`)}
            className="-ml-1 truncate rounded px-1.5 py-0.5 font-mono text-[11.5px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
          >
            {breadcrumb}
          </button>
          {stateBadge}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            id="gw-thread-search-toggle"
            type="button"
            variant={threadSearchOpen ? 'secondary' : 'ghost'}
            size="icon"
            title="在当前会话中搜索 (⌘F / Ctrl+F)"
            aria-label="在当前会话中搜索"
            onClick={onToggleThreadSearch}
          >
            <Search className="h-3.5 w-3.5" />
          </Button>
          {botCount > 0 && (
            <Button
              variant={collapseBots ? 'ghost' : 'secondary'}
              size="sm"
              className="h-7 gap-1 px-2 text-muted-foreground"
              title="展开或折叠自动化 Bot 与系统记录"
              onClick={onToggleBots}
            >
              <Bot className="h-3.5 w-3.5" />
              <span>{collapseBots ? `Bot ${botCount}` : `收起 Bot (${botCount})`}</span>
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2.5"
            title={`通过 ${effRoute} 路由唤醒 Agent`}
            onClick={onWakeIssue}
          >
            <Zap className="h-3 w-3" />
            唤醒
          </Button>
          <Button
            variant="ghost"
            size="icon"
            title="在 GitHub 打开"
            aria-label="在 GitHub 打开"
            onClick={onOpenGitHub}
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" aria-label="更多操作">
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onRefreshSession}>
                <RefreshCw className="h-3.5 w-3.5 text-muted-foreground" />
                同步最新评论与 Review
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setBindingOpen((prev) => !prev)}>
                <Link2 className="h-3.5 w-3.5 text-muted-foreground" />
                会话绑定与路由设置
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onTogglePin}>
                <Pin className="h-3.5 w-3.5 text-muted-foreground" />
                {session.pinned ? '取消置顶' : '置顶会话'}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onToggleRead}>
                {session.unread_count > 0 ? (
                  <MailOpen className="h-3.5 w-3.5 text-muted-foreground" />
                ) : (
                  <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                )}
                {session.unread_count > 0 ? '标为已读' : '标为未读'}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onToggleMute}>
                <BellOff className="h-3.5 w-3.5 text-muted-foreground" />
                {session.muted ? '解除静音' : '静音自动唤醒'}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem
                checked={collapseHtmlComments}
                onCheckedChange={(v) => onToggleHtmlComments(Boolean(v))}
              >
                折叠 HTML 注释
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <h2 className="mt-1 text-[15px] font-semibold leading-snug tracking-tight text-foreground">
        {threadSearchOpen && threadSearchQuery.trim()
          ? highlightPlainText(session.title, threadSearchQuery, 'hdr-title')
          : session.title}
      </h2>

      {threadSearchOpen && (
        <div
          id="gw-thread-search-bar"
          className="mt-2 flex flex-wrap items-center gap-1.5 rounded-lg border bg-muted/40 px-2 py-1.5"
        >
          <div className="relative flex min-w-[160px] flex-1 items-center">
            <Search className="pointer-events-none absolute left-2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              id="gw-thread-search-input"
              ref={threadSearchInputRef}
              value={threadSearchQuery}
              onChange={(e) => onThreadSearchQueryChange?.(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  onCloseThreadSearch?.();
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  if (e.shiftKey) onPrevThreadMatch?.();
                  else onNextThreadMatch?.();
                }
              }}
              placeholder="搜索当前会话消息内容..."
              className="h-7 bg-background pl-7 pr-2 text-xs"
            />
          </div>
          {Boolean(threadSearchQuery.trim()) && (
            <span className="shrink-0 px-1 text-[11px] tabular-nums text-muted-foreground">
              {threadMatchCount > 0 ? `${threadMatchIndex + 1} / ${threadMatchCount}` : '0 / 0'}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              aria-label="上一条命中"
              title="上一条命中 (Shift+Enter)"
              disabled={threadMatchCount <= 0}
              onClick={onPrevThreadMatch}
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-6 w-6"
              aria-label="下一条命中"
              title="下一条命中 (Enter)"
              disabled={threadMatchCount <= 0}
              onClick={onNextThreadMatch}
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </Button>
          </div>
          <Button
            type="button"
            variant={threadSearchFilterOnly ? 'secondary' : 'ghost'}
            size="xs"
            className="h-6 px-2 text-[11px]"
            onClick={onToggleThreadSearchFilterOnly}
          >
            仅看命中
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            aria-label="关闭会话内搜索"
            title="关闭搜索 (Esc)"
            onClick={onCloseThreadSearch}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      {(showParticipants || session.labels?.length > 0 || showBindingTrigger) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {showParticipants && (
            <div className="flex flex-wrap items-center gap-1">
              {participants.map((p) => {
                const isActive = speakerFilter === p.name;
                return (
                  <button
                    key={p.name}
                    type="button"
                    title={isActive ? '点击取消筛选' : `高亮 ${p.name} 相关发言`}
                    onClick={() => onToggleSpeakerFilter(p.name)}
                    className={cn(
                      'inline-flex h-[22px] cursor-pointer items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium transition-colors',
                      isActive
                        ? 'border-primary bg-primary text-primary-foreground font-semibold'
                        : 'border-border bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                  >
                    <span
                      className={cn(
                        'h-1.5 w-1.5 rounded-full',
                        isActive ? 'bg-primary-foreground' : getParticipantDotClass(p.tone)
                      )}
                    />
                    <span>{p.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          {session.labels?.map((l) => {
            const isWake = /^(叫醒|评审)[:：]/.test(l.name);
            return (
              <Badge
                key={l.name}
                variant={isWake ? 'warning' : 'outline'}
                className="h-5 px-2 text-[10.5px]"
              >
                {l.name}
              </Badge>
            );
          })}

          {showBindingTrigger && (
            <button
              type="button"
              onClick={() => setBindingOpen((prev) => !prev)}
              className={cn(
                'inline-flex h-5 cursor-pointer items-center rounded border px-2 text-[11px] transition-colors',
                boundId
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-border bg-muted/50 text-muted-foreground hover:text-foreground'
              )}
            >
              {boundId ? `已关联 ${boundId.slice(0, 8)}... | ${effRoute} ▾` : `${effRoute} ▾`}
            </button>
          )}
        </div>
      )}

      <Collapsible open={bindingOpen} onOpenChange={setBindingOpen}>
        <CollapsibleContent className="mt-2.5 rounded-xl border bg-muted/40 p-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
            <div className="space-y-1.5">
              <Label>关联对话 ID (可选，仅备注不新建)</Label>
              <div className="flex items-center gap-1.5">
                <Input
                  value={bindInput}
                  onChange={(e) => setBindInput(e.target.value)}
                  placeholder="留空保存则解绑"
                  className="h-8 bg-background"
                />
                {boundId && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => onCopyText(boundId, '已复制会话 ID')}
                  >
                    复制
                  </Button>
                )}
                <Button size="sm" onClick={() => onSaveBinding(bindInput.trim())}>
                  保存
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>路由策略</Label>
              <Select
                value={validOverride || '__default__'}
                onValueChange={(v) => onChangeRouteOverride(v === '__default__' ? '' : v)}
              >
                <SelectTrigger className="h-8 w-full min-w-[210px] bg-background">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__default__">跟随项目默认</SelectItem>
                  <SelectItem value="active-pane">active-pane (当前侧栏对话，默认)</SelectItem>
                  <SelectItem value="notify-only">notify-only (仅侧栏提醒与通知)</SelectItem>
                  <SelectItem value="per-project">per-project (项目固定主会话)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </header>
  );
}
