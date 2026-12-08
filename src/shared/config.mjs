import fs from 'node:fs';
import path from 'node:path';
import { getConfigPath, getDataDir, getLegacyWakeAgentDir } from './paths.mjs';
import { buildLabelStateKey, buildSessionKey } from './protocol.mjs';

export const ROUTE_MODES = ['active-pane', 'per-project', 'notify-only'];

export const DEFAULT_GLOBAL_CONFIG = {
  demoMode: true,
  demoCleared: false,
  wakeupEnabled: false,
  autoRegisterWorkspace: true,
  defaultAgentId: '',
  dismissedAutoRepos: [],
  defaultPollIntervalSec: 300,
  defaultModel: 'inherit',
  collapseBotNoise: true,
  notifyDesktop: true,
  projects: [],
};

export function normalizeRepoSlug(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  const urlMatch = s.match(/github\.com[:/]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:\/.*)?$/i);
  if (urlMatch) {
    return `${urlMatch[1]}/${urlMatch[2]}`;
  }
  const simple = s.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (simple) {
    return `${simple[1]}/${simple[2]}`;
  }
  return '';
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function normalizeCustomLabelMappings(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const label = String(item.label || '').trim();
    const pattern = String(item.pattern || '').trim();
    const action = String(item.action || '派活').trim() || '派活';
    const agentId = String(item.agentId || '*').trim() || '*';
    if (!label && !pattern) continue;
    out.push({ label, pattern, action, agentId });
  }
  return out.slice(0, 30);
}

function normalizeRepoList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  for (const item of raw) {
    const slug = normalizeRepoSlug(item).toLowerCase();
    if (slug) seen.add(slug);
  }
  return Array.from(seen);
}

export function normalizeProject(raw = {}, fallbackId = '') {
  const src = raw && typeof raw === 'object' ? raw : {};
  const repo = normalizeRepoSlug(src.repo || '');
  const agentId = String(src.agentId ?? '').trim();
  const defaultId = repo
    ? repo.replace(/[^A-Za-z0-9_-]+/g, '-').toLowerCase()
    : `proj-${Date.now()}`;
  const id = String(src.id || fallbackId || defaultId).trim() || defaultId;
  const routeMode = ROUTE_MODES.includes(src.routeMode) ? src.routeMode : 'active-pane';
  const prInboxRaw = Number(src.prInboxNumber);
  const hbIssueRaw = Number(src.heartbeatIssue);
  const beatCommentRaw = Number(src.inheritedBeatCommentId);

  return {
    id,
    repo,
    alias: String(src.alias || (repo ? repo.split('/')[1] : id)).trim(),
    cwd: String(src.cwd || '').trim(),
    agentId,
    enabled: typeof src.enabled === 'boolean' ? src.enabled : true,
    wakeupEnabled: typeof src.wakeupEnabled === 'boolean' ? src.wakeupEnabled : true,
    autoDetected: Boolean(src.autoDetected),
    sourceConversationId: String(src.sourceConversationId || '').trim(),
    pollIntervalSec: clampInt(src.pollIntervalSec, 15, 3600, 300),
    routeMode,
    projectConversationId: String(src.projectConversationId || '').trim(),
    model: String(src.model || 'inherit').trim() || 'inherit',
    cooldownSec: clampInt(src.cooldownSec, 0, 86400, 30),
    baselineOnlyOnFirstSync:
      typeof src.baselineOnlyOnFirstSync === 'boolean' ? src.baselineOnlyOnFirstSync : true,
    customLabelMappings: normalizeCustomLabelMappings(src.customLabelMappings),
    prInboxNumber: Number.isFinite(prInboxRaw) && prInboxRaw > 0 ? Math.round(prInboxRaw) : null,
    watchWorkflows: Boolean(src.watchWorkflows),
    watchMentions: typeof src.watchMentions === 'boolean' ? src.watchMentions : true,
    watchAssignees: Boolean(src.watchAssignees),
    watchPinnedComments:
      typeof src.watchPinnedComments === 'boolean' ? src.watchPinnedComments : false,
    // Strictly disabled by default to avoid conflicting with existing wake-agent launchd jobs.
    heartbeatEnabled: Boolean(src.heartbeatEnabled),
    heartbeatIssue: Number.isFinite(hbIssueRaw) && hbIssueRaw > 0 ? Math.round(hbIssueRaw) : null,
    heartbeatEveryMin: clampInt(src.heartbeatEveryMin, 5, 1440, 60),
    inheritedBeatCommentId:
      Number.isFinite(beatCommentRaw) && beatCommentRaw > 0 ? Math.round(beatCommentRaw) : null,
  };
}

export function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const projects = Array.isArray(src.projects)
    ? src.projects.map((p) => normalizeProject(p)).filter((p) => Boolean(p.repo))
    : [];

  // Deduplicate IDs if user entered duplicates
  const seenIds = new Set();
  for (const p of projects) {
    if (seenIds.has(p.id)) {
      p.id = `${p.id}--${p.agentId || seenIds.size + 1}`.toLowerCase();
    }
    seenIds.add(p.id);
  }

  const demoCleared = Boolean(src.demoCleared);
  let demoMode =
    typeof src.demoMode === 'boolean' ? src.demoMode : projects.length === 0 && !demoCleared;
  if (projects.length > 0 && typeof src.demoMode !== 'boolean') {
    demoMode = false;
  }

  return {
    demoMode,
    demoCleared,
    wakeupEnabled: typeof src.wakeupEnabled === 'boolean' ? src.wakeupEnabled : false,
    autoRegisterWorkspace:
      typeof src.autoRegisterWorkspace === 'boolean' ? src.autoRegisterWorkspace : true,
    defaultAgentId: String(src.defaultAgentId || '').trim(),
    dismissedAutoRepos: normalizeRepoList(src.dismissedAutoRepos),
    defaultPollIntervalSec: clampInt(src.defaultPollIntervalSec, 15, 3600, 300),
    defaultModel: String(src.defaultModel || 'inherit').trim() || 'inherit',
    collapseBotNoise:
      typeof src.collapseBotNoise === 'boolean' ? src.collapseBotNoise : true,
    notifyDesktop: typeof src.notifyDesktop === 'boolean' ? src.notifyDesktop : true,
    projects,
  };
}

function parseEnvBool(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const s = String(raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return undefined;
}

export function loadStoredConfig() {
  const cfgPath = getConfigPath();
  if (!fs.existsSync(cfgPath)) {
    return normalizeConfig({});
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return normalizeConfig(parsed);
  } catch {
    return normalizeConfig({});
  }
}

export function loadConfig() {
  const stored = loadStoredConfig();
  const envDemoMode = parseEnvBool(process.env.GITHUB_WAKEUP_DEMO_MODE);
  const envWakeupEnabled = parseEnvBool(process.env.GITHUB_WAKEUP_ENABLED);
  const envAutoWorkspace = parseEnvBool(process.env.GITHUB_WAKEUP_AUTO_REGISTER_WORKSPACE);
  const envPollInterval = process.env.GITHUB_WAKEUP_POLL_SEC?.trim();
  const envNotifyDesktop = parseEnvBool(process.env.GITHUB_WAKEUP_NOTIFY_DESKTOP);

  return normalizeConfig({
    ...stored,
    demoMode: envDemoMode !== undefined ? envDemoMode : stored.demoMode,
    wakeupEnabled: envWakeupEnabled !== undefined ? envWakeupEnabled : stored.wakeupEnabled,
    autoRegisterWorkspace:
      envAutoWorkspace !== undefined ? envAutoWorkspace : stored.autoRegisterWorkspace,
    defaultPollIntervalSec:
      envPollInterval !== undefined && envPollInterval !== ''
        ? Number(envPollInterval)
        : stored.defaultPollIntervalSec,
    notifyDesktop: envNotifyDesktop !== undefined ? envNotifyDesktop : stored.notifyDesktop,
  });
}

export function saveConfig(patch = {}) {
  const dataDir = getDataDir();
  const cfgPath = getConfigPath();
  const current = loadStoredConfig();
  const p = patch && typeof patch === 'object' ? patch : {};

  const next = normalizeConfig({
    ...current,
    ...p,
    projects: Array.isArray(p.projects) ? p.projects : current.projects,
    dismissedAutoRepos: Array.isArray(p.dismissedAutoRepos)
      ? p.dismissedAutoRepos
      : current.dismissedAutoRepos,
  });

  const tmpPath = path.join(dataDir, `.config.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, cfgPath);
  fs.chmodSync(cfgPath, 0o600);

  return loadConfig();
}

export function clearDismissedAutoRepo(repo) {
  const slug = normalizeRepoSlug(repo).toLowerCase();
  if (!slug) return loadConfig();
  const current = loadStoredConfig();
  if (!current.dismissedAutoRepos.includes(slug)) return loadConfig();
  return saveConfig({
    dismissedAutoRepos: current.dismissedAutoRepos.filter((r) => r !== slug),
  });
}

export function upsertProjectConfig(projectInput, { preserveDemoOnAuto = false } = {}) {
  const current = loadStoredConfig();
  const normalized = normalizeProject(projectInput);
  if (!normalized.repo) {
    throw new Error('无效的仓库格式，请填写 owner/repo（如 octocat/hello-world）');
  }

  const projects = [...current.projects];
  const isAuto = Boolean(projectInput?.autoDetected);
  const repoLower = normalized.repo.toLowerCase();
  const sameRepoCount = projects.filter((p) => p.repo.toLowerCase() === repoLower).length;
  const idx = isAuto
    ? projects.findIndex((p) => p.repo.toLowerCase() === repoLower || p.id === normalized.id)
    : projects.findIndex(
        (p) =>
          p.id === normalized.id ||
          (p.repo.toLowerCase() === repoLower &&
            (p.agentId === normalized.agentId ||
              (!projectInput?.id && normalized.agentId === '' && sameRepoCount === 1)))
      );

  if (idx >= 0) {
    const prev = projects[idx];
    if (isAuto) {
      projects[idx] = normalizeProject({
        ...prev,
        cwd: prev.cwd || normalized.cwd,
        sourceConversationId: prev.sourceConversationId || normalized.sourceConversationId,
      });
    } else {
      projects[idx] = normalizeProject({
        ...prev,
        ...projectInput,
        id: prev.id,
        autoDetected: false,
      });
    }
  } else {
    projects.push(normalized);
  }

  const nextDismissed = isAuto
    ? current.dismissedAutoRepos
    : current.dismissedAutoRepos.filter((r) => r !== repoLower);

  const nextCfg = saveConfig({
    projects,
    dismissedAutoRepos: nextDismissed,
    demoMode: preserveDemoOnAuto ? current.demoMode : false,
  });
  const savedProject =
    nextCfg.projects.find((p) => p.repo.toLowerCase() === repoLower && p.agentId === normalized.agentId) ||
    nextCfg.projects.find((p) => p.id === normalized.id) ||
    nextCfg.projects.find((p) => p.repo.toLowerCase() === repoLower) ||
    normalized;

  return { config: nextCfg, project: savedProject };
}

export function removeProjectConfig(idOrRepo, { rememberDismiss = true } = {}) {
  const key = String(idOrRepo || '').trim();
  if (!key) throw new Error('必须提供 projectId 或 repo');
  const current = loadStoredConfig();
  const removed =
    current.projects.find(
      (p) => p.id === key || p.repo.toLowerCase() === key.toLowerCase()
    ) || null;
  if (!removed) {
    return { config: current, removed: null };
  }
  const projects = current.projects.filter((p) => p.id !== removed.id);
  const dismissed = [...current.dismissedAutoRepos];
  const repoLower = removed.repo.toLowerCase();
  if (removed.autoDetected && rememberDismiss && repoLower && !dismissed.includes(repoLower)) {
    dismissed.push(repoLower);
  }
  const nextCfg = saveConfig({
    projects,
    dismissedAutoRepos: dismissed,
    demoMode: projects.length === 0 && !current.demoCleared ? true : current.demoMode,
  });
  return { config: nextCfg, removed };
}

export const CONFIG_SCHEMA_DOCS = [
  {
    key: 'wakeupEnabled',
    type: 'boolean',
    default: false,
    env: 'GITHUB_WAKEUP_ENABLED',
    description: 'Master toggle enabling automatic wakeup dispatch during background polling.',
  },
  {
    key: 'autoRegisterWorkspace',
    type: 'boolean',
    default: true,
    env: 'GITHUB_WAKEUP_AUTO_REGISTER_WORKSPACE',
    description: 'Automatically register the current conversation git repository as an independent project (read-only detection).',
  },
  {
    key: 'defaultAgentId',
    type: 'string',
    default: '',
    env: '',
    description: 'Default agent identifier for auto-registered workspace repositories.',
  },
  {
    key: 'demoMode',
    type: 'boolean',
    default: true,
    env: 'GITHUB_WAKEUP_DEMO_MODE',
    description: 'Enable local Demo mode with 2 sample projects and 5 Issue/PR sessions.',
  },
  {
    key: 'defaultPollIntervalSec',
    type: 'integer(15..3600)',
    default: 300,
    env: 'GITHUB_WAKEUP_POLL_SEC',
    description: 'Default polling interval in seconds for newly added projects.',
  },
  {
    key: 'defaultModel',
    type: 'string',
    default: 'inherit',
    env: '',
    description: 'Default Antigravity model tier (inherit, flash_lite, flash, pro, or model_id).',
  },
  {
    key: 'collapseBotNoise',
    type: 'boolean',
    default: true,
    env: '',
    description: 'Collapse HTML comments and noisy bot boilerplate in timeline views.',
  },
  {
    key: 'notifyDesktop',
    type: 'boolean',
    default: true,
    env: 'GITHUB_WAKEUP_NOTIFY_DESKTOP',
    description: 'Send macOS notification via osascript for notify-only sessions.',
  },
];

/**
 * Strictly read-only discovery of legacy ~/.wake-agent/*.json configs.
 * Never writes, deletes, or unloads any legacy file or launchd plist.
 */
export function listLegacyWakeAgents() {
  const dir = getLegacyWakeAgentDir();
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const ids = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!ent.name.endsWith('.json') || ent.name.endsWith('.state.json')) continue;
    ids.push(ent.name.slice(0, -'.json'.length));
  }
  return ids.sort();
}

export function previewWakeAgentImport(agentId) {
  const dir = getLegacyWakeAgentDir();
  const cleanId = String(agentId || '').trim();
  const availableIds = listLegacyWakeAgents();
  const targetId = cleanId || availableIds[0] || '';
  if (!targetId) {
    return {
      found: false,
      dir,
      availableIds,
      message: `在 ${dir} 中未发现可用的 wake-agent 配置文件。`,
    };
  }

  const cfgFile = path.join(dir, `${targetId}.json`);
  const stateFile = path.join(dir, `${targetId}.state.json`);
  if (!fs.existsSync(cfgFile)) {
    return {
      found: false,
      dir,
      id: targetId,
      availableIds,
      message: `未找到只读配置文件：${cfgFile}`,
    };
  }

  let legacyCfg = null;
  let legacyState = { handled: {}, beatComment: null, beatAt: null };
  try {
    legacyCfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  } catch (err) {
    return {
      found: false,
      dir,
      id: targetId,
      availableIds,
      message: `解析 ${cfgFile} 失败：${err.message}`,
    };
  }

  if (fs.existsSync(stateFile)) {
    try {
      const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (st && typeof st === 'object') legacyState = st;
    } catch {
      // ignore corrupted state preview
    }
  }

  const handledEntries = Object.entries(legacyState.handled || {});
  const repo = normalizeRepoSlug(legacyCfg?.repo || '');
  const everyMin = clampInt(legacyCfg?.every, 1, 60, 5);
  const suggestedProject = normalizeProject({
    repo,
    alias: repo ? repo.split('/')[1] : targetId,
    cwd: legacyCfg?.cwd || '',
    agentId: legacyCfg?.id || targetId,
    pollIntervalSec: Math.max(15, everyMin * 60),
    routeMode: 'active-pane',
    baselineOnlyOnFirstSync: true,
    heartbeatEnabled: false,
    heartbeatIssue: legacyCfg?.heartbeat || null,
    heartbeatEveryMin: legacyCfg?.heartbeatEvery || 60,
    inheritedBeatCommentId: legacyState?.beatComment || null,
  });

  return {
    found: true,
    readOnly: true,
    dir,
    id: targetId,
    availableIds,
    configPath: cfgFile,
    statePath: fs.existsSync(stateFile) ? stateFile : null,
    legacyConfig: legacyCfg,
    legacyState: {
      handledCount: handledEntries.length,
      handledKeys: handledEntries.map(([k]) => k),
      beatComment: legacyState?.beatComment || null,
      beatAt: legacyState?.beatAt || null,
    },
    suggestedProject,
    safetyNote:
      '只读导入预览：不会修改、删除或卸载 ~/.wake-agent/ 及 LaunchAgents；导入后默认关闭 heartbeatEnabled 以防双写冲突，且可选继承 beatComment ID 与已处理键。',
  };
}

export function applyWakeAgentImport(db, agentId, options = {}) {
  const preview = previewWakeAgentImport(agentId);
  if (!preview.found) {
    throw new Error(preview.message || '未找到可导入的 wake-agent 配置');
  }

  const projInput = {
    ...preview.suggestedProject,
    routeMode: ROUTE_MODES.includes(options.routeMode) ? options.routeMode : 'active-pane',
    heartbeatEnabled: options.enableHeartbeat === true,
    alias: options.alias?.trim() || preview.suggestedProject.alias,
  };

  const { config, project } = upsertProjectConfig(projInput);

  if (db) {
    if (preview.legacyState.beatComment) {
      db.setKv(`heartbeat_state:${project.id}`, {
        beatCommentId: preview.legacyState.beatComment,
        beatAt: preview.legacyState.beatAt || null,
        inheritedFrom: preview.id,
      });
    }
    if (options.inheritHandled !== false && preview.legacyState.handledKeys.length > 0) {
      const items = preview.legacyState.handledKeys
        .map((key) => {
          const [numStr, action] = String(key).split(':');
          const number = Number(numStr);
          if (!Number.isFinite(number) || number <= 0 || !action) return null;
          return {
            stateKey: buildLabelStateKey(project.repo, number, action),
            sessionKey: buildSessionKey(project.repo, number),
            action,
          };
        })
        .filter(Boolean);
      if (items.length > 0) {
        db.seedInheritedLabelStates(project.id, items);
      }
    }
    db.bumpSyncSeq();
  }

  return {
    imported: true,
    readOnlySource: true,
    preview,
    project,
    config,
  };
}
