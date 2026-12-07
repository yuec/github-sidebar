import { buildSessionKey, buildWakeupPrompt, formatWakeMarker } from './protocol.mjs';

export function getDemoProjects() {
  const now = Date.now();
  return [
    {
      id: 'demo-billing-engine',
      repo: 'acme-cloud/billing-engine',
      alias: '计费核心引擎 (Demo)',
      cwd: '/workspace/demo/billing-engine',
      agentId: 'dev-bot',
      enabled: true,
      pollIntervalSec: 300,
      routeMode: 'active-pane',
      projectConversationId: '',
      model: 'pro',
      cooldownSec: 30,
      baselineOnlyOnFirstSync: true,
      customLabelMappings: [],
      prInboxNumber: 130,
      watchWorkflows: true,
      watchMentions: true,
      watchPinnedComments: true,
      heartbeatEnabled: true,
      heartbeatIssue: 100,
      heartbeatEveryMin: 60,
      isDemo: true,
      demoHeartbeatAt: new Date(now - 14 * 60 * 1000).toISOString(),
    },
    {
      id: 'demo-edge-gateway',
      repo: 'acme-cloud/edge-gateway',
      alias: '边缘网关服务 (Demo)',
      cwd: '/workspace/demo/edge-gateway',
      agentId: 'dev-bot',
      enabled: true,
      pollIntervalSec: 180,
      routeMode: 'active-pane',
      projectConversationId: '',
      model: 'inherit',
      cooldownSec: 30,
      baselineOnlyOnFirstSync: true,
      customLabelMappings: [],
      prInboxNumber: null,
      watchWorkflows: true,
      watchMentions: true,
      watchPinnedComments: true,
      heartbeatEnabled: true,
      heartbeatIssue: 12,
      heartbeatEveryMin: 60,
      isDemo: true,
      demoHeartbeatAt: new Date(now - 155 * 60 * 1000).toISOString(),
    },
  ];
}

let demoEventCounter = 100;

export function ensureDemoData(db) {
  if (db.hasDemoData()) {
    return false;
  }

  const now = Date.now();
  const minAgo = (m) => now - m * 60 * 1000;
  const isoAgo = (m) => new Date(minAgo(m)).toISOString();

  const projects = getDemoProjects();
  db.setKv(`heartbeat_state:${projects[0].id}`, {
    beatAt: projects[0].demoHeartbeatAt,
    beatCommentId: 900001,
  });
  db.setKv(`heartbeat_state:${projects[1].id}`, {
    beatAt: projects[1].demoHeartbeatAt,
    beatCommentId: 900002,
  });

  const s1Key = buildSessionKey('acme-cloud/billing-engine', 128);
  const s2Key = buildSessionKey('acme-cloud/billing-engine', 134);
  const s3Key = buildSessionKey('acme-cloud/billing-engine', 121);
  const s4Key = buildSessionKey('acme-cloud/edge-gateway', 45);
  const s5Key = buildSessionKey('acme-cloud/edge-gateway', 39);

  db.upsertSessions(
    [
      {
        session_key: s1Key,
        project_id: 'demo-billing-engine',
        repo: 'acme-cloud/billing-engine',
        number: 128,
        kind: 'issue',
        title: '修复分账日结幂等键在重试时偶发重复扣款',
        body: [
          '### 背景与复现路径',
          '华东集群在 02:00 批处理窗口遇到上游超时重试时，`settlement_ledger` 表存在重复入账。',
          '',
          '- [x] 定位幂等键拼接遗漏 `batch_date`',
          '- [ ] 补充并发重入单测并验证回滚脚本',
          '',
          '| 字段 | 现网口径 | 目标口径 |',
          '| :--- | :--- | :--- |',
          '| idempotency_key | `order_id` | `order_id:batch_date` |',
          '| retry_window | 30s | 120s |',
          '',
          '```sql',
          'SELECT order_id, COUNT(*) FROM settlement_ledger GROUP BY 1 HAVING COUNT(*) > 1;',
          '```',
        ].join('\n'),
        state: 'open',
        author_login: 'lin-ops',
        html_url: 'https://github.com/acme-cloud/billing-engine/issues/128',
        labels: [
          { name: '叫醒:dev-bot', color: 'd93f0b' },
          { name: 'p0-incident', color: 'b60205' },
          { name: 'ledger', color: '0e8a16' },
        ],
        last_actor: 'github-actions[bot]',
        last_preview: '已触发 叫醒:dev-bot 派活，等待本地执行认领并开 PR',
        last_event_at: minAgo(8),
        updated_at_iso: isoAgo(8),
        unread_count: 2,
        pending_wakeup: true,
        pending_action: '派活',
        pinned: true,
        participated: true,
        source: 'demo',
      },
      {
        session_key: s2Key,
        project_id: 'demo-billing-engine',
        repo: 'acme-cloud/billing-engine',
        number: 134,
        kind: 'pr',
        title: 'feat(reconcile): 增加跨币种汇率快照锁定与差异告警',
        body: [
          '本 PR 为跨币种对账引入交易时刻汇率快照，避免 T+1 清算漂移。',
          '',
          '### 改动清单',
          '- 新增 `fx_snapshot_rate` 字段校验',
          '- 对账差异超过 `0.01` 自动进入人工复核队列',
        ].join('\n'),
        state: 'open',
        is_draft: false,
        author_login: 'alex-dev',
        html_url: 'https://github.com/acme-cloud/billing-engine/pull/134',
        labels: [
          { name: '评审:dev-bot', color: '5319e7' },
          { name: 'finance', color: '1d76db' },
        ],
        last_actor: 'alex-dev',
        last_preview: '已补全边界测试用例，请 dev-bot 进行 PR Review',
        last_event_at: minAgo(22),
        updated_at_iso: isoAgo(22),
        unread_count: 1,
        pending_wakeup: true,
        pending_action: '评审',
        source: 'demo',
      },
      {
        session_key: s3Key,
        project_id: 'demo-billing-engine',
        repo: 'acme-cloud/billing-engine',
        number: 121,
        kind: 'pr',
        title: 'chore(metrics): 暴露账单批处理延迟直方图指标',
        body: '接入 Prometheus Histogram 监控批处理阶段耗时。',
        state: 'closed',
        is_merged: true,
        author_login: 'yuec',
        html_url: 'https://github.com/acme-cloud/billing-engine/pull/121',
        labels: [{ name: 'observability', color: '0075ca' }],
        last_actor: 'alex-dev',
        last_preview: 'APPROVED 并已合并至 main 分支',
        last_event_at: minAgo(320),
        updated_at_iso: isoAgo(320),
        unread_count: 0,
        pending_wakeup: false,
        source: 'demo',
      },
      {
        session_key: s4Key,
        project_id: 'demo-edge-gateway',
        repo: 'acme-cloud/edge-gateway',
        number: 45,
        kind: 'pr',
        title: 'fix(ratelimit): 修正多租户令牌桶突发配额计算溢出',
        body: [
          '修正大流量租户在 `burst * 1000` 场景下 32 位整型溢出问题。',
          '',
          '<!-- 内部提示：此模板区块可在折叠噪声时自动隐藏 -->',
          '<!-- checklist-template: v2 -->',
        ].join('\n'),
        state: 'open',
        author_login: 'sarah-gw',
        html_url: 'https://github.com/acme-cloud/edge-gateway/pull/45',
        labels: [
          { name: '叫醒:dev-bot', color: 'd93f0b' },
          { name: 'ci-failed', color: 'e11d48' },
        ],
        last_actor: 'github-actions[bot]',
        last_preview: 'CI Workflow "Unit & Race Tests" 失败，并提及 @dev-bot',
        last_event_at: minAgo(4),
        updated_at_iso: isoAgo(4),
        unread_count: 3,
        pending_wakeup: true,
        pending_action: 'CI 失败',
        pinned: true,
        source: 'demo',
      },
      {
        session_key: s5Key,
        project_id: 'demo-edge-gateway',
        repo: 'acme-cloud/edge-gateway',
        number: 39,
        kind: 'issue',
        title: '讨论：WebSocket 心跳超时参数从 15s 调整为 30s',
        body: '弱网移动端子节点重连频繁，建议评估延长保活窗口对内存占用的影响。',
        state: 'open',
        author_login: 'yuec',
        html_url: 'https://github.com/acme-cloud/edge-gateway/issues/39',
        labels: [{ name: 'rfc', color: 'fbca04' }],
        last_actor: 'sarah-gw',
        last_preview: '赞成先做压测对比，下周发布前敲定默认值',
        last_event_at: minAgo(140),
        updated_at_iso: isoAgo(140),
        unread_count: 0,
        pending_wakeup: false,
        participated: true,
        source: 'demo',
      },
    ],
    { bumpSeq: false }
  );

  // Bind s1 to a demo Antigravity conversation ID
  db.bindIssueSession({
    sessionKey: s1Key,
    conversationId: 'demo-conv-billing-128-9f3a',
    routeMode: 'active-pane',
    title: '[计费核心引擎] #128 修复分账日结幂等键在重试时偶发重复扣款',
  });

  // Timeline events for s1
  db.upsertTimelineEvents(
    s1Key,
    [
      {
        event_uid: 'comment:1001',
        event_type: 'comment',
        author_login: 'yuec',
        is_self: true,
        body: '我先查了一下日志，02:04 分有三笔请求同时命中了上游 504 重试，请重点看 `LedgerWriter.append()`。',
        created_at_ms: minAgo(25),
        source: 'demo',
      },
      {
        event_uid: 'comment:1002',
        event_type: 'system_wake',
        author_login: 'github-actions[bot]',
        is_bot: true,
        body: `${formatWakeMarker('dev-bot', 'deliv-1001')}\n[GitHub Wakeup Trace] 已标记 #128 给 dev-bot (派活)，等待本地唤醒器投递。`,
        wake_markers: [{ id: 'dev-bot', delivery: 'deliv-1001' }],
        metadata: { action: '派活', targetId: 'dev-bot', delivery: 'deliv-1001' },
        created_at_ms: minAgo(12),
        source: 'demo',
      },
      {
        event_uid: 'sys:dispatch:1001',
        event_type: 'system_dispatch',
        author_login: 'github-wakeup',
        is_bot: true,
        body: '已通过 active-pane 路由投递至当前侧栏对话（示例）',
        metadata: {
          routeMode: 'active-pane',
          conversationId: 'demo-conv-billing-128-9f3a',
          status: 'sent',
          rule: 'label:派活',
        },
        created_at_ms: minAgo(8),
        source: 'demo',
      },
    ],
    { bumpSeq: false }
  );

  // Timeline events for s2 (PR with reviews)
  db.upsertTimelineEvents(
    s2Key,
    [
      {
        event_uid: 'review:2001',
        event_type: 'review',
        author_login: 'lin-ops',
        review_state: 'CHANGES_REQUESTED',
        body: '汇率精度这里建议统一使用 `Decimal` 字符串传参，避免 IEEE754 浮点误差。',
        created_at_ms: minAgo(45),
        source: 'demo',
      },
      {
        event_uid: 'comment:2002',
        event_type: 'comment',
        author_login: 'alex-dev',
        body: '已按建议切换为 `Decimal(18, 6)` 并补充了 JPY / USD 边界单测，重新请求评审。',
        created_at_ms: minAgo(24),
        source: 'demo',
      },
      {
        event_uid: 'comment:2003',
        event_type: 'system_wake',
        author_login: 'github-actions[bot]',
        is_bot: true,
        body: `${formatWakeMarker('dev-bot', 'deliv-2003')}\n[GitHub Wakeup Trace] 已标记 PR #134 给 dev-bot (评审)。`,
        wake_markers: [{ id: 'dev-bot', delivery: 'deliv-2003' }],
        metadata: { action: '评审', targetId: 'dev-bot', delivery: 'deliv-2003' },
        created_at_ms: minAgo(22),
        source: 'demo',
      },
    ],
    { bumpSeq: false }
  );

  // Timeline events for s3 (Merged PR)
  db.upsertTimelineEvents(
    s3Key,
    [
      {
        event_uid: 'review:3001',
        event_type: 'review',
        author_login: 'alex-dev',
        review_state: 'APPROVED',
        body: '指标命名规范，Prometheus bucket 分布合理，已批准并合并。',
        created_at_ms: minAgo(320),
        source: 'demo',
      },
    ],
    { bumpSeq: false }
  );

  // Timeline events for s4 (CI Failure + Mention)
  db.upsertTimelineEvents(
    s4Key,
    [
      {
        event_uid: 'sys:ci:4001',
        event_type: 'system_ci',
        author_login: 'github-actions[bot]',
        is_bot: true,
        body: 'Workflow "Unit & Race Tests" 在分支 `fix/ratelimit-overflow` 执行失败 (conclusion=failure)，`TestBurstQuota64Bit` 触发数据竞争告警。',
        html_url: 'https://github.com/acme-cloud/edge-gateway/actions/runs/998877',
        metadata: { workflow: 'Unit & Race Tests', branch: 'fix/ratelimit-overflow', conclusion: 'failure' },
        created_at_ms: minAgo(6),
        source: 'demo',
      },
      {
        event_uid: 'comment:4002',
        event_type: 'comment',
        author_login: 'sarah-gw',
        body: '@dev-bot 请优先看下这次 CI race detector 报错，疑似原子计数器读写的并发问题。',
        created_at_ms: minAgo(4),
        source: 'demo',
      },
    ],
    { bumpSeq: false }
  );

  // Timeline events for s5
  db.upsertTimelineEvents(
    s5Key,
    [
      {
        event_uid: 'comment:5001',
        event_type: 'comment',
        author_login: 'sarah-gw',
        body: '赞成先做压测对比，下周发布前敲定默认值。',
        created_at_ms: minAgo(140),
        source: 'demo',
      },
    ],
    { bumpSeq: false }
  );

  // Sample wakeup_log entries
  db.tryInsertWakeupClaim({
    eventKey: `demo:${s1Key}:1`,
    projectId: 'demo-billing-engine',
    sessionKey: s1Key,
    repo: 'acme-cloud/billing-engine',
    number: 128,
    kind: 'issue',
    matchedRule: 'label:派活',
    routeMode: 'active-pane',
    targetConversationId: 'demo-conv-billing-128-9f3a',
    status: 'sent',
    detail: 'Demo 续聊投递成功',
    promptPreview: '[GitHub Wakeup] 计费核心引擎 #128 | 派活',
  });

  db.tryInsertWakeupClaim({
    eventKey: `demo:${s4Key}:1`,
    projectId: 'demo-edge-gateway',
    sessionKey: s4Key,
    repo: 'acme-cloud/edge-gateway',
    number: 45,
    kind: 'pr',
    matchedRule: 'workflow:ci_failed',
    routeMode: 'active-pane',
    targetConversationId: '',
    status: 'seeded',
    detail: 'Demo 基线条目（可在 UI 点击「唤醒 Agent」体验）',
    promptPreview: '[GitHub Wakeup] 边缘网关服务 PR #45 | CI 失败',
  });

  db.setActiveView('demo-billing-engine', s1Key);
  db.bumpSyncSeq();
  return true;
}

export function injectDemoWakeupEvent(db, sessionKey, { action = '派活' } = {}) {
  ensureDemoData(db);
  demoEventCounter += 1;
  const session = db.getSession(sessionKey) || db.listSessions({ source: 'demo' })[0];
  if (!session) {
    throw new Error('没有可用的 Demo 会话');
  }

  const now = Date.now();
  const delivery = `demo-${now}-${demoEventCounter}`;
  const marker = formatWakeMarker('dev-bot', delivery);
  const eventUid = `comment:demo:${delivery}`;
  const text = `${marker}\n[模拟实时 GitHub 事件] 刚刚新增标签触发 **${action}**，并请求执行者检查最新改动。`;

  db.upsertTimelineEvents(session.session_key, [
    {
      event_uid: eventUid,
      event_type: 'system_wake',
      author_login: 'github-actions[bot]',
      is_bot: true,
      body: text,
      wake_markers: [{ id: 'dev-bot', delivery }],
      metadata: { action, targetId: 'dev-bot', delivery },
      created_at_ms: now,
      source: 'demo',
    },
  ]);

  db.updateSessionFlags(session.session_key, {
    pending_wakeup: true,
    pending_action: action,
    unread_count: session.unread_count + 1,
    last_actor: 'github-actions[bot]',
    last_preview: `模拟触发 ${action} (${delivery})`,
    last_event_at: now,
  });

  const projects = getDemoProjects();
  const proj = projects.find((p) => p.id === session.project_id) || projects[0];
  const eventKey = `demo-wake:${session.session_key}:${delivery}`;
  const rawMode = session.route_mode_override || proj.routeMode || 'active-pane';
  const routeMode = ['active-pane', 'per-project', 'notify-only'].includes(rawMode) ? rawMode : 'active-pane';
  const prompt = buildWakeupPrompt({
    project: proj,
    session,
    action,
    matchedRule: `demo:${action}`,
    eventKey,
    summary: `模拟 GitHub Action 唤醒事件 (${delivery})`,
  });

  db.tryInsertWakeupClaim({
    eventKey,
    projectId: proj.id,
    sessionKey: session.session_key,
    repo: session.repo,
    number: session.number,
    kind: session.kind,
    matchedRule: `demo:${action}`,
    routeMode,
    targetConversationId: routeMode === 'per-project' ? (session.bound_conversation_id || 'demo-conv-sim') : '',
    status: routeMode === 'notify-only' ? 'notified' : 'sent',
    detail: 'Demo 模拟投递（未注入真实对话）',
    promptPreview: prompt,
  });

  return {
    sessionKey: session.session_key,
    eventKey,
    delivery,
    routeMode,
    prompt,
  };
}
