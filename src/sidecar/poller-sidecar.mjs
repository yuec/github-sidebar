import { pathToFileURL } from 'node:url';
import { loadConfig } from '../shared/config.mjs';
import { closeDb, getDb } from '../shared/db.mjs';
import { ensureDemoData } from '../shared/demo-seed.mjs';
import {
  formatGhApiError,
  isTransientGhNetworkError,
  resolveProjectIdentity,
} from '../shared/github-client.mjs';
import {
  flushPendingWakeupQueue,
  getAggregatedSyncError,
  resolveGhAuthCached,
  syncAndDispatchProject,
} from '../shared/sync-engine.mjs';

export const DEFAULT_TRANSIENT_RETRY_BACKOFF_MS = [15_000, 30_000, 60_000];

export function computeTransientSyncRetryDelayMs(
  streak,
  intervalMs,
  backoffMs = DEFAULT_TRANSIENT_RETRY_BACKOFF_MS
) {
  const list =
    Array.isArray(backoffMs) && backoffMs.length > 0 ? backoffMs : DEFAULT_TRANSIENT_RETRY_BACKOFF_MS;
  const idx = Math.max(0, Math.min(list.length - 1, Math.max(1, Number(streak) || 1) - 1));
  const cap = Math.max(1000, Number(intervalMs) || 300_000);
  return Math.min(cap, Math.max(1000, Number(list[idx]) || 15_000));
}

function logSidecar(level, msg, extra = '') {
  const line = `[github-wakeup-sidecar ${new Date().toISOString()}] [${level}] ${msg}${extra ? ` ${extra}` : ''}`;
  process.stderr.write(`${line}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runPollerSidecar({
  pollTickDelayMs = 5000,
  transientRetryBackoffMs = DEFAULT_TRANSIENT_RETRY_BACKOFF_MS,
  clientOpts = {},
  execFn = null,
  notifyFn = null,
} = {}) {
  const db = getDb();
  let cfg = loadConfig();
  let stopped = false;
  let lastPollAt = 0;
  let lastError = '';
  let lastErrorSource = '';
  let lastErrorTransient = false;
  let currentStatus = 'starting';
  let ghAuth = { ok: false, transient: false, userLogin: '', summary: 'checking...' };

  const nextProjectRunAt = new Map();
  const projectTransientStreak = new Map();

  function writeHeartbeat(status = currentStatus) {
    currentStatus = status;
    const liveCfg = loadConfig();
    let hbLastError = '';
    let hbLastErrorTransient = false;
    let hbProjectErrors = [];
    if (lastErrorSource === 'auth') {
      hbLastError = lastError;
      hbLastErrorTransient = Boolean(lastErrorTransient || ghAuth?.transient);
    } else if (!liveCfg.demoMode) {
      const enabled = (liveCfg.projects || []).filter((p) => p.enabled);
      const agg = getAggregatedSyncError(db, enabled);
      hbLastError = agg.lastError;
      hbLastErrorTransient = agg.lastErrorTransient;
      hbProjectErrors = agg.errors;
    }
    db.setKv('sidecar_heartbeat', {
      pid: process.pid,
      status: currentStatus,
      mode: liveCfg.demoMode ? 'demo' : 'live',
      wakeupEnabled: Boolean(liveCfg.wakeupEnabled),
      projectCount: liveCfg.projects.length,
      enabledProjectCount: liveCfg.projects.filter((p) => p.enabled).length,
      ghAuthOk: Boolean(ghAuth.ok),
      ghUser: ghAuth.userLogin || '',
      lastPollAt,
      lastError: hbLastError,
      lastErrorTransient: hbLastErrorTransient,
      projectErrors: hbProjectErrors,
      updatedAt: Date.now(),
    });
  }

  if (cfg.demoMode && !cfg.demoCleared && cfg.projects.length === 0) {
    ensureDemoData(db);
  }
  writeHeartbeat('starting');

  async function tick() {
    cfg = loadConfig();
    if (cfg.demoMode && cfg.projects.length === 0) {
      if (!cfg.demoCleared) {
        ensureDemoData(db);
      }
      lastError = '';
      lastErrorSource = '';
      lastErrorTransient = false;
      writeHeartbeat('running');
      return;
    }

    if (!cfg.demoMode) {
      try {
        await flushPendingWakeupQueue(db, cfg, { execFn, notifyFn });
      } catch (err) {
        logSidecar('WARN', 'flush queue failed', err?.message || String(err));
      }
    }

    const enabledProjects = cfg.projects.filter((p) => p.enabled);
    if (enabledProjects.length === 0) {
      lastError = '';
      lastErrorSource = '';
      lastErrorTransient = false;
      writeHeartbeat('idle_no_projects');
      return;
    }

    try {
      ghAuth = await resolveGhAuthCached(db, { clientOpts });
    } catch (err) {
      const msg = err?.message || String(err);
      lastError = `gh auth check failed: ${msg}`;
      lastErrorSource = 'auth';
      lastErrorTransient = isTransientGhNetworkError(msg);
      ghAuth = {
        ok: false,
        transient: lastErrorTransient,
        userLogin: ghAuth.userLogin || '',
        summary: lastError,
      };
      logSidecar('WARN', lastError);
    }

    if (!ghAuth.ok) {
      lastError = ghAuth.summary || 'gh CLI not authenticated';
      lastErrorSource = 'auth';
      lastErrorTransient = Boolean(ghAuth.transient);
      writeHeartbeat(ghAuth.transient ? 'network_retry' : 'auth_error');
      return;
    }

    if (lastErrorSource === 'auth') {
      lastError = '';
      lastErrorSource = '';
      lastErrorTransient = false;
    }

    const now = Date.now();
    let anyPolled = false;

    for (const project of enabledProjects) {
      if (stopped) break;
      const intervalMs =
        Math.max(15, Number(project.pollIntervalSec || cfg.defaultPollIntervalSec || 300)) * 1000;
      const dueAt = nextProjectRunAt.get(project.id) || 0;
      if (dueAt && now < dueAt) {
        continue;
      }
      anyPolled = true;

      try {
        const ident = resolveProjectIdentity(project, ghAuth, {
          defaultAgentId: cfg?.defaultAgentId || '',
        });
        await syncAndDispatchProject(db, cfg, project, {
          selfLogin: ident.login || ghAuth.userLogin || '',
          force: false,
          syncClosed: true,
          clientOpts,
          execFn,
          notifyFn,
        });
        projectTransientStreak.delete(project.id);
        nextProjectRunAt.set(project.id, Date.now() + intervalMs);
        lastPollAt = Date.now();
        lastError = '';
        lastErrorSource = '';
        lastErrorTransient = false;
      } catch (err) {
        const msg = err?.message || String(err);
        const formatted = formatGhApiError(msg);
        lastError = `${project.repo}: ${formatted.summary || msg}`;
        lastErrorSource = 'sync';
        lastErrorTransient = formatted.transient;
        const prevSync = db.getKv(`project_sync:${project.id}`, {});
        db.setKv(`project_sync:${project.id}`, {
          ...prevSync,
          syncedAt: Date.now(),
          lastError: formatted.summary || msg,
          lastErrorRaw: msg,
          lastErrorTransient: formatted.transient,
        });
        db.bumpSyncSeq();

        if (formatted.transient) {
          const nextStreak = (projectTransientStreak.get(project.id) || 0) + 1;
          projectTransientStreak.set(project.id, nextStreak);
          const retryDelay = computeTransientSyncRetryDelayMs(
            nextStreak,
            intervalMs,
            transientRetryBackoffMs
          );
          nextProjectRunAt.set(project.id, Date.now() + retryDelay);
          logSidecar(
            'WARN',
            `transient sync error for ${project.repo}, retry #${nextStreak} in ${Math.round(retryDelay / 1000)}s`,
            msg
          );
        } else {
          projectTransientStreak.delete(project.id);
          nextProjectRunAt.set(project.id, Date.now() + intervalMs);
          logSidecar('WARN', `sync failed for ${project.repo}`, msg);
        }
      }
    }

    if (anyPolled) {
      lastPollAt = Date.now();
    }
    writeHeartbeat('running');
  }

  const heartbeatTimer = setInterval(() => {
    if (!stopped) writeHeartbeat();
  }, 5000);

  const shutdown = (signal) => {
    if (stopped) return;
    stopped = true;
    logSidecar('INFO', `Received ${signal}, shutting down`);
    clearInterval(heartbeatTimer);
    try {
      writeHeartbeat('stopped');
      closeDb();
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  while (!stopped) {
    await tick();
    await sleep(cfg.demoMode ? 2000 : pollTickDelayMs);
  }
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  runPollerSidecar().catch((err) => {
    logSidecar('ERROR', 'Fatal poller sidecar error', err?.stack || err?.message);
    process.exit(1);
  });
}
