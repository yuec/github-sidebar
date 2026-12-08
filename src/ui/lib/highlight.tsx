import * as React from 'react';

export function tokenizeSearchTerms(query?: string): string[] {
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of raw.split(/\s+/)) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    terms.push(part);
    if (terms.length >= 8) break;
  }
  return terms;
}

export function matchesSearchTerms(
  text: string | null | undefined,
  queryOrTerms?: string | string[]
): boolean {
  const terms = Array.isArray(queryOrTerms) ? queryOrTerms : tokenizeSearchTerms(queryOrTerms);
  if (terms.length === 0) return false;
  const hay = String(text || '').toLowerCase();
  return terms.every((t) => hay.includes(t));
}

export function matchesAnySearchTerm(
  text: string | null | undefined,
  queryOrTerms?: string | string[]
): boolean {
  const terms = Array.isArray(queryOrTerms) ? queryOrTerms : tokenizeSearchTerms(queryOrTerms);
  if (terms.length === 0) return false;
  const hay = String(text || '').toLowerCase();
  return terms.some((t) => hay.includes(t));
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTermsRegex(query?: string): RegExp | null {
  const terms = tokenizeSearchTerms(query);
  if (terms.length === 0) return null;
  const sorted = [...terms].sort((a, b) => b.length - a.length);
  return new RegExp(`(${sorted.map(escapeRegExp).join('|')})`, 'gi');
}

export function highlightPlainText(
  text: string,
  query?: string,
  keyPrefix = 'hl'
): React.ReactNode {
  const str = String(text ?? '');
  if (!str) return str;
  const re = buildTermsRegex(query);
  if (!re) return str;
  const parts = str.split(re);
  if (parts.length <= 1) return str;
  return parts.map((part, idx) => {
    if (idx % 2 === 1 && part) {
      return (
        <mark
          key={`${keyPrefix}-${idx}`}
          className="gw-search-mark rounded-[2px] bg-amber-300/80 px-0.5 text-foreground dark:bg-amber-400/35 dark:text-amber-100"
        >
          {part}
        </mark>
      );
    }
    return part;
  });
}

const SKIP_HIGHLIGHT_TAGS = new Set([
  'button',
  'svg',
  'mark',
  'input',
  'textarea',
  'select',
  'style',
  'script',
]);

export function highlightReactTree(
  node: React.ReactNode,
  query?: string,
  keyPrefix = 'ht'
): React.ReactNode {
  if (!query || !query.trim()) return node;
  if (node == null || typeof node === 'boolean') return node;
  if (typeof node === 'string' || typeof node === 'number') {
    return highlightPlainText(String(node), query, keyPrefix);
  }
  if (Array.isArray(node)) {
    return node.map((child, idx) => (
      <React.Fragment key={`${keyPrefix}-${idx}`}>
        {highlightReactTree(child, query, `${keyPrefix}-${idx}`)}
      </React.Fragment>
    ));
  }
  if (React.isValidElement<{ children?: React.ReactNode; 'data-no-highlight'?: boolean }>(node)) {
    if (typeof node.type === 'string' && SKIP_HIGHLIGHT_TAGS.has(node.type)) {
      return node;
    }
    if (node.props?.['data-no-highlight']) {
      return node;
    }
    if (node.props?.children === undefined || node.props?.children === null) {
      return node;
    }
    const nextChildren = highlightReactTree(node.props.children, query, `${keyPrefix}-c`);
    return React.cloneElement(node, undefined, nextChildren);
  }
  return node;
}
