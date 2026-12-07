import { decodeHtmlEntities, formatIsoShort } from './message-parser.mjs';

const BR_TOKEN = '\uE000BR\uE000';

const HTML_WRAPPER_TAG_RE =
  /<\/?(?:div|span|p|sub|sup|source|kbd|ul|ol|li|a|picture|img|relative-time|details|summary|table|thead|tbody|tr|td|th|blockquote|strong|b|em|i|code|del|s|h[1-6]|hr|br|section|header|footer|article|center|font|small|big|figure|figcaption|caption|colgroup|col|pre|mark|ins|abbr|time|ruby|rt|rp)\b[^>]*>/gi;

function isSafeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function createLinkEl(href, label, onOpenLink) {
  if (!isSafeHttpUrl(href)) {
    return document.createTextNode(label || href);
  }
  const a = document.createElement('a');
  a.className = 'md-link';
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = label || href;
  if (typeof onOpenLink === 'function') {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      onOpenLink(href);
    });
  }
  return a;
}

function cleanHtmlChunk(chunk) {
  let s = String(chunk || '');

  // <a href="..."> containing optional <picture>/<img> or text -> [label](href)
  s = s.replace(
    /<a\b[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    (_m, href, innerRaw) => {
      const imgAlt = innerRaw.match(/<img\b[^>]*alt=["']([^"']+)["'][^>]*>/i);
      const rawLabel = imgAlt
        ? imgAlt[1]
        : decodeHtmlEntities(innerRaw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
      let label = rawLabel.trim();
      if (!label) {
        try {
          label = new URL(href).hostname || '链接';
        } catch {
          label = '链接';
        }
      }
      return `[${label}](${href})`;
    }
  );

  // <picture>...</picture> -> alt text if any
  s = s.replace(/<picture\b[^>]*>([\s\S]*?)<\/picture>/gi, (_m, inner) => {
    const alt = inner.match(/<img\b[^>]*alt=["']([^"']+)["'][^>]*>/i);
    return alt && alt[1].trim() ? alt[1].trim() : '';
  });

  // Standalone <img>
  s = s.replace(/<img\b[^>]*alt=["']([^"']+)["'][^>]*\/?>/gi, (_m, alt) =>
    alt.trim() ? alt.trim() : ''
  );
  s = s.replace(/<img\b[^>]*\/?>/gi, '');

  // <relative-time datetime="...">
  s = s.replace(
    /<relative-time\b[^>]*datetime=["']([^"']+)["'][^>]*>[\s\S]*?<\/relative-time>/gi,
    (_m, dt) => formatIsoShort(dt)
  );
  s = s.replace(/<relative-time\b[^>]*>([\s\S]*?)<\/relative-time>/gi, (_m, inner) =>
    formatIsoShort(inner)
  );

  // Line breaks & inline formatting tags
  s = s.replace(/<br\s*\/?>/gi, BR_TOKEN);
  s = s.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_m, inner) => {
    const clean = inner.replace(/\s+/g, ' ').trim();
    return clean ? `**${clean}**` : '';
  });
  s = s.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_m, inner) => {
    const clean = inner.replace(/\s+/g, ' ').trim();
    return clean ? `*${clean}*` : '';
  });
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner) => {
    const clean = decodeHtmlEntities(inner.replace(/\s+/g, ' ').trim());
    return clean ? `\`${clean}\`` : '';
  });
  s = s.replace(/<(?:del|s)\b[^>]*>([\s\S]*?)<\/(?:del|s)>/gi, (_m, inner) => {
    const clean = inner.replace(/\s+/g, ' ').trim();
    return clean ? `~~${clean}~~` : '';
  });

  // Block-level HTML conveniences
  s = s.replace(/<hr\s*\/?>/gi, '\n---\n');
  s = s.replace(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, level, inner) => {
    const clean = inner.replace(/\s+/g, ' ').trim();
    return clean ? `\n${'#'.repeat(Number(level))} ${clean}\n` : '';
  });
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => {
    const clean = inner.replace(/\s+/g, ' ').trim();
    return clean ? `\n- ${clean}` : '';
  });

  // Strip remaining known HTML wrapper tags while leaving TS/generic <T> intact
  s = s.replace(HTML_WRAPPER_TAG_RE, '');
  s = decodeHtmlEntities(s);
  return s;
}

export function preprocessGithubHtml(text) {
  const parts = String(text || '').split(/(```[\s\S]*?```|`[^`\n]+`)/g);
  return parts
    .map((part) => {
      if (!part) return '';
      if (part.startsWith('```') || part.startsWith('`')) return part;
      return cleanHtmlChunk(part);
    })
    .join('');
}

export function splitDetailsBlocks(text) {
  const src = String(text || '');
  const segments = [];
  const codeProtected = src.split(/(```[\s\S]*?```)/g);
  let mdBuffer = '';

  const flushMd = () => {
    if (mdBuffer) {
      segments.push({ type: 'markdown', text: mdBuffer });
      mdBuffer = '';
    }
  };

  for (const chunk of codeProtected) {
    if (!chunk) continue;
    if (chunk.startsWith('```') && chunk.endsWith('```')) {
      mdBuffer += chunk;
      continue;
    }

    const detailsRe =
      /<details(\b[^>]*)>(?:\s*<summary\b[^>]*>([\s\S]*?)<\/summary>)?([\s\S]*?)<\/details>/gi;
    let last = 0;
    for (const m of chunk.matchAll(detailsRe)) {
      const idx = m.index ?? 0;
      if (idx > last) {
        mdBuffer += chunk.slice(last, idx);
      }
      flushMd();
      const attrs = m[1] || '';
      const rawSummary = m[2] !== undefined ? cleanHtmlChunk(m[2]).replaceAll(BR_TOKEN, ' ').trim() : '';
      segments.push({
        type: 'details',
        summary: rawSummary || '展开详情',
        body: String(m[3] || '').trim(),
        open: /\bopen\b/i.test(attrs),
      });
      last = idx + m[0].length;
    }
    if (last < chunk.length) {
      mdBuffer += chunk.slice(last);
    }
  }

  flushMd();
  return segments;
}

function appendInline(parent, text, { onOpenLink } = {}) {
  const tokenRe =
    /\uE000BR\uE000|`([^`\n]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+)|\*\*([^*\n]+?)\*\*|~~([^~\n]+?)~~|(?<![A-Za-z0-9_])\*([^*\n]+?)\*(?![A-Za-z0-9_])|(?<![A-Za-z0-9_])_([^_\n]+?)_(?![A-Za-z0-9_])|(?<![\w.@])@([A-Za-z0-9._-]+)/g;
  let last = 0;
  for (const m of text.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) {
      parent.appendChild(document.createTextNode(text.slice(last, idx)));
    }
    if (m[0] === BR_TOKEN) {
      parent.appendChild(document.createElement('br'));
    } else if (m[1] !== undefined) {
      const code = document.createElement('code');
      code.className = 'md-inline-code';
      code.textContent = m[1];
      parent.appendChild(code);
    } else if (m[2] !== undefined && m[3] !== undefined) {
      parent.appendChild(createLinkEl(m[3], m[2], onOpenLink));
    } else if (m[4] !== undefined) {
      const cleanUrl = m[4].replace(/[.,;:!?)]+$/, '');
      const trail = m[4].slice(cleanUrl.length);
      parent.appendChild(createLinkEl(cleanUrl, cleanUrl, onOpenLink));
      if (trail) parent.appendChild(document.createTextNode(trail));
    } else if (m[5] !== undefined) {
      const strong = document.createElement('strong');
      strong.textContent = m[5];
      parent.appendChild(strong);
    } else if (m[6] !== undefined) {
      const del = document.createElement('del');
      del.textContent = m[6];
      parent.appendChild(del);
    } else if (m[7] !== undefined) {
      const em = document.createElement('em');
      em.textContent = m[7];
      parent.appendChild(em);
    } else if (m[8] !== undefined) {
      const em = document.createElement('em');
      em.textContent = m[8];
      parent.appendChild(em);
    } else if (m[9] !== undefined) {
      const span = document.createElement('span');
      span.className = 'md-mention';
      span.textContent = `@${m[9]}`;
      parent.appendChild(span);
    }
    last = idx + m[0].length;
  }
  if (last < text.length) {
    parent.appendChild(document.createTextNode(text.slice(last)));
  }
}

function isTableSeparatorLine(line) {
  return /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/.test(line);
}

function isHrLine(line) {
  return /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line);
}

function splitTableCells(line) {
  const trimmed = String(line || '').trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
}

function isShortNowrapCell(cellText) {
  const plain = String(cellText || '')
    .replaceAll(BR_TOKEN, ' ')
    .replace(/[`*_~]/g, '')
    .trim();
  return plain.length > 0 && plain.length <= 10 && !/\s/.test(plain) && !plain.includes('http');
}

function renderMarkdownBlocks(rawText, { onOpenLink } = {}) {
  const frag = document.createDocumentFragment();
  const normalizedText = preprocessGithubHtml(rawText);
  const segments = String(normalizedText || '').split(/(```[\s\S]*?```)/g);

  for (const seg of segments) {
    if (!seg) continue;
    if (seg.startsWith('```') && seg.endsWith('```') && seg.length >= 6) {
      const innerRaw = seg.slice(3, -3);
      const firstNewline = innerRaw.indexOf('\n');
      const lang = firstNewline >= 0 ? innerRaw.slice(0, firstNewline).trim() : '';
      const codeBody =
        firstNewline >= 0 ? innerRaw.slice(firstNewline + 1).replace(/\n$/, '') : innerRaw;

      const pre = document.createElement('pre');
      pre.className = 'md-code-block';
      if (lang) {
        const langBadge = document.createElement('span');
        langBadge.className = 'md-code-lang';
        langBadge.textContent = lang;
        pre.appendChild(langBadge);
      }
      const code = document.createElement('code');
      code.textContent = codeBody;
      pre.appendChild(code);
      frag.appendChild(pre);
      continue;
    }

    const lines = seg.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }

      // Headings
      const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = Math.min(4, headingMatch[1].length);
        const h = document.createElement(`h${level + 1}`);
        h.className = `md-heading md-h${level}`;
        appendInline(h, headingMatch[2], { onOpenLink });
        frag.appendChild(h);
        i += 1;
        continue;
      }

      // Table
      if (
        line.includes('|') &&
        i + 1 < lines.length &&
        isTableSeparatorLine(lines[i + 1])
      ) {
        const headers = splitTableCells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          rows.push(splitTableCells(lines[i]));
          i += 1;
        }
        const wrap = document.createElement('div');
        wrap.className = 'md-table-wrap';
        const table = document.createElement('table');
        table.className = 'md-table';
        const thead = document.createElement('thead');
        const trHead = document.createElement('tr');
        for (const hCell of headers) {
          const th = document.createElement('th');
          appendInline(th, hCell, { onOpenLink });
          trHead.appendChild(th);
        }
        thead.appendChild(trHead);
        table.appendChild(thead);

        if (rows.length > 0) {
          const tbody = document.createElement('tbody');
          for (const row of rows) {
            const tr = document.createElement('tr');
            for (let c = 0; c < headers.length; c += 1) {
              const td = document.createElement('td');
              const cellText = row[c] || '';
              if (isShortNowrapCell(cellText)) {
                td.className = 'md-cell-nowrap';
              }
              appendInline(td, cellText, { onOpenLink });
              tr.appendChild(td);
            }
            tbody.appendChild(tr);
          }
          table.appendChild(tbody);
        }
        wrap.appendChild(table);
        frag.appendChild(wrap);
        continue;
      }

      // Horizontal Rule
      if (isHrLine(line)) {
        const hr = document.createElement('hr');
        hr.className = 'md-hr';
        frag.appendChild(hr);
        i += 1;
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(line)) {
        const bq = document.createElement('blockquote');
        bq.className = 'md-quote';
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        quoteLines.forEach((ql, idx) => {
          appendInline(bq, ql, { onOpenLink });
          if (idx < quoteLines.length - 1) bq.appendChild(document.createElement('br'));
        });
        frag.appendChild(bq);
        continue;
      }

      // Unordered / Task List
      if (/^\s*[-*+]\s+/.test(line)) {
        const ul = document.createElement('ul');
        ul.className = 'md-list';
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const itemRaw = lines[i].replace(/^\s*[-*+]\s+/, '');
          const li = document.createElement('li');
          const taskMatch = itemRaw.match(/^\[([ xX])\]\s*(.*)$/);
          if (taskMatch) {
            li.className = 'md-task-item';
            const box = document.createElement('input');
            box.type = 'checkbox';
            box.disabled = true;
            box.checked = taskMatch[1].toLowerCase() === 'x';
            li.appendChild(box);
            const span = document.createElement('span');
            appendInline(span, taskMatch[2], { onOpenLink });
            li.appendChild(span);
          } else {
            appendInline(li, itemRaw, { onOpenLink });
          }
          ul.appendChild(li);
          i += 1;
        }
        frag.appendChild(ul);
        continue;
      }

      // Ordered List
      if (/^\s*\d+\.\s+/.test(line)) {
        const ol = document.createElement('ol');
        ol.className = 'md-list';
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const itemRaw = lines[i].replace(/^\s*\d+\.\s+/, '');
          const li = document.createElement('li');
          appendInline(li, itemRaw, { onOpenLink });
          ol.appendChild(li);
          i += 1;
        }
        frag.appendChild(ol);
        continue;
      }

      // Paragraph
      const pLines = [];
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
      const p = document.createElement('p');
      p.className = 'md-para';
      pLines.forEach((pl, idx) => {
        appendInline(p, pl, { onOpenLink });
        if (idx < pLines.length - 1) p.appendChild(document.createElement('br'));
      });
      frag.appendChild(p);
    }
  }

  return frag;
}

function renderMarkdownTree(text, { onOpenLink, depth = 0 } = {}) {
  if (depth >= 3) {
    return renderMarkdownBlocks(text, { onOpenLink });
  }
  const frag = document.createDocumentFragment();
  const segments = splitDetailsBlocks(text);
  for (const seg of segments) {
    if (seg.type === 'markdown') {
      frag.appendChild(renderMarkdownBlocks(seg.text, { onOpenLink }));
      continue;
    }
    const det = document.createElement('details');
    det.className = 'md-details';
    if (seg.open) det.open = true;

    const sum = document.createElement('summary');
    sum.className = 'md-details-summary';
    appendInline(sum, seg.summary, { onOpenLink });

    const detBody = document.createElement('div');
    detBody.className = 'md-details-body';
    if (seg.body) {
      detBody.appendChild(renderMarkdownTree(seg.body, { onOpenLink, depth: depth + 1 }));
    } else {
      const muted = document.createElement('span');
      muted.className = 'muted-text';
      muted.textContent = '(无更多详情)';
      detBody.appendChild(muted);
    }

    det.append(sum, detBody);
    frag.appendChild(det);
  }
  return frag;
}

export function renderMarkdownContent(
  text,
  {
    collapseHtmlComments = true,
    collapsible = false,
    showCommentBadge = false,
    maxFoldChars = 620,
    maxFoldLines = 15,
    onOpenLink,
  } = {}
) {
  const container = document.createElement('div');
  container.className = 'md-root';

  const raw = String(text || '');
  const hiddenComments = [];
  let visibleText = raw;

  if (collapseHtmlComments) {
    visibleText = raw
      .replace(/<!--[\s\S]*?-->/g, (m) => {
        hiddenComments.push(m.trim());
        return '';
      })
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const bodyEl = document.createElement('div');
  bodyEl.className = 'md-body';
  if (visibleText) {
    bodyEl.appendChild(renderMarkdownTree(visibleText, { onOpenLink }));
  } else if (hiddenComments.length > 0) {
    const muted = document.createElement('span');
    muted.className = 'muted-text';
    muted.textContent = '(仅含隐藏标记或模板注释)';
    bodyEl.appendChild(muted);
  } else {
    const muted = document.createElement('span');
    muted.className = 'muted-text';
    muted.textContent = '(正文为空)';
    bodyEl.appendChild(muted);
  }

  const lineCount = visibleText.split(/\r?\n/).length;
  const shouldFold = collapsible && (visibleText.length > maxFoldChars || lineCount > maxFoldLines);
  if (shouldFold) {
    bodyEl.classList.add('md-collapsed');
  }
  container.appendChild(bodyEl);

  const controls = document.createElement('div');
  controls.className = 'md-controls';

  if (shouldFold) {
    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn btn-compact btn-ghost md-fold-btn';
    toggleBtn.textContent = '展开完整内容';
    toggleBtn.addEventListener('click', () => {
      const collapsed = bodyEl.classList.toggle('md-collapsed');
      toggleBtn.textContent = collapsed ? '展开完整内容' : '收起长内容';
    });
    controls.appendChild(toggleBtn);
  }

  if (showCommentBadge && hiddenComments.length > 0) {
    const commentBtn = document.createElement('button');
    commentBtn.type = 'button';
    commentBtn.className = 'btn btn-compact btn-ghost';
    commentBtn.textContent = `已折叠 ${hiddenComments.length} 段 HTML 注释`;
    const commentPre = document.createElement('pre');
    commentPre.className = 'md-code-block hidden';
    commentPre.textContent = hiddenComments.join('\n');
    commentBtn.addEventListener('click', () => {
      const isHidden = commentPre.classList.toggle('hidden');
      commentBtn.textContent = isHidden
        ? `已折叠 ${hiddenComments.length} 段 HTML 注释`
        : '隐藏 HTML 注释';
    });
    controls.appendChild(commentBtn);
    container.appendChild(controls);
    container.appendChild(commentPre);
    return container;
  }

  if (controls.childNodes.length > 0) {
    container.appendChild(controls);
  }
  return container;
}
