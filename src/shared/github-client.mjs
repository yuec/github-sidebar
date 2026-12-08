import { execFile } from 'node:child_process';
import os from 'node:os';
import { promisify } from 'node:util';
import {
  buildAssigneeStateKey,
  buildLabelStateKey,
  buildSessionKey,
  extractWakeMarkers,
  heartbeatBody,
  isHeartbeatComment,
  matchMentionHandle,
  parseLabel,
} from './protocol.mjs';
import { detectRepoGitHubIdentity } from './workspace.mjs';

const execFileAsync = promisify(execFile);

export const CLOSED_SYNC_INTERVAL_MS = 300_000;

export function extractLastPageFromLink(linkHeader = '') {
  const m = String(linkHeader || '').match(/<[^>]*[?&]page=(\d+)[^>]*>\s*;\s*rel=["']last["']/i);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 1 ? Math.round(n) : 0;
}

export function parseGhHttpOutput(rawStdout = '') {
  const text = String(rawStdout || '');
  // Find header/body boundary (\r\n\r\n or \n\n)
  const sepMatch = text.match(/\r?\n\r?\n/);
  const headerPart = sepMatch ? text.slice(0, sepMatch.index) : text;
  const bodyPart = sepMatch ? text.slice(sepMatch.index + sepMatch[0].length) : '';

  const headerLines = headerPart.split(/\r?\n/);
  const statusLine = headerLines[0] || '';
  const statusMatch = statusLine.match(/HTTP\/\S+\s+(\d{3})/i);
  const status = statusMatch ? Number(statusMatch[1]) : 200;

  let etag = '';
  let link = '';
  for (const line of headerLines.slice(1)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = line.slice(idx + 1).trim();
    if (key === 'etag') {
      etag = val;
    } else if (key === 'link') {
      link = val;
    }
  }

  let data = null;
  const trimmedBody = bodyPart.trim();
  if (trimmedBody) {
    try {
      data = JSON.parse(trimmedBody);
    } catch {
      data = trimmedBody;
    }
  }

  return {
    status,
    etag,
    link,
    lastPage: extractLastPageFromLink(link),
    data,
    rawBody: trimmedBody,
  };
}

export async function ghApiRequest(
  db,
  endpoint,
  {
    method = 'GET',
    body = undefined,
    useEtag = undefined,
    force = false,
    runnerFn = null,
    fetchFn = null,
    token = process.env.GITHUB_TOKEN?.trim() || '',
    timeoutMs = 20000,
    retryOnTransient = undefined,
    retryDelayMs = 1000,
  } = {}
) {
  const cleanMethod = String(method || 'GET').toUpperCase();
  const effectiveUseEtag = useEtag !== undefined ? Boolean(useEtag) : cleanMethod === 'GET';
  const effectiveRetry =
    retryOnTransient !== undefined
      ? Boolean(retryOnTransient)
      : cleanMethod === 'GET' && !runnerFn && !fetchFn;
  const canRetry = cleanMethod === 'GET' && effectiveRetry;
  const cleanEndpoint = String(endpoint || '').replace(/^\/+/, '');
  const cacheKey = `gh:${cleanEndpoint}`;
  const cached = effectiveUseEtag && db && !force ? db.getEtagEntry(cacheKey) : null;

  const shouldUseFetch = Boolean(fetchFn || (token && !runnerFn));
  if (shouldUseFetch) {
    const fn = fetchFn || globalThis.fetch;
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'github-wakeup-antigravity-plugin',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (cached?.etag && !force) {
      headers['If-None-Match'] = cached.etag;
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await fn(`https://api.github.com/${cleanEndpoint}`, {
          method: cleanMethod,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });

        const respEtag = res.headers?.get?.('etag') || '';
        const respLink = res.headers?.get?.('link') || '';
        if (res.status === 304 && cached) {
          return {
            status: 304,
            notModified: true,
            etag: respEtag || cached.etag,
            lastPage: 0,
            data: cached.payload,
            fromCache: true,
          };
        }

        const rawText = await res.text();
        let parsed = null;
        if (rawText.trim()) {
          try {
            parsed = JSON.parse(rawText);
          } catch {
            parsed = rawText;
          }
        }

        if (!res.ok) {
          const msg = parsed?.message || rawText.slice(0, 200) || `HTTP ${res.status}`;
          const httpErr = new Error(
            `GitHub API ${cleanMethod} ${cleanEndpoint} failed (${res.status}): ${msg}`
          );
          httpErr.noRetry = true;
          throw httpErr;
        }

        if (effectiveUseEtag && db && respEtag && parsed !== null) {
          db.setEtagEntry(cacheKey, respEtag, parsed);
        }

        return {
          status: res.status,
          notModified: false,
          etag: respEtag,
          lastPage: extractLastPageFromLink(respLink),
          data: parsed,
          fromCache: false,
        };
      } catch (err) {
        if (attempt === 0 && canRetry && !err?.noRetry && isTransientGhNetworkError(err?.message)) {
          if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
          continue;
        }
        throw err;
      }
    }
  }

  // Default zero-secret path via `gh api -i` (uses execFile, no shell)
  const ghArgs = ['api', '-i'];
  if (cleanMethod !== 'GET') {
    ghArgs.push('-X', cleanMethod);
  }
  if (cached?.etag && !force) {
    ghArgs.push('-H', `If-None-Match: ${cached.etag}`);
  }
  if (body !== undefined) {
    ghArgs.push('--input', '-');
  }
  ghArgs.push(cleanEndpoint);

  const execRunner =
    runnerFn ||
    ((bin, args, opts) =>
      execFileAsync(bin, args, {
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
        timeout: timeoutMs,
        ...opts,
      }));

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await execRunner('gh', ghArgs, {
        input: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const parsed = parseGhHttpOutput(res?.stdout || '');
      if (parsed.status === 304 && cached) {
        return {
          status: 304,
          notModified: true,
          etag: parsed.etag || cached.etag,
          lastPage: 0,
          data: cached.payload,
          fromCache: true,
        };
      }
      if (parsed.status >= 400) {
        const msg = parsed.data?.message || parsed.rawBody?.slice(0, 200) || `HTTP ${parsed.status}`;
        const httpErr = new Error(`gh api ${cleanEndpoint} failed (${parsed.status}): ${msg}`);
        httpErr.noRetry = true;
        throw httpErr;
      }
      if (effectiveUseEtag && db && parsed.etag && parsed.data !== null) {
        db.setEtagEntry(cacheKey, parsed.etag, parsed.data);
      }
      return {
        status: parsed.status,
        notModified: false,
        etag: parsed.etag,
        lastPage: parsed.lastPage || 0,
        data: parsed.data,
        fromCache: false,
      };
    } catch (err) {
      if (err?.noRetry) {
        throw err;
      }
      const out = String(err?.stdout || '');
      const errText = String(err?.stderr || err?.message || '');
      const retryCheckText = [err?.stderr, err?.message].filter(Boolean).join('\n');
      const parsedOut = out ? parseGhHttpOutput(out) : null;
      if (
        (parsedOut?.status === 304 || /HTTP\s*304/i.test(errText) || /304 Not Modified/i.test(out)) &&
        cached
      ) {
        return {
          status: 304,
          notModified: true,
          etag: parsedOut?.etag || cached.etag,
          lastPage: 0,
          data: cached.payload,
          fromCache: true,
        };
      }
      if (parsedOut && parsedOut.status >= 400) {
        const msg = parsedOut.data?.message || parsedOut.rawBody?.slice(0, 200) || `HTTP ${parsedOut.status}`;
        throw new Error(`gh api ${cleanEndpoint} failed (${parsedOut.status}): ${msg}`);
      }
      if (attempt === 0 && canRetry && isTransientGhNetworkError(retryCheckText)) {
        if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
        continue;
      }
      throw new Error(`gh api ${cleanEndpoint} failed: ${errText.trim() || err.message}`);
    }
  }
}

export function isTransientGhNetworkError(text = '') {
  return /unexpected EOF|\bEOF\b|timeout|timed out|i\/o timeout|connection reset|connection refused|TLS handshake|dial tcp|no such host|temporary failure in name resolution|proxyconnect|context deadline exceeded|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up/i.test(
    String(text || '')
  );
}

export function formatGhApiError(rawText = '') {
  const normalized = String(rawText || '').replace(/\r/g, '').trim();
  if (!normalized) {
    return { transient: false, reason: '', summary: '' };
  }

  if (isTransientGhNetworkError(normalized)) {
    const quotedUrlMatch = normalized.match(/"https?:\/\/[^"]+"\s*:\s*([^\n]+)/i);
    let reason = quotedUrlMatch ? quotedUrlMatch[1].trim() : '';
    if (!reason) {
      const failedMatch = normalized.match(/\bfailed:\s*([^\n]+)/i);
      const afterFailed = failedMatch ? failedMatch[1].trim() : '';
      if (afterFailed && !/^Get\s+"https?:/i.test(afterFailed)) {
        reason = afterFailed;
      }
    }
    if (!reason) {
      const tokenMatch = normalized.match(
        /(net\/http:\s*TLS handshake timeout|unexpected EOF|\bEOF\b|i\/o timeout|context deadline exceeded|connection reset by peer|connection refused|TLS handshake timeout|timed out|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up)/i
      );
      reason = tokenMatch ? tokenMatch[1].trim() : 'network error';
    }
    reason = reason.replace(/\s+/g, ' ').trim();
    if (reason.length > 100) {
      reason = `${reason.slice(0, 97)}...`;
    }
    return {
      transient: true,
      reason,
      summary: `网络临时中断 (${reason})，将自动重试`,
    };
  }

  const lines = normalized
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l && !/^Command failed:\s*gh\s+api\b/i.test(l));
  let summary = (lines.join(' | ') || normalized).replace(/\s+/g, ' ').trim();
  if (summary.length > 200) {
    summary = summary.replace(/(repos\/[^\s?]+)\?[^\s:)]+/g, (_, base) => `${base}?...`);
  }
  if (summary.length > 240) {
    summary = `${summary.slice(0, 237)}...`;
  }
  return {
    transient: false,
    reason: summary,
    summary,
  };
}

export function formatGhAuthError(rawText = '', { userLogin = '' } = {}) {
  const normalized = String(rawText || '').replace(/\r/g, '').trim();
  if (!normalized) {
    return { transient: false, summary: 'gh auth status failed' };
  }

  if (isTransientGhNetworkError(normalized)) {
    const errMatch = normalized.match(/Error:\s*([^\n]+)/i);
    let shortReason = errMatch ? errMatch[1].trim() : '';
    if (!shortReason) {
      shortReason =
        normalized
          .split(/\n+/)
          .map((l) => l.trim())
          .find(
            (l) =>
              l &&
              !/token in keyring is invalid|Command failed|re-authenticate|forget about/i.test(l)
          ) || 'network error';
    }
    if (shortReason.length > 120) {
      shortReason = `${shortReason.slice(0, 117)}...`;
    }
    const accountTag = userLogin ? ` (${userLogin})` : '';
    return {
      transient: true,
      summary: `连接 GitHub 临时中断 (${shortReason})，本地 gh 令牌${accountTag} 未必失效，将自动重试`,
    };
  }

  const lines = normalized
    .split(/\n+/)
    .map((l) => l.replace(/^[-\s✓X✗]+/, '').trim())
    .filter((l) => l && !/^Command failed:\s*gh\s+auth\s+status$/i.test(l));
  const unique = [];
  for (const line of lines) {
    if (!unique.includes(line)) unique.push(line);
  }
  let compact = unique.join(' | ').replace(/\s+/g, ' ').trim();
  if (!compact) compact = normalized.replace(/\s+/g, ' ').trim();
  if (compact.length > 220) {
    compact = `${compact.slice(0, 217)}...`;
  }
  return { transient: false, summary: compact };
}

function readExecErrDetail(err) {
  const stderr = String(err?.stderr || '').trim();
  const stdout = String(err?.stdout || '').trim();
  const parts = [];
  if (stderr) parts.push(stderr);
  if (stdout && !stderr.includes(stdout)) parts.push(stdout);
  if (parts.length > 0) return parts.join('\n');
  return String(err?.message || '').trim();
}

export async function checkGhAuth({
  runnerFn = null,
  fetchFn = null,
  db = null,
  retryOnTransient = !runnerFn,
  retryDelayMs = 800,
} = {}) {
  const token = process.env.GITHUB_TOKEN?.trim() || '';
  if (token && !runnerFn) {
    try {
      const userRes = await ghApiRequest(db, 'user', { useEtag: false, fetchFn, token });
      const login = userRes.data?.login || '';
      return {
        ok: true,
        transient: false,
        method: 'GITHUB_TOKEN',
        userLogin: login,
        accounts: login ? [login] : [],
        summary: `Authenticated via GITHUB_TOKEN (${login || 'token'})`,
      };
    } catch (err) {
      const formatted = formatGhAuthError(err?.message || 'GITHUB_TOKEN auth failed');
      return {
        ok: false,
        transient: formatted.transient,
        method: 'GITHUB_TOKEN',
        userLogin: '',
        accounts: [],
        summary: formatted.summary,
      };
    }
  }

  const execRunner =
    runnerFn ||
    ((bin, args, opts) => execFileAsync(bin, args, { encoding: 'utf8', timeout: 8000, ...opts }));

  let authRes = null;
  let lastErrDetail = '';
  try {
    authRes = await execRunner('gh', ['auth', 'status'], {});
  } catch (err) {
    lastErrDetail = readExecErrDetail(err);
    if (retryOnTransient && isTransientGhNetworkError(lastErrDetail)) {
      if (retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
      try {
        authRes = await execRunner('gh', ['auth', 'status'], {});
        lastErrDetail = '';
      } catch (retryErr) {
        lastErrDetail = readExecErrDetail(retryErr) || lastErrDetail;
      }
    }
  }

  if (!authRes) {
    const cachedAuth = db?.getKv?.('gh_auth_cache', null);
    const cachedLogin = cachedAuth?.userLogin || '';
    const cachedAccounts = Array.isArray(cachedAuth?.accounts) ? cachedAuth.accounts : [];
    const detailLogin = lastErrDetail.match(/account\s+([A-Za-z0-9_-]+)/i)?.[1] || '';
    const knownLogin = cachedLogin || detailLogin;
    const knownAccounts =
      cachedAccounts.length > 0 ? cachedAccounts : knownLogin ? [knownLogin] : [];
    const formatted = formatGhAuthError(lastErrDetail || 'gh auth status failed', {
      userLogin: knownLogin,
    });
    return {
      ok: false,
      transient: formatted.transient,
      method: 'gh_cli',
      userLogin: formatted.transient ? knownLogin : '',
      accounts: formatted.transient ? knownAccounts : [],
      summary: formatted.summary,
    };
  }

  const statusText = `${authRes?.stdout || ''}\n${authRes?.stderr || ''}`.trim();
  let userLogin = '';
  const blocks = statusText.split(/(?=Logged in to\s)/i);
  const accounts = [];
  const accountSeen = new Set();
  const pushAccount = (raw) => {
    const clean = String(raw || '').trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    if (accountSeen.has(lower)) return;
    accountSeen.add(lower);
    accounts.push(clean);
  };
  for (const block of blocks) {
    for (const mAcc of block.matchAll(/account\s+([A-Za-z0-9_-]+)/gi)) {
      pushAccount(mAcc[1]);
    }
  }
  for (const mAcc of statusText.matchAll(/account\s+([A-Za-z0-9_-]+)/gi)) {
    pushAccount(mAcc[1]);
  }
  const activeBlock = blocks.find((b) => /Active account:\s*true/i.test(b));
  if (activeBlock) {
    const mActive = activeBlock.match(/account\s+([A-Za-z0-9_-]+)/i);
    if (mActive) userLogin = mActive[1];
  }
  if (!userLogin) {
    const m = statusText.match(/account\s+([A-Za-z0-9_-]+)/i);
    if (m) userLogin = m[1];
  }
  if (!userLogin) {
    try {
      const uRes = await ghApiRequest(db, 'user', { useEtag: false, runnerFn: execRunner });
      userLogin = uRes.data?.login || '';
    } catch {
      // optional
    }
  }
  pushAccount(userLogin);
  return {
    ok: true,
    transient: false,
    method: 'gh_cli',
    userLogin,
    accounts,
    summary: statusText || `gh CLI logged in as ${userLogin || 'active account'}`,
  };
}

function isBotLogin(user) {
  if (!user) return false;
  if (user.type === 'Bot') return true;
  return String(user.login || '').endsWith('[bot]');
}

function toTimestampMs(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? t : Date.now();
}

function toTimestampMsOrZero(iso) {
  const t = Date.parse(iso || '');
  return Number.isFinite(t) ? t : 0;
}

function buildMentionHandles(project, selfLogin = '') {
  const out = [];
  const seen = new Set();
  for (const raw of [selfLogin, project?.agentId]) {
    const clean = String(raw || '').trim().replace(/^@/, '');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function resolveProjectIdentity(
  project,
  auth = null,
  { defaultAgentId = '', skipCache = false } = {}
) {
  const ghLogin = String(auth?.userLogin || '').trim();
  const ghAccounts = Array.isArray(auth?.accounts) ? auth.accounts : [];
  const ident = detectRepoGitHubIdentity(project?.cwd || '', {
    ghLogin,
    ghAccounts,
    skipCache,
  });
  const effectiveAgentId = String(
    project?.agentId || defaultAgentId || ident.login || ''
  ).trim();
  return {
    login: ident.login,
    source: ident.source,
    gitLocalUserName: ident.gitLocalUserName,
    effectiveAgentId,
  };
}

function parseIssueNumberFromComment(comment, isPrFeed = false) {
  const issueUrl = String(comment?.issue_url || '');
  const prUrl = String(comment?.pull_request_url || '');
  const htmlUrl = String(comment?.html_url || '');
  const m =
    issueUrl.match(/\/issues\/(\d+)(?:$|[?#])/) ||
    prUrl.match(/\/pulls\/(\d+)(?:$|[?#])/) ||
    htmlUrl.match(/\/(?:issues|pull)\/(\d+)(?:$|[#/?])/);
  const number = m ? Number(m[1]) : 0;
  const isPrHint = Boolean(isPrFeed || prUrl || /\/pull\/\d+/i.test(htmlUrl));
  return {
    number: Number.isFinite(number) && number > 0 ? Math.round(number) : 0,
    isPrHint,
  };
}

function formatInlineCommentSummary(comment) {
  const body = String(comment?.body || '');
  const filePath = String(comment?.path || '').trim();
  if (!filePath) return body;
  const line = comment?.line || comment?.original_line || '';
  return `[${line ? `${filePath}:${line}` : filePath}] ${body}`;
}

function computeMaxUpdatedIso(items = [], fallbackIso = '') {
  let maxMs = toTimestampMsOrZero(fallbackIso);
  for (const it of items || []) {
    const ms = Math.max(
      toTimestampMsOrZero(it?.updated_at),
      toTimestampMsOrZero(it?.created_at)
    );
    if (ms > maxMs) maxMs = ms;
  }
  return maxMs > 0 ? new Date(maxMs).toISOString() : '';
}

async function fetchIncrementalComments(
  db,
  basePath,
  sinceIso,
  { force = false, clientOpts = {}, maxPages = 3 } = {}
) {
  const all = [];
  const sinceParam = sinceIso ? `&since=${encodeURIComponent(sinceIso)}` : '';
  for (let page = 1; page <= maxPages; page += 1) {
    const pageParam = page > 1 ? `&page=${page}` : '';
    const endpoint = `${basePath}?sort=updated&direction=asc&per_page=100${sinceParam}${pageParam}`;
    const res = await ghApiRequest(db, endpoint, { force, ...clientOpts });
    const list = Array.isArray(res?.data) ? res.data : [];
    all.push(...list);
    if (list.length < 100) break;
  }
  return all;
}

async function fetchPaginatedDetail(
  db,
  basePath,
  { force = false, clientOpts = {}, maxPages = 5 } = {}
) {
  const res1 = await ghApiRequest(db, `${basePath}?per_page=100`, { force, ...clientOpts });
  const list1 = Array.isArray(res1?.data) ? res1.data : [];
  if (list1.length < 100) {
    return list1;
  }

  const seenIds = new Set();
  const merged = [];
  const pushItems = (items) => {
    for (const item of items) {
      if (item && item.id !== undefined && item.id !== null) {
        const key = String(item.id);
        if (seenIds.has(key)) continue;
        seenIds.add(key);
      }
      merged.push(item);
    }
  };

  pushItems(list1);

  const lastPage = Number(res1?.lastPage || 0);
  if (lastPage > maxPages) {
    const startTail = Math.max(2, lastPage - (maxPages - 2));
    for (let page = startTail; page <= lastPage; page += 1) {
      const res = await ghApiRequest(db, `${basePath}?per_page=100&page=${page}`, {
        force,
        ...clientOpts,
      });
      pushItems(Array.isArray(res?.data) ? res.data : []);
    }
  } else {
    const endPage = lastPage > 1 ? Math.min(maxPages, lastPage) : maxPages;
    for (let page = 2; page <= endPage; page += 1) {
      const res = await ghApiRequest(db, `${basePath}?per_page=100&page=${page}`, {
        force,
        ...clientOpts,
      });
      const list = Array.isArray(res?.data) ? res.data : [];
      pushItems(list);
      if (list.length < 100) break;
    }
  }

  return merged;
}

async function ensureSessionForMention(
  db,
  project,
  number,
  { isPrHint = false, comment = null, selfLogin = '', clientOpts = {} } = {}
) {
  const sessionKey = buildSessionKey(project.repo, number);
  const existing = db.getSession(sessionKey);
  if (existing) return existing;

  try {
    const issueRes = await ghApiRequest(db, `repos/${project.repo}/issues/${number}`, {
      ...clientOpts,
    });
    const it = issueRes?.data;
    if (it && typeof it === 'object' && it.number) {
      const isPr = Boolean(it.pull_request) || isPrHint;
      const updatedIso = it.updated_at || it.created_at || '';
      const updatedMs = toTimestampMs(updatedIso);
      const isSelfAuthor = Boolean(
        selfLogin && it.user?.login && it.user.login.toLowerCase() === selfLogin.toLowerCase()
      );
      const labels = (it.labels || []).map((l) => ({
        name: typeof l === 'string' ? l : l.name,
        color: typeof l === 'string' ? '' : l.color || '',
      }));
      const previewText = String(it.body || '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
      db.upsertSessions([
        {
          session_key: sessionKey,
          project_id: project.id,
          repo: project.repo,
          number: Number(it.number),
          kind: isPr ? 'pr' : 'issue',
          title: it.title || `#${number}`,
          body: it.body || '',
          state: it.state || 'open',
          is_draft: Boolean(it.draft),
          is_merged: Boolean(it.pull_request?.merged_at),
          author_login: it.user?.login || '',
          html_url: it.html_url || '',
          labels,
          last_actor: it.user?.login || '',
          last_preview: previewText,
          last_event_at: updatedMs,
          updated_at_iso: updatedIso,
          unread_count: 0,
          pending_wakeup: false,
          pending_action: '',
          pinned: false,
          muted: false,
          participated: isSelfAuthor,
          route_mode_override: '',
          source: 'github',
        },
      ]);
      return db.getSession(sessionKey);
    }
  } catch {
    // non-fatal; create minimal placeholder session below
  }

  const ms = toTimestampMs(comment?.created_at || comment?.updated_at);
  const rawHtml = String(comment?.html_url || '').split('#')[0];
  const fallbackUrl =
    rawHtml || `https://github.com/${project.repo}/${isPrHint ? 'pull' : 'issues'}/${number}`;
  const previewText = String(comment?.body || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);

  db.upsertSessions([
    {
      session_key: sessionKey,
      project_id: project.id,
      repo: project.repo,
      number,
      kind: isPrHint ? 'pr' : 'issue',
      title: `#${number}`,
      body: '',
      state: 'open',
      is_draft: false,
      is_merged: false,
      author_login: '',
      html_url: fallbackUrl,
      labels: [],
      last_actor: comment?.user?.login || '',
      last_preview: previewText,
      last_event_at: ms,
      updated_at_iso: comment?.updated_at || comment?.created_at || '',
      unread_count: 0,
      pending_wakeup: false,
      pending_action: '',
      pinned: false,
      muted: false,
      participated: false,
      route_mode_override: '',
      source: 'github',
    },
  ]);
  return db.getSession(sessionKey);
}

export async function syncSessionDetail(
  db,
  project,
  number,
  {
    isPr = false,
    selfLogin = '',
    force = false,
    baselineOnly = false,
    isProjectSeeded = false,
    projectBaselineMs = null,
    updatedIso = '',
    itemCommentsCount = undefined,
    clientOpts = {},
  } = {}
) {
  const sessionKey = buildSessionKey(project.repo, number);
  const isFirstDetailSync = !db.getKv(`detail_seeded:${sessionKey}`, null);
  const effAgentId = String(project?.agentId || selfLogin || '').trim();
  const mentionHandles = buildMentionHandles(project, selfLogin);

  const comments = await fetchPaginatedDetail(
    db,
    `repos/${project.repo}/issues/${number}/comments`,
    { force, clientOpts }
  );

  let prDetail = null;
  let reviews = [];
  let prComments = [];
  if (isPr) {
    try {
      const prRes = await ghApiRequest(db, `repos/${project.repo}/pulls/${number}`, {
        force,
        ...clientOpts,
      });
      if (prRes.data && typeof prRes.data === 'object') {
        prDetail = prRes.data;
      }
    } catch {
      // non-fatal
    }
    try {
      reviews = await fetchPaginatedDetail(
        db,
        `repos/${project.repo}/pulls/${number}/reviews`,
        { force, clientOpts }
      );
    } catch {
      // non-fatal
    }
    try {
      prComments = await fetchPaginatedDetail(
        db,
        `repos/${project.repo}/pulls/${number}/comments`,
        { force, clientOpts }
      );
    } catch {
      // non-fatal
    }
  }

  const events = [];
  let latestActor = '';
  let latestPreview = '';
  let latestMs = 0;
  let participated = false;

  for (const c of comments) {
    const login = c.user?.login || 'unknown';
    const body = String(c.body || '');
    const isSelf = Boolean(selfLogin && login.toLowerCase() === selfLogin.toLowerCase());
    if (isSelf) participated = true;
    const markers = extractWakeMarkers(body);
    const ms = toTimestampMs(c.created_at || c.updated_at);
    const eventType = markers.length > 0 ? 'system_wake' : 'comment';

    if (ms >= latestMs && !isHeartbeatComment(body)) {
      latestMs = ms;
      latestActor = login;
      latestPreview = body.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
    }

    events.push({
      event_uid: `comment:${c.id}`,
      event_type: eventType,
      author_login: login,
      is_self: isSelf,
      is_bot: isBotLogin(c.user),
      body,
      html_url: c.html_url || '',
      wake_markers: markers,
      metadata: { commentId: c.id },
      created_at_ms: ms,
      created_at_iso: c.created_at || '',
      source: 'github',
    });
  }

  for (const c of prComments) {
    const login = c.user?.login || 'unknown';
    const body = String(c.body || '');
    const isSelf = Boolean(selfLogin && login.toLowerCase() === selfLogin.toLowerCase());
    if (isSelf) participated = true;
    const markers = extractWakeMarkers(body);
    const ms = toTimestampMs(c.created_at || c.updated_at);
    const lineNum = c.line || c.original_line || null;

    if (ms >= latestMs) {
      latestMs = ms;
      latestActor = login;
      latestPreview = formatInlineCommentSummary(c)
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
    }

    events.push({
      event_uid: `pr_comment:${c.id}`,
      event_type: 'review_comment',
      author_login: login,
      is_self: isSelf,
      is_bot: isBotLogin(c.user),
      body,
      html_url: c.html_url || '',
      wake_markers: markers,
      metadata: {
        prCommentId: c.id,
        path: c.path || '',
        line: lineNum,
      },
      created_at_ms: ms,
      created_at_iso: c.created_at || '',
      source: 'github',
    });
  }

  for (const r of reviews) {
    if (!r.body && r.state === 'COMMENTED') continue;
    const login = r.user?.login || 'reviewer';
    const body = String(r.body || `(Review: ${r.state})`);
    const isSelf = Boolean(selfLogin && login.toLowerCase() === selfLogin.toLowerCase());
    if (isSelf) participated = true;
    const ms = toTimestampMs(r.submitted_at);
    if (ms >= latestMs) {
      latestMs = ms;
      latestActor = login;
      latestPreview = `[${r.state}] ${body.replace(/\s+/g, ' ').trim()}`.slice(0, 140);
    }
    events.push({
      event_uid: `review:${r.id}`,
      event_type: 'review',
      author_login: login,
      is_self: isSelf,
      is_bot: isBotLogin(r.user),
      review_state: String(r.state || 'COMMENTED'),
      body,
      html_url: r.html_url || '',
      wake_markers: extractWakeMarkers(body),
      metadata: { reviewId: r.id, state: r.state },
      created_at_ms: ms,
      created_at_iso: r.submitted_at || '',
      source: 'github',
    });
  }

  const prevEventsByUid = new Map();
  if (typeof db.getTimelineEvent === 'function') {
    for (const ev of events) {
      const prevEv = db.getTimelineEvent(sessionKey, ev.event_uid);
      if (prevEv) prevEventsByUid.set(ev.event_uid, prevEv);
    }
  }

  const { inserted } = db.upsertTimelineEvents(sessionKey, events);
  const sessionPatch = {};
  if (participated) sessionPatch.participated = true;
  if (latestActor) sessionPatch.last_actor = latestActor;
  if (latestPreview) sessionPatch.last_preview = latestPreview;
  if (latestMs > 0) sessionPatch.last_event_at = latestMs;

  if (prDetail) {
    db.raw
      .prepare('UPDATE sessions SET is_draft = ?, is_merged = ? WHERE session_key = ?')
      .run(prDetail.draft ? 1 : 0, prDetail.merged || prDetail.merged_at ? 1 : 0, sessionKey);
    if (Array.isArray(prDetail.assignees)) {
      sessionPatch.assignees = prDetail.assignees
        .map((a) => String(typeof a === 'string' ? a : a?.login || '').trim())
        .filter(Boolean);
    }
    if (Array.isArray(prDetail.requested_reviewers)) {
      sessionPatch.reviewers = prDetail.requested_reviewers
        .map((r) => String(typeof r === 'string' ? r : r?.login || '').trim())
        .filter(Boolean);
    }
  }

  if (Object.keys(sessionPatch).length > 0) {
    db.updateSessionFlags(sessionKey, sessionPatch);
  }

  // Evaluate new or mention-edited detail triggers
  const triggers = [];
  const sessionObj = db.getSession(sessionKey);
  const insertedUids = new Set(inserted.map((ev) => ev.event_uid));
  const editedMentionEvents = [];
  if (project.watchMentions && mentionHandles.length > 0 && prevEventsByUid.size > 0) {
    for (const ev of events) {
      if (insertedUids.has(ev.event_uid)) continue;
      const prevEv = prevEventsByUid.get(ev.event_uid);
      if (!prevEv) continue;
      if (ev.is_self || isHeartbeatComment(ev.body)) continue;
      if (
        !matchMentionHandle(prevEv.body || '', mentionHandles) &&
        matchMentionHandle(ev.body || '', mentionHandles)
      ) {
        editedMentionEvents.push(ev);
      }
    }
  }

  const candidatesToEvaluate = [];
  if (!baselineOnly || !isFirstDetailSync) {
    candidatesToEvaluate.push(...inserted);
  } else if (isProjectSeeded && Number(projectBaselineMs || 0) >= 0) {
    const baseMs = Number(projectBaselineMs || 0);
    for (const ev of inserted) {
      if (baseMs === 0 || Number(ev.created_at_ms || 0) > baseMs) {
        candidatesToEvaluate.push(ev);
      }
    }
  }
  candidatesToEvaluate.push(...editedMentionEvents);

  if (candidatesToEvaluate.length > 0 && sessionObj && !sessionObj.muted) {
    let shouldIncrementUnread = false;
    for (const ev of candidatesToEvaluate) {
      if (ev.is_self || isHeartbeatComment(ev.body)) continue;
      if (insertedUids.has(ev.event_uid)) {
        shouldIncrementUnread = true;
      }

      // 1. Exact wake:{id}:{delivery} marker match (including prInboxNumber forwarding!)
      if (Array.isArray(ev.wake_markers) && ev.wake_markers.length > 0) {
        let wakeMatched = false;
        for (const m of ev.wake_markers) {
          if ((effAgentId && m.id === effAgentId) || project.prInboxNumber === number) {
            wakeMatched = true;
            triggers.push({
              eventKey: `wake:${project.repo}#${number}:${m.id}:${m.delivery}`,
              eventUid: ev.event_uid,
              session: sessionObj,
              action: project.prInboxNumber === number ? '派活箱' : '唤醒标记',
              matchedRule: `wake_marker:${m.id}:${m.delivery}`,
              summary: ev.body,
            });
          }
        }
        if (wakeMatched) continue;
      }

      // 2. prInboxNumber direct comment
      if (project.prInboxNumber === number) {
        triggers.push({
          eventKey: `inbox:${project.repo}#${number}:${ev.event_uid}`,
          eventUid: ev.event_uid,
          session: sessionObj,
          action: '派活箱',
          matchedRule: 'pr_inbox_comment',
          summary: ev.body,
        });
        continue;
      }

      // 3. @mention match across comments, reviews, and inline review comments
      const matchedHandle =
        project.watchMentions && mentionHandles.length > 0
          ? matchMentionHandle(ev.body, mentionHandles)
          : '';
      if (matchedHandle) {
        const rulePrefix =
          ev.event_type === 'review'
            ? 'mention_review'
            : ev.event_type === 'review_comment'
              ? 'mention_inline'
              : 'mention';
        const locPath = ev.metadata?.path ? String(ev.metadata.path) : '';
        const locLine = ev.metadata?.line ? `:${ev.metadata.line}` : '';
        const summary = locPath ? `[${locPath}${locLine}] ${ev.body || ''}` : ev.body;
        triggers.push({
          eventKey: `mention:${project.repo}#${number}:${ev.event_uid}`,
          eventUid: ev.event_uid,
          session: sessionObj,
          action: '提及',
          matchedRule: `${rulePrefix}:@${matchedHandle}`,
          summary,
        });
        continue;
      }

      // 4. Pinned or participated session new comment
      if (project.watchPinnedComments && (sessionObj.pinned || sessionObj.participated)) {
        triggers.push({
          eventKey: `comment:${project.repo}#${number}:${ev.event_uid}`,
          eventUid: ev.event_uid,
          session: sessionObj,
          action: '新评论',
          matchedRule: sessionObj.pinned ? 'pinned_comment' : 'participated_comment',
          summary: ev.body,
        });
      }
    }

    if (shouldIncrementUnread) {
      db.incrementSessionUnread(sessionKey, 1);
    }
  }

  db.setKv(`detail_seeded:${sessionKey}`, {
    seededAt: Date.now(),
    updatedIso: updatedIso || sessionObj?.updated_at_iso || '',
    commentsCount:
      typeof itemCommentsCount === 'number' ? itemCommentsCount : comments.length,
  });

  return {
    commentsCount: comments.length,
    prCommentsCount: prComments.length,
    reviewsCount: reviews.length,
    insertedCount: inserted.length,
    triggers,
  };
}

async function syncProjectMentions(
  db,
  project,
  {
    allItems = [],
    prevByKey = new Map(),
    selfLogin = '',
    baselineOnly = true,
    maxItemMs = 0,
    force = false,
    clientOpts = {},
    pushUniqueTrigger,
  } = {}
) {
  if (!project?.watchMentions) return;
  const mentionHandles = buildMentionHandles(project, selfLogin);
  if (mentionHandles.length === 0) return;

  const stateKey = `mention_state:${project.id}`;
  const prevState = db.getKv(stateKey, null);

  if (!prevState && baselineOnly) {
    const seedMs = maxItemMs > 0 ? maxItemMs : Date.now();
    const seedIso = new Date(seedMs).toISOString();
    db.setKv(stateKey, {
      initialized: true,
      seededAtMs: seedMs,
      issueCommentSince: seedIso,
      prCommentSince: seedIso,
    });
    return;
  }

  const seededAtMs = prevState ? Number(prevState.seededAtMs || 0) : 0;

  // 1. Opening Issue / PR body across all synced items (open & closed/merged)
  for (const it of allItems) {
    const number = Number(it.number);
    const sessionKey = buildSessionKey(project.repo, number);
    const prev = prevByKey.get(sessionKey);
    const isSelfAuthor = Boolean(
      selfLogin && it.user?.login && it.user.login.toLowerCase() === selfLogin.toLowerCase()
    );
    if (isSelfAuthor || prev?.muted) continue;

    const matchedHandle = matchMentionHandle(it.body || '', mentionHandles);
    if (!matchedHandle) continue;

    const createdMs = toTimestampMsOrZero(it.created_at || it.updated_at);
    const isNewItemAfterBaseline = !prev && (seededAtMs === 0 || createdMs > seededAtMs);
    const isBodyEditedToAddMention = Boolean(
      prev && !matchMentionHandle(prev.body || '', mentionHandles)
    );
    if (!isNewItemAfterBaseline && !isBodyEditedToAddMention) continue;

    const eventKey = `mention:${project.repo}#${number}:body`;
    if (!db.hasWakeupEvent?.(eventKey)) {
      db.incrementSessionUnread(sessionKey, 1);
    }
    const sess = db.getSession(sessionKey);
    if (sess && !sess.muted) {
      pushUniqueTrigger(
        {
          eventKey,
          eventUid: 'body',
          session: sess,
          action: '提及',
          matchedRule: `mention_body:@${matchedHandle}`,
          summary: it.body || it.title || `#${number}`,
        },
        'body'
      );
    }
  }

  let nextIssueCommentSince = String(prevState?.issueCommentSince || '');
  let nextPrCommentSince = String(prevState?.prCommentSince || '');

  const processCommentFeed = async ({ endpointBase, sinceIso, isPrFeed }) => {
    const list = await fetchIncrementalComments(db, endpointBase, sinceIso, {
      force,
      clientOpts,
    });
    for (const c of list) {
      const { number, isPrHint } = parseIssueNumberFromComment(c, isPrFeed);
      if (!number) continue;

      const login = c.user?.login || 'unknown';
      const body = String(c.body || '');
      const isSelf = Boolean(selfLogin && login.toLowerCase() === selfLogin.toLowerCase());
      if (isSelf || isHeartbeatComment(body)) continue;

      const uid = isPrFeed ? `pr_comment:${c.id}` : `comment:${c.id}`;
      const sessionKey = buildSessionKey(project.repo, number);
      const existingEv =
        typeof db.getTimelineEvent === 'function' ? db.getTimelineEvent(sessionKey, uid) : null;
      const matchedHandle = matchMentionHandle(body, mentionHandles);
      if (!matchedHandle) continue;

      const eventKey = `mention:${project.repo}#${number}:${uid}`;
      const alreadyHandled = Boolean(
        db.hasWakeupEvent?.(eventKey) || db.hasPausedEventKey?.(project.id, eventKey)
      );
      if (alreadyHandled) continue;

      const existingHadMention = Boolean(
        existingEv && matchMentionHandle(existingEv.body || '', mentionHandles)
      );
      const createdMs = toTimestampMsOrZero(c.created_at);
      const updatedMs = Math.max(createdMs, toTimestampMsOrZero(c.updated_at));
      if (existingHadMention) {
        if (seededAtMs > 0 && createdMs <= seededAtMs) {
          continue;
        }
      } else {
        const isNewlyAddedByEdit = Boolean(existingEv);
        const isNewOrEditedSinceBaseline = seededAtMs === 0 || updatedMs > seededAtMs;
        if (!isNewlyAddedByEdit && !isNewOrEditedSinceBaseline) continue;
      }

      const sess = await ensureSessionForMention(db, project, number, {
        isPrHint,
        comment: c,
        selfLogin,
        clientOpts,
      });
      const eventType = isPrFeed
        ? 'review_comment'
        : extractWakeMarkers(body).length > 0
          ? 'system_wake'
          : 'comment';
      const eventMs = updatedMs || createdMs || Date.now();
      const summaryText = isPrFeed ? formatInlineCommentSummary(c) : body;
      const lineNum = isPrFeed ? c.line || c.original_line || null : null;

      db.upsertTimelineEvents(sessionKey, [
        {
          event_uid: uid,
          event_type: eventType,
          author_login: login,
          is_self: false,
          is_bot: isBotLogin(c.user),
          body,
          html_url: c.html_url || '',
          wake_markers: extractWakeMarkers(body),
          metadata: isPrFeed
            ? { prCommentId: c.id, path: c.path || '', line: lineNum }
            : { commentId: c.id },
          created_at_ms: createdMs || eventMs,
          created_at_iso: c.created_at || c.updated_at || '',
          source: 'github',
        },
      ]);

      const curSess = db.getSession(sessionKey) || sess;
      if (curSess && (createdMs || eventMs) >= Number(curSess.last_event_at || 0)) {
        db.updateSessionFlags(sessionKey, {
          last_actor: login,
          last_preview: summaryText
            .replace(/<!--[\s\S]*?-->/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 140),
          last_event_at: createdMs || eventMs,
        });
      }

      if (!existingEv) {
        db.incrementSessionUnread(sessionKey, 1);
      }

      if (curSess && !curSess.muted) {
        pushUniqueTrigger(
          {
            eventKey: `mention:${project.repo}#${number}:${uid}`,
            eventUid: uid,
            session: db.getSession(sessionKey) || curSess,
            action: '提及',
            matchedRule: `${isPrFeed ? 'mention_inline' : 'mention'}:@${matchedHandle}`,
            summary: summaryText,
          },
          uid
        );
      }
    }

    const maxIso = computeMaxUpdatedIso(list, sinceIso);
    if (maxIso && (!sinceIso || Date.parse(maxIso) > Date.parse(sinceIso))) {
      return maxIso;
    }
    return sinceIso;
  };

  // 2. Repo-wide Issue/PR comments
  try {
    nextIssueCommentSince = await processCommentFeed({
      endpointBase: `repos/${project.repo}/issues/comments`,
      sinceIso: nextIssueCommentSince,
      isPrFeed: false,
    });
  } catch {
    // non-fatal
  }

  // 3. Repo-wide PR diff inline review comments
  try {
    nextPrCommentSince = await processCommentFeed({
      endpointBase: `repos/${project.repo}/pulls/comments`,
      sinceIso: nextPrCommentSince,
      isPrFeed: true,
    });
  } catch {
    // non-fatal
  }

  const stateChanged =
    !prevState?.initialized ||
    nextIssueCommentSince !== String(prevState?.issueCommentSince || '') ||
    nextPrCommentSince !== String(prevState?.prCommentSince || '');
  if (stateChanged) {
    db.setKv(stateKey, {
      initialized: true,
      seededAtMs,
      issueCommentSince: nextIssueCommentSince,
      prCommentSince: nextPrCommentSince,
    });
  }
}

export async function syncProject(
  db,
  project,
  {
    selfLogin = '',
    force = false,
    syncClosed = true,
    closedSyncIntervalMs = CLOSED_SYNC_INTERVAL_MS,
    clientOpts = {},
  } = {}
) {
  const openRes = await ghApiRequest(
    db,
    `repos/${project.repo}/issues?state=open&sort=updated&direction=desc&per_page=100`,
    { force, ...clientOpts }
  );
  const openItems = Array.isArray(openRes.data) ? openRes.data : [];

  const prevByKey = new Map();
  for (const s of db.listSessions({ projectId: project.id, limit: 500 })) {
    prevByKey.set(s.session_key, s);
  }

  const openNumberSet = new Set(openItems.map((it) => Number(it.number)));
  const hasDisappearedOpen = Array.from(prevByKey.values()).some(
    (s) => s.state === 'open' && !openNumberSet.has(Number(s.number))
  );

  let closedItems = [];
  let closedSynced = false;
  if (syncClosed) {
    const lastClosedSync = db.getKv(`closed_sync:${project.id}`, null);
    const closedEveryMs = Math.max(0, Number(closedSyncIntervalMs ?? CLOSED_SYNC_INTERVAL_MS));
    const closedDue =
      force ||
      !lastClosedSync?.syncedAt ||
      hasDisappearedOpen ||
      Date.now() - Number(lastClosedSync.syncedAt || 0) >= closedEveryMs;
    if (closedDue) {
      try {
        const closedRes = await ghApiRequest(
          db,
          `repos/${project.repo}/issues?state=closed&sort=updated&direction=desc&per_page=20`,
          { force, ...clientOpts }
        );
        closedItems = Array.isArray(closedRes.data) ? closedRes.data : [];
        closedSynced = true;
        db.setKv(`closed_sync:${project.id}`, { syncedAt: Date.now() });
      } catch {
        // non-fatal
      }
    }
  }

  const allItems = [...openItems, ...closedItems];

  const baselineOnly = project.baselineOnlyOnFirstSync !== false;
  const prevBaseline = db.getKv(`project_baseline:${project.id}`, null);
  const isProjectSeeded = Boolean(prevBaseline);

  const sessionRecords = [];
  const labelMatches = [];
  const effAgentId = String(project?.agentId || selfLogin || '').trim();
  const assigneeTargets = [];
  const assigneeTargetSet = new Set();
  for (const candidate of [selfLogin, project.agentId]) {
    const clean = String(candidate || '').trim().replace(/^@/, '');
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (assigneeTargetSet.has(lower)) continue;
    assigneeTargetSet.add(lower);
    assigneeTargets.push(lower);
  }
  const assigneeMatches = [];
  const detailCandidateNumbers = new Set();
  const activeView = db.getActiveView();
  if (force && activeView?.projectId === project.id && activeView?.sessionKey) {
    const activeSess = db.getSession(activeView.sessionKey);
    if (activeSess) detailCandidateNumbers.add(activeSess.number);
  }
  const itemMetaByNumber = new Map();
  let maxItemMs = 0;

  for (const it of allItems) {
    const number = Number(it.number);
    const isPr = Boolean(it.pull_request);
    const sessionKey = buildSessionKey(project.repo, number);
    const prev = prevByKey.get(sessionKey);
    const labels = (it.labels || []).map((l) => ({
      name: typeof l === 'string' ? l : l.name,
      color: typeof l === 'string' ? '' : l.color || '',
    }));

    const isSelfAuthor = Boolean(
      selfLogin && it.user?.login && it.user.login.toLowerCase() === selfLogin.toLowerCase()
    );
    const updatedIso = it.updated_at || it.created_at || '';
    const updatedMs = toTimestampMs(updatedIso);
    const itemMs = Math.max(
      toTimestampMsOrZero(it.updated_at),
      toTimestampMsOrZero(it.created_at)
    );
    if (itemMs > maxItemMs) maxItemMs = itemMs;

    let pendingWakeup = prev?.pending_wakeup || false;
    let pendingAction = prev?.pending_action || '';

    const rawAssignees = [];
    if (Array.isArray(it.assignees)) {
      rawAssignees.push(...it.assignees);
    }
    if (it.assignee) {
      rawAssignees.push(it.assignee);
    }
    const itemAssignees = [];
    const seenAssignees = new Set();
    for (const a of rawAssignees) {
      const login = String(typeof a === 'string' ? a : a?.login || '').trim();
      if (!login) continue;
      const lower = login.toLowerCase();
      if (seenAssignees.has(lower)) continue;
      seenAssignees.add(lower);
      itemAssignees.push(login);
    }

    const itemReviewers = Array.isArray(it.requested_reviewers)
      ? Array.from(
          new Set(
            it.requested_reviewers
              .map((r) => String(typeof r === 'string' ? r : r?.login || '').trim())
              .filter(Boolean)
          )
        )
      : undefined;

    if (it.state === 'open') {
      for (const l of labels) {
        const parsed = parseLabel(l.name, project.customLabelMappings);
        if (parsed && ((effAgentId && parsed.id === effAgentId) || parsed.id === '*')) {
          labelMatches.push({
            stateKey: buildLabelStateKey(project.repo, number, parsed.action),
            sessionKey,
            number,
            kind: isPr ? 'pr' : 'issue',
            title: it.title || `#${number}`,
            html_url: it.html_url || '',
            action: parsed.action,
            labelName: parsed.label,
            lastPreview: String(it.body || '').replace(/\s+/g, ' ').trim().slice(0, 140),
          });
          pendingWakeup = true;
          pendingAction = parsed.action;
        }
      }
      if (project.watchAssignees && assigneeTargets.length > 0) {
        let matchedAssignee = '';
        for (const targetLower of assigneeTargets) {
          const hit = itemAssignees.find((l) => l.toLowerCase() === targetLower);
          if (hit) {
            matchedAssignee = hit;
            break;
          }
        }
        if (matchedAssignee) {
          assigneeMatches.push({
            stateKey: buildAssigneeStateKey(project.repo, number, matchedAssignee),
            sessionKey,
            number,
            kind: isPr ? 'pr' : 'issue',
            title: it.title || `#${number}`,
            html_url: it.html_url || '',
            assigneeLogin: matchedAssignee,
            selfAssigned: isSelfAuthor,
            summary: it.body || it.title || `#${number}`,
          });
        }
      }
    } else {
      pendingWakeup = false;
      pendingAction = '';
    }

    const previewText =
      prev?.last_preview ||
      String(it.body || '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);

    sessionRecords.push({
      session_key: sessionKey,
      project_id: project.id,
      repo: project.repo,
      number,
      kind: isPr ? 'pr' : 'issue',
      title: it.title || `#${number}`,
      body: it.body || '',
      state: it.state || 'open',
      is_draft: Boolean(it.draft),
      is_merged: Boolean(it.pull_request?.merged_at),
      author_login: it.user?.login || '',
      html_url: it.html_url || '',
      labels,
      assignees: itemAssignees,
      ...(itemReviewers ? { reviewers: itemReviewers } : {}),
      last_actor: prev?.last_actor || it.user?.login || '',
      last_preview: previewText,
      last_event_at: updatedMs,
      updated_at_iso: updatedIso,
      unread_count: prev ? prev.unread_count : 0,
      pending_wakeup: pendingWakeup,
      pending_action: pendingAction,
      pinned: prev?.pinned || false,
      muted: prev?.muted || false,
      participated: prev?.participated || isSelfAuthor,
      route_mode_override: prev?.route_mode_override || '',
      source: 'github',
    });

    itemMetaByNumber.set(number, {
      isPr,
      updatedIso,
      prevUpdatedIso: prev?.updated_at_iso || '',
      commentsCount: typeof it.comments === 'number' ? it.comments : undefined,
    });

    const prevDetail = db.getKv(`detail_seeded:${sessionKey}`, null);
    const hasCommentDelta =
      typeof it.comments === 'number' &&
      typeof prevDetail?.commentsCount === 'number' &&
      it.comments !== prevDetail.commentsCount;
    const isUpdated =
      !prevDetail ||
      (updatedIso && updatedIso !== prevDetail.updatedIso) ||
      hasCommentDelta;
    if (it.state === 'open') {
      const isInbox = project.prInboxNumber === number;
      const isWatched = Boolean(prev?.pinned || prev?.participated);
      if (isUpdated || (force && (isInbox || isWatched))) {
        detailCandidateNumbers.add(number);
      }
    } else if (Boolean(project.watchMentions) && isPr && isUpdated && isProjectSeeded) {
      detailCandidateNumbers.add(number);
    }
  }

  db.upsertSessions(sessionRecords);

  // Reconcile label states ONLY on complete open-issue list (even if cached via 304, openItems holds the full list!)
  const labelResult = db.reconcileProjectLabelStates(project.id, labelMatches, {
    baselineOnly,
  });

  for (const seeded of labelResult.baselineSeeded) {
    db.updateSessionFlags(seeded.sessionKey, {
      pending_wakeup: true,
      pending_action: seeded.action,
    });
    db.tryInsertWakeupClaim({
      eventKey: seeded.eventKey,
      projectId: project.id,
      sessionKey: seeded.sessionKey,
      repo: project.repo,
      number: seeded.number,
      kind: seeded.kind,
      matchedRule: `label:${seeded.labelName}`,
      routeMode: project.routeMode,
      status: 'seeded',
      detail: '首次同步基线建档（可在 UI 手动点击「唤醒 Agent」）',
      promptPreview: `[Baseline] ${project.repo}#${seeded.number} ${seeded.title}`,
    });
  }

  const emittedEventKeys = new Set();
  const emittedEventUids = new Set();
  const detailTriggers = [];
  const pushUniqueTrigger = (trig, eventUid = '') => {
    if (!trig?.eventKey) return;
    const sessKey = trig.session?.session_key || '';
    const uidComposite = eventUid && sessKey ? `${sessKey}::${eventUid}` : '';
    if (emittedEventKeys.has(trig.eventKey)) return;
    if (uidComposite && emittedEventUids.has(uidComposite)) return;
    emittedEventKeys.add(trig.eventKey);
    if (uidComposite) emittedEventUids.add(uidComposite);
    detailTriggers.push(trig);
  };

  let assigneeResult = null;
  if (project.watchAssignees) {
    assigneeResult = db.reconcileProjectAssigneeStates(project.id, assigneeMatches, {
      baselineOnly,
    });
    for (const seeded of assigneeResult.baselineSeeded) {
      db.tryInsertWakeupClaim({
        eventKey: seeded.eventKey,
        projectId: project.id,
        sessionKey: seeded.sessionKey,
        repo: project.repo,
        number: seeded.number,
        kind: seeded.kind,
        matchedRule: `assignee:@${seeded.assigneeLogin}`,
        routeMode: project.routeMode,
        status: 'seeded',
        detail: '指派监控首次同步基线建档（不自动唤醒历史指派）',
        promptPreview: `[Baseline] ${project.repo}#${seeded.number} ${seeded.title}`,
      });
    }
    for (const trig of assigneeResult.newlyTriggered) {
      const sess = db.getSession(trig.sessionKey);
      if (!sess || sess.muted) continue;
      if (!db.hasWakeupEvent?.(trig.eventKey) && !db.hasPausedEventKey?.(project.id, trig.eventKey)) {
        db.incrementSessionUnread(trig.sessionKey, 1);
      }
      db.updateSessionFlags(trig.sessionKey, {
        pending_wakeup: true,
        pending_action: '指派',
      });
      const freshSess = db.getSession(trig.sessionKey) || sess;
      const uid = `assignee:${trig.assigneeLogin.toLowerCase()}:${trig.generation}`;
      pushUniqueTrigger(
        {
          eventKey: trig.eventKey,
          eventUid: uid,
          session: freshSess,
          action: '指派',
          matchedRule: `assignee:@${trig.assigneeLogin}`,
          summary: trig.summary,
        },
        uid
      );
    }
  } else {
    db.clearProjectAssigneeSeed?.(project.id);
  }

  // Run repo-wide @mention scan BEFORE syncSessionDetail so getTimelineEvent observes pre-edit bodies
  await syncProjectMentions(db, project, {
    allItems,
    prevByKey,
    selfLogin,
    baselineOnly,
    maxItemMs,
    force,
    clientOpts,
    pushUniqueTrigger,
  });

  const projectBaselineMs = prevBaseline
    ? Number(prevBaseline.baselineMs || 0)
    : baselineOnly
      ? maxItemMs || Date.now()
      : 0;

  // Sync comments/reviews for active, inbox, updated, and watched items (max 20 per pass)
  const candidateSlice = Array.from(detailCandidateNumbers).slice(0, 20);
  for (const num of candidateSlice) {
    const meta = itemMetaByNumber.get(num);
    if (!meta) continue;
    try {
      const dRes = await syncSessionDetail(db, project, num, {
        isPr: meta.isPr,
        selfLogin,
        force,
        baselineOnly,
        isProjectSeeded,
        projectBaselineMs,
        updatedIso: meta.updatedIso,
        itemCommentsCount: meta.commentsCount,
        clientOpts,
      });
      for (const trig of dRes.triggers) {
        pushUniqueTrigger(trig, trig.eventUid || '');
      }
    } catch {
      // keep per-issue errors isolated
    }
  }

  if (!prevBaseline) {
    db.setKv(`project_baseline:${project.id}`, {
      baselineMs: baselineOnly ? maxItemMs || Date.now() : 0,
      seededAt: Date.now(),
    });
  }

  // Optional Workflow runs check
  const workflowTriggers = [];
  if (project.watchWorkflows) {
    try {
      const wfRes = await ghApiRequest(db, `repos/${project.repo}/actions/runs?per_page=20`, {
        force,
        ...clientOpts,
      });
      const runs = Array.isArray(wfRes.data?.workflow_runs) ? wfRes.data.workflow_runs : [];
      const wfEvents = db.reconcileWorkflowRuns(project.id, project.repo, runs, {
        baselineOnly: project.baselineOnlyOnFirstSync !== false,
      });
      for (const ev of wfEvents) {
        const linkedPr = ev.run.pull_requests?.[0]?.number;
        if (!linkedPr) continue;
        const sessKey = buildSessionKey(project.repo, linkedPr);
        const sess = db.getSession(sessKey);
        if (!sess) continue;
        const isFail = ev.kind === 'ci_failed';
        db.upsertTimelineEvents(sessKey, [
          {
            event_uid: `sys:ci:${ev.run.id}:${ev.kind}`,
            event_type: 'system_ci',
            author_login: 'github-actions[bot]',
            is_bot: true,
            body: isFail
              ? `Workflow "${ev.run.name}" 在分支 \`${ev.run.head_branch}\` 失败 (${ev.run.conclusion})`
              : `Workflow "${ev.run.name}" 在分支 \`${ev.run.head_branch}\` 已恢复通过`,
            html_url: ev.run.html_url || '',
            metadata: {
              workflow: ev.run.name,
              branch: ev.run.head_branch,
              conclusion: ev.run.conclusion,
              runId: ev.run.id,
            },
            created_at_ms: toTimestampMs(ev.run.updated_at || ev.run.created_at),
            source: 'github',
          },
        ]);
        db.updateSessionFlags(sessKey, {
          pending_wakeup: isFail,
          pending_action: isFail ? 'CI 失败' : '',
        });
        workflowTriggers.push({
          eventKey: `workflow:${project.repo}:${ev.run.id}:${ev.kind}`,
          session: db.getSession(sessKey),
          action: isFail ? 'CI 失败' : 'CI 恢复',
          matchedRule: `workflow:${ev.kind}`,
          summary: `Workflow "${ev.run.name}" (${ev.run.conclusion}) on ${ev.run.head_branch}`,
        });
      }
    } catch {
      // non-fatal
    }
  }

  db.setKv(`project_sync:${project.id}`, {
    syncedAt: Date.now(),
    openCount: openItems.length,
    notModified: openRes.notModified,
    matchedOpenCount: labelMatches.length,
    lastError: '',
    lastErrorRaw: '',
    lastErrorTransient: false,
  });
  db.bumpSyncSeq();

  return {
    projectId: project.id,
    repo: project.repo,
    openCount: openItems.length,
    matchedOpenCount: labelMatches.length,
    notModified: openRes.notModified,
    closedSynced,
    detailSyncedCount: candidateSlice.length,
    labelResult,
    assigneeResult,
    detailTriggers,
    workflowTriggers,
  };
}

export async function postGitHubComment(
  db,
  { repo, number, body, selfLogin = '', dryRun = false, clientOpts = {} } = {}
) {
  const cleanBody = String(body || '').trim();
  if (!cleanBody) {
    throw new Error('评论内容不能为空');
  }
  if (dryRun) {
    return {
      dryRun: true,
      posted: false,
      repo,
      number: Number(number),
      body: cleanBody,
    };
  }

  const res = await ghApiRequest(db, `repos/${repo}/issues/${Number(number)}/comments`, {
    method: 'POST',
    body: { body: cleanBody },
    useEtag: false,
    ...clientOpts,
  });

  const comment = res.data || {};
  const sessionKey = buildSessionKey(repo, number);
  const ms = toTimestampMs(comment.created_at);
  if (db && db.getSession(sessionKey)) {
    db.upsertTimelineEvents(sessionKey, [
      {
        event_uid: `comment:${comment.id || Date.now()}`,
        event_type: 'comment',
        author_login: comment.user?.login || selfLogin || 'you',
        is_self: true,
        is_bot: false,
        body: comment.body || cleanBody,
        html_url: comment.html_url || '',
        wake_markers: extractWakeMarkers(comment.body || cleanBody),
        metadata: { commentId: comment.id || 0 },
        created_at_ms: ms,
        created_at_iso: comment.created_at || new Date(ms).toISOString(),
        source: 'github',
      },
    ]);
    db.updateSessionFlags(sessionKey, {
      participated: true,
      last_actor: comment.user?.login || selfLogin || 'you',
      last_preview: cleanBody.replace(/\s+/g, ' ').slice(0, 140),
      last_event_at: ms,
    });
  }

  return {
    dryRun: false,
    posted: true,
    comment,
  };
}

export async function maintainProjectHeartbeat(
  db,
  project,
  openMatchedCount = 0,
  { host = os.hostname(), force = false, selfLogin = '', clientOpts = {} } = {}
) {
  if (!project?.heartbeatEnabled || !project?.heartbeatIssue) {
    return { updated: false, reason: 'heartbeat_disabled' };
  }

  const stateKey = `heartbeat_state:${project.id}`;
  const hbState = db.getKv(stateKey, {
    beatCommentId: project.inheritedBeatCommentId || null,
    beatAt: null,
  });
  const everyMs = Math.max(5, Number(project.heartbeatEveryMin || 60)) * 60 * 1000;
  const lastAtMs = hbState?.beatAt ? Date.parse(hbState.beatAt) : 0;

  if (!force && lastAtMs && Date.now() - lastAtMs < everyMs) {
    return { updated: false, reason: 'interval_not_elapsed' };
  }

  const at = new Date().toISOString();
  const hbAgentId = String(project.agentId || selfLogin || 'agent').trim() || 'agent';
  const body = heartbeatBody(hbAgentId, { at, open: openMatchedCount, host });
  if (body.includes('【') || body.includes('】')) {
    throw new Error('Heartbeat body must never contain 【 or 】');
  }

  let beatCommentId = hbState?.beatCommentId || project.inheritedBeatCommentId || null;
  let updatedComment = null;

  if (beatCommentId) {
    try {
      const patchRes = await ghApiRequest(
        db,
        `repos/${project.repo}/issues/comments/${beatCommentId}`,
        {
          method: 'PATCH',
          body: { body },
          useEtag: false,
          ...clientOpts,
        }
      );
      updatedComment = patchRes.data;
    } catch {
      beatCommentId = null;
    }
  }

  if (!beatCommentId) {
    const postRes = await ghApiRequest(
      db,
      `repos/${project.repo}/issues/${project.heartbeatIssue}/comments`,
      {
        method: 'POST',
        body: { body },
        useEtag: false,
        ...clientOpts,
      }
    );
    updatedComment = postRes.data;
    beatCommentId = updatedComment?.id || null;
  }

  db.setKv(stateKey, {
    beatCommentId,
    beatAt: at,
    openMatchedCount,
  });
  db.bumpSyncSeq();

  return {
    updated: true,
    beatCommentId,
    beatAt: at,
    body,
  };
}

const GH_OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/;
const GH_REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;

function validateGitHubOwnerRepo(ownerRaw = '', repoRaw = '') {
  const owner = String(ownerRaw || '').trim();
  const repo = String(repoRaw || '').trim().replace(/\.git$/i, '');
  if (!owner || !repo || repo === '.' || repo === '..') return '';
  if (!GH_OWNER_RE.test(owner) || !GH_REPO_RE.test(repo)) return '';
  return `${owner}/${repo}`;
}

export function parseGitHubRepoInput(raw = '') {
  const input = String(raw || '').trim();
  if (!input || /\s/.test(input)) return '';

  // ssh / git@host:owner/repo(.git)
  const gitScpMatch = input.match(/^git@([^:]+):(.+)$/i);
  if (gitScpMatch) {
    const host = gitScpMatch[1].toLowerCase();
    if (host !== 'github.com') return '';
    const segs = gitScpMatch[2].replace(/^\/+/, '').split('/').filter(Boolean);
    return segs.length >= 2 ? validateGitHubOwnerRepo(segs[0], segs[1]) : '';
  }

  // URL forms: https://github.com/..., http://github.com/..., ssh://git@github.com/...
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input)) {
    try {
      const u = new URL(input);
      if (u.hostname.toLowerCase() !== 'github.com') return '';
      const segs = u.pathname.replace(/^\/+/, '').split('/').filter(Boolean);
      return segs.length >= 2 ? validateGitHubOwnerRepo(segs[0], segs[1]) : '';
    } catch {
      return '';
    }
  }

  const trimmed = input.replace(/^\/+/, '');
  const segs = trimmed.split('/').filter(Boolean);
  if (segs.length < 2) return '';
  if (segs[0].toLowerCase() === 'github.com') {
    return segs.length >= 3 ? validateGitHubOwnerRepo(segs[1], segs[2]) : '';
  }
  // Reject non-GitHub host-prefixed slugs like gitlab.com/owner/repo or gitee.com/owner/repo
  if (segs[0].includes('.')) return '';
  if (segs.length > 2) return '';
  return validateGitHubOwnerRepo(segs[0], segs[1]);
}

export async function listAccessibleGitHubRepos(
  db,
  { query = '', limit = 50, force = false, runnerFn = null, fetchFn = null, token = undefined } = {}
) {
  const clampedLimit = Math.max(1, Math.min(100, Math.round(Number(limit) || 50)));
  const cleanQuery = String(query || '').trim().toLowerCase();
  const endpoint =
    'user/repos?sort=pushed&direction=desc&per_page=100&affiliation=owner,collaborator,organization_member';

  try {
    const res = await ghApiRequest(db, endpoint, {
      method: 'GET',
      useEtag: true,
      force: Boolean(force),
      runnerFn,
      fetchFn,
      ...(token !== undefined ? { token } : {}),
    });
    const rawItems = Array.isArray(res?.data) ? res.data : [];
    const mapped = [];
    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const fullName =
        String(item.full_name || '').trim() ||
        (item.owner?.login && item.name ? `${item.owner.login}/${item.name}` : '');
      const parsedSlug = parseGitHubRepoInput(fullName);
      if (!parsedSlug) continue;
      const [ownerPart, namePart] = parsedSlug.split('/');
      mapped.push({
        repo: parsedSlug,
        name: String(item.name || namePart || ''),
        owner: String(item.owner?.login || ownerPart || ''),
        description: String(item.description || '').replace(/\s+/g, ' ').trim().slice(0, 140),
        isPrivate: Boolean(item.private),
        archived: Boolean(item.archived),
        pushedAt: String(item.pushed_at || item.updated_at || ''),
        htmlUrl: String(item.html_url || `https://github.com/${parsedSlug}`),
        defaultBranch: String(item.default_branch || 'main'),
        openIssuesCount: Number(item.open_issues_count || 0),
        permissions: {
          pull: Boolean(item.permissions?.pull ?? true),
          push: Boolean(item.permissions?.push),
          admin: Boolean(item.permissions?.admin),
        },
      });
    }

    mapped.sort((a, b) => {
      if (a.archived !== b.archived) return Number(a.archived) - Number(b.archived);
      const ta = a.pushedAt ? Date.parse(a.pushedAt) || 0 : 0;
      const tb = b.pushedAt ? Date.parse(b.pushedAt) || 0 : 0;
      if (tb !== ta) return tb - ta;
      return a.repo.localeCompare(b.repo);
    });

    const filtered = cleanQuery
      ? mapped.filter(
          (r) =>
            r.repo.toLowerCase().includes(cleanQuery) ||
            r.owner.toLowerCase().includes(cleanQuery) ||
            r.description.toLowerCase().includes(cleanQuery)
        )
      : mapped;

    return {
      ok: true,
      repos: filtered.slice(0, clampedLimit),
      total: filtered.length,
      fromCache: Boolean(res?.fromCache),
      fetchedAt: Date.now(),
    };
  } catch (err) {
    const rawError = String(err?.message || err || 'Failed to list GitHub repositories');
    const formatted = formatGhApiError(rawError);
    const isAuthErr = /\b401\b|unauthorized|authentication|not logged into/i.test(rawError);
    const authFmt = isAuthErr ? formatGhAuthError(rawError) : null;
    return {
      ok: false,
      repos: [],
      total: 0,
      error: authFmt?.summary || formatted.summary || rawError,
      transient: Boolean(authFmt?.transient || formatted.transient),
      rawError,
    };
  }
}
