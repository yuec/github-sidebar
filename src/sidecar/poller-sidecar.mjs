import { pathToFileURL } from 'node:url';
import { loadConfig } from '../shared/config.mjs';
import { closeDb, getDb } from '../shared/db.mjs';
import { ensureDemoData } from '../shared/demo-seed.mjs';
import { isTransientGhNetworkError } from '../shared/github-client.mjs';
import {
  flushPendingWakeupQueue,
  resolveGhAuthCached,
  syncAndDispatchProject,
} from '../shared/sync-engine.mjs';

function logSidecar(level, msg, extra = '') {
  const line = `[github-wakeup-sidecar ${new Date().toISOString()}] [${level}] ${msg}${extra ? ` ${extra}` : ''}`;
  process.stderr.write(`${line}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function runPollerSidecar({
  pollTickDelayMs = 5000,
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
  let currentStatus = 'starting';
  let ghAuth = { ok: false, transient: false, userLogin: '', summary: 'checking...' };

  const lastProjectRunAt = new Map();

  function writeHeartbeat(status = currentStatus) {
    currentStatus = status;
    db.setKv('sidecar_heartbeat', {
      pid: process.pid,
      status: currentStatus,
      mode: cfg.demoMode ? 'demo' : 'live',
      wakeupEnabled: Boolean(cfg.wakeupEnabled),
      projectCount: cfg.projects.length,
      enabledProjectCount: cfg.projects.filter((p) => p.enabled).length,
      ghAuthOk: Boolean(ghAuth.ok),
      ghUser: ghAuth.userLogin || '',
      lastPollAt,
      lastError,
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
      writeHeartbeat('idle_no_projects');
      return;
    }

    try {
      ghAuth = await resolveGhAuthCached(db, { clientOpts });
    } catch (err) {
      const msg = err?.message || String(err);
      lastError = `gh auth check failed: ${msg}`;
      lastErrorSource = 'auth';
      ghAuth = {
        ok: false,
        transient: isTransientGhNetworkError(msg),
        userLogin: ghAuth.userLogin || '',
        summary: lastError,
      };
      logSidecar('WARN', lastError);
    }

    if (!ghAuth.ok) {
      lastError = ghAuth.summary || 'gh CLI not authenticated';
      lastErrorSource = 'auth';
      writeHeartbeat(ghAuth.transient ? 'network_retry' : 'auth_error');
      return;
    }

    if (lastErrorSource === 'auth') {
      lastError = '';
      lastErrorSource = '';
    }

    const now = Date.now();
    let anyPolled = false;

    for (const project of enabledProjects) {
      if (stopped) break;
      const intervalMs = Math.max(15, Number(project.pollIntervalSec || cfg.defaultPollIntervalSec || 300)) * 1000;
      const prevAt = lastProjectRunAt.get(project.id) || 0;
      if (prevAt && now - prevAt < intervalMs) {
        continue;
      }
      lastProjectRunAt.set(project.id, now);
      anyPolled = true;

      try {
        await syncAndDispatchProject(db, cfg, project, {
          selfLogin: ghAuth.userLogin || '',
          force: false,
          syncClosed: true,
          clientOpts,
          execFn,
          notifyFn,
        });
        lastPollAt = Date.now();
        lastError = '';
        lastErrorSource = '';
      } catch (err) {
        const msg = err?.message || String(err);
        lastError = `${project.repo}: ${msg}`;
        lastErrorSource = 'sync';
        logSidecar('WARN', `sync failed for ${project.repo}`, msg);
        const prevSync = db.getKv(`project_sync:${project.id}`, {});
        db.setKv(`project_sync:${project.id}`, {
          ...prevSync,
          syncedAt: Date.now(),
          lastError: msg,
        });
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
