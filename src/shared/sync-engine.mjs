import { dispatchWakeupEvent } from './dispatcher.mjs';
import {
  checkGhAuth,
  formatGhApiError,
  maintainProjectHeartbeat,
  resolveProjectIdentity,
  syncProject,
} from './github-client.mjs';

export function getAggregatedSyncError(db, projects = []) {
  const list = Array.isArray(projects) ? projects : [];
  const errors = [];
  for (const proj of list) {
    if (!proj || proj.enabled === false) continue;
    const sync = db?.getKv?.(`project_sync:${proj.id}`, null);
    if (!sync?.lastError) continue;
    let summary = String(sync.lastError || '').trim();
    let raw = String(sync.lastErrorRaw || summary).trim();
    let transient = Boolean(sync.lastErrorTransient);
    if (typeof sync.lastErrorTransient !== 'boolean' || sync.lastErrorRaw === undefined) {
      const formatted = formatGhApiError(summary);
      summary = formatted.summary || summary;
      transient = formatted.transient;
    }
    errors.push({
      projectId: proj.id,
      repo: proj.repo,
      alias: proj.alias || proj.repo,
      summary,
      raw,
      transient,
      syncedAt: Number(sync.syncedAt || 0),
    });
  }
  if (errors.length === 0) {
    return { lastError: '', lastErrorTransient: false, errors: [] };
  }
  errors.sort((a, b) => {
    if (Boolean(a.transient) !== Boolean(b.transient)) {
      return Number(Boolean(a.transient)) - Number(Boolean(b.transient));
    }
    return Number(b.syncedAt || 0) - Number(a.syncedAt || 0);
  });
  const primary = errors[0];
  const suffix = errors.length > 1 ? `（另有 ${errors.length - 1} 个仓库异常）` : '';
  return {
    lastError: `${primary.repo}: ${primary.summary}${suffix}`,
    lastErrorTransient: errors.every((e) => Boolean(e.transient)),
    errors,
  };
}

export async function resolveGhAuthCached(
  db,
  { force = false, clientOpts = {}, nowMs = Date.now() } = {}
) {
  if (!force && db) {
    const cached = db.getKv('gh_auth_cache', null);
    if (cached) {
      const ttlMs = cached.ok
        ? 5 * 60 * 1000
        : cached.transient
          ? 10 * 1000
          : 30 * 1000;
      if (nowMs - Number(cached.checkedAt || 0) < ttlMs) {
        return cached;
      }
    }
  }
  const auth = await checkGhAuth({ db, ...clientOpts });
  const record = { ...auth, checkedAt: nowMs };
  if (db) {
    db.setKv('gh_auth_cache', record);
  }
  return record;
}

function extractSnippetFromPreview(preview = '') {
  const lines = String(preview || '')
    .split(/\r?\n/)
    .filter((l) => !/^ref:\s*repo=/i.test(l.trim()));
  const sumLine = lines.find((l) => l.startsWith('摘要：'));
  const text = (sumLine ? sumLine.slice(3) : lines.join(' ')).replace(/\s+/g, ' ').trim();
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

function buildCoalescedPrompt(leader, siblings = [], session = null) {
  const raw = String(leader?.prompt_preview || '').trim();
  if (!siblings || siblings.length === 0) return raw;

  let bodyPart = raw;
  let refLine = '';
  const refMatch = raw.match(/\n+ref:\s*repo=[^\n]+$/i);
  if (refMatch) {
    bodyPart = raw.slice(0, refMatch.index).trim();
    refLine = refMatch[0].trim();
  } else {
    const kind = leader?.kind === 'pr' ? 'pr' : 'issue';
    const act = session?.pending_action || '派活';
    refLine = `ref: repo=${leader?.repo} number=${leader?.number} kind=${kind} action=${act} event=${leader?.event_key}`;
  }

  const extras = siblings.map(
    (s, idx) => `${idx + 1}. (${s.matched_rule || 'event'}) ${extractSnippetFromPreview(s.prompt_preview) || s.event_key}`
  );
  return `${bodyPart}\n\n---\n[合并另外 ${siblings.length} 条冷却期内唤醒事件]\n${extras.join('\n')}\n\n${refLine}`;
}

export async function handleSyncTriggers(
  db,
  cfg,
  project,
  {
    labelTriggered = [],
    detailTriggers = [],
    workflowTriggers = [],
    execFn = null,
    notifyFn = null,
    nowMs = Date.now(),
  } = {}
) {
  const dispatched = [];
  let skippedPaused = 0;
  const autoWakeActive = Boolean(cfg?.wakeupEnabled) && project?.wakeupEnabled !== false;

  if (!autoWakeActive) {
    for (const item of labelTriggered) {
      db.updateSessionFlags(item.sessionKey, {
        pending_wakeup: true,
        pending_action: item.action,
      });
      if (item.eventKey) db.recordPausedEventKey?.(project.id, item.eventKey);
      skippedPaused += 1;
    }
    for (const trig of detailTriggers) {
      if (trig.session?.session_key) {
        db.updateSessionFlags(trig.session.session_key, {
          pending_wakeup: true,
          pending_action: trig.action,
        });
      }
      if (trig.eventKey) db.recordPausedEventKey?.(project.id, trig.eventKey);
      skippedPaused += 1;
    }
    for (const wfTrig of workflowTriggers) {
      if (wfTrig.session?.session_key) {
        db.updateSessionFlags(wfTrig.session.session_key, {
          pending_wakeup: true,
          pending_action: wfTrig.action,
        });
      }
      if (wfTrig.eventKey) db.recordPausedEventKey?.(project.id, wfTrig.eventKey);
      skippedPaused += 1;
    }
    return { dispatched, skippedPaused, autoWakeActive };
  }

  for (const item of labelTriggered) {
    const session = db.getSession(item.sessionKey);
    if (!session) continue;
    const d = await dispatchWakeupEvent(db, cfg, {
      project,
      session,
      action: item.action,
      matchedRule: `label:${item.labelName}`,
      eventKey: item.eventKey,
      summary: item.lastPreview || session.title,
      nowMs,
      execFn,
      notifyFn,
    });
    dispatched.push({ source: 'label', sessionKey: item.sessionKey, ...d });
  }

  for (const trig of detailTriggers) {
    const d = await dispatchWakeupEvent(db, cfg, {
      project,
      session: trig.session,
      action: trig.action,
      matchedRule: trig.matchedRule,
      eventKey: trig.eventKey,
      summary: trig.summary,
      nowMs,
      execFn,
      notifyFn,
    });
    dispatched.push({ source: 'detail', sessionKey: trig.session?.session_key, ...d });
  }

  for (const wfTrig of workflowTriggers) {
    const d = await dispatchWakeupEvent(db, cfg, {
      project,
      session: wfTrig.session,
      action: wfTrig.action,
      matchedRule: wfTrig.matchedRule,
      eventKey: wfTrig.eventKey,
      summary: wfTrig.summary,
      nowMs,
      execFn,
      notifyFn,
    });
    dispatched.push({ source: 'workflow', sessionKey: wfTrig.session?.session_key, ...d });
  }

  return { dispatched, skippedPaused, autoWakeActive };
}

export async function flushPendingWakeupQueue(
  db,
  cfg,
  { nowMs = Date.now(), staleClaimMs = 60_000, execFn = null, notifyFn = null } = {}
) {
  const reclaimed = db.reclaimStalePaneWakeups?.(staleClaimMs, nowMs) || 0;
  const due = db.listDueWakeups?.(nowMs, 20) || [];
  let processed = 0;

  if (due.length === 0) {
    return { reclaimed, processed };
  }

  const deferredBySession = new Map();
  const failedRows = [];
  for (const row of due) {
    if (row.status === 'deferred') {
      if (!deferredBySession.has(row.session_key)) {
        deferredBySession.set(row.session_key, []);
      }
      deferredBySession.get(row.session_key).push(row);
    } else if (row.status === 'failed') {
      failedRows.push(row);
    }
  }

  const findProject = (row) =>
    (cfg?.projects || []).find((p) => p.id === row.project_id || p.repo === row.repo);

  for (const [sessionKey, rows] of deferredBySession.entries()) {
    const leader = rows[0];
    const siblings = rows.slice(1);
    const project = findProject(leader);
    const session = db.getSession(sessionKey);

    if (!project || !session || session.muted) {
      const reason = session?.muted ? '条目已静音，取消补发' : '关联项目或会话已移除';
      for (const r of rows) {
        db.updateWakeupStatus(r.event_key, 'skipped', { detail: reason, nextRetryAt: 0 });
      }
      continue;
    }

    const isManual = rows.some((r) => r.matched_rule === 'ui_manual_wakeup');
    const autoWakeActive = Boolean(cfg?.wakeupEnabled) && project.wakeupEnabled !== false;
    if (!isManual && (!project.enabled || !autoWakeActive)) {
      continue;
    }

    const cooldownMs = Math.max(0, Number(project.cooldownSec ?? 30)) * 1000;
    const lastAt = db.getLastWakeupAtForSession(sessionKey);
    if (!isManual && cooldownMs > 0 && lastAt && Number(nowMs) - lastAt < cooldownMs) {
      const nextAt = lastAt + cooldownMs;
      for (const r of rows) {
        db.updateWakeupStatus(r.event_key, 'deferred', {
          detail: '冷却中，顺延自动补发',
          nextRetryAt: nextAt,
        });
      }
      continue;
    }

    const combinedPrompt =
      siblings.length > 0
        ? buildCoalescedPrompt(leader, siblings, session)
        : leader.prompt_preview || '';

    const res = await dispatchWakeupEvent(db, cfg, {
      project,
      session,
      action: session.pending_action || '派活',
      matchedRule: leader.matched_rule,
      eventKey: leader.event_key,
      routeModeOverride: leader.route_mode,
      promptOverride: combinedPrompt,
      ignoreCooldown: true,
      forceReclaim: true,
      nowMs,
      execFn,
      notifyFn,
    });
    processed += 1;

    if (res?.triggered && siblings.length > 0) {
      for (const sib of siblings) {
        db.updateWakeupStatus(sib.event_key, 'merged', {
          detail: `已合并至 ${leader.event_key} 一并投递`,
          nextRetryAt: 0,
        });
      }
    }
  }

  for (const row of failedRows) {
    const project = findProject(row);
    const session = db.getSession(row.session_key);
    if (!project || !session || session.muted) {
      const reason = session?.muted ? '条目已静音，取消自动重试' : '关联项目或会话已移除';
      db.updateWakeupStatus(row.event_key, 'skipped', { detail: reason, nextRetryAt: 0 });
      continue;
    }

    const isManual = row.matched_rule === 'ui_manual_wakeup';
    const autoWakeActive = Boolean(cfg?.wakeupEnabled) && project.wakeupEnabled !== false;
    if (!isManual && (!project.enabled || !autoWakeActive)) {
      continue;
    }

    await dispatchWakeupEvent(db, cfg, {
      project,
      session,
      action: session.pending_action || '派活',
      matchedRule: row.matched_rule,
      eventKey: row.event_key,
      routeModeOverride: row.route_mode,
      promptOverride: row.prompt_preview || '',
      ignoreCooldown: true,
      forceReclaim: true,
      nowMs,
      execFn,
      notifyFn,
    });
    processed += 1;
  }

  return { reclaimed, processed };
}

export async function syncAndDispatchProject(
  db,
  cfg,
  project,
  {
    selfLogin = '',
    force = false,
    syncClosed = true,
    clientOpts = {},
    execFn = null,
    notifyFn = null,
  } = {}
) {
  const syncRes = await syncProject(db, project, {
    selfLogin,
    force,
    syncClosed,
    clientOpts,
  });

  const { dispatched, skippedPaused, autoWakeActive } = await handleSyncTriggers(
    db,
    cfg,
    project,
    {
      labelTriggered: syncRes.labelResult.newlyTriggered,
      detailTriggers: syncRes.detailTriggers,
      workflowTriggers: syncRes.workflowTriggers,
      execFn,
      notifyFn,
    }
  );

  if (autoWakeActive) {
    await flushPendingWakeupQueue(db, cfg, { execFn, notifyFn });
  }

  let heartbeat = { updated: false, reason: 'heartbeat_disabled' };
  if (project.heartbeatEnabled && project.heartbeatIssue) {
    heartbeat = await maintainProjectHeartbeat(db, project, syncRes.matchedOpenCount, {
      selfLogin,
      clientOpts,
    });
  }

  return {
    ...syncRes,
    dispatched,
    skippedPaused,
    autoWakeActive,
    heartbeat,
  };
}

export async function syncAllProjects(
  db,
  cfg,
  {
    projectId = null,
    force = false,
    syncClosed = true,
    clientOpts = {},
    execFn = null,
    notifyFn = null,
  } = {}
) {
  const projects = (cfg?.projects || []).filter(
    (p) => p.enabled && (!projectId || p.id === projectId || p.repo === projectId)
  );
  if (projects.length === 0) {
    return {
      auth: await resolveGhAuthCached(db, { force, clientOpts }),
      results: [],
      errors: [],
    };
  }

  const auth = await resolveGhAuthCached(db, { force, clientOpts });
  const results = [];
  const errors = [];

  for (const project of projects) {
    try {
      const ident = resolveProjectIdentity(project, auth, {
        defaultAgentId: cfg?.defaultAgentId || '',
      });
      const res = await syncAndDispatchProject(db, cfg, project, {
        selfLogin: ident.login || auth.userLogin || '',
        force,
        syncClosed,
        clientOpts,
        execFn,
        notifyFn,
      });
      results.push(res);
    } catch (err) {
      const msg = err?.message || String(err);
      const formatted = formatGhApiError(msg);
      const prevSync = db.getKv(`project_sync:${project.id}`, {});
      db.setKv(`project_sync:${project.id}`, {
        ...prevSync,
        syncedAt: Date.now(),
        lastError: formatted.summary || msg,
        lastErrorRaw: msg,
        lastErrorTransient: formatted.transient,
      });
      db.bumpSyncSeq();
      errors.push({ projectId: project.id, repo: project.repo, error: formatted.summary || msg });
    }
  }

  return { auth, results, errors };
}
