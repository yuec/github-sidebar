import { execFile } from 'node:child_process';
import { platform } from 'node:os';
import { promisify } from 'node:util';
import { ROUTE_MODES } from './config.mjs';
import { resolveAgentApiBin } from './paths.mjs';
import { buildWakeupPrompt } from './protocol.mjs';

const execFileAsync = promisify(execFile);

export const AUTO_RETRY_DELAYS_MS = [15_000, 60_000, 180_000];
export const MAX_AUTO_RETRIES = AUTO_RETRY_DELAYS_MS.length;

export function scheduleFailedWakeupRetry(
  db,
  eventKey,
  detail = '',
  { retryable = true, targetConversationId = undefined, nowMs = Date.now() } = {}
) {
  const prev = db.getWakeupLogByEventKey?.(eventKey);
  const curRetries = Number(prev?.retry_count || 0);
  const cleanDetail = String(detail || '').trim();
  if (!retryable || curRetries >= MAX_AUTO_RETRIES) {
    db.updateWakeupStatus(eventKey, 'failed', {
      detail: cleanDetail || '投递失败（已达最大自动重试次数）',
      targetConversationId,
      retryCount: curRetries,
      nextRetryAt: 0,
    });
    return { scheduled: false, retryCount: curRetries, nextRetryAt: 0 };
  }
  const delayMs = AUTO_RETRY_DELAYS_MS[curRetries];
  const nextCount = curRetries + 1;
  const nextRetryAt = Number(nowMs) + delayMs;
  const suffix = `（将在 ${Math.round(delayMs / 1000)}s 后自动重试 ${nextCount}/${MAX_AUTO_RETRIES}）`;
  const annotatedDetail = cleanDetail ? `${cleanDetail} ${suffix}` : `投递失败${suffix}`;
  db.updateWakeupStatus(eventKey, 'failed', {
    detail: annotatedDetail,
    targetConversationId,
    retryCount: nextCount,
    nextRetryAt,
  });
  return { scheduled: true, retryCount: nextCount, nextRetryAt };
}

export async function sendDesktopNotification(title, body, { execFn = execFileAsync } = {}) {
  if (process.env.GITHUB_WAKEUP_DISABLE_OSASCRIPT === '1') {
    return false;
  }
  try {
    if (platform() === 'darwin') {
      await execFn('osascript', [
        '-e',
        `display notification ${JSON.stringify(String(body || ''))} with title ${JSON.stringify(String(title || ''))}`,
      ]);
      return true;
    }
    await execFn('notify-send', [String(title || ''), String(body || '')]);
    return true;
  } catch {
    return false;
  }
}

function recordDispatchTimeline(db, sessionKey, { routeMode, conversationId, status, rule, detail }) {
  if (!db || !sessionKey) return;
  const now = Date.now();
  db.upsertTimelineEvents(sessionKey, [
    {
      event_uid: `sys:dispatch:${now}:${Math.random().toString(36).slice(2, 7)}`,
      event_type: 'system_dispatch',
      author_login: 'github-wakeup',
      is_bot: true,
      body:
        status === 'sent'
          ? `本地唤醒投递成功 (${routeMode})${conversationId ? ` -> 会话 \`${conversationId}\`` : ''}`
          : status === 'notified'
            ? `已发送仅通知提醒 (${routeMode})`
            : `唤醒投递状态: ${status}${detail ? ` (${detail})` : ''}`,
      metadata: {
        routeMode,
        conversationId: conversationId || '',
        status,
        rule,
        detail: detail || '',
      },
      created_at_ms: now,
      source: sessionKey.startsWith('acme-cloud/') ? 'demo' : 'github',
    },
  ]);
}

function resolveModelTier(project, cfg) {
  const projModel = String(project?.model || 'inherit').trim();
  if (projModel && projModel !== 'inherit') return projModel;
  const globalModel = String(cfg?.defaultModel || 'inherit').trim();
  if (globalModel && globalModel !== 'inherit') return globalModel;
  return '';
}

export async function dispatchWakeupEvent(
  db,
  cfg,
  {
    project,
    session,
    action = '派活',
    matchedRule = 'manual',
    eventKey,
    summary = '',
    routeModeOverride = '',
    ignoreCooldown = false,
    forceReclaim = false,
    dryRun = false,
    promptOverride = '',
    nowMs = Date.now(),
    execFn = null,
    notifyFn = null,
  }
) {
  if (!project || !session) {
    throw new Error('缺少 project 或 session 参数');
  }
  if (session.muted && !forceReclaim) {
    return { triggered: false, reason: 'session_muted' };
  }

  const rawRouteMode =
    routeModeOverride || session.route_mode_override || project.routeMode || 'active-pane';
  const routeMode = ROUTE_MODES.includes(rawRouteMode) ? rawRouteMode : 'active-pane';

  const effectiveEventKey =
    eventKey || `manual:${session.session_key}:${nowMs}:${Math.random().toString(36).slice(2, 6)}`;

  const prompt = promptOverride
    ? String(promptOverride)
    : buildWakeupPrompt({
        project,
        session,
        action,
        matchedRule,
        eventKey: effectiveEventKey,
        summary,
      });

  if (dryRun) {
    return {
      triggered: false,
      dryRun: true,
      routeMode,
      eventKey: effectiveEventKey,
      prompt,
    };
  }

  if (!ignoreCooldown) {
    const cooldownMs = Math.max(0, Number(project.cooldownSec ?? 30)) * 1000;
    if (cooldownMs > 0) {
      const lastAt = db.getLastWakeupAtForSession(session.session_key);
      if (lastAt && Number(nowMs) - lastAt < cooldownMs) {
        const nextRetryAt = lastAt + cooldownMs;
        const waitSec = Math.max(1, Math.ceil((nextRetryAt - Number(nowMs)) / 1000));
        const deferDetail = `冷却中，将于 ${waitSec}s 后自动补发`;
        if (!forceReclaim) {
          const claimed = db.tryInsertWakeupClaim({
            eventKey: effectiveEventKey,
            projectId: project.id,
            sessionKey: session.session_key,
            repo: session.repo,
            number: session.number,
            kind: session.kind,
            matchedRule,
            routeMode,
            targetConversationId: '',
            status: 'deferred',
            detail: deferDetail,
            promptPreview: prompt,
            retryCount: 0,
            nextRetryAt,
          });
          if (!claimed) {
            return { triggered: false, reason: 'already_processed', eventKey: effectiveEventKey };
          }
        } else {
          db.updateWakeupStatus(effectiveEventKey, 'deferred', {
            detail: deferDetail,
            nextRetryAt,
            promptPreview: prompt,
          });
        }
        db.updateSessionFlags(session.session_key, {
          pending_wakeup: true,
          pending_action: action,
        });
        return {
          triggered: false,
          deferred: true,
          reason: 'cooldown_deferred',
          status: 'deferred',
          routeMode,
          nextRetryAt,
          eventKey: effectiveEventKey,
        };
      }
    }
  }

  if (!forceReclaim) {
    const claimed = db.tryInsertWakeupClaim({
      eventKey: effectiveEventKey,
      projectId: project.id,
      sessionKey: session.session_key,
      repo: session.repo,
      number: session.number,
      kind: session.kind,
      matchedRule,
      routeMode,
      targetConversationId: '',
      status: 'pending',
      promptPreview: prompt,
    });
    if (!claimed) {
      return { triggered: false, reason: 'already_processed', eventKey: effectiveEventKey };
    }
  }

  const runExec =
    execFn ||
    ((bin, args, opts = {}) =>
      execFileAsync(bin, args, { encoding: 'utf8', timeout: 30000, ...opts }));

  // Demo sessions never inject live pending_pane prompts or invoke real agentapi / osascript.
  if (session.source === 'demo') {
    if (routeMode === 'notify-only') {
      db.updateWakeupStatus(effectiveEventKey, 'notified', {
        detail: 'Demo 模拟通知（未调用真实系统通知）',
      });
      db.updateSessionFlags(session.session_key, {
        pending_wakeup: true,
        pending_action: action,
      });
      db.incrementSessionUnread(session.session_key, 1);
      recordDispatchTimeline(db, session.session_key, {
        routeMode: 'notify-only',
        conversationId: '',
        status: 'notified',
        rule: matchedRule,
        detail: 'Demo 模拟投递',
      });
      return {
        triggered: true,
        simulated: true,
        routeMode: 'notify-only',
        status: 'notified',
        eventKey: effectiveEventKey,
      };
    }

    if (routeMode === 'per-project') {
      const convId = String(project.projectConversationId || 'demo-project-conv').trim();
      db.updateWakeupStatus(effectiveEventKey, 'sent', {
        detail: 'Demo 模拟投递（未调用真实 agentapi）',
        targetConversationId: convId,
      });
      db.updateSessionFlags(session.session_key, {
        pending_wakeup: true,
        pending_action: action,
      });
      recordDispatchTimeline(db, session.session_key, {
        routeMode: 'per-project',
        conversationId: convId,
        status: 'sent',
        rule: matchedRule,
        detail: 'Demo 模拟投递',
      });
      return {
        triggered: true,
        simulated: true,
        routeMode: 'per-project',
        status: 'sent',
        conversationId: convId,
        eventKey: effectiveEventKey,
      };
    }

    db.updateWakeupStatus(effectiveEventKey, 'sent', {
      detail: 'Demo 模拟投递（未注入真实对话）',
    });
    db.updateSessionFlags(session.session_key, {
      pending_wakeup: true,
      pending_action: action,
    });
    recordDispatchTimeline(db, session.session_key, {
      routeMode: 'active-pane',
      conversationId: '',
      status: 'sent',
      rule: matchedRule,
      detail: 'Demo 模拟投递（未注入真实对话）',
    });
    return {
      triggered: true,
      simulated: true,
      routeMode: 'active-pane',
      status: 'sent',
      eventKey: effectiveEventKey,
    };
  }

  if (routeMode === 'active-pane') {
    const hasOwner =
      typeof db.hasLivePaneWakeupOwner === 'function'
        ? db.hasLivePaneWakeupOwner(project.id, { nowMs })
        : false;
    db.updateWakeupStatus(effectiveEventKey, 'pending_pane', {
      detail: hasOwner
        ? '等待已锁定该仓库的侧栏认领'
        : '等待已锁定该仓库的侧栏认领（当前无在线接收窗格）',
      targetConversationId: '',
      nextRetryAt: 0,
      ...(promptOverride ? { promptPreview: prompt } : {}),
    });
    db.updateSessionFlags(session.session_key, {
      pending_wakeup: true,
      pending_action: action,
    });
    if (!hasOwner && cfg?.notifyDesktop !== false) {
      const notifyRunner =
        notifyFn || ((t, b) => sendDesktopNotification(t, b, { execFn: runExec }));
      try {
        await notifyRunner(
          `${project.alias || project.repo}: ${action} #${session.number}`,
          `请打开侧栏并锁定该仓库以接收唤醒 (${session.title || session.html_url})`
        );
      } catch {
        // desktop notification must not block queueing
      }
    }
    return {
      triggered: true,
      routeMode: 'active-pane',
      status: 'pending_pane',
      eventKey: effectiveEventKey,
      hasLiveOwner: hasOwner,
      prompt,
    };
  }

  if (routeMode === 'notify-only') {
    const notifyRunner = notifyFn || ((t, b) => sendDesktopNotification(t, b, { execFn: runExec }));
    if (cfg?.notifyDesktop !== false) {
      await notifyRunner(
        `${project.alias || project.repo}: ${action} #${session.number}`,
        session.title || session.html_url
      );
    }
    db.updateWakeupStatus(effectiveEventKey, 'notified', {
      detail: '已标记未读并触发本地提醒',
      nextRetryAt: 0,
      ...(promptOverride ? { promptPreview: prompt } : {}),
    });
    db.updateSessionFlags(session.session_key, {
      pending_wakeup: true,
      pending_action: action,
    });
    db.incrementSessionUnread(session.session_key, 1);
    recordDispatchTimeline(db, session.session_key, {
      routeMode: 'notify-only',
      conversationId: '',
      status: 'notified',
      rule: matchedRule,
    });
    return {
      triggered: true,
      routeMode: 'notify-only',
      status: 'notified',
      eventKey: effectiveEventKey,
    };
  }

  const agentapiBin = resolveAgentApiBin();
  const modelTier = resolveModelTier(project, cfg);
  const modelArgs = modelTier ? [`--model=${modelTier}`] : [];

  if (routeMode === 'per-project') {
    const convId = String(project.projectConversationId || '').trim();
    if (!convId) {
      const msg = 'per-project 模式未配置固定会话 ID (projectConversationId)';
      scheduleFailedWakeupRetry(db, effectiveEventKey, msg, { retryable: false, nowMs });
      return { triggered: false, reason: 'missing_project_conversation_id', detail: msg };
    }
    try {
      const res = await runExec(agentapiBin, ['send-message', '--as-user', ...modelArgs, convId, prompt]);
      const out = String(res?.stdout || res?.stderr || 'sent').trim();
      db.updateWakeupStatus(effectiveEventKey, 'sent', {
        detail: out || '已向项目会话投递',
        targetConversationId: convId,
        nextRetryAt: 0,
        ...(promptOverride ? { promptPreview: prompt } : {}),
      });
      db.updateSessionFlags(session.session_key, {
        pending_wakeup: true,
        pending_action: action,
      });
      recordDispatchTimeline(db, session.session_key, {
        routeMode: 'per-project',
        conversationId: convId,
        status: 'sent',
        rule: matchedRule,
      });
      return {
        triggered: true,
        routeMode: 'per-project',
        status: 'sent',
        conversationId: convId,
        eventKey: effectiveEventKey,
      };
    } catch (err) {
      const detail = err?.stderr || err?.message || String(err);
      if (promptOverride) {
        db.updateWakeupStatus(effectiveEventKey, 'failed', { promptPreview: prompt });
      }
      const retryInfo = scheduleFailedWakeupRetry(db, effectiveEventKey, detail, {
        retryable: true,
        targetConversationId: convId,
        nowMs,
      });
      return { triggered: false, reason: 'exec_failed', detail, ...retryInfo };
    }
  }

  const detail = `不支持的路由模式: ${routeMode}`;
  scheduleFailedWakeupRetry(db, effectiveEventKey, detail, { retryable: false, nowMs });
  return { triggered: false, reason: 'unsupported_route_mode', detail };
}
