import fs from 'node:fs';
import { closeDb, openDatabase } from '../src/shared/db.mjs';
import {
  ensureWorkspaceProjectsRegistered,
  normalizeUserInputSig,
  shouldPromoteWorkspaceActive,
} from '../src/shared/workspace.mjs';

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
    const prevActive = db.getKv('active_workspace_context', null);
    const inputSig = normalizeUserInputSig(payload?.lastUserInput);
    const promoteActive = shouldPromoteWorkspaceActive(payload, cached, prevActive);
    const now = Date.now();

    if (
      cached &&
      now - Number(cached.updatedAt || 0) < 60000 &&
      normalizePathsSignature(cached.workspacePaths || []) === normalizePathsSignature(candidatePaths)
    ) {
      const refreshed = {
        ...cached,
        lastUserInputSig: inputSig || cached.lastUserInputSig || '',
        updatedAt: now,
      };
      if (cacheKey) {
        db.setKv(cacheKey, refreshed);
      }
      if (Array.isArray(cached.detectedRepos) && cached.detectedRepos.length > 0) {
        db.setKv('last_detected_workspace_context', refreshed);
      }
      if (promoteActive) {
        db.setKv('active_workspace_context', refreshed);
        if (!prevActive || prevActive.conversationId !== conversationId) {
          db.bumpSyncSeq();
        }
      }
    } else {
      ensureWorkspaceProjectsRegistered(db, candidatePaths, {
        conversationId,
        updateActive: promoteActive,
        lastUserInputSig: inputSig,
      });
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
