import { Loader2, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

const SIDEBAR_ROWS = [
  { titleW: 'w-4/5', timeW: 'w-8', subW: 'w-11/12' },
  { titleW: 'w-2/3', timeW: 'w-7', subW: 'w-5/6' },
  { titleW: 'w-5/6', timeW: 'w-9', subW: 'w-3/4' },
  { titleW: 'w-3/4', timeW: 'w-8', subW: 'w-10/12' },
  { titleW: 'w-4/5', timeW: 'w-7', subW: 'w-4/5' },
  { titleW: 'w-3/5', timeW: 'w-8', subW: 'w-9/12' },
  { titleW: 'w-5/6', timeW: 'w-7', subW: 'w-11/12' },
];

export function StartupSkeleton({
  phase,
  slow,
  isMobile,
  onRetry,
}: {
  phase: 'connecting' | 'loading';
  slow: boolean;
  isMobile: boolean;
  onRetry: () => void;
}) {
  const statusText = slow
    ? '插件服务正在冷启动，请稍候...'
    : phase === 'connecting'
      ? '正在连接插件服务...'
      : '正在加载仓库与会话列表...';

  return (
    <div
      role="status"
      aria-label={statusText}
      className="relative flex min-h-0 flex-1 overflow-hidden bg-background"
    >
      {/* Floating connection / loading status pill */}
      <div className="pointer-events-auto absolute left-1/2 top-3.5 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border bg-popover/95 px-3 py-1.5 text-[11.5px] text-popover-foreground shadow-sm backdrop-blur-xs">
        <Loader2 className="size-3.5 animate-spin text-muted-foreground" />
        <span className="whitespace-nowrap">{statusText}</span>
        {slow && (
          <Button variant="outline" size="xs" className="h-5 gap-1 px-2 text-[11px]" onClick={onRetry}>
            <RotateCcw className="size-3" />
            重新连接
          </Button>
        )}
      </div>

      {/* Left Sidebar Skeleton */}
      <aside
        className={cn(
          'flex min-h-0 shrink-0 flex-col border-r bg-sidebar/60',
          isMobile ? 'w-full border-r-0' : 'w-[280px]'
        )}
      >
        <div className="space-y-2 border-b px-2.5 py-2.5">
          <Skeleton className="h-[30px] w-full" />
          <div className="flex items-center gap-2">
            <Skeleton className="h-[26px] flex-1" />
            <Skeleton className="h-[26px] w-[72px]" />
          </div>
        </div>

        <div className="flex items-center justify-between border-b bg-muted/25 px-3 py-2">
          <Skeleton className="h-3.5 w-32" />
          <Skeleton className="h-3.5 w-8" />
        </div>

        <div className="flex-1 space-y-3 overflow-hidden px-3 py-3">
          {SIDEBAR_ROWS.map((row, idx) => (
            <div key={idx} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <Skeleton className="size-3.5 shrink-0 rounded-full" />
                  <Skeleton className={cn('h-3.5', row.titleW)} />
                </div>
                <Skeleton className={cn('h-3 shrink-0', row.timeW)} />
              </div>
              <div className="pl-5">
                <Skeleton className={cn('h-2.5', row.subW)} />
              </div>
            </div>
          ))}
        </div>
      </aside>

      {/* Right AI Conversation Skeleton */}
      {!isMobile && (
        <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          {/* Header Skeleton */}
          <div className="space-y-2 border-b px-5 py-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Skeleton className="h-3.5 w-36" />
                <Skeleton className="h-4 w-16 rounded-full" />
              </div>
              <div className="flex items-center gap-1.5">
                <Skeleton className="h-7 w-14 rounded-md" />
                <Skeleton className="size-7 rounded-md" />
              </div>
            </div>
            <Skeleton className="h-5 w-3/5" />
            <div className="flex items-center gap-2">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="h-5 w-14 rounded-full" />
              <Skeleton className="h-5 w-14 rounded-full" />
            </div>
          </div>

          {/* Messages Viewport Skeleton */}
          <div className="flex-1 overflow-hidden px-6 py-5">
            <div className="mx-auto flex max-w-[780px] flex-col gap-5">
              {/* Opening context bubble */}
              <div className="space-y-2.5 rounded-xl border bg-muted/35 p-3.5">
                <div className="flex items-center gap-2">
                  <Skeleton className="size-5 rounded-full" />
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className="h-4 w-16 rounded-full" />
                </div>
                <Skeleton className="h-3 w-11/12" />
                <Skeleton className="h-3 w-4/5" />
                <Skeleton className="h-3 w-2/3" />
              </div>

              {/* Collapsed Trace skeleton */}
              <Skeleton className="h-8 w-full rounded-lg" />

              {/* Message row 1 */}
              <div className="flex items-start gap-2.5">
                <Skeleton className="mt-0.5 size-7 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-3.5 w-20" />
                    <Skeleton className="h-4 w-14 rounded-full" />
                    <Skeleton className="h-3 w-20" />
                  </div>
                  <Skeleton className="h-3 w-11/12" />
                  <Skeleton className="h-3 w-3/4" />
                </div>
              </div>

              {/* Message row 2 */}
              <div className="flex items-start gap-2.5">
                <Skeleton className="mt-0.5 size-7 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-3.5 w-24" />
                    <Skeleton className="h-3 w-16" />
                  </div>
                  <Skeleton className="h-3 w-5/6" />
                  <Skeleton className="h-3 w-2/3" />
                </div>
              </div>
            </div>
          </div>

          {/* Floating Composer Skeleton */}
          <div className="shrink-0 px-5 pb-3 pt-2">
            <div className="mx-auto max-w-[780px] rounded-2xl border p-3">
              <Skeleton className="h-5 w-48" />
              <div className="mt-3 flex items-center justify-between border-t pt-2">
                <Skeleton className="h-6 w-36 rounded-lg" />
                <Skeleton className="h-7 w-16 rounded-full" />
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
