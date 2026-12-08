export const DEFAULT_LABEL_RE = /^(叫醒|评审)[:：]\s*(\S+)$/;
export const WAKE_MARKER_RE = /<!--\s*wake:([^:\s>]+):([^\s>]+)\s*-->/g;
export const HEARTBEAT_MARKER_RE = /<!--\s*wake-agent:([^\s>]+)\s*-->/;

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Parse a GitHub label against the default wake/review convention and optional custom mappings.
 * Returns { action, id, label, kind } or null.
 */
export function parseLabel(name = '', customMappings = []) {
  const clean = String(name || '').trim();
  if (!clean) return null;

  const builtinMatch = clean.match(DEFAULT_LABEL_RE);
  if (builtinMatch) {
    return {
      action: builtinMatch[1] === '叫醒' ? '派活' : '评审',
      id: builtinMatch[2],
      label: clean,
      kind: 'builtin',
    };
  }

  if (Array.isArray(customMappings)) {
    for (const mapping of customMappings) {
      if (!mapping || typeof mapping !== 'object') continue;
      const action = String(mapping.action || '派活').trim() || '派活';
      const mappedId = String(mapping.agentId || '*').trim() || '*';
      if (mapping.pattern) {
        try {
          const re = new RegExp(String(mapping.pattern));
          const m = clean.match(re);
          if (m) {
            return {
              action,
              id: m[1] || mappedId,
              label: clean,
              kind: 'custom',
            };
          }
        } catch {
          // ignore invalid custom regex
        }
      }
      if (mapping.label && String(mapping.label).trim().toLowerCase() === clean.toLowerCase()) {
        return {
          action,
          id: mappedId,
          label: clean,
          kind: 'custom',
        };
      }
    }
  }

  return null;
}

/**
 * Extract all idempotent `<!-- wake:{id}:{delivery} -->` markers from text.
 */
export function extractWakeMarkers(text = '') {
  const raw = String(text || '');
  const out = [];
  for (const m of raw.matchAll(WAKE_MARKER_RE)) {
    out.push({
      id: m[1],
      delivery: m[2],
      raw: m[0],
    });
  }
  return out;
}

export function formatWakeMarker(id, delivery) {
  return `<!-- wake:${id}:${delivery} -->`;
}

export function isHeartbeatComment(text = '') {
  return HEARTBEAT_MARKER_RE.test(String(text || ''));
}

function stripNonMentionMarkdown(text = '') {
  return String(text || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/^[ \t]*>.*$/gm, ' ');
}

/**
 * Check whether text explicitly mentions `@handle` (case-insensitive, ASCII identifier boundary safe).
 */
export function hasAtMention(text = '', handle = '') {
  const clean = String(handle || '').trim().replace(/^@/, '');
  if (!clean) return false;
  const cleanedText = stripNonMentionMarkdown(text);
  const escaped = escapeRegExp(clean);
  const re = new RegExp(
    `(?<![A-Za-z0-9_.-])@${escaped}(?![A-Za-z0-9_-]|\\.[A-Za-z])`,
    'i'
  );
  return re.test(cleanedText);
}

/**
 * Match the first `@handle` from an ordered candidate list against text.
 */
export function matchMentionHandle(text = '', handles = []) {
  const seen = new Set();
  for (const raw of handles || []) {
    const clean = String(raw || '').trim().replace(/^@/, '');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (hasAtMention(text, clean)) {
      return clean;
    }
  }
  return '';
}

/**
 * Build heartbeat comment body strictly compatible with wake-agent.mjs (must NOT contain 【 or 】).
 */
export function heartbeatBody(agentId, { at, open, host }) {
  return `<!-- wake-agent:${agentId} -->\n唤醒器心跳 ${agentId}：${at} 在线（${host}），这次查到带它标签的待办 ${open} 件。超过 2 小时没更新就是离线了。`;
}

export function buildSessionKey(repo, number) {
  return `${String(repo).trim()}#${Number(number)}`;
}

export function buildLabelStateKey(repo, number, action) {
  return `${String(repo).trim()}#${Number(number)}:${String(action).trim()}`;
}

export function buildAssigneeStateKey(repo, number, login) {
  return `${String(repo || '').trim().toLowerCase()}#${Number(number)}::${String(login || '').trim().toLowerCase()}`;
}

export function buildAgentConversationTitle(project, session) {
  const prefix = project?.alias || project?.repo || session?.repo || 'GitHub';
  const rawTitle = String(session?.title || '').replace(/\s+/g, ' ').trim();
  const shortTitle = rawTitle.length > 64 ? `${rawTitle.slice(0, 61)}...` : rawTitle;
  return `[${prefix}] #${session.number}${shortTitle ? ` ${shortTitle}` : ''}`;
}

export function buildWakeupPrompt({ project, session, action, matchedRule, eventKey, summary = '' }) {
  const projectLabel = project?.alias ? `${project.alias} (${project.repo})` : (project?.repo || session.repo);
  const what = session.kind === 'pr' ? `PR #${session.number}` : `#${session.number}`;
  const cleanSummary = String(summary || session.last_preview || session.title || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const truncatedSummary = cleanSummary.length > 260 ? `${cleanSummary.slice(0, 257)}...` : cleanSummary;

  return [
    `[GitHub Wakeup] ${projectLabel} ${what} | ${action} (${matchedRule})`,
    `标题：${session.title || what}`,
    `链接：${session.html_url || ''}`,
    `摘要：${truncatedSummary || '(无摘要，请读取完整正本)'}`,
    '',
    `ref: repo=${session.repo} number=${session.number} kind=${session.kind === 'pr' ? 'pr' : 'issue'} action=${action} event=${eventKey}`,
  ].join('\n');
}

export function parseAgentApiConversationId(stdout = '') {
  const raw = String(stdout || '').trim();
  if (!raw) return '';

  try {
    const parsed = JSON.parse(raw);
    const candidates = [
      parsed?.conversationId,
      parsed?.cascadeId,
      parsed?.id,
      parsed?.response?.conversationId,
      parsed?.response?.cascadeId,
      parsed?.response?.id,
      parsed?.conversationMetadata?.metadata?.rootConversationId,
    ];
    for (const c of candidates) {
      if (typeof c === 'string' && c.trim()) {
        return c.trim();
      }
    }
  } catch {
    // plain text fallback
  }

  const uuidMatch = raw.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (uuidMatch) return uuidMatch[0];

  const firstLine = raw.split(/\r?\n/).map((s) => s.trim()).find(Boolean) || '';
  if (firstLine && !firstLine.includes(' ')) return firstLine;
  return '';
}

export function getWorkflowYamlTemplate({
  agentId = 'your-agent',
  defaultReviewer = 'reviewer-ai',
  prInboxNumber = '',
  watchWorkflow = true,
} = {}) {
  const cleanAgent = String(agentId || 'your-agent').trim() || 'your-agent';
  const cleanReviewer = String(defaultReviewer || '').trim();
  const inboxNum = Number(prInboxNumber) > 0 ? Number(prInboxNumber) : null;

  const lines = [
    'name: Agent Wake',
    '',
    'on:',
    '  issues:',
    '    types: [opened, labeled]',
    '  pull_request_target:',
    '    types: [opened, labeled, ready_for_review]',
  ];

  if (watchWorkflow) {
    lines.push(
      '  workflow_run:',
      '    workflows: ["CI"]',
      '    types: [completed]'
    );
  }

  lines.push(
    '',
    'permissions:',
    '  issues: write',
    '  pull-requests: write',
    '  actions: read',
    '',
    'jobs:',
    '  wake-label-or-pr:',
    '    if: github.event_name != \'workflow_run\'',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - name: Dispatch idempotent wake trace',
    '        uses: actions/github-script@v7',
    '        with:',
    '          script: |',
    '            const ev = context.payload;',
    '            const item = ev.pull_request || ev.issue;',
    '            if (!item) return;',
    '            const delivery = `${context.runId}-${context.runAttempt}`;',
    '            let labelName = ev.label?.name || "";',
  );

  if (cleanReviewer) {
    lines.push(
      '            // Auto-assign review label when PR opens or becomes ready_for_review',
      '            if (!labelName && ev.pull_request && !ev.pull_request.draft) {',
      '              const hasWake = (ev.pull_request.labels || []).some((l) => /^(叫醒|评审)[:：]\\s*\\S+$/.test(l.name));',
      '              if (!hasWake) {',
      `                labelName = "评审:${cleanReviewer}";`,
      '                await github.rest.issues.addLabels({',
      '                  owner: context.repo.owner,',
      '                  repo: context.repo.repo,',
      '                  issue_number: item.number,',
      '                  labels: [labelName],',
      '                });',
      '              }',
      '            }',
    );
  }

  lines.push(
    '            const match = labelName.match(/^(叫醒|评审)[:：]\\s*(\\S+)$/);',
    '            if (!match) return;',
    '            const action = match[1] === "叫醒" ? "派活" : "评审";',
    '            const targetId = match[2];',
    '            const marker = `<!-- wake:${targetId}:${delivery} -->`;',
    '            const { data: comments } = await github.rest.issues.listComments({',
    '              owner: context.repo.owner,',
    '              repo: context.repo.repo,',
    '              issue_number: item.number,',
    '              per_page: 100,',
    '            });',
    '            if (comments.some((c) => (c.body || "").includes(marker))) return;',
    '            const what = ev.pull_request ? `PR #${item.number}` : `#${item.number}`;',
    '            const note = `${marker}\\n[GitHub Wakeup Trace] 已标记 ${what} 给 ${targetId} (${action})，等待本地 GitHub Wakeup 轮询投递。`;',
    '            await github.rest.issues.createComment({',
    '              owner: context.repo.owner,',
    '              repo: context.repo.repo,',
    '              issue_number: item.number,',
    '              body: note,',
    '            });',
  );

  if (inboxNum) {
    lines.push(
      `            if (item.number !== ${inboxNum}) {`,
      '              await github.rest.issues.createComment({',
      '                owner: context.repo.owner,',
      '                repo: context.repo.repo,',
      `                issue_number: ${inboxNum},`,
      '                body: `${marker}\\n[派活箱转发] ${what} (${action}) -> ${targetId}: ${item.html_url}`,',
      '              });',
      '            }',
    );
  }

  if (watchWorkflow) {
    lines.push(
      '',
      '  wake-ci-failure:',
      '    if: github.event_name == \'workflow_run\' && github.event.workflow_run.conclusion == \'failure\'',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: Notify associated PR on CI failure',
      '        uses: actions/github-script@v7',
      '        with:',
      '          script: |',
      '            const run = context.payload.workflow_run;',
      '            const prs = run?.pull_requests || [];',
      '            if (prs.length === 0) return;',
      `            const targetId = "${cleanAgent}";`,
      '            const marker = `<!-- wake:${targetId}:wf-${run.id}-${run.run_attempt} -->`;',
      '            for (const pr of prs) {',
      '              await github.rest.issues.addLabels({',
      '                owner: context.repo.owner,',
      '                repo: context.repo.repo,',
      '                issue_number: pr.number,',
      '                labels: [`叫醒:${targetId}`],',
      '              });',
      '              await github.rest.issues.createComment({',
      '                owner: context.repo.owner,',
      '                repo: context.repo.repo,',
      '                issue_number: pr.number,',
      '                body: `${marker}\\n[CI Failure] Workflow "${run.name}" failed on ${run.head_branch}: ${run.html_url}`,',
      '              });',
      '            }',
    );
  }

  return lines.join('\n') + '\n';
}
