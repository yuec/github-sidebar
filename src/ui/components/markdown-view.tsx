import * as React from 'react';
import { Check, ChevronRight, Copy } from 'lucide-react';
import { preprocessGithubHtml, splitDetailsBlocks } from '../markdown.mjs';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Separator } from '@/components/ui/separator';
import {
  highlightPlainText,
  highlightReactTree,
  matchesAnySearchTerm,
} from '@/lib/highlight';
import { cn } from '@/lib/utils';

const BR_TOKEN = '\uE000BR\uE000';

function isSafeHttpUrl(raw?: string): boolean {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function isTableSeparatorLine(line: string): boolean {
  return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

function isHrLine(line: string): boolean {
  return /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line);
}

function splitTableCells(line: string): string[] {
  const trimmed = String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function isShortNowrapCell(cellText: string): boolean {
  const plain = String(cellText || '')
    .replaceAll(BR_TOKEN, ' ')
    .replace(/[`*_~]/g, '')
    .trim();
  return plain.length > 0 && plain.length <= 10 && !/\s/.test(plain) && !plain.includes('http');
}

function renderInline(
  text: string,
  onOpenLink: (url: string) => void,
  keyPrefix = 'in'
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe =
    /\uE000BR\uE000|`([^`\n]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+)|\*\*([^*\n]+?)\*\*|~~([^~\n]+?)~~|(?<![A-Za-z0-9_])\*([^*\n]+?)\*(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])_([^_\n]+?)_(?![A-Za-z0-9_])|(?<![\w.@])@([A-Za-z0-9._-]+)/g;

  let last = 0;
  let k = 0;
  for (const m of text.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      nodes.push(text.slice(last, idx));
    }
    const key = `${keyPrefix}-${k++}`;
    if (m[0] === BR_TOKEN) {
      nodes.push(<br key={key} />);
    } else if (m[1] !== undefined) {
      nodes.push(
        <code key={key} className="rounded bg-muted px-1 py-0.5 font-mono text-[12px]">
          {m[1]}
        </code>
      );
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const href = m[3];
      const label = m[2];
      nodes.push(
        isSafeHttpUrl(href) ? (
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-blue-600 hover:underline dark:text-blue-400"
            onClick={(e) => {
              e.preventDefault();
              onOpenLink(href);
            }}
          >
            {label}
          </a>
        ) : (
          <React.Fragment key={key}>{label}</React.Fragment>
        )
      );
    } else if (m[4] !== undefined) {
      const cleanUrl = m[4].replace(/[.,;:!?)]+$/, '');
      const trail = m[4].slice(cleanUrl.length);
      nodes.push(
        <React.Fragment key={key}>
          {isSafeHttpUrl(cleanUrl) ? (
            <a
              href={cleanUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-blue-600 hover:underline dark:text-blue-400"
              onClick={(e) => {
                e.preventDefault();
                onOpenLink(cleanUrl);
              }}
            >
              {cleanUrl}
            </a>
          ) : (
            cleanUrl
          )}
          {trail}
        </React.Fragment>
      );
    } else if (m[5] !== undefined) {
      nodes.push(
        <strong key={key} className="font-semibold text-foreground">
          {m[5]}
        </strong>
      );
    } else if (m[6] !== undefined) {
      nodes.push(<del key={key}>{m[6]}</del>);
    } else if (m[7] !== undefined) {
      nodes.push(<em key={key}>{m[7]}</em>);
    } else if (m[8] !== undefined) {
      nodes.push(<em key={key}>{m[8]}</em>);
    } else if (m[9] !== undefined) {
      nodes.push(
        <span
          key={key}
          className="rounded bg-blue-500/10 px-1 py-0.2 font-medium text-blue-700 dark:bg-blue-500/18 dark:text-blue-300"
        >
          @{m[9]}
        </span>
      );
    }
    last = idx + m[0].length;
  }
  if (last < text.length) {
    nodes.push(text.slice(last));
  }
  return nodes;
}

function CodeBlock({
  lang,
  code,
  onCopy,
  highlightQuery,
}: {
  lang: string;
  code: string;
  onCopy?: (text: string, msg?: string) => void;
  highlightQuery?: string;
}) {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = () => {
    if (onCopy) {
      onCopy(code, '已复制代码块');
    } else {
      navigator.clipboard?.writeText?.(code).catch(() => {});
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="group/code relative my-2 overflow-hidden rounded-lg border bg-muted/50">
      <div
        data-no-highlight="true"
        className="flex items-center justify-between border-b bg-muted/60 px-3 py-1"
      >
        <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
          {lang || 'text'}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-muted-foreground transition-colors hover:bg-background hover:text-foreground cursor-pointer"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-relaxed text-foreground">
        <code>
          {highlightQuery?.trim()
            ? highlightPlainText(code, highlightQuery, `cb-${lang || 'txt'}`)
            : code}
        </code>
      </pre>
    </div>
  );
}

function renderMarkdownBlocks(
  rawText: string,
  onOpenLink: (url: string) => void,
  onCopy?: (text: string, msg?: string) => void,
  blockPrefix = 'blk',
  highlightQuery?: string
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const normalizedText = preprocessGithubHtml(rawText);
  const segments = String(normalizedText || '').split(/(```[\s\S]*?```)/g);

  let segIdx = 0;
  for (const seg of segments) {
    segIdx += 1;
    if (!seg) continue;

    if (seg.startsWith('```') && seg.endsWith('```') && seg.length >= 6) {
      const innerRaw = seg.slice(3, -3);
      const firstNewline = innerRaw.indexOf('\n');
      const lang = firstNewline >= 0 ? innerRaw.slice(0, firstNewline).trim() : '';
      const codeBody =
        firstNewline >= 0 ? innerRaw.slice(firstNewline + 1).replace(/\n$/, '') : innerRaw;
      out.push(
        <CodeBlock
          key={`${blockPrefix}-code-${segIdx}`}
          lang={lang}
          code={codeBody}
          onCopy={onCopy}
          highlightQuery={highlightQuery}
        />
      );
      continue;
    }

    const lines = seg.split(/\r?\n/);
    let i = 0;
    let lineNodeIdx = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }
      const key = `${blockPrefix}-${segIdx}-${lineNodeIdx++}`;

      const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = Math.min(4, headingMatch[1].length);
        const cls = cn(
          'font-semibold tracking-tight text-foreground mt-3 mb-1.5',
          level === 1 && 'text-[15px]',
          level === 2 && 'text-[14px]',
          level >= 3 && 'text-[13.5px]'
        );
        const content = renderInline(headingMatch[2], onOpenLink, key);
        if (level === 1) out.push(<h2 key={key} className={cls}>{content}</h2>);
        else if (level === 2) out.push(<h3 key={key} className={cls}>{content}</h3>);
        else if (level === 3) out.push(<h4 key={key} className={cls}>{content}</h4>);
        else out.push(<h5 key={key} className={cls}>{content}</h5>);
        i += 1;
        continue;
      }

      if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
        const headers = splitTableCells(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(splitTableCells(lines[i]));
          i += 1;
        }
        out.push(
          <div key={key} className="my-2 overflow-x-auto rounded-lg border border-border">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b bg-muted/60">
                  {headers.map((hCell, hIdx) => (
                    <th
                      key={`${key}-th-${hIdx}`}
                      className={cn(
                        'whitespace-nowrap px-2.5 py-1.5 text-left font-semibold text-muted-foreground',
                        hIdx > 0 && 'border-l border-border'
                      )}
                    >
                      {renderInline(hCell, onOpenLink, `${key}-h-${hIdx}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              {rows.length > 0 && (
                <tbody>
                  {rows.map((row, rIdx) => (
                    <tr key={`${key}-tr-${rIdx}`} className="border-b last:border-b-0">
                      {headers.map((_h, cIdx) => {
                        const cellText = row[cIdx] || '';
                        return (
                          <td
                            key={`${key}-td-${rIdx}-${cIdx}`}
                            className={cn(
                              'px-2.5 py-1.5 align-top',
                              cIdx > 0 && 'border-l border-border',
                              isShortNowrapCell(cellText) && 'whitespace-nowrap font-mono text-[11.5px]'
                            )}
                          >
                            {renderInline(cellText, onOpenLink, `${key}-c-${rIdx}-${cIdx}`)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              )}
            </table>
          </div>
        );
        continue;
      }

      if (isHrLine(line)) {
        out.push(<Separator key={key} className="my-2.5" />);
        i += 1;
        continue;
      }

      if (/^>\s?/.test(line)) {
        const quoteLines: string[] = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        out.push(
          <blockquote
            key={key}
            className="my-1.5 border-l-2 border-border pl-3 text-muted-foreground"
          >
            {quoteLines.map((ql, idx) => (
              <React.Fragment key={`${key}-q-${idx}`}>
                {renderInline(ql, onOpenLink, `${key}-ql-${idx}`)}
                {idx < quoteLines.length - 1 && <br />}
              </React.Fragment>
            ))}
          </blockquote>
        );
        continue;
      }

      if (/^\s*[-*+]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
          i += 1;
        }
        out.push(
          <ul key={key} className="my-1.5 list-disc space-y-1 pl-5">
            {items.map((itemRaw, idx) => {
              const taskMatch = itemRaw.match(/^\[([ xX])\]\s*(.*)$/);
              if (taskMatch) {
                return (
                  <li key={`${key}-li-${idx}`} className="-ml-4 flex list-none items-start gap-1.5">
                    <input
                      type="checkbox"
                      disabled
                      checked={taskMatch[1].toLowerCase() === 'x'}
                      className="mt-1 h-3.5 w-3.5 rounded border-border accent-primary"
                    />
                    <span>{renderInline(taskMatch[2], onOpenLink, `${key}-t-${idx}`)}</span>
                  </li>
                );
              }
              return (
                <li key={`${key}-li-${idx}`}>
                  {renderInline(itemRaw, onOpenLink, `${key}-u-${idx}`)}
                </li>
              );
            })}
          </ul>
        );
        continue;
      }

      if (/^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
          i += 1;
        }
        out.push(
          <ol key={key} className="my-1.5 list-decimal space-y-1 pl-5">
            {items.map((itemRaw, idx) => (
              <li key={`${key}-ol-${idx}`}>
                {renderInline(itemRaw, onOpenLink, `${key}-o-${idx}`)}
              </li>
            ))}
          </ol>
        );
        continue;
      }

      const pLines: string[] = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,4})\s+/.test(lines[i]) &&
        !isHrLine(lines[i]) &&
        !/^>\s?/.test(lines[i]) &&
        !/^\s*[-*+]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i])
      ) {
        pLines.push(lines[i]);
        i += 1;
      }
      out.push(
        <p key={key} className="mb-2 last:mb-0">
          {pLines.map((pl, idx) => (
            <React.Fragment key={`${key}-p-${idx}`}>
              {renderInline(pl, onOpenLink, `${key}-pl-${idx}`)}
              {idx < pLines.length - 1 && <br />}
            </React.Fragment>
          ))}
        </p>
      );
    }
  }

  return highlightQuery?.trim()
    ? (highlightReactTree(out, highlightQuery, `${blockPrefix}-hl`) as React.ReactNode[])
    : out;
}

function DetailsCollapsible({
  summary,
  body,
  defaultOpen,
  onOpenLink,
  onCopy,
  depth,
  highlightQuery,
}: {
  summary: string;
  body: string;
  defaultOpen?: boolean;
  onOpenLink: (url: string) => void;
  onCopy?: (text: string, msg?: string) => void;
  depth: number;
  highlightQuery?: string;
}) {
  const [open, setOpen] = React.useState(Boolean(defaultOpen));
  const forceOpen = Boolean(highlightQuery?.trim() && matchesAnySearchTerm(body, highlightQuery));
  const effectiveOpen = open || forceOpen;

  return (
    <Collapsible
      open={effectiveOpen}
      onOpenChange={(next) => {
        if (!forceOpen) setOpen(next);
      }}
      className="my-2 overflow-hidden rounded-lg border bg-muted/40"
    >
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="group flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted cursor-pointer"
        >
          <ChevronRight
            className={cn(
              'h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform',
              effectiveOpen && 'rotate-90'
            )}
          />
          <span className="min-w-0 flex-1">
            {highlightReactTree(renderInline(summary, onOpenLink, `sum-${depth}`), highlightQuery, `sum-hl-${depth}`)}
          </span>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t bg-background px-3 py-2">
        {body ? (
          renderMarkdownTree(body, onOpenLink, onCopy, depth + 1, `det-${depth}`, highlightQuery)
        ) : (
          <span className="text-xs text-muted-foreground">(无更多详情)</span>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

interface DetailsSegment {
  type: 'markdown' | 'details' | string;
  text?: string;
  summary?: string;
  body?: string;
  open?: boolean;
}

function renderMarkdownTree(
  text: string,
  onOpenLink: (url: string) => void,
  onCopy?: (text: string, msg?: string) => void,
  depth = 0,
  keyPrefix = 'root',
  highlightQuery?: string
): React.ReactNode {
  if (depth >= 3) {
    return renderMarkdownBlocks(text, onOpenLink, onCopy, keyPrefix, highlightQuery);
  }
  const segments = splitDetailsBlocks(text) as DetailsSegment[];
  return segments.map((seg, idx) => {
    if (seg.type === 'markdown') {
      return (
        <React.Fragment key={`${keyPrefix}-md-${idx}`}>
          {renderMarkdownBlocks(
            seg.text || '',
            onOpenLink,
            onCopy,
            `${keyPrefix}-b-${idx}`,
            highlightQuery
          )}
        </React.Fragment>
      );
    }
    return (
      <DetailsCollapsible
        key={`${keyPrefix}-det-${idx}`}
        summary={seg.summary || '展开详情'}
        body={seg.body || ''}
        defaultOpen={seg.open}
        onOpenLink={onOpenLink}
        onCopy={onCopy}
        depth={depth}
        highlightQuery={highlightQuery}
      />
    );
  });
}

export interface MarkdownViewProps {
  text: string;
  collapseHtmlComments?: boolean;
  collapsible?: boolean;
  maxFoldChars?: number;
  maxFoldLines?: number;
  highlightQuery?: string;
  onOpenLink: (url: string) => void;
  onCopy?: (text: string, msg?: string) => void;
  className?: string;
}

export function MarkdownView({
  text,
  collapseHtmlComments = true,
  collapsible = false,
  maxFoldChars = 620,
  maxFoldLines = 15,
  highlightQuery,
  onOpenLink,
  onCopy,
  className,
}: MarkdownViewProps) {
  const [folded, setFolded] = React.useState(true);

  const visibleText = React.useMemo(() => {
    const raw = String(text || '');
    if (!collapseHtmlComments) return raw;
    return raw
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }, [text, collapseHtmlComments]);

  const hasHiddenComments = collapseHtmlComments && /<!--[\s\S]*?-->/.test(String(text || ''));
  const lineCount = visibleText ? visibleText.split(/\r?\n/).length : 0;
  const shouldFold = collapsible && (visibleText.length > maxFoldChars || lineCount > maxFoldLines);
  const hasHighlightMatch = Boolean(
    highlightQuery?.trim() && matchesAnySearchTerm(visibleText, highlightQuery)
  );
  const effectiveFolded = folded && !hasHighlightMatch;

  return (
    <div className={cn('text-[13.5px] leading-[1.65] break-words text-foreground', className)}>
      <div className={cn(shouldFold && effectiveFolded && 'md-fade-mask')}>
        {visibleText ? (
          renderMarkdownTree(visibleText, onOpenLink, onCopy, 0, 'root', highlightQuery)
        ) : (
          <span className="text-xs text-muted-foreground">
            {hasHiddenComments ? '(仅含隐藏标记或模板注释)' : '(正文为空)'}
          </span>
        )}
      </div>
      {shouldFold && !hasHighlightMatch && (
        <div className="mt-1.5">
          <Button
            variant="ghost"
            size="xs"
            className="h-6 px-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
            onClick={() => setFolded((prev) => !prev)}
          >
            {folded ? '展开完整内容' : '收起长内容'}
          </Button>
        </div>
      )}
    </div>
  );
}
