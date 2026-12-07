import fs from 'node:fs';
import { closeDb, openDatabase } from '../src/shared/db.mjs';
import { ensureWorkspaceProjectsRegistered } from '../src/shared/workspace.mjs';

function readStdinSafe() {
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function normalizePathsSignature(paths) {
  return JSON.stringify(Array.from(new Set(paths)).sort());
}

function main() {
  let db = null;
  try {
    const raw = readStdinSafe().trim();
    const payload = raw ? JSON.parse(raw) : {};
    const conversationId = String(payload?.conversationId || '').trim();
    const candidatePaths = Array.from(
      new Set(
        [
          ...(Array.isArray(payload?.workspacePaths) ? payload.workspacePaths : []),
          payload?.cwd,
        ]
          .map((p) => String(p || '').trim())
          .filter(Boolean)
      )
    );

    db = openDatabase();
    const cacheKey = conversationId ? `workspace_context:${conversationId}` : '';
    const cached = cacheKey ? db.getKv(cacheKey, null) : null;
    const now = Date.now();

    if (
      cached &&
      now - Number(cached.updatedAt || 0) < 60000 &&
      normalizePathsSignature(cached.workspacePaths || []) === normalizePathsSignature(candidatePaths)
    ) {
      const prevActive = db.getKv('active_workspace_context', null);
      const refreshed = { ...cached, updatedAt: now };
      db.setKv('active_workspace_context', refreshed);
      if (Array.isArray(cached.detectedRepos) && cached.detectedRepos.length > 0) {
        db.setKv('last_detected_workspace_context', refreshed);
      }
      if (!prevActive || prevActive.conversationId !== conversationId) {
        db.bumpSyncSeq();
      }
    } else {
      ensureWorkspaceProjectsRegistered(db, candidatePaths, { conversationId });
    }
  } catch (err) {
    if (process.env.GITHUB_WAKEUP_DEBUG === '1') {
      process.stderr.write(`[github-wakeup-hook] ${err?.message || err}\n`);
    }
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    } else {
      try {
        closeDb();
      } catch {
        // ignore
      }
    }
  }
  process.stdout.write('{}\n');
}

main();
