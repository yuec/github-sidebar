import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clearDismissedAutoRepo,
  loadConfig,
  normalizeRepoSlug,
  upsertProjectConfig,
} from './config.mjs';

export function isSafeScanDir(dirPath) {
  const raw = String(dirPath || '').trim();
  if (!raw) return false;
  let resolved;
  try {
    resolved = fs.realpathSync(path.resolve(raw));
  } catch {
    return false;
  }
  let homeResolved = os.homedir();
  try {
    homeResolved = fs.realpathSync(homeResolved);
  } catch {
    // ignore
  }
  if (path.parse(resolved).root === resolved) return false;
  if (resolved === homeResolved) return false;
  try {
    return fs.statSync(resolved).isDirectory();
  } catch {
    return false;
  }
}

const REPO_IDENTITY_CACHE = new Map();
const REPO_IDENTITY_TTL_MS = 30_000;
const RESERVED_GIT_USERS = new Set([
  'git',
  'x-access-token',
  'oauth2',
  'token',
  'github',
  'unknown',
]);

export function isValidGitHubLogin(raw = '') {
  const clean = String(raw || '').trim().replace(/^@/, '');
  if (!clean) return false;
  if (RESERVED_GIT_USERS.has(clean.toLowerCase())) return false;
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(clean);
}

export function parseGitHubNoreplyLogin(email = '') {
  const m = String(email || '')
    .trim()
    .match(/^(?:\d+\+)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?)@users\.noreply\.github\.com$/i);
  if (!m) return '';
  return isValidGitHubLogin(m[1]) ? m[1] : '';
}

export function parseHttpsRemoteUsername(url = '') {
  const raw = String(url || '').trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return '';
  try {
    const u = new URL(raw);
    const host = String(u.hostname || '').toLowerCase();
    if (host !== 'github.com' && !host.endsWith('.github.com')) return '';
    const user = decodeURIComponent(u.username || '').trim();
    return isValidGitHubLogin(user) ? user : '';
  } catch {
    return '';
  }
}

export function detectRepoGitHubIdentity(
  cwd,
  { ghLogin = '', ghAccounts = [], skipCache = false } = {}
) {
  const dir = String(cwd || '').trim();
  const cleanGh = isValidGitHubLogin(ghLogin) ? String(ghLogin).trim().replace(/^@/, '') : '';
  const ghAccountMap = new Map();
  for (const acc of [...(Array.isArray(ghAccounts) ? ghAccounts : []), cleanGh]) {
    const clean = String(acc || '').trim().replace(/^@/, '');
    if (!isValidGitHubLogin(clean)) continue;
    const lower = clean.toLowerCase();
    if (!ghAccountMap.has(lower)) {
      ghAccountMap.set(lower, clean);
    }
  }
  const cacheKey = `${dir}|${cleanGh.toLowerCase()}|${Array.from(ghAccountMap.keys()).join(',')}`;
  if (!skipCache) {
    const cached = REPO_IDENTITY_CACHE.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  let hasDir = false;
  if (dir) {
    try {
      hasDir = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
    } catch {
      hasDir = false;
    }
  }

  const readGitCfg = (args) => {
    if (!hasDir) return '';
    try {
      return execFileSync('git', ['-C', dir, 'config', ...args], {
        timeout: 1500,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return '';
    }
  };

  const localGithubUser = readGitCfg(['--local', '--get', 'github.user']);
  const localEmail = readGitCfg(['--local', '--get', 'user.email']);
  const remoteUrl = readGitCfg(['--get', 'remote.origin.url']);
  const localUserName = readGitCfg(['--local', '--get', 'user.name']);
  const gitLocalUserName = isValidGitHubLogin(localUserName)
    ? localUserName.trim().replace(/^@/, '')
    : '';

  let login = '';
  let source = 'none';

  const localNoreply = parseGitHubNoreplyLogin(localEmail);
  const remoteUser = parseHttpsRemoteUsername(remoteUrl);

  if (isValidGitHubLogin(localGithubUser)) {
    login = localGithubUser.trim().replace(/^@/, '');
    source = 'git_local_github_user';
  } else if (localNoreply) {
    login = localNoreply;
    source = 'git_local_noreply';
  } else if (remoteUser) {
    login = remoteUser;
    source = 'git_remote_user';
  } else if (gitLocalUserName && ghAccountMap.has(gitLocalUserName.toLowerCase())) {
    login = ghAccountMap.get(gitLocalUserName.toLowerCase());
    source = 'git_local_matched_gh';
  } else if (cleanGh) {
    login = cleanGh;
    source = 'gh_cli';
  } else {
    const anyGithubUser = readGitCfg(['--get', 'github.user']);
    const anyEmail = readGitCfg(['--get', 'user.email']);
    const anyNoreply = parseGitHubNoreplyLogin(anyEmail);
    const anyUserName = readGitCfg(['--get', 'user.name']);
    if (isValidGitHubLogin(anyGithubUser)) {
      login = anyGithubUser.trim().replace(/^@/, '');
      source = 'git_github_user';
    } else if (anyNoreply) {
      login = anyNoreply;
      source = 'git_noreply';
    } else if (gitLocalUserName) {
      login = gitLocalUserName;
      source = 'git_local_user_name';
    } else if (isValidGitHubLogin(anyUserName)) {
      login = anyUserName.trim().replace(/^@/, '');
      source = 'git_user_name';
    }
  }

  const value = {
    login,
    source,
    gitLocalUserName,
  };
  if (!skipCache) {
    if (REPO_IDENTITY_CACHE.size > 200) REPO_IDENTITY_CACHE.clear();
    REPO_IDENTITY_CACHE.set(cacheKey, {
      value,
      expiresAt: Date.now() + REPO_IDENTITY_TTL_MS,
    });
  }
  return value;
}

function runReadOnlyGit(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    timeout: 2000,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
}

export function inspectGitRepo(dirPath) {
  if (!isSafeScanDir(dirPath)) return null;
  let rootDir = '';
  try {
    rootDir = runReadOnlyGit(dirPath, ['rev-parse', '--show-toplevel']);
  } catch {
    return null;
  }
  if (!rootDir || !isSafeScanDir(rootDir)) return null;

  let remoteUrl = '';
  try {
    remoteUrl = runReadOnlyGit(rootDir, ['remote', 'get-url', 'origin']);
  } catch {
    try {
      const remotes = runReadOnlyGit(rootDir, ['remote'])
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (remotes.length > 0) {
        remoteUrl = runReadOnlyGit(rootDir, ['remote', 'get-url', remotes[0]]);
      }
    } catch {
      remoteUrl = '';
    }
  }

  const repo = normalizeRepoSlug(remoteUrl);
  if (!repo) return null;

  return {
    repo,
    rootDir,
    alias: path.basename(rootDir) || repo.split('/')[1] || repo,
    remoteUrl,
  };
}

function extractSafeRemoteHost(remoteUrl = '') {
  const raw = String(remoteUrl || '').trim();
  if (!raw) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    try {
      const u = new URL(raw);
      return String(u.hostname || '').toLowerCase();
    } catch {
      return '';
    }
  }
  const scpMatch = raw.match(/^(?:[^@/\s]+@)?([A-Za-z0-9.-]+\.[A-Za-z]{2,}):.+$/);
  return scpMatch ? scpMatch[1].toLowerCase() : '';
}

function inspectUnsupportedGitRepo(dirPath) {
  if (!isSafeScanDir(dirPath)) return null;
  let rootDir = '';
  try {
    rootDir = runReadOnlyGit(dirPath, ['rev-parse', '--show-toplevel']);
  } catch {
    return null;
  }
  if (!rootDir || !isSafeScanDir(rootDir)) return null;

  let remoteUrl = '';
  try {
    remoteUrl = runReadOnlyGit(rootDir, ['remote', 'get-url', 'origin']);
  } catch {
    try {
      const remotes = runReadOnlyGit(rootDir, ['remote'])
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (remotes.length > 0) {
        remoteUrl = runReadOnlyGit(rootDir, ['remote', 'get-url', remotes[0]]);
      }
    } catch {
      remoteUrl = '';
    }
  }

  if (normalizeRepoSlug(remoteUrl)) return null;

  return {
    rootDir,
    alias: path.basename(rootDir) || 'repo',
    remoteHost: extractSafeRemoteHost(remoteUrl),
    reason: remoteUrl ? 'non_github_remote' : 'no_remote',
  };
}

export function detectUnsupportedGitReposInPaths(paths = []) {
  const unsupported = [];
  const seenRoots = new Set();

  function addUnsupported(info) {
    if (!info || !info.rootDir) return;
    if (seenRoots.has(info.rootDir) || unsupported.length >= 5) return;
    seenRoots.add(info.rootDir);
    unsupported.push(info);
  }

  for (const rawPath of paths || []) {
    if (!isSafeScanDir(rawPath)) continue;
    if (inspectGitRepo(rawPath)) continue;
    const directUnsupported = inspectUnsupportedGitRepo(rawPath);
    if (directUnsupported) {
      addUnsupported(directUnsupported);
      continue;
    }

    let entries = [];
    try {
      entries = fs.readdirSync(rawPath, { withFileTypes: true });
    } catch {
      continue;
    }
    let inspectedChildren = 0;
    for (const ent of entries) {
      if (inspectedChildren >= 25 || unsupported.length >= 5) break;
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
      inspectedChildren += 1;
      const childPath = path.join(rawPath, ent.name);
      if (inspectGitRepo(childPath)) continue;
      const childUnsupported = inspectUnsupportedGitRepo(childPath);
      if (childUnsupported) addUnsupported(childUnsupported);
    }
  }

  return unsupported;
}

export function detectGitReposInPaths(paths = []) {
  const detected = [];
  const seenRepos = new Set();

  function addCandidate(info) {
    if (!info || !info.repo) return;
    const key = info.repo.toLowerCase();
    if (seenRepos.has(key)) return;
    seenRepos.add(key);
    detected.push(info);
  }

  for (const rawPath of paths || []) {
    if (!isSafeScanDir(rawPath)) continue;
    const direct = inspectGitRepo(rawPath);
    if (direct) {
      addCandidate(direct);
      continue;
    }

    // Check 1 level of immediate non-hidden child directories (capped at 25 entries)
    let entries = [];
    try {
      entries = fs.readdirSync(rawPath, { withFileTypes: true });
    } catch {
      continue;
    }
    let inspectedChildren = 0;
    for (const ent of entries) {
      if (inspectedChildren >= 25) break;
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
      inspectedChildren += 1;
      const childPath = path.join(rawPath, ent.name);
      const childInfo = inspectGitRepo(childPath);
      if (childInfo) addCandidate(childInfo);
    }
  }

  return detected;
}

export function normalizeUserInputSig(raw) {
  return String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 300);
}

export function shouldPromoteWorkspaceActive(payload = {}, cached = null, prevActive = null) {
  const convId = String(payload?.conversationId || '').trim();
  const eventName = String(payload?.hookEventName || '').trim();
  const isSubagent = Boolean(payload?.parentConversationId || payload?.isSubagent);
  if (isSubagent) return false;
  if (!prevActive) return true;
  if (convId && prevActive.conversationId === convId) return true;

  const hasInput = typeof payload?.lastUserInput === 'string';
  const sig = hasInput ? normalizeUserInputSig(payload.lastUserInput) : '';
  const isAutomated = /^\[(GitHub Wakeup|Slack|Notice|Message|System|plan review)\]/i.test(sig);

  if (eventName === 'SessionStart') {
    return Boolean(sig && !isAutomated);
  }
  if (eventName === 'PreInvocation' && hasInput) {
    return Boolean(sig && !isAutomated && sig !== String(cached?.lastUserInputSig || ''));
  }
  if (!eventName && !hasInput) {
    return true;
  }
  return Boolean(sig && !isAutomated && sig !== String(cached?.lastUserInputSig || ''));
}

export function ensureWorkspaceProjectsRegistered(
  db,
  workspacePaths = [],
  { conversationId = '', force = false, updateActive = true, lastUserInputSig = '' } = {}
) {
  const cleanPaths = Array.from(
    new Set((workspacePaths || []).map((p) => String(p || '').trim()).filter(Boolean))
  );
  let cfg = loadConfig();
  const detectedRepos = detectGitReposInPaths(cleanPaths);
  const unsupportedRepos =
    cleanPaths.length > 0 && detectedRepos.length === 0
      ? detectUnsupportedGitReposInPaths(cleanPaths)
      : [];
  const registeredProjects = [];
  const matchedProjectIds = [];

  if (cfg.autoRegisterWorkspace !== false || force) {
    const dismissedSet = new Set(
      (cfg.dismissedAutoRepos || []).map((r) => String(r).toLowerCase())
    );
    const fallbackAgentId = String(cfg.defaultAgentId || '').trim();

    for (const det of detectedRepos) {
      const repoLower = det.repo.toLowerCase();
      if (!force && dismissedSet.has(repoLower)) {
        continue;
      }
      if (force && dismissedSet.has(repoLower)) {
        cfg = clearDismissedAutoRepo(det.repo);
      }

      const existing = (cfg.projects || []).find(
        (p) => p.repo.toLowerCase() === repoLower
      );
      if (existing) {
        matchedProjectIds.push(existing.id);
        if ((!existing.cwd && det.rootDir) || (!existing.sourceConversationId && conversationId)) {
          const updated = upsertProjectConfig({
            repo: existing.repo,
            cwd: det.rootDir,
            autoDetected: true,
            sourceConversationId: conversationId,
          });
          cfg = updated.config;
        }
        continue;
      }

      const res = upsertProjectConfig({
        repo: det.repo,
        alias: det.alias,
        cwd: det.rootDir,
        agentId: fallbackAgentId,
        pollIntervalSec: cfg.defaultPollIntervalSec || 30,
        enabled: true,
        wakeupEnabled: true,
        heartbeatEnabled: false,
        baselineOnlyOnFirstSync: true,
        routeMode: 'active-pane',
        watchMentions: true,
        watchPinnedComments: false,
        autoDetected: true,
        sourceConversationId: conversationId,
      });
      cfg = res.config;
      registeredProjects.push(res.project);
      matchedProjectIds.push(res.project.id);
    }

    if (registeredProjects.length > 0 && db) {
      db.deleteDemoData();
      db.bumpSyncSeq();
    }
  } else {
    for (const det of detectedRepos) {
      const existing = (cfg.projects || []).find(
        (p) => p.repo.toLowerCase() === det.repo.toLowerCase()
      );
      if (existing) matchedProjectIds.push(existing.id);
    }
  }

  const cleanInputSig = normalizeUserInputSig(lastUserInputSig);
  const context = {
    conversationId: String(conversationId || ''),
    workspacePaths: cleanPaths,
    detectedRepos: detectedRepos.map((d) => ({
      repo: d.repo,
      rootDir: d.rootDir,
      alias: d.alias,
    })),
    projectIds: Array.from(new Set(matchedProjectIds)),
    ...(unsupportedRepos.length > 0 ? { unsupportedRepos } : {}),
    ...(cleanInputSig ? { lastUserInputSig: cleanInputSig } : {}),
    updatedAt: Date.now(),
  };

  if (db) {
    const prev = db.getKv('active_workspace_context', null);
    if (context.detectedRepos.length > 0) {
      db.setKv('last_detected_workspace_context', context);
    }
    const shouldUpdateActive =
      Boolean(updateActive) && (cleanPaths.length > 0 || Boolean(context.conversationId));
    if (shouldUpdateActive) {
      db.setKv('active_workspace_context', context);
    }
    if (context.conversationId) {
      db.setKv(`workspace_context:${context.conversationId}`, context);
    }
    if (shouldUpdateActive) {
      const prevSig = prev
        ? JSON.stringify({ c: prev.conversationId, p: prev.projectIds })
        : '';
      const nextSig = JSON.stringify({ c: context.conversationId, p: context.projectIds });
      if (prevSig !== nextSig && registeredProjects.length === 0) {
        db.bumpSyncSeq();
      }
    }
  }

  return {
    detectedRepos,
    registeredProjects,
    projectIds: context.projectIds,
    context,
  };
}
