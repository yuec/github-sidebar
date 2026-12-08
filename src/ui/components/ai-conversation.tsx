import * as React from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowUp,
  Bell,
  Bot,
  Check,
  Copy,
  ExternalLink,
  Paperclip,
  Quote,
  X,
  Zap,
} from 'lucide-react';
import { parseMessageIdentity } from '../message-parser.mjs';

type ParsedMessageIdentity = ReturnType<typeof parseMessageIdentity>;

import { MarkdownView } from '@/components/markdown-view';
import { highlightPlainText } from '@/lib/highlight';
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentMedia,
  AttachmentTitle,
} from '@/components/ui/attachment';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Bubble, BubbleContent } from '@/components/ui/bubble';
import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from '@/components/ui/input-group';
import {
  Message,
  MessageAvatar,
  MessageContent,
  MessageFooter,
  MessageHeader,
} from '@/components/ui/message';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace';
import { getAvatarToneClass, getBotSeverityClass, getIntentToneClass } from '@/lib/tones';
import { formatCompactTime, formatRelativeTime } from '@/lib/time';
import type { QuoteState, SessionItem, TimelineEvent } from '@/lib/types';
import { cn } from '@/lib/utils';

function MessageAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          className="text-muted-foreground hover:text-foreground"
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function ActionBar({
  body,
  htmlUrl,
  onQuote,
  onCopy,
  onOpenLink,
  alwaysVisible = false,
}: {
  body: string;
  htmlUrl?: string;
  onQuote?: () => void;
  onCopy: (text: string, msg?: string) => void | Promise<boolean>;
  onOpenLink: (url: string) => void;
  alwaysVisible?: boolean;
}) {
  const [copied, setCopied] = React.useState(false);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    const ok = await Promise.resolve(onCopy(body));
    if (ok === false) return;
    setCopied(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      className={cn(
        'inline-flex shrink-0 items-center gap-0.5 transition-opacity',
        alwaysVisible
          ? 'opacity-100'
          : 'opacity-0 group-hover/message:opacity-100 focus-within:opacity-100'
      )}
    >
      {onQuote && (
        <MessageAction label="引用" onClick={onQuote}>
          <Quote />
        </MessageAction>
      )}
      <MessageAction label={copied ? '已复制' : '复制'} onClick={handleCopy}>
        {copied ? <Check className="text-emerald-600 dark:text-emerald-400" /> : <Copy />}
      </MessageAction>
      {htmlUrl && (
        <MessageAction label="在 GitHub 打开" onClick={() => onOpenLink(htmlUrl)}>
          <ExternalLink />
        </MessageAction>
      )}
    </div>
  );
}

export function OpeningContextCard({
  session,
  openParsed,
  collapseHtmlComments,
  highlightQuery,
  searchMatched = false,
  searchActive = false,
  onOpenLink,
  onQuote,
  onCopy,
}: {
  session: SessionItem;
  openParsed: ParsedMessageIdentity;
  collapseHtmlComments: boolean;
  highlightQuery?: string;
  searchMatched?: boolean;
  searchActive?: boolean;
  onOpenLink: (url: string) => void;
  onQuote: (author: string, body: string) => void;
  onCopy: (text: string, msg?: string) => void | Promise<boolean>;
}) {
  return (
    <Message
      align="start"
      className={cn(
        searchActive && '-m-1.5 rounded-xl bg-amber-500/5 p-1.5 ring-2 ring-amber-500/80',
        !searchActive && searchMatched && '-m-1.5 rounded-xl p-1.5 ring-1 ring-amber-400/55'
      )}
    >
      <MessageContent className="gap-1.5">
        <MessageHeader className="justify-between gap-2 px-0">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Avatar className="size-5 border-transparent">
              <AvatarFallback
                className={cn('border text-[10px]', getAvatarToneClass(openParsed.visual.tone))}
              >
                {openParsed.visual.monogram}
              </AvatarFallback>
            </Avatar>
            <span className="text-[12.5px] font-semibold text-foreground">
              {openParsed.displayName}
            </span>
            {openParsed.viaAccount && (
              <span className="font-mono text-[11px] text-muted-foreground">
                @{openParsed.viaAccount}
              </span>
            )}
            <Badge variant="secondary" className="h-[18px] px-1.5 text-[10.5px]">
              {session.kind === 'pr' ? 'PR 描述' : 'Issue 描述'}
            </Badge>
            <span className="text-[11px] font-normal text-muted-foreground">
              {formatRelativeTime(session.updated_at_iso || session.last_event_at)}
            </span>
          </div>
        </MessageHeader>
        <Bubble align="start" variant="muted" className="w-full max-w-full">
          <BubbleContent className="w-full rounded-xl border-border/70 px-3.5 py-3 text-[13px]">
            <MarkdownView
              text={collapseHtmlComments ? openParsed.cleanBody : session.body || ''}
              collapseHtmlComments={collapseHtmlComments}
              collapsible
              maxFoldChars={700}
              maxFoldLines={16}
              highlightQuery={highlightQuery}
              onOpenLink={onOpenLink}
              onCopy={onCopy}
            />
          </BubbleContent>
        </Bubble>
        <MessageFooter className="gap-0.5 px-0">
          <ActionBar
            body={session.body || ''}
            htmlUrl={session.html_url}
            onQuote={() => onQuote(openParsed.displayName, session.body || session.title)}
            onCopy={onCopy}
            onOpenLink={onOpenLink}
          />
        </MessageFooter>
      </MessageContent>
    </Message>
  );
}

export function ChatMessageRow({
  event,
  parsed,
  grouped,
  dimmed,
  collapseHtmlComments,
  highlightQuery,
  searchMatched = false,
  searchActive = false,
  onOpenLink,
  onQuote,
  onCopy,
}: {
  event: TimelineEvent;
  parsed: ParsedMessageIdentity;
  grouped: boolean;
  dimmed: boolean;
  collapseHtmlComments: boolean;
  highlightQuery?: string;
  searchMatched?: boolean;
  searchActive?: boolean;
  onOpenLink: (url: string) => void;
  onQuote: (author: string, body: string) => void;
  onCopy: (text: string, msg?: string) => void | Promise<boolean>;
}) {
  let reviewBadgeText = '';
  let reviewBadgeTone: 'ok' | 'err' = 'ok';
  if (event.event_type === 'review' && event.review_state) {
    if (event.review_state === 'APPROVED' && parsed.intent !== '批准') {
      reviewBadgeText = 'APPROVED';
      reviewBadgeTone = 'ok';
    } else if (event.review_state === 'CHANGES_REQUESTED' && parsed.intent !== '打回') {
      reviewBadgeText = 'CHANGES REQUESTED';
      reviewBadgeTone = 'err';
    }
  }

  const evMeta = (event.metadata || {}) as Record<string, unknown>;
  const inlineLoc =
    event.event_type === 'review_comment' && evMeta.path
      ? `${String(evMeta.path)}${evMeta.line ? `:${String(evMeta.line)}` : ''}`
      : '';

  const metaLine = (
    <div className={cn('flex min-w-0 flex-wrap items-center gap-1.5', parsed.isMine && 'justify-end')}>
      <span className="text-[12.5px] font-semibold text-foreground">{parsed.displayName}</span>
      {parsed.recipient && (
        <span className="inline-flex h-[18px] items-center gap-0.5 rounded border bg-secondary px-1.5 text-[11px] font-medium text-secondary-foreground">
          <ArrowRight className="h-2.5 w-2.5 text-muted-foreground" />
          {parsed.recipient}
        </span>
      )}
      {parsed.intent && (
        <span
          className={cn(
            'inline-flex h-[18px] items-center rounded-full border px-1.5 text-[10.5px] font-semibold',
            getIntentToneClass(parsed.intentTone)
          )}
        >
          {parsed.intent}
        </span>
      )}
      {reviewBadgeText && (
        <span
          className={cn(
            'inline-flex h-[18px] items-center rounded-full border px-1.5 text-[10.5px] font-semibold',
            getIntentToneClass(reviewBadgeTone)
          )}
        >
          {reviewBadgeText}
        </span>
      )}
      {inlineLoc && (
        <code className="max-w-[220px] truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px] font-normal text-muted-foreground">
          {inlineLoc}
        </code>
      )}
      {parsed.viaAccount && (
        <span className="font-mono text-[11px] font-normal text-muted-foreground">
          @{parsed.viaAccount}
        </span>
      )}
      <span className="text-[11px] font-normal tabular-nums text-muted-foreground">
        {formatCompactTime(event.created_at_ms)}
      </span>
    </div>
  );

  const mdContent = (
    <MarkdownView
      text={collapseHtmlComments ? parsed.cleanBody : event.body || ''}
      collapseHtmlComments={collapseHtmlComments}
      collapsible
      maxFoldChars={900}
      maxFoldLines={22}
      highlightQuery={highlightQuery}
      onOpenLink={onOpenLink}
      onCopy={onCopy}
    />
  );

  const attributionEl = parsed.attribution ? (
    <span className="text-[11px] font-normal text-muted-foreground">
      {parsed.attribution.url ? (
        <button
          type="button"
          className="cursor-pointer hover:text-foreground hover:underline"
          onClick={() => onOpenLink(parsed.attribution!.url)}
        >
          via {parsed.attribution.label}
        </button>
      ) : (
        <span>via {parsed.attribution.label}</span>
      )}
    </span>
  ) : null;

  const actionsEl = (
    <ActionBar
      body={event.body || ''}
      htmlUrl={event.html_url}
      onQuote={() => onQuote(parsed.displayName, event.body || '')}
      onCopy={onCopy}
      onOpenLink={onOpenLink}
    />
  );

  if (parsed.isMine) {
    return (
      <Message
        align="end"
        className={cn(
          'transition-opacity',
          dimmed && 'opacity-25',
          searchActive && '-m-1.5 rounded-xl bg-amber-500/5 p-1.5 ring-2 ring-amber-500/80',
          !searchActive && searchMatched && '-m-1.5 rounded-xl p-1.5 ring-1 ring-amber-400/55'
        )}
      >
        <MessageContent className="gap-1">
          {!grouped && <MessageHeader className="justify-end gap-1.5 px-0">{metaLine}</MessageHeader>}
          <Bubble align="end" variant="muted" className="max-w-[85%]">
            <BubbleContent className="rounded-2xl rounded-tr-sm border-border/60 px-3.5 py-2.5 text-[13px]">
              {mdContent}
            </BubbleContent>
          </Bubble>
          <MessageFooter className="gap-1.5 px-0">
            {actionsEl}
            {attributionEl}
          </MessageFooter>
        </MessageContent>
      </Message>
    );
  }

  return (
    <Message
      align="start"
      className={cn(
        'gap-2.5 transition-opacity',
        dimmed && 'opacity-25',
        searchActive && '-m-1.5 rounded-xl bg-amber-500/5 p-1.5 ring-2 ring-amber-500/80',
        !searchActive && searchMatched && '-m-1.5 rounded-xl p-1.5 ring-1 ring-amber-400/55'
      )}
    >
      {grouped ? (
        <span className="w-7 shrink-0" aria-hidden="true" />
      ) : (
        <MessageAvatar className="mt-0.5 size-7 min-w-7 self-start bg-transparent group-has-data-[slot=message-footer]/message:translate-y-0">
          <Avatar className="size-7 border-transparent">
            <AvatarFallback className={cn('border', getAvatarToneClass(parsed.visual.tone))}>
              {parsed.visual.monogram}
            </AvatarFallback>
          </Avatar>
        </MessageAvatar>
      )}
      <MessageContent className="gap-1">
        {!grouped ? (
          <MessageHeader className="gap-1.5 px-0">{metaLine}</MessageHeader>
        ) : (
          <MessageHeader className="min-h-[18px] gap-1.5 px-0">
            {parsed.intent && (
              <span
                className={cn(
                  'inline-flex h-[18px] items-center rounded-full border px-1.5 text-[10.5px] font-semibold',
                  getIntentToneClass(parsed.intentTone)
                )}
              >
                {parsed.intent}
              </span>
            )}
            <span className="text-[11px] font-normal tabular-nums text-muted-foreground">
              {formatCompactTime(event.created_at_ms)}
            </span>
          </MessageHeader>
        )}
        <Bubble align="start" variant="ghost" className="w-full max-w-full">
          <BubbleContent className="w-full text-[13px]">{mdContent}</BubbleContent>
        </Bubble>
        <MessageFooter className="gap-1.5 px-0">
          {attributionEl}
          {actionsEl}
        </MessageFooter>
      </MessageContent>
    </Message>
  );
}

export function ToolTraceRow({
  eventType,
  name,
  recipient = '',
  intent = '',
  intentTone = 'neutral',
  severity = 'neutral',
  summary,
  bodyText,
  rawBodyForCopy,
  htmlUrl,
  pillCode = '',
  createdAtMs,
  isOpen,
  onToggleOpen,
  collapseHtmlComments,
  highlightQuery,
  searchMatched = false,
  searchActive = false,
  onOpenLink,
  onQuote,
  onCopy,
}: {
  eventType: string;
  name: string;
  recipient?: string;
  intent?: string;
  intentTone?: string;
  severity?: string;
  summary: string;
  bodyText: string;
  rawBodyForCopy: string;
  htmlUrl?: string;
  pillCode?: string;
  createdAtMs: number;
  isOpen: boolean;
  onToggleOpen: (open: boolean) => void;
  collapseHtmlComments: boolean;
  highlightQuery?: string;
  searchMatched?: boolean;
  searchActive?: boolean;
  onOpenLink: (url: string) => void;
  onQuote?: () => void;
  onCopy: (text: string, msg?: string) => void | Promise<boolean>;
}) {
  const IconComp =
    eventType === 'system_wake'
      ? Bell
      : eventType === 'system_dispatch'
        ? Zap
        : eventType === 'system_ci'
          ? AlertTriangle
          : Bot;

  return (
    <TraceCollapsible open={isOpen} onOpenChange={onToggleOpen}>
      <TraceCollapsibleTrigger
        className={cn(
          'w-full justify-between rounded-lg border px-2.5 py-1.5 text-[12px]',
          searchActive
            ? 'border-amber-500/80 bg-amber-500/10 ring-1 ring-amber-500/60'
            : searchMatched
              ? 'border-amber-400/60 bg-amber-500/5'
              : 'border-transparent bg-muted/35 hover:border-border/70 hover:bg-muted/65'
        )}
      >
        <TraceLine
          status={severity === 'err' ? 'error' : undefined}
          className="w-full min-w-0 flex-1 gap-1.5 text-[12px]"
        >
          <TraceIcon
            className={cn(
              'size-3.5 [&_svg:not([class*="size-"])]:size-3.5',
              getBotSeverityClass(severity)
            )}
          >
            <IconComp />
          </TraceIcon>
          <span className="shrink-0 font-semibold text-foreground/85">
            {highlightQuery?.trim() ? highlightPlainText(name, highlightQuery, 'tr-name') : name}
          </span>
          {recipient && (
            <span className="inline-flex h-[17px] shrink-0 items-center gap-0.5 rounded border bg-background px-1 text-[10.5px] font-medium text-muted-foreground">
              <ArrowRight className="h-2.5 w-2.5" />
              {highlightQuery?.trim()
                ? highlightPlainText(recipient, highlightQuery, 'tr-rec')
                : recipient}
            </span>
          )}
          {intent && (
            <span
              className={cn(
                'inline-flex h-[17px] shrink-0 items-center rounded-full border px-1.5 text-[10px] font-semibold',
                getIntentToneClass(intentTone)
              )}
            >
              {intent}
            </span>
          )}
          <TraceTitle className="min-w-0 flex-1 text-[11.5px] text-muted-foreground">
            {highlightQuery?.trim()
              ? highlightPlainText(summary || '(无摘要)', highlightQuery, 'tr-sum')
              : summary || '(无摘要)'}
          </TraceTitle>
          {pillCode && (
            <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
              {pillCode}
            </code>
          )}
          <TraceDescription className="shrink-0 text-[11px]">
            {formatCompactTime(createdAtMs)}
          </TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="text-[12.5px] text-foreground">
        {bodyText && (
          <MarkdownView
            text={bodyText}
            collapseHtmlComments={collapseHtmlComments}
            collapsible={false}
            highlightQuery={highlightQuery}
            onOpenLink={onOpenLink}
            onCopy={onCopy}
          />
        )}
        <div className="mt-2 flex justify-end">
          <ActionBar
            alwaysVisible
            body={rawBodyForCopy}
            htmlUrl={htmlUrl}
            onQuote={onQuote}
            onCopy={onCopy}
            onOpenLink={onOpenLink}
          />
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

export function PromptInput({
  activeSession,
  mode,
  onModeChange,
  value,
  onChange,
  quote,
  onClearQuote,
  canMessageHost,
  canUpdateContext,
  ghConfirmPending,
  onAttachContext,
  onSubmit,
}: {
  activeSession: SessionItem;
  mode: 'agent' | 'github';
  onModeChange: (mode: 'agent' | 'github') => void;
  value: string;
  onChange: (val: string) => void;
  quote: QuoteState | null;
  onClearQuote: () => void;
  canMessageHost: boolean;
  canUpdateContext: boolean;
  ghConfirmPending: boolean;
  onAttachContext: () => void;
  onSubmit: () => void;
}) {
  const taRef = React.useRef<HTMLTextAreaElement | null>(null);
  const composingRef = React.useRef(false);
  const endedAtRef = React.useRef(0);
  const isGh = mode === 'github';

  React.useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(150, ta.scrollHeight)}px`;
  }, [value]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const native = e.nativeEvent as KeyboardEvent;
    const isIme = Boolean(
      native.isComposing ||
        native.keyCode === 229 ||
        composingRef.current ||
        (e.key === 'Enter' && Date.now() - endedAtRef.current < 120)
    );
    if (isIme) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      onSubmit();
    }
  };

  const placeholder = isGh
    ? activeSession.source === 'demo'
      ? '输入示例评论...'
      : `公开发表评论到 ${activeSession.repo}#${activeSession.number}...`
    : '向左侧对话 Agent 发送本地追问或指令...';

  const hintText = isGh
    ? activeSession.source === 'demo'
      ? '示例模式：仅写入本地示例时间线'
      : '提交前需二次确认，确认后将公开发表到 GitHub'
    : '仅发给当前侧栏所在对话的 Agent，不修改 GitHub';

  return (
    <div className="shrink-0 bg-background px-4 pb-3 pt-2 sm:px-5">
      <form
        className="mx-auto max-w-[780px]"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
      >
        <InputGroup
          className={cn(
            'h-auto rounded-2xl bg-background shadow-xs',
            isGh
              ? 'border-destructive/50 has-[[data-slot=input-group-control]:focus-visible]:border-destructive has-[[data-slot=input-group-control]:focus-visible]:ring-destructive/25'
              : 'border-input has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:ring-ring/25'
          )}
        >
          {quote && (
            <InputGroupAddon align="block-start" className="px-2.5 pt-2 pb-0">
              <Attachment size="xs" orientation="horizontal" className="w-full max-w-full bg-muted/50">
                <AttachmentMedia>
                  <Quote className="size-3 text-muted-foreground" />
                </AttachmentMedia>
                <AttachmentContent className="min-w-0 flex-1">
                  <AttachmentTitle className="truncate font-normal text-muted-foreground">
                    引用 {quote.author}: {quote.snippet}
                  </AttachmentTitle>
                </AttachmentContent>
                <AttachmentActions>
                  <AttachmentAction aria-label="取消引用" onClick={onClearQuote}>
                    <X className="size-3" />
                  </AttachmentAction>
                </AttachmentActions>
              </Attachment>
            </InputGroupAddon>
          )}

          <InputGroupTextarea
            ref={taRef}
            rows={1}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              endedAtRef.current = Date.now();
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className="max-h-[150px] min-h-[38px] px-3 py-2.5 text-[13px] leading-relaxed"
          />

          <InputGroupAddon
            align="block-end"
            className="flex-wrap justify-between gap-2 border-t px-2.5 py-1.5"
          >
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
                {canMessageHost && (
                  <button
                    type="button"
                    onClick={() => onModeChange('agent')}
                    className={cn(
                      'cursor-pointer rounded-md px-2 py-0.5 text-[11.5px] font-medium transition-all',
                      mode === 'agent'
                        ? 'bg-background font-semibold text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    发给 Agent
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onModeChange('github')}
                  className={cn(
                    'cursor-pointer rounded-md px-2 py-0.5 text-[11.5px] font-medium transition-all',
                    mode === 'github'
                      ? 'bg-background font-semibold text-destructive shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  GitHub 评论
                </button>
              </div>
              {isGh && (
                <span className="text-[11px] font-medium text-destructive">
                  {activeSession.source === 'demo'
                    ? '仅写入示例时间线'
                    : `公开评论 -> ${activeSession.repo}#${activeSession.number}`}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {!isGh && canUpdateContext && (
                <InputGroupButton
                  variant="ghost"
                  size="xs"
                  title="仅将当前 Issue/PR 附带到下一次提问上下文"
                  className="h-7 px-2 text-[11.5px] text-muted-foreground"
                  onClick={onAttachContext}
                >
                  <Paperclip className="size-3.5" />
                  仅附带
                </InputGroupButton>
              )}
              <InputGroupButton
                type="submit"
                variant={isGh && ghConfirmPending ? 'destructive' : 'default'}
                size="xs"
                className="h-7 rounded-full px-2.5 text-[11.5px] font-medium"
                disabled={!value.trim()}
              >
                <ArrowUp className="size-3.5" />
                {isGh ? (ghConfirmPending ? '确认公开?' : '发表评论') : '发送'}
              </InputGroupButton>
            </div>
          </InputGroupAddon>
        </InputGroup>
        <div className="mt-1.5 text-center text-[11px] text-muted-foreground">{hintText}</div>
      </form>
    </div>
  );
}
