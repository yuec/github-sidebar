import { DatabaseSync } from 'node:sqlite';
import { getDbPath } from './paths.mjs';
import { matchMentionHandle, parseLabel } from './protocol.mjs';

export const PANE_OWNER_TTL_MS = 90_000;

let sharedDb = null;

function parseJsonSafe(str, fallback = null) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export function tokenizeSearchTerms(query) {
  const raw = String(query || '').trim().toLowerCase();
  if (!raw) return [];
  const seen = new Set();
  const terms = [];
  for (const part of raw.split(/\s+/)) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    terms.push(part);
    if (terms.length >= 8) break;
  }
  return terms;
}

export function escapeSqlLike(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
}

export function buildSearchSnippet(text, terms, maxLen = 110) {
  const plain = String(text || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return '';
  if (plain.length <= maxLen) return plain;

  const lower = plain.toLowerCase();
  const termList = Array.isArray(terms) ? terms : tokenizeSearchTerms(terms);
  let earliest = -1;
  for (const t of termList) {
    if (!t) continue;
    const idx = lower.indexOf(t);
    if (idx >= 0 && (earliest < 0 || idx < earliest)) {
      earliest = idx;
    }
  }

  if (earliest < 0) {
    return `${plain.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
  }

  const lead = Math.floor(maxLen * 0.35);
  let start = Math.max(0, earliest - lead);
  const end = Math.min(plain.length, start + maxLen);
  if (end === plain.length) {
    start = Math.max(0, end - maxLen);
  }
  const core = plain.slice(start, end).trim();
  const prefix = start > 0 ? '…' : '';
  const suffix = end < plain.length ? '…' : '';
  return `${prefix}${core}${suffix}`;
}

function extractLoginNames(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    const login = String(typeof item === 'string' ? item : item?.login || '')
      .trim()
      .replace(/^@/, '');
    if (!login) continue;
    const lower = login.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(login);
  }
  return out;
}

export function labelMatchesAnyHandle(labelName, handles = [], customMappings = []) {
  const cleanLabel = String(labelName || '').trim();
  if (!cleanLabel) return false;
  const handleSet = new Set(
    (Array.isArray(handles) ? handles : [])
      .map((h) => String(h || '').trim().replace(/^@/, '').toLowerCase())
      .filter(Boolean)
  );
  if (handleSet.size === 0) return false;

  if (handleSet.has(cleanLabel.replace(/^@/, '').toLowerCase())) {
    return true;
  }
  const parsed = parseLabel(cleanLabel, customMappings);
  if (parsed && parsed.id && parsed.id !== '*') {
    if (handleSet.has(String(parsed.id).trim().replace(/^@/, '').toLowerCase())) {
      return true;
    }
  }
  const sepIdx = Math.max(cleanLabel.lastIndexOf(':'), cleanLabel.lastIndexOf('：'));
  if (sepIdx >= 0) {
    const suffix = cleanLabel
      .slice(sepIdx + 1)
      .trim()
      .replace(/^@/, '')
      .toLowerCase();
    if (suffix && handleSet.has(suffix)) {
      return true;
    }
  }
  return false;
}

export function openDatabase(dbPath = getDbPath()) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS kv_state (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      session_key TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT DEFAULT '',
      state TEXT NOT NULL DEFAULT 'open',
      is_draft INTEGER DEFAULT 0,
      is_merged INTEGER DEFAULT 0,
      author_login TEXT DEFAULT '',
      html_url TEXT DEFAULT '',
      labels_json TEXT DEFAULT '[]',
      last_actor TEXT DEFAULT '',
      last_preview TEXT DEFAULT '',
      last_event_at INTEGER NOT NULL,
      updated_at_iso TEXT DEFAULT '',
      unread_count INTEGER DEFAULT 0,
      pending_wakeup INTEGER DEFAULT 0,
      pending_action TEXT DEFAULT '',
      pinned INTEGER DEFAULT 0,
      muted INTEGER DEFAULT 0,
      participated INTEGER DEFAULT 0,
      assignees_json TEXT DEFAULT '[]',
      reviewers_json TEXT DEFAULT '[]',
      route_mode_override TEXT DEFAULT '',
      source TEXT DEFAULT 'github',
      synced_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_project
      ON sessions (project_id, pinned DESC, pending_wakeup DESC, unread_count DESC, last_event_at DESC);

    CREATE INDEX IF NOT EXISTS idx_sessions_project_time
      ON sessions (project_id, last_event_at DESC, number DESC);

    CREATE TABLE IF NOT EXISTS timeline_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_key TEXT NOT NULL,
      event_uid TEXT NOT NULL,
      event_type TEXT NOT NULL,
      author_login TEXT DEFAULT '',
      is_self INTEGER DEFAULT 0,
      is_bot INTEGER DEFAULT 0,
      review_state TEXT DEFAULT '',
      body TEXT NOT NULL,
      html_url TEXT DEFAULT '',
      wake_markers_json TEXT DEFAULT '[]',
      metadata_json TEXT DEFAULT '{}',
      created_at_ms INTEGER NOT NULL,
      created_at_iso TEXT DEFAULT '',
      source TEXT DEFAULT 'github',
      UNIQUE (session_key, event_uid)
    );

    CREATE INDEX IF NOT EXISTS idx_timeline_session
      ON timeline_events (session_key, created_at_ms ASC, id ASC);

    CREATE TABLE IF NOT EXISTS issue_sessions (
      session_key TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      route_mode TEXT DEFAULT 'active-pane',
      title TEXT DEFAULT '',
      bound_at INTEGER NOT NULL,
      last_dispatched_at INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS label_states (
      project_id TEXT NOT NULL,
      state_key TEXT NOT NULL,
      session_key TEXT NOT NULL,
      action TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      generation INTEGER NOT NULL DEFAULT 1,
      seeded INTEGER NOT NULL DEFAULT 0,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      cleared_at INTEGER DEFAULT 0,
      PRIMARY KEY (project_id, state_key)
    );

    CREATE TABLE IF NOT EXISTS assignee_states (
      project_id TEXT NOT NULL,
      state_key TEXT NOT NULL,
      session_key TEXT NOT NULL,
      assignee_login TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      generation INTEGER NOT NULL DEFAULT 1,
      seeded INTEGER NOT NULL DEFAULT 0,
      first_seen_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      cleared_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (project_id, state_key)
    );

    CREATE TABLE IF NOT EXISTS workflow_states (
      project_id TEXT NOT NULL,
      workflow_key TEXT NOT NULL,
      last_run_id INTEGER NOT NULL,
      last_conclusion TEXT DEFAULT '',
      seeded INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, workflow_key)
    );

    CREATE TABLE IF NOT EXISTS wakeup_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_key TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      session_key TEXT NOT NULL,
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      kind TEXT NOT NULL,
      matched_rule TEXT NOT NULL,
      route_mode TEXT NOT NULL,
      target_conversation_id TEXT DEFAULT '',
      status TEXT NOT NULL,
      detail TEXT DEFAULT '',
      prompt_preview TEXT DEFAULT '',
      retry_count INTEGER NOT NULL DEFAULT 0,
      next_retry_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_wakeup_log_created
      ON wakeup_log (created_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS pane_sessions (
      pane_id TEXT PRIMARY KEY,
      session_key TEXT DEFAULT '',
      project_id TEXT NOT NULL DEFAULT '',
      receive_wakeup INTEGER NOT NULL DEFAULT 0,
      last_seen_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pane_wakeup_owners (
      project_id TEXT PRIMARY KEY,
      pane_id TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS http_etag_cache (
      cache_key TEXT PRIMARY KEY,
      etag TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  const wlCols = new Set(
    db
      .prepare('PRAGMA table_info(wakeup_log)')
      .all()
      .map((c) => String(c.name))
  );
  if (!wlCols.has('retry_count')) {
    db.exec('ALTER TABLE wakeup_log ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;');
  }
  if (!wlCols.has('next_retry_at')) {
    db.exec('ALTER TABLE wakeup_log ADD COLUMN next_retry_at INTEGER NOT NULL DEFAULT 0;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_wakeup_log_retry ON wakeup_log (status, next_retry_at);');

  const psCols = new Set(
    db
      .prepare('PRAGMA table_info(pane_sessions)')
      .all()
      .map((c) => String(c.name))
  );
  if (!psCols.has('project_id')) {
    db.exec("ALTER TABLE pane_sessions ADD COLUMN project_id TEXT NOT NULL DEFAULT '';");
  }
  if (!psCols.has('receive_wakeup')) {
    db.exec('ALTER TABLE pane_sessions ADD COLUMN receive_wakeup INTEGER NOT NULL DEFAULT 0;');
  }

  const sessCols = new Set(
    db
      .prepare('PRAGMA table_info(sessions)')
      .all()
      .map((c) => String(c.name))
  );
  if (!sessCols.has('assignees_json')) {
    db.exec("ALTER TABLE sessions ADD COLUMN assignees_json TEXT NOT NULL DEFAULT '[]';");
  }
  if (!sessCols.has('reviewers_json')) {
    db.exec("ALTER TABLE sessions ADD COLUMN reviewers_json TEXT NOT NULL DEFAULT '[]';");
  }

  return wrapDb(db);
}

export function getDb() {
  if (!sharedDb) {
    sharedDb = openDatabase();
  }
  return sharedDb;
}

export function closeDb() {
  if (sharedDb) {
    sharedDb.close();
    sharedDb = null;
  }
}

function wrapDb(db) {
  const getKvStmt = db.prepare('SELECT value_json, updated_at FROM kv_state WHERE key = ?');
  const setKvStmt = db.prepare(`
    INSERT INTO kv_state (key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
  `);

  function getKv(key, fallback = null) {
    const row = getKvStmt.get(String(key));
    if (!row) return fallback;
    return parseJsonSafe(row.value_json, fallback);
  }

  function setKv(key, value) {
    const now = Date.now();
    if (value === null || value === undefined) {
      db.prepare('DELETE FROM kv_state WHERE key = ?').run(String(key));
      return now;
    }
    setKvStmt.run(String(key), JSON.stringify(value), now);
    return now;
  }

  function getSyncSeq() {
    const val = getKv('last_sync_seq', { seq: 0 });
    return Number(val?.seq || 0);
  }

  function bumpSyncSeq() {
    const next = getSyncSeq() + 1;
    setKv('last_sync_seq', { seq: next });
    return next;
  }

  function getActiveView() {
    return getKv('active_view', { projectId: null, sessionKey: null, updatedAt: 0 });
  }

  function setActiveView(projectId, sessionKey = null) {
    const view = {
      projectId: projectId || null,
      sessionKey: sessionKey || null,
      updatedAt: Date.now(),
    };
    setKv('active_view', view);
    return view;
  }

  const upsertSessionStmt = db.prepare(`
    INSERT INTO sessions (
      session_key, project_id, repo, number, kind, title, body, state,
      is_draft, is_merged, author_login, html_url, labels_json,
      last_actor, last_preview, last_event_at, updated_at_iso,
      unread_count, pending_wakeup, pending_action, pinned, muted,
      participated, assignees_json, reviewers_json, route_mode_override, source, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_key) DO UPDATE SET
      project_id = excluded.project_id,
      repo = excluded.repo,
      number = excluded.number,
      kind = excluded.kind,
      title = excluded.title,
      body = CASE WHEN excluded.body != '' THEN excluded.body ELSE sessions.body END,
      state = excluded.state,
      is_draft = CASE WHEN excluded.kind = 'pr' THEN excluded.is_draft ELSE 0 END,
      is_merged = CASE WHEN excluded.is_merged = 1 THEN 1 ELSE sessions.is_merged END,
      author_login = CASE WHEN excluded.author_login != '' THEN excluded.author_login ELSE sessions.author_login END,
      html_url = CASE WHEN excluded.html_url != '' THEN excluded.html_url ELSE sessions.html_url END,
      labels_json = excluded.labels_json,
      last_actor = CASE WHEN excluded.last_actor != '' THEN excluded.last_actor ELSE sessions.last_actor END,
      last_preview = CASE WHEN excluded.last_preview != '' THEN excluded.last_preview ELSE sessions.last_preview END,
      last_event_at = MAX(sessions.last_event_at, excluded.last_event_at),
      updated_at_iso = CASE WHEN excluded.updated_at_iso != '' THEN excluded.updated_at_iso ELSE sessions.updated_at_iso END,
      unread_count = CASE
        WHEN excluded.unread_count > sessions.unread_count THEN excluded.unread_count
        ELSE sessions.unread_count
      END,
      pending_wakeup = CASE WHEN excluded.pending_wakeup = 1 THEN 1 ELSE sessions.pending_wakeup END,
      pending_action = CASE WHEN excluded.pending_action != '' THEN excluded.pending_action ELSE sessions.pending_action END,
      participated = CASE WHEN excluded.participated = 1 THEN 1 ELSE sessions.participated END,
      assignees_json = CASE WHEN excluded.assignees_json != '' THEN excluded.assignees_json ELSE sessions.assignees_json END,
      reviewers_json = CASE WHEN excluded.reviewers_json != '' THEN excluded.reviewers_json ELSE sessions.reviewers_json END,
      source = excluded.source,
      synced_at = excluded.synced_at
  `);

  function mapSessionRow(r) {
    if (!r) return null;
    const assigneesParsed = parseJsonSafe(r.assignees_json || '[]', []);
    const reviewersParsed = parseJsonSafe(r.reviewers_json || '[]', []);
    return {
      session_key: r.session_key,
      project_id: r.project_id,
      repo: r.repo,
      number: Number(r.number),
      kind: r.kind,
      title: r.title,
      body: r.body || '',
      state: r.state,
      is_draft: Boolean(r.is_draft),
      is_merged: Boolean(r.is_merged),
      author_login: r.author_login || '',
      html_url: r.html_url || '',
      labels: parseJsonSafe(r.labels_json, []),
      last_actor: r.last_actor || '',
      last_preview: r.last_preview || '',
      last_event_at: Number(r.last_event_at || 0),
      updated_at_iso: r.updated_at_iso || '',
      unread_count: Number(r.unread_count || 0),
      pending_wakeup: Boolean(r.pending_wakeup),
      pending_action: r.pending_action || '',
      pinned: Boolean(r.pinned),
      muted: Boolean(r.muted),
      participated: Boolean(r.participated),
      assignees: Array.isArray(assigneesParsed) ? assigneesParsed : [],
      reviewers: Array.isArray(reviewersParsed) ? reviewersParsed : [],
      route_mode_override: r.route_mode_override || '',
      source: r.source || 'github',
      synced_at: Number(r.synced_at || 0),
      bound_conversation_id: r.bound_conversation_id || '',
      bound_route_mode: r.bound_route_mode || '',
      bound_at: Number(r.bound_at || 0),
      last_dispatched_at: Number(r.last_dispatched_at || 0),
    };
  }

  function upsertSessions(items, { bumpSeq = true } = {}) {
    if (!Array.isArray(items) || items.length === 0) return;
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const s of items) {
        const assigneesVal = Array.isArray(s.assignees)
          ? JSON.stringify(extractLoginNames(s.assignees))
          : '';
        const reviewersVal = Array.isArray(s.reviewers)
          ? JSON.stringify(extractLoginNames(s.reviewers))
          : '';
        upsertSessionStmt.run(
          String(s.session_key),
          String(s.project_id),
          String(s.repo),
          Number(s.number),
          String(s.kind || 'issue'),
          String(s.title || `#${s.number}`),
          String(s.body || ''),
          String(s.state || 'open'),
          s.is_draft ? 1 : 0,
          s.is_merged ? 1 : 0,
          String(s.author_login || ''),
          String(s.html_url || ''),
          JSON.stringify(Array.isArray(s.labels) ? s.labels : []),
          String(s.last_actor || ''),
          String(s.last_preview || ''),
          Number(s.last_event_at || now),
          String(s.updated_at_iso || new Date(Number(s.last_event_at || now)).toISOString()),
          Number(s.unread_count || 0),
          s.pending_wakeup ? 1 : 0,
          String(s.pending_action || ''),
          s.pinned ? 1 : 0,
          s.muted ? 1 : 0,
          s.participated ? 1 : 0,
          assigneesVal,
          reviewersVal,
          String(s.route_mode_override || ''),
          String(s.source || 'github'),
          now
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    if (bumpSeq) bumpSyncSeq();
  }

  function getSession(sessionKey) {
    if (!sessionKey) return null;
    const row = db
      .prepare(`
        SELECT s.*, i.conversation_id AS bound_conversation_id, i.route_mode AS bound_route_mode,
               i.bound_at AS bound_at, i.last_dispatched_at AS last_dispatched_at
        FROM sessions s
        LEFT JOIN issue_sessions i ON i.session_key = s.session_key
        WHERE s.session_key = ?
        LIMIT 1
      `)
      .get(String(sessionKey));
    return mapSessionRow(row);
  }

  function findSessionByRepoNumber(repo, number) {
    const row = db
      .prepare(`
        SELECT s.*, i.conversation_id AS bound_conversation_id, i.route_mode AS bound_route_mode,
               i.bound_at AS bound_at, i.last_dispatched_at AS last_dispatched_at
        FROM sessions s
        LEFT JOIN issue_sessions i ON i.session_key = s.session_key
        WHERE LOWER(s.repo) = LOWER(?) AND s.number = ?
        LIMIT 1
      `)
      .get(String(repo), Number(number));
    return mapSessionRow(row);
  }

  function listSessions({
    projectId = null,
    filter = 'all',
    query = '',
    includeMuted = true,
    source = null,
    limit = 200,
  } = {}) {
    const clauses = [];
    const params = [];

    if (projectId) {
      clauses.push('s.project_id = ?');
      params.push(String(projectId));
    }
    if (source) {
      clauses.push('s.source = ?');
      params.push(String(source));
    }
    if (!includeMuted) {
      clauses.push('s.muted = 0');
    }

    switch (filter) {
      case 'pending':
        clauses.push("s.pending_wakeup = 1 AND s.state = 'open'");
        break;
      case 'unread':
        clauses.push('s.unread_count > 0');
        break;
      case 'issue':
        clauses.push("s.kind = 'issue'");
        break;
      case 'pr':
        clauses.push("s.kind = 'pr'");
        break;
      case 'closed':
        clauses.push("s.state = 'closed'");
        break;
      case 'open':
        clauses.push("s.state = 'open'");
        break;
      default:
        break;
    }

    const terms = tokenizeSearchTerms(query);
    for (const term of terms) {
      const numCandidate = term.startsWith('#') ? term.slice(1) : term;
      const like = `%${escapeSqlLike(term)}%`;
      clauses.push(`(
        LOWER(s.title) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(s.body, '')) LIKE ? ESCAPE '\\'
        OR LOWER(s.repo) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(s.author_login, '')) LIKE ? ESCAPE '\\'
        OR LOWER(s.labels_json) LIKE ? ESCAPE '\\'
        OR LOWER(COALESCE(s.last_preview, '')) LIKE ? ESCAPE '\\'
        OR CAST(s.number AS TEXT) = ?
        OR EXISTS (
          SELECT 1 FROM timeline_events t
          WHERE t.session_key = s.session_key
            AND (
              LOWER(COALESCE(t.body, '')) LIKE ? ESCAPE '\\'
              OR LOWER(COALESCE(t.author_login, '')) LIKE ? ESCAPE '\\'
            )
        )
      )`);
      params.push(like, like, like, like, like, like, numCandidate, like, like);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const lim = Math.max(1, Math.min(500, Number(limit) || 200));
    const rows = db
      .prepare(`
        SELECT s.*, i.conversation_id AS bound_conversation_id, i.route_mode AS bound_route_mode,
               i.bound_at AS bound_at, i.last_dispatched_at AS last_dispatched_at
        FROM sessions s
        LEFT JOIN issue_sessions i ON i.session_key = s.session_key
        ${where}
        ORDER BY s.last_event_at DESC,
                 s.number DESC
        LIMIT ?
      `)
      .all(...params, lim);

    return rows.map(mapSessionRow);
  }

  function searchSessionsWithSnippets({
    projectId = null,
    filter = 'all',
    query = '',
    limit = 200,
  } = {}) {
    const base = listSessions({ projectId, filter, query, limit });
    const terms = tokenizeSearchTerms(query);
    if (terms.length === 0 || base.length === 0) return base;

    const stmtTimeline = db.prepare(`
      SELECT event_uid, author_login, body, created_at_ms
      FROM timeline_events
      WHERE session_key = ?
      ORDER BY created_at_ms DESC, id DESC
    `);

    return base.map((s) => {
      const titleLower = String(s.title || '').toLowerCase();
      const bodyRaw = String(s.body || '');
      const bodyHay = `${bodyRaw} ${s.author_login || ''}`.toLowerCase();
      const bodyMatchesAll = terms.every((t) => bodyHay.includes(t));
      const bodyMatchesAny = terms.some((t) => bodyHay.includes(t));
      const titleMatchesAll = terms.every((t) => titleLower.includes(t));

      const events = stmtTimeline.all(s.session_key);
      const allTermComments = [];
      const anyTermComments = [];
      for (const ev of events) {
        const hay = `${ev.body || ''} ${ev.author_login || ''}`.toLowerCase();
        if (terms.every((t) => hay.includes(t))) {
          allTermComments.push(ev);
        } else if (terms.some((t) => hay.includes(t))) {
          anyTermComments.push(ev);
        }
      }

      let match_source = 'meta';
      let match_snippet = '';
      let match_author = '';
      let match_event_uid = '';
      let match_count = 0;

      if (allTermComments.length > 0) {
        const picked = allTermComments[0];
        match_source = 'comment';
        match_snippet = buildSearchSnippet(picked.body || '', terms);
        match_author = picked.author_login || '';
        match_event_uid = picked.event_uid || '';
        match_count = (bodyMatchesAll ? 1 : 0) + allTermComments.length;
      } else if (bodyMatchesAll) {
        match_source = 'body';
        match_snippet = buildSearchSnippet(bodyRaw, terms);
        match_author = s.author_login || '';
        match_event_uid = '';
        match_count = 1;
      } else if (anyTermComments.length > 0 && !titleMatchesAll) {
        const picked = anyTermComments[0];
        match_source = 'comment';
        match_snippet = buildSearchSnippet(picked.body || '', terms);
        match_author = picked.author_login || '';
        match_event_uid = picked.event_uid || '';
        match_count = (bodyMatchesAny ? 1 : 0) + anyTermComments.length;
      } else if (titleMatchesAll) {
        match_source = 'title';
        match_snippet = '';
        match_author = '';
        match_event_uid = '';
        match_count = (bodyMatchesAny ? 1 : 0) + anyTermComments.length;
      } else if (bodyMatchesAny) {
        match_source = 'body';
        match_snippet = buildSearchSnippet(bodyRaw, terms);
        match_author = s.author_login || '';
        match_event_uid = '';
        match_count = 1;
      }

      return {
        ...s,
        match_source,
        match_snippet,
        match_author,
        match_event_uid,
        match_count,
      };
    });
  }

  function updateSessionFlags(sessionKey, patch = {}) {
    const existing = getSession(sessionKey);
    if (!existing) return null;

    const sets = [];
    const params = [];
    if (typeof patch.unread_count === 'number') {
      sets.push('unread_count = ?');
      params.push(Math.max(0, Math.round(patch.unread_count)));
    }
    if (typeof patch.pending_wakeup === 'boolean') {
      sets.push('pending_wakeup = ?');
      params.push(patch.pending_wakeup ? 1 : 0);
    }
    if (typeof patch.pending_action === 'string') {
      sets.push('pending_action = ?');
      params.push(patch.pending_action);
    }
    if (typeof patch.pinned === 'boolean') {
      sets.push('pinned = ?');
      params.push(patch.pinned ? 1 : 0);
    }
    if (typeof patch.muted === 'boolean') {
      sets.push('muted = ?');
      params.push(patch.muted ? 1 : 0);
    }
    if (typeof patch.participated === 'boolean') {
      sets.push('participated = ?');
      params.push(patch.participated ? 1 : 0);
    }
    if (typeof patch.route_mode_override === 'string') {
      sets.push('route_mode_override = ?');
      params.push(patch.route_mode_override);
    }
    if (typeof patch.last_actor === 'string') {
      sets.push('last_actor = ?');
      params.push(patch.last_actor);
    }
    if (typeof patch.last_preview === 'string') {
      sets.push('last_preview = ?');
      params.push(patch.last_preview);
    }
    if (typeof patch.last_event_at === 'number') {
      sets.push('last_event_at = MAX(last_event_at, ?)');
      params.push(patch.last_event_at);
    }
    if (Array.isArray(patch.assignees)) {
      sets.push('assignees_json = ?');
      params.push(JSON.stringify(extractLoginNames(patch.assignees)));
    }
    if (Array.isArray(patch.reviewers)) {
      sets.push('reviewers_json = ?');
      params.push(JSON.stringify(extractLoginNames(patch.reviewers)));
    }

    if (sets.length === 0) return existing;
    params.push(String(sessionKey));
    db.prepare(`UPDATE sessions SET ${sets.join(', ')} WHERE session_key = ?`).run(...params);
    bumpSyncSeq();
    return getSession(sessionKey);
  }

  function incrementSessionUnread(sessionKey, delta = 1) {
    const active = getActiveView();
    if (active?.sessionKey === sessionKey) return;
    db.prepare('UPDATE sessions SET unread_count = unread_count + ? WHERE session_key = ?').run(
      Math.max(1, Number(delta) || 1),
      String(sessionKey)
    );
  }

  function markAllSessionsRead({ projectId = null, projectIds = null } = {}) {
    const pid = String(projectId || '').trim();
    let res;
    if (pid) {
      res = db
        .prepare('UPDATE sessions SET unread_count = 0 WHERE project_id = ? AND unread_count > 0')
        .run(pid);
    } else if (Array.isArray(projectIds)) {
      const cleanIds = Array.from(
        new Set(projectIds.map((id) => String(id || '').trim()).filter(Boolean))
      );
      if (cleanIds.length === 0) return { updated: 0 };
      const placeholders = cleanIds.map(() => '?').join(', ');
      res = db
        .prepare(
          `UPDATE sessions SET unread_count = 0 WHERE project_id IN (${placeholders}) AND unread_count > 0`
        )
        .run(...cleanIds);
    } else {
      res = db.prepare('UPDATE sessions SET unread_count = 0 WHERE unread_count > 0').run();
    }
    const updated = Number(res.changes || 0);
    if (updated > 0) bumpSyncSeq();
    return { updated };
  }

  const upsertTimelineStmt = db.prepare(`
    INSERT INTO timeline_events (
      session_key, event_uid, event_type, author_login, is_self, is_bot,
      review_state, body, html_url, wake_markers_json, metadata_json,
      created_at_ms, created_at_iso, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_key, event_uid) DO UPDATE SET
      event_type = excluded.event_type,
      author_login = CASE WHEN excluded.author_login != '' THEN excluded.author_login ELSE timeline_events.author_login END,
      is_self = excluded.is_self,
      is_bot = excluded.is_bot,
      review_state = CASE WHEN excluded.review_state != '' THEN excluded.review_state ELSE timeline_events.review_state END,
      body = excluded.body,
      html_url = CASE WHEN excluded.html_url != '' THEN excluded.html_url ELSE timeline_events.html_url END,
      wake_markers_json = excluded.wake_markers_json,
      metadata_json = excluded.metadata_json,
      created_at_ms = excluded.created_at_ms,
      created_at_iso = excluded.created_at_iso
  `);

  function mapTimelineRow(r) {
    return {
      id: r.id,
      session_key: r.session_key,
      event_uid: r.event_uid,
      event_type: r.event_type,
      author_login: r.author_login || '',
      is_self: Boolean(r.is_self),
      is_bot: Boolean(r.is_bot),
      review_state: r.review_state || '',
      body: r.body,
      html_url: r.html_url || '',
      wake_markers: parseJsonSafe(r.wake_markers_json, []),
      metadata: parseJsonSafe(r.metadata_json, {}),
      created_at_ms: Number(r.created_at_ms || 0),
      created_at_iso: r.created_at_iso || '',
      source: r.source || 'github',
    };
  }

  function hasTimelineEvent(sessionKey, eventUid) {
    const row = db
      .prepare('SELECT 1 FROM timeline_events WHERE session_key = ? AND event_uid = ? LIMIT 1')
      .get(String(sessionKey), String(eventUid));
    return Boolean(row);
  }

  function getTimelineEvent(sessionKey, eventUid) {
    if (!sessionKey || !eventUid) return null;
    const row = db
      .prepare(`
        SELECT id, session_key, event_uid, event_type, author_login, is_self, is_bot,
               review_state, body, html_url, wake_markers_json, metadata_json,
               created_at_ms, created_at_iso, source
        FROM timeline_events
        WHERE session_key = ? AND event_uid = ?
        LIMIT 1
      `)
      .get(String(sessionKey), String(eventUid));
    return row ? mapTimelineRow(row) : null;
  }

  function upsertTimelineEvents(sessionKey, events, { bumpSeq = true } = {}) {
    if (!sessionKey || !Array.isArray(events) || events.length === 0) {
      return { inserted: [] };
    }
    const inserted = [];
    const now = Date.now();
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const ev of events) {
        const uid = String(ev.event_uid);
        const existed = hasTimelineEvent(sessionKey, uid);
        const ms = Number(ev.created_at_ms || now);
        upsertTimelineStmt.run(
          String(sessionKey),
          uid,
          String(ev.event_type || 'comment'),
          String(ev.author_login || ''),
          ev.is_self ? 1 : 0,
          ev.is_bot ? 1 : 0,
          String(ev.review_state || ''),
          String(ev.body || ''),
          String(ev.html_url || ''),
          JSON.stringify(Array.isArray(ev.wake_markers) ? ev.wake_markers : []),
          JSON.stringify(ev.metadata && typeof ev.metadata === 'object' ? ev.metadata : {}),
          ms,
          String(ev.created_at_iso || new Date(ms).toISOString()),
          String(ev.source || 'github')
        );
        if (!existed) {
          inserted.push({ ...ev, session_key: sessionKey, event_uid: uid });
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    if (bumpSeq) bumpSyncSeq();
    return { inserted };
  }

  function listTimelineEvents(sessionKey, { limit = 200 } = {}) {
    if (!sessionKey) return [];
    const lim = Math.max(1, Math.min(500, Number(limit) || 200));
    const rows = db
      .prepare(`
        SELECT * FROM (
          SELECT id, session_key, event_uid, event_type, author_login, is_self, is_bot,
                 review_state, body, html_url, wake_markers_json, metadata_json,
                 created_at_ms, created_at_iso, source
          FROM timeline_events
          WHERE session_key = ?
          ORDER BY created_at_ms DESC, id DESC
          LIMIT ?
        )
        ORDER BY created_at_ms ASC, id ASC
      `)
      .all(String(sessionKey), lim);

    return rows.map(mapTimelineRow);
  }

  function getIssueSession(sessionKey) {
    if (!sessionKey) return null;
    return db
      .prepare('SELECT session_key, conversation_id, route_mode, title, bound_at, last_dispatched_at FROM issue_sessions WHERE session_key = ?')
      .get(String(sessionKey)) || null;
  }

  function bindIssueSession({ sessionKey, conversationId, routeMode = 'active-pane', title = '' }) {
    const now = Date.now();
    db.prepare(`
      INSERT INTO issue_sessions (session_key, conversation_id, route_mode, title, bound_at, last_dispatched_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_key) DO UPDATE SET
        conversation_id = excluded.conversation_id,
        route_mode = excluded.route_mode,
        title = CASE WHEN excluded.title != '' THEN excluded.title ELSE issue_sessions.title END,
        bound_at = excluded.bound_at
    `).run(String(sessionKey), String(conversationId), String(routeMode), String(title || ''), now, now);
    bumpSyncSeq();
    return getIssueSession(sessionKey);
  }

  function unbindIssueSession(sessionKey) {
    const res = db.prepare('DELETE FROM issue_sessions WHERE session_key = ?').run(String(sessionKey));
    bumpSyncSeq();
    return Number(res.changes || 0) > 0;
  }

  function touchIssueSessionDispatch(sessionKey) {
    db.prepare('UPDATE issue_sessions SET last_dispatched_at = ? WHERE session_key = ?').run(
      Date.now(),
      String(sessionKey)
    );
  }

  function seedInheritedLabelStates(projectId, items) {
    if (!Array.isArray(items) || items.length === 0) return;
    const now = Date.now();
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO label_states (
        project_id, state_key, session_key, action, active, generation, seeded, first_seen_at, last_seen_at, cleared_at
      ) VALUES (?, ?, ?, ?, 1, 1, 1, ?, ?, 0)
    `);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const it of items) {
        stmt.run(String(projectId), String(it.stateKey), String(it.sessionKey), String(it.action), now, now);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Reconciles active label keys for a project after a complete open-issues scan.
   * Removing a label clears `active = 0`; re-applying increments `generation` so the agent is woken again.
   * On the very first sync when baselineOnly=true, existing items are marked seeded=1 (pending_wakeup=1 in UI, no auto dispatch).
   */
  function reconcileProjectLabelStates(projectId, currentMatches, { baselineOnly = true } = {}) {
    const now = Date.now();
    const seededKey = `project_seeded:${projectId}`;
    const alreadySeeded = Boolean(getKv(seededKey, null));
    const isBaseline = !alreadySeeded && baselineOnly;

    const currentMap = new Map();
    for (const m of currentMatches) {
      currentMap.set(m.stateKey, m);
    }

    const newlyTriggered = [];
    const baselineSeeded = [];
    const clearedKeys = [];

    db.exec('BEGIN IMMEDIATE');
    try {
      const existingRows = db
        .prepare('SELECT state_key, session_key, action, active, generation, seeded FROM label_states WHERE project_id = ?')
        .all(String(projectId));
      const existingMap = new Map(existingRows.map((r) => [r.state_key, r]));

      const insertStmt = db.prepare(`
        INSERT INTO label_states (
          project_id, state_key, session_key, action, active, generation, seeded, first_seen_at, last_seen_at, cleared_at
        ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 0)
      `);
      const reactivateStmt = db.prepare(`
        UPDATE label_states
        SET active = 1, generation = ?, seeded = 0, last_seen_at = ?, cleared_at = 0
        WHERE project_id = ? AND state_key = ?
      `);
      const touchStmt = db.prepare(`
        UPDATE label_states SET last_seen_at = ? WHERE project_id = ? AND state_key = ?
      `);
      const clearStmt = db.prepare(`
        UPDATE label_states SET active = 0, cleared_at = ? WHERE project_id = ? AND state_key = ?
      `);

      for (const [stateKey, match] of currentMap.entries()) {
        const prev = existingMap.get(stateKey);
        if (!prev) {
          const gen = 1;
          insertStmt.run(
            String(projectId),
            stateKey,
            match.sessionKey,
            match.action,
            gen,
            isBaseline ? 1 : 0,
            now,
            now
          );
          if (isBaseline) {
            baselineSeeded.push({ ...match, generation: gen, eventKey: `label:${stateKey}#${gen}` });
          } else {
            newlyTriggered.push({ ...match, generation: gen, eventKey: `label:${stateKey}#${gen}` });
          }
        } else if (Number(prev.active) === 0) {
          const nextGen = Number(prev.generation || 1) + 1;
          reactivateStmt.run(nextGen, now, String(projectId), stateKey);
          newlyTriggered.push({ ...match, generation: nextGen, eventKey: `label:${stateKey}#${nextGen}` });
        } else {
          touchStmt.run(now, String(projectId), stateKey);
        }
      }

      const stillActiveSessions = new Set();
      for (const m of currentMatches) {
        stillActiveSessions.add(m.sessionKey);
      }

      for (const prev of existingRows) {
        if (Number(prev.active) === 1 && !currentMap.has(prev.state_key)) {
          clearStmt.run(now, String(projectId), prev.state_key);
          clearedKeys.push(prev.state_key);
          if (!stillActiveSessions.has(prev.session_key)) {
            db.prepare("UPDATE sessions SET pending_wakeup = 0, pending_action = '' WHERE session_key = ?").run(
              prev.session_key
            );
          }
        }
      }

      setKvStmt.run(seededKey, JSON.stringify({ seededAt: now }), now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (newlyTriggered.length > 0 || baselineSeeded.length > 0 || clearedKeys.length > 0) {
      bumpSyncSeq();
    }

    return {
      isBaseline,
      newlyTriggered,
      baselineSeeded,
      clearedKeys,
    };
  }

  /**
   * Reconciles active assignee states for a project (edge-triggered, including self-assignment).
   * Uses an independent seed key `assignee_seeded:<projectId>` so turning on watchAssignees never floods existing backlog.
   */
  function reconcileProjectAssigneeStates(
    projectId,
    currentMatches = [],
    { baselineOnly = true } = {}
  ) {
    const pid = String(projectId);
    const now = Date.now();
    const seededKey = `assignee_seeded:${pid}`;
    const alreadySeeded = Boolean(getKv(seededKey, null));
    const isBaseline = !alreadySeeded && baselineOnly;

    const currentMap = new Map();
    for (const m of currentMatches || []) {
      if (m?.stateKey) currentMap.set(m.stateKey, m);
    }

    const newlyTriggered = [];
    const baselineSeeded = [];
    const clearedKeys = [];

    db.exec('BEGIN IMMEDIATE');
    try {
      const existingRows = db
        .prepare(
          'SELECT state_key, session_key, assignee_login, active, generation, seeded FROM assignee_states WHERE project_id = ?'
        )
        .all(pid);
      const existingMap = new Map(existingRows.map((r) => [r.state_key, r]));

      const insertStmt = db.prepare(`
        INSERT INTO assignee_states (
          project_id, state_key, session_key, assignee_login, active, generation, seeded, first_seen_at, last_seen_at, cleared_at
        ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 0)
      `);
      const reactivateStmt = db.prepare(`
        UPDATE assignee_states
        SET assignee_login = ?, active = 1, generation = ?, seeded = ?, last_seen_at = ?, cleared_at = 0
        WHERE project_id = ? AND state_key = ?
      `);
      const touchStmt = db.prepare(`
        UPDATE assignee_states SET last_seen_at = ? WHERE project_id = ? AND state_key = ?
      `);
      const clearStmt = db.prepare(`
        UPDATE assignee_states SET active = 0, cleared_at = ? WHERE project_id = ? AND state_key = ?
      `);

      for (const [stateKey, match] of currentMap.entries()) {
        const prev = existingMap.get(stateKey);
        if (!prev) {
          const gen = 1;
          insertStmt.run(
            pid,
            stateKey,
            match.sessionKey,
            match.assigneeLogin,
            gen,
            isBaseline ? 1 : 0,
            now,
            now
          );
          if (isBaseline) {
            baselineSeeded.push({ ...match, generation: gen, eventKey: `assignee:${stateKey}#${gen}` });
          } else {
            newlyTriggered.push({ ...match, generation: gen, eventKey: `assignee:${stateKey}#${gen}` });
          }
        } else if (Number(prev.active) === 0) {
          const nextGen = Number(prev.generation || 1) + 1;
          reactivateStmt.run(
            match.assigneeLogin,
            nextGen,
            isBaseline ? 1 : 0,
            now,
            pid,
            stateKey
          );
          if (isBaseline) {
            baselineSeeded.push({
              ...match,
              generation: nextGen,
              eventKey: `assignee:${stateKey}#${nextGen}`,
            });
          } else {
            newlyTriggered.push({
              ...match,
              generation: nextGen,
              eventKey: `assignee:${stateKey}#${nextGen}`,
            });
          }
        } else {
          touchStmt.run(now, pid, stateKey);
        }
      }

      const stillActiveSessions = new Set();
      for (const m of currentMatches || []) {
        if (m?.sessionKey) stillActiveSessions.add(m.sessionKey);
      }

      for (const prev of existingRows) {
        if (Number(prev.active) === 1 && !currentMap.has(prev.state_key)) {
          clearStmt.run(now, pid, prev.state_key);
          clearedKeys.push(prev.state_key);
          if (!stillActiveSessions.has(prev.session_key)) {
            db.prepare(
              "UPDATE sessions SET pending_wakeup = 0, pending_action = '' WHERE session_key = ? AND pending_action = '指派'"
            ).run(prev.session_key);
          }
        }
      }

      setKvStmt.run(seededKey, JSON.stringify({ seededAt: now }), now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (newlyTriggered.length > 0 || baselineSeeded.length > 0 || clearedKeys.length > 0) {
      bumpSyncSeq();
    }

    return {
      isBaseline,
      newlyTriggered,
      baselineSeeded,
      clearedKeys,
    };
  }

  function clearProjectAssigneeSeed(projectId) {
    db.prepare('DELETE FROM kv_state WHERE key = ?').run(`assignee_seeded:${String(projectId)}`);
  }

  function reconcileWorkflowRuns(projectId, repo, runs, { baselineOnly = true } = {}) {
    if (!Array.isArray(runs) || runs.length === 0) return [];
    const now = Date.now();
    const seededKey = `workflow_seeded:${projectId}`;
    const alreadySeeded = Boolean(getKv(seededKey, null));
    const isBaseline = !alreadySeeded && baselineOnly;

    // Take latest completed run per (workflow_id, head_branch)
    const latestByKey = new Map();
    for (const r of runs) {
      if (r.status !== 'completed' || !r.conclusion) continue;
      const wfKey = `${repo}:${r.workflow_id || r.name}:${r.head_branch || 'main'}`;
      const existing = latestByKey.get(wfKey);
      if (!existing || Number(r.id) > Number(existing.id)) {
        latestByKey.set(wfKey, r);
      }
    }

    const events = [];
    db.exec('BEGIN IMMEDIATE');
    try {
      const getStmt = db.prepare(
        'SELECT last_run_id, last_conclusion FROM workflow_states WHERE project_id = ? AND workflow_key = ?'
      );
      const upsertStmt = db.prepare(`
        INSERT INTO workflow_states (project_id, workflow_key, last_run_id, last_conclusion, seeded, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, workflow_key) DO UPDATE SET
          last_run_id = excluded.last_run_id,
          last_conclusion = excluded.last_conclusion,
          updated_at = excluded.updated_at
      `);

      for (const [wfKey, r] of latestByKey.entries()) {
        const prev = getStmt.get(String(projectId), wfKey);
        const runId = Number(r.id);
        const conclusion = String(r.conclusion);
        const isFailure = ['failure', 'timed_out', 'action_required'].includes(conclusion);
        const wasFailure = prev && ['failure', 'timed_out', 'action_required'].includes(prev.last_conclusion);

        if (!prev) {
          upsertStmt.run(String(projectId), wfKey, runId, conclusion, isBaseline ? 1 : 0, now);
          if (!isBaseline && isFailure) {
            events.push({ kind: 'ci_failed', workflowKey: wfKey, run: r });
          }
        } else if (runId > Number(prev.last_run_id)) {
          upsertStmt.run(String(projectId), wfKey, runId, conclusion, 0, now);
          if (isFailure) {
            events.push({ kind: 'ci_failed', workflowKey: wfKey, run: r });
          } else if (wasFailure && conclusion === 'success') {
            events.push({ kind: 'ci_recovered', workflowKey: wfKey, run: r });
          }
        }
      }

      setKvStmt.run(seededKey, JSON.stringify({ seededAt: now }), now);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return events;
  }

  function tryInsertWakeupClaim({
    eventKey,
    projectId,
    sessionKey,
    repo,
    number,
    kind = 'issue',
    matchedRule,
    routeMode,
    targetConversationId = '',
    status = 'pending',
    detail = '',
    promptPreview = '',
    retryCount = 0,
    nextRetryAt = 0,
  }) {
    const now = Date.now();
    const res = db
      .prepare(`
        INSERT OR IGNORE INTO wakeup_log (
          event_key, project_id, session_key, repo, number, kind,
          matched_rule, route_mode, target_conversation_id, status,
          detail, prompt_preview, retry_count, next_retry_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        String(eventKey),
        String(projectId),
        String(sessionKey),
        String(repo),
        Number(number || 0),
        String(kind),
        String(matchedRule),
        String(routeMode),
        String(targetConversationId || ''),
        String(status),
        String(detail || '').slice(0, 1000),
        String(promptPreview || '').slice(0, 4000),
        Math.max(0, Math.round(Number(retryCount) || 0)),
        Math.max(0, Math.round(Number(nextRetryAt) || 0)),
        now,
        now
      );
    if (Number(res.changes || 0) > 0) {
      bumpSyncSeq();
      return true;
    }
    return false;
  }

  function updateWakeupStatus(
    eventKey,
    status,
    {
      detail = '',
      targetConversationId = undefined,
      retryCount = undefined,
      nextRetryAt = undefined,
      promptPreview = undefined,
    } = {}
  ) {
    const st = String(status);
    const sets = ['status = ?', 'detail = ?', 'updated_at = ?'];
    const params = [st, String(detail || '').slice(0, 1000), Date.now()];
    if (targetConversationId !== undefined) {
      sets.push('target_conversation_id = ?');
      params.push(String(targetConversationId || ''));
    }
    if (typeof retryCount === 'number' && Number.isFinite(retryCount)) {
      sets.push('retry_count = ?');
      params.push(Math.max(0, Math.round(retryCount)));
    }
    if (typeof nextRetryAt === 'number' && Number.isFinite(nextRetryAt)) {
      sets.push('next_retry_at = ?');
      params.push(Math.max(0, Math.round(nextRetryAt)));
    } else if (['sent', 'notified', 'seeded', 'merged', 'skipped'].includes(st)) {
      sets.push('next_retry_at = 0');
    }
    if (typeof promptPreview === 'string') {
      sets.push('prompt_preview = ?');
      params.push(promptPreview.slice(0, 4000));
    }
    params.push(String(eventKey));
    db.prepare(`UPDATE wakeup_log SET ${sets.join(', ')} WHERE event_key = ?`).run(...params);
    bumpSyncSeq();
  }

  function getLastWakeupAtForSession(sessionKey) {
    const row = db
      .prepare(
        "SELECT MAX(updated_at) AS last_at FROM wakeup_log WHERE session_key = ? AND status IN ('sent', 'notified', 'pending_pane', 'claiming_pane')"
      )
      .get(String(sessionKey));
    return Number(row?.last_at || 0);
  }

  function hasWakeupEvent(eventKey) {
    if (!eventKey) return false;
    const row = db
      .prepare('SELECT 1 FROM wakeup_log WHERE event_key = ? LIMIT 1')
      .get(String(eventKey));
    return Boolean(row);
  }

  function getWakeupLogByEventKey(eventKey) {
    if (!eventKey) return null;
    return (
      db
        .prepare(`
          SELECT id, event_key, project_id, session_key, repo, number, kind,
                 matched_rule, route_mode, target_conversation_id, status,
                 detail, prompt_preview, retry_count, next_retry_at, created_at, updated_at
          FROM wakeup_log
          WHERE event_key = ?
          LIMIT 1
        `)
        .get(String(eventKey)) || null
    );
  }

  function reclaimStalePaneWakeups(staleAfterMs = 60_000, nowMs = Date.now()) {
    const cutoff = Number(nowMs) - Math.max(1000, Number(staleAfterMs) || 60_000);
    const res = db
      .prepare(`
        UPDATE wakeup_log
        SET status = 'pending_pane',
            target_conversation_id = '',
            detail = '认领超时，已自动回退待投递',
            updated_at = ?
        WHERE status = 'claiming_pane' AND updated_at <= ?
      `)
      .run(Number(nowMs), cutoff);
    const changes = Number(res.changes || 0);
    if (changes > 0) bumpSyncSeq();
    return changes;
  }

  function listPendingPaneWakeups(
    limit = 10,
    {
      reclaimStaleMs = 60_000,
      nowMs = Date.now(),
      projectId = '',
      paneId = '',
      requireOwner = false,
      ownerMaxAgeMs = PANE_OWNER_TTL_MS,
    } = {}
  ) {
    reclaimStalePaneWakeups(reclaimStaleMs, nowMs);
    const lim = Math.max(1, Math.min(50, Number(limit) || 10));
    const pid = String(projectId || '').trim();
    const pane = String(paneId || '').trim();
    if (requireOwner) {
      if (!pid || !pane) return [];
      const ownerCutoff = Number(nowMs) - Math.max(1000, Number(ownerMaxAgeMs) || PANE_OWNER_TTL_MS);
      return db
        .prepare(`
          SELECT w.id, w.event_key, w.project_id, w.session_key, w.repo, w.number, w.kind,
                 w.matched_rule, w.route_mode, w.target_conversation_id, w.status,
                 w.detail, w.prompt_preview, w.retry_count, w.next_retry_at, w.created_at, w.updated_at
          FROM wakeup_log w
          WHERE w.status = 'pending_pane'
            AND w.project_id = ?
            AND EXISTS (
              SELECT 1
              FROM pane_wakeup_owners o
              JOIN pane_sessions s ON s.pane_id = o.pane_id
              WHERE o.project_id = w.project_id
                AND o.pane_id = ?
                AND s.project_id = o.project_id
                AND s.receive_wakeup = 1
                AND s.last_seen_at >= ?
            )
          ORDER BY w.created_at ASC, w.id ASC
          LIMIT ?
        `)
        .all(pid, pane, ownerCutoff, lim);
    }
    if (pid) {
      return db
        .prepare(`
          SELECT id, event_key, project_id, session_key, repo, number, kind,
                 matched_rule, route_mode, target_conversation_id, status,
                 detail, prompt_preview, retry_count, next_retry_at, created_at, updated_at
          FROM wakeup_log
          WHERE status = 'pending_pane' AND project_id = ?
          ORDER BY created_at ASC, id ASC
          LIMIT ?
        `)
        .all(pid, lim);
    }
    return db
      .prepare(`
        SELECT id, event_key, project_id, session_key, repo, number, kind,
               matched_rule, route_mode, target_conversation_id, status,
               detail, prompt_preview, retry_count, next_retry_at, created_at, updated_at
        FROM wakeup_log
        WHERE status = 'pending_pane'
        ORDER BY created_at ASC, id ASC
        LIMIT ?
      `)
      .all(lim);
  }

  function countPendingPaneWakeupsByProject({ reclaimStaleMs = 60_000, nowMs = Date.now() } = {}) {
    reclaimStalePaneWakeups(reclaimStaleMs, nowMs);
    const rows = db
      .prepare(`
        SELECT project_id, COUNT(*) AS cnt
        FROM wakeup_log
        WHERE status = 'pending_pane'
        GROUP BY project_id
      `)
      .all();
    const out = {};
    for (const r of rows) {
      if (r.project_id) {
        out[String(r.project_id)] = Number(r.cnt || 0);
      }
    }
    return out;
  }

  function listDueWakeups(nowMs = Date.now(), limit = 20) {
    return db
      .prepare(`
        SELECT id, event_key, project_id, session_key, repo, number, kind,
               matched_rule, route_mode, target_conversation_id, status,
               detail, prompt_preview, retry_count, next_retry_at, created_at, updated_at
        FROM wakeup_log
        WHERE status IN ('deferred', 'failed')
          AND next_retry_at > 0
          AND next_retry_at <= ?
        ORDER BY next_retry_at ASC, id ASC
        LIMIT ?
      `)
      .all(Number(nowMs), Math.max(1, Math.min(100, Number(limit) || 20)));
  }

  function claimPendingPaneWakeup(
    eventKey,
    paneId,
    { projectId = '', requireOwner = false, ownerMaxAgeMs = PANE_OWNER_TTL_MS, nowMs = Date.now() } = {}
  ) {
    const ev = String(eventKey || '').trim();
    const pane = String(paneId || '').trim();
    const pid = String(projectId || '').trim();
    const now = Number(nowMs);
    if (!ev || !pane) return false;
    if (requireOwner) {
      if (!pid) return false;
      const ownerCutoff = now - Math.max(1000, Number(ownerMaxAgeMs) || PANE_OWNER_TTL_MS);
      const res = db
        .prepare(`
          UPDATE wakeup_log
          SET status = 'claiming_pane', target_conversation_id = ?, updated_at = ?
          WHERE event_key = ?
            AND status = 'pending_pane'
            AND project_id = ?
            AND EXISTS (
              SELECT 1
              FROM pane_wakeup_owners o
              JOIN pane_sessions s ON s.pane_id = o.pane_id
              WHERE o.project_id = wakeup_log.project_id
                AND o.pane_id = ?
                AND s.project_id = o.project_id
                AND s.receive_wakeup = 1
                AND s.last_seen_at >= ?
            )
        `)
        .run(pane, now, ev, pid, pane, ownerCutoff);
      return Number(res.changes || 0) > 0;
    }
    if (pid) {
      const res = db
        .prepare(`
          UPDATE wakeup_log
          SET status = 'claiming_pane', target_conversation_id = ?, updated_at = ?
          WHERE event_key = ? AND status = 'pending_pane' AND project_id = ?
        `)
        .run(pane, now, ev, pid);
      return Number(res.changes || 0) > 0;
    }
    const res = db
      .prepare(`
        UPDATE wakeup_log
        SET status = 'claiming_pane', target_conversation_id = ?, updated_at = ?
        WHERE event_key = ? AND status = 'pending_pane'
      `)
      .run(pane, now, ev);
    return Number(res.changes || 0) > 0;
  }

  function listWakeupLogs(limit = 30) {
    const lim = Math.max(1, Math.min(100, Number(limit) || 30));
    return db
      .prepare(`
        SELECT id, event_key, project_id, session_key, repo, number, kind,
               matched_rule, route_mode, target_conversation_id, status,
               detail, prompt_preview, retry_count, next_retry_at, created_at, updated_at
        FROM wakeup_log
        ORDER BY created_at DESC, id DESC
        LIMIT ?
      `)
      .all(lim);
  }

  function getWakeupLogById(id) {
    return (
      db
        .prepare(`
          SELECT id, event_key, project_id, session_key, repo, number, kind,
                 matched_rule, route_mode, target_conversation_id, status,
                 detail, prompt_preview, retry_count, next_retry_at, created_at, updated_at
          FROM wakeup_log
          WHERE id = ?
          LIMIT 1
        `)
        .get(Number(id)) || null
    );
  }

  function recordPausedEventKey(projectId, eventKey) {
    if (!projectId || !eventKey) return;
    const kvKey = `paused_events:${String(projectId)}`;
    const list = getKv(kvKey, []);
    const arr = Array.isArray(list) ? list : [];
    const keyStr = String(eventKey);
    if (arr.includes(keyStr)) return;
    arr.push(keyStr);
    const trimmed = arr.length > 500 ? arr.slice(-500) : arr;
    setKv(kvKey, trimmed);
  }

  function hasPausedEventKey(projectId, eventKey) {
    if (!projectId || !eventKey) return false;
    const list = getKv(`paused_events:${String(projectId)}`, []);
    return Array.isArray(list) && list.includes(String(eventKey));
  }

  function clearWakeupLogs() {
    const res = db.prepare('DELETE FROM wakeup_log').run();
    bumpSyncSeq();
    return { cleared: Number(res.changes || 0) };
  }

  function touchPaneSession(paneId, sessionKey = '', opts = {}) {
    const pane = String(paneId || '').trim();
    if (!pane) return;
    const sk = String(sessionKey || '');
    const nowMs = opts?.nowMs !== undefined ? Number(opts.nowMs) : Date.now();
    const hasPid = opts?.projectId !== undefined;
    const hasRecv = opts?.receiveWakeup !== undefined;
    if (!hasPid && !hasRecv) {
      db.prepare(`
        INSERT INTO pane_sessions (pane_id, session_key, last_seen_at)
        VALUES (?, ?, ?)
        ON CONFLICT(pane_id) DO UPDATE SET
          session_key = excluded.session_key,
          last_seen_at = excluded.last_seen_at
      `).run(pane, sk, nowMs);
      return;
    }
    const existing = db
      .prepare('SELECT project_id, receive_wakeup FROM pane_sessions WHERE pane_id = ?')
      .get(pane);
    const nextPid = hasPid ? String(opts.projectId || '').trim() : String(existing?.project_id || '');
    const nextRecv = hasRecv ? (opts.receiveWakeup ? 1 : 0) : Number(existing?.receive_wakeup || 0);
    db.prepare(`
      INSERT INTO pane_sessions (pane_id, session_key, project_id, receive_wakeup, last_seen_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(pane_id) DO UPDATE SET
        session_key = excluded.session_key,
        project_id = excluded.project_id,
        receive_wakeup = excluded.receive_wakeup,
        last_seen_at = excluded.last_seen_at
    `).run(pane, sk, nextPid, nextRecv, nowMs);
  }

  function listActivePaneSessions(maxAgeMs = 30000, nowMs = Date.now()) {
    const cutoff = Number(nowMs) - Math.max(1000, Number(maxAgeMs) || 30000);
    return db
      .prepare(
        'SELECT pane_id, session_key, project_id, receive_wakeup, last_seen_at FROM pane_sessions WHERE last_seen_at >= ?'
      )
      .all(cutoff);
  }

  function getLiveOwnerRowForProject(projectId, cutoff) {
    return (
      db
        .prepare(`
          SELECT o.pane_id
          FROM pane_wakeup_owners o
          JOIN pane_sessions s ON s.pane_id = o.pane_id
          WHERE o.project_id = ?
            AND s.project_id = o.project_id
            AND s.receive_wakeup = 1
            AND s.last_seen_at >= ?
          LIMIT 1
        `)
        .get(projectId, cutoff) || null
    );
  }

  function configurePaneScope({
    paneId,
    projectId = '',
    sessionKey = '',
    receiveWakeup,
    claimIfUnowned = false,
    forceTakeover = false,
    maxAgeMs = PANE_OWNER_TTL_MS,
    nowMs = Date.now(),
  } = {}) {
    const pane = String(paneId || '').trim();
    const pid = String(projectId || '').trim();
    const sk = String(sessionKey || '').trim();
    const now = Number(nowMs);
    const cutoff = now - Math.max(1000, Number(maxAgeMs) || PANE_OWNER_TTL_MS);
    if (!pane) {
      return { owned: false, ownerPaneId: null, conflict: false, projectId: '' };
    }

    const upsertPaneStmt = db.prepare(`
      INSERT INTO pane_sessions (pane_id, session_key, project_id, receive_wakeup, last_seen_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(pane_id) DO UPDATE SET
        session_key = COALESCE(NULLIF(excluded.session_key, ''), pane_sessions.session_key),
        project_id = excluded.project_id,
        receive_wakeup = excluded.receive_wakeup,
        last_seen_at = excluded.last_seen_at
    `);
    const upsertOwnerStmt = db.prepare(`
      INSERT INTO pane_wakeup_owners (project_id, pane_id, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET
        pane_id = excluded.pane_id,
        updated_at = excluded.updated_at
    `);

    let ownerChanged = false;
    let result = { owned: false, ownerPaneId: null, conflict: false, projectId: pid };

    db.exec('BEGIN IMMEDIATE');
    try {
      if (!pid) {
        const del = db.prepare('DELETE FROM pane_wakeup_owners WHERE pane_id = ?').run(pane);
        if (Number(del.changes || 0) > 0) ownerChanged = true;
        upsertPaneStmt.run(pane, sk, '', 0, now);
        result = { owned: false, ownerPaneId: null, conflict: false, projectId: '' };
      } else if (receiveWakeup === false) {
        const del = db.prepare('DELETE FROM pane_wakeup_owners WHERE pane_id = ?').run(pane);
        if (Number(del.changes || 0) > 0) ownerChanged = true;
        upsertPaneStmt.run(pane, sk, pid, 0, now);
        const live = getLiveOwnerRowForProject(pid, cutoff);
        result = {
          owned: false,
          ownerPaneId: live?.pane_id || null,
          conflict: false,
          projectId: pid,
        };
      } else if (forceTakeover || receiveWakeup === true) {
        const delOther = db
          .prepare('DELETE FROM pane_wakeup_owners WHERE pane_id = ? AND project_id != ?')
          .run(pane, pid);
        if (Number(delOther.changes || 0) > 0) ownerChanged = true;
        const prevOwner = db
          .prepare('SELECT pane_id FROM pane_wakeup_owners WHERE project_id = ?')
          .get(pid);
        if (!prevOwner || prevOwner.pane_id !== pane) ownerChanged = true;
        db.prepare(
          'UPDATE pane_sessions SET receive_wakeup = 0 WHERE project_id = ? AND pane_id != ? AND receive_wakeup = 1'
        ).run(pid, pane);
        upsertPaneStmt.run(pane, sk, pid, 1, now);
        upsertOwnerStmt.run(pid, pane, now);
        result = { owned: true, ownerPaneId: pane, conflict: false, projectId: pid };
      } else if (claimIfUnowned) {
        const delOther = db
          .prepare('DELETE FROM pane_wakeup_owners WHERE pane_id = ? AND project_id != ?')
          .run(pane, pid);
        if (Number(delOther.changes || 0) > 0) ownerChanged = true;
        const live = getLiveOwnerRowForProject(pid, cutoff);
        if (!live || live.pane_id === pane) {
          const prevOwner = db
            .prepare('SELECT pane_id FROM pane_wakeup_owners WHERE project_id = ?')
            .get(pid);
          if (!prevOwner || prevOwner.pane_id !== pane) ownerChanged = true;
          db.prepare(
            'UPDATE pane_sessions SET receive_wakeup = 0 WHERE project_id = ? AND pane_id != ? AND receive_wakeup = 1'
          ).run(pid, pane);
          upsertPaneStmt.run(pane, sk, pid, 1, now);
          upsertOwnerStmt.run(pid, pane, now);
          result = { owned: true, ownerPaneId: pane, conflict: false, projectId: pid };
        } else {
          upsertPaneStmt.run(pane, sk, pid, 0, now);
          result = { owned: false, ownerPaneId: live.pane_id, conflict: true, projectId: pid };
        }
      } else {
        const delOther = db
          .prepare('DELETE FROM pane_wakeup_owners WHERE pane_id = ? AND project_id != ?')
          .run(pane, pid);
        if (Number(delOther.changes || 0) > 0) ownerChanged = true;
        const live = getLiveOwnerRowForProject(pid, cutoff);
        const keepOwned = live?.pane_id === pane;
        upsertPaneStmt.run(pane, sk, pid, keepOwned ? 1 : 0, now);
        if (keepOwned) {
          upsertOwnerStmt.run(pid, pane, now);
        }
        result = {
          owned: keepOwned,
          ownerPaneId: live?.pane_id || null,
          conflict: Boolean(live && !keepOwned),
          projectId: pid,
        };
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    if (ownerChanged) {
      bumpSyncSeq();
    }
    return result;
  }

  function getPaneWakeupOwners({ maxAgeMs = PANE_OWNER_TTL_MS, nowMs = Date.now() } = {}) {
    const cutoff = Number(nowMs) - Math.max(1000, Number(maxAgeMs) || PANE_OWNER_TTL_MS);
    const rows = db
      .prepare(`
        SELECT o.project_id, o.pane_id, o.updated_at, s.session_key, s.last_seen_at
        FROM pane_wakeup_owners o
        JOIN pane_sessions s ON s.pane_id = o.pane_id
        WHERE s.project_id = o.project_id
          AND s.receive_wakeup = 1
          AND s.last_seen_at >= ?
      `)
      .all(cutoff);
    const out = {};
    for (const r of rows) {
      out[String(r.project_id)] = {
        projectId: String(r.project_id),
        paneId: String(r.pane_id),
        sessionKey: String(r.session_key || ''),
        lastSeenAt: Number(r.last_seen_at || 0),
        updatedAt: Number(r.updated_at || 0),
      };
    }
    return out;
  }

  function hasLivePaneWakeupOwner(projectId, { maxAgeMs = PANE_OWNER_TTL_MS, nowMs = Date.now() } = {}) {
    const pid = String(projectId || '').trim();
    if (!pid) return false;
    const cutoff = Number(nowMs) - Math.max(1000, Number(maxAgeMs) || PANE_OWNER_TTL_MS);
    return Boolean(getLiveOwnerRowForProject(pid, cutoff)?.pane_id);
  }

  function getEtagEntry(cacheKey) {
    const row = db
      .prepare('SELECT etag, payload_json, updated_at FROM http_etag_cache WHERE cache_key = ?')
      .get(String(cacheKey));
    if (!row) return null;
    return {
      etag: row.etag,
      payload: parseJsonSafe(row.payload_json, null),
      updatedAt: Number(row.updated_at || 0),
    };
  }

  function setEtagEntry(cacheKey, etag, payload) {
    const now = Date.now();
    db.prepare(`
      INSERT INTO http_etag_cache (cache_key, etag, payload_json, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        etag = excluded.etag,
        payload_json = excluded.payload_json,
        updated_at = excluded.updated_at
    `).run(String(cacheKey), String(etag || ''), JSON.stringify(payload), now);
  }

  function deleteProjectData(projectId) {
    const pid = String(projectId);
    db.exec('BEGIN IMMEDIATE');
    try {
      const keys = db
        .prepare('SELECT session_key FROM sessions WHERE project_id = ?')
        .all(pid)
        .map((r) => r.session_key);
      for (const sk of keys) {
        db.prepare('DELETE FROM timeline_events WHERE session_key = ?').run(sk);
        db.prepare('DELETE FROM issue_sessions WHERE session_key = ?').run(sk);
      }
      db.prepare('DELETE FROM sessions WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM label_states WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM assignee_states WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM workflow_states WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM wakeup_log WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM pane_wakeup_owners WHERE project_id = ?').run(pid);
      db.prepare("UPDATE pane_sessions SET project_id = '', receive_wakeup = 0 WHERE project_id = ?").run(pid);
      db.prepare('DELETE FROM kv_state WHERE key LIKE ?').run(`%:${pid}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    bumpSyncSeq();
  }

  function hasDemoData() {
    const row = db.prepare("SELECT COUNT(*) AS cnt FROM sessions WHERE source = 'demo'").get();
    return Number(row?.cnt || 0) > 0;
  }

  function deleteDemoData() {
    db.exec('BEGIN IMMEDIATE');
    try {
      const demoKeys = db
        .prepare("SELECT session_key FROM sessions WHERE source = 'demo'")
        .all()
        .map((r) => r.session_key);
      for (const sk of demoKeys) {
        db.prepare('DELETE FROM issue_sessions WHERE session_key = ?').run(sk);
      }
      db.prepare("DELETE FROM timeline_events WHERE source = 'demo'").run();
      db.prepare("DELETE FROM sessions WHERE source = 'demo'").run();
      db.prepare("DELETE FROM label_states WHERE project_id LIKE 'demo-%'").run();
      db.prepare("DELETE FROM assignee_states WHERE project_id LIKE 'demo-%'").run();
      db.prepare("DELETE FROM workflow_states WHERE project_id LIKE 'demo-%'").run();
      db.prepare("DELETE FROM wakeup_log WHERE project_id LIKE 'demo-%'").run();
      db.prepare("DELETE FROM pane_wakeup_owners WHERE project_id LIKE 'demo-%'").run();
      const active = getActiveView();
      if (active?.projectId?.startsWith('demo-') || demoKeys.includes(active?.sessionKey)) {
        setKvStmt.run(
          'active_view',
          JSON.stringify({ projectId: null, sessionKey: null, updatedAt: Date.now() }),
          Date.now()
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    bumpSyncSeq();
  }

  function annotateSessionsRelation(
    sessions,
    projects = [],
    { ghLogin = '', defaultAgentId = '' } = {}
  ) {
    const list = Array.isArray(sessions) ? sessions : [];
    if (list.length === 0) return [];

    const projById = new Map();
    const projectHandlesCache = new Map();
    for (const p of Array.isArray(projects) ? projects : []) {
      if (p?.id) projById.set(p.id, p);
    }

    const getHandlesForProject = (projectId) => {
      const key = String(projectId || '');
      if (projectHandlesCache.has(key)) return projectHandlesCache.get(key);
      const proj = projById.get(key);
      const out = [];
      const seen = new Set();
      for (const raw of [proj?.resolvedLogin || ghLogin, proj?.agentId, defaultAgentId]) {
        const clean = String(raw || '').trim().replace(/^@/, '');
        if (!clean) continue;
        const lower = clean.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push(clean);
      }
      const entry = { handles: out, handleSet: seen, proj };
      projectHandlesCache.set(key, entry);
      return entry;
    };

    const activeAssigneesBySession = new Map();
    const activeRows = db
      .prepare('SELECT session_key, LOWER(assignee_login) AS login FROM assignee_states WHERE active = 1')
      .all();
    for (const row of activeRows) {
      const sk = String(row.session_key || '');
      const lg = String(row.login || '').trim();
      if (!sk || !lg) continue;
      let set = activeAssigneesBySession.get(sk);
      if (!set) {
        set = new Set();
        activeAssigneesBySession.set(sk, set);
      }
      set.add(lg);
    }

    const relatedMap = new Map();
    const unresolvedBySession = new Map();

    for (const s of list) {
      if (!s?.session_key) continue;
      if (s.source === 'demo') {
        relatedMap.set(s.session_key, true);
        continue;
      }
      const { handles, handleSet, proj } = getHandlesForProject(s.project_id);
      if (handles.length === 0) {
        relatedMap.set(s.session_key, true);
        continue;
      }

      const authorLower = String(s.author_login || '').trim().replace(/^@/, '').toLowerCase();
      const actorLower = String(s.last_actor || '').trim().replace(/^@/, '').toLowerCase();
      let matched =
        Boolean(authorLower && handleSet.has(authorLower)) ||
        Boolean(actorLower && handleSet.has(actorLower)) ||
        Boolean(s.participated) ||
        Boolean(s.pinned) ||
        Boolean(s.bound_conversation_id) ||
        Boolean(s.pending_wakeup && s.pending_action !== 'CI 失败');

      if (!matched && Array.isArray(s.assignees)) {
        matched = s.assignees.some((a) =>
          handleSet.has(String(a || '').trim().replace(/^@/, '').toLowerCase())
        );
      }
      if (!matched) {
        const stateLogins = activeAssigneesBySession.get(s.session_key);
        if (stateLogins) {
          for (const hLower of handleSet) {
            if (stateLogins.has(hLower)) {
              matched = true;
              break;
            }
          }
        }
      }
      if (!matched && Array.isArray(s.reviewers)) {
        matched = s.reviewers.some((r) =>
          handleSet.has(String(r || '').trim().replace(/^@/, '').toLowerCase())
        );
      }
      if (!matched && Array.isArray(s.labels)) {
        const mappings = proj?.customLabelMappings || [];
        matched = s.labels.some((l) => labelMatchesAnyHandle(l?.name || l, handles, mappings));
      }
      if (!matched) {
        matched = Boolean(
          matchMentionHandle(s.title || '', handles) ||
            matchMentionHandle(s.body || '', handles)
        );
      }

      if (matched) {
        relatedMap.set(s.session_key, true);
      } else {
        unresolvedBySession.set(s.session_key, { handles, handleSet });
      }
    }

    const unresolvedKeys = Array.from(unresolvedBySession.keys());
    const CHUNK = 200;
    for (let i = 0; i < unresolvedKeys.length; i += CHUNK) {
      const chunk = unresolvedKeys.slice(i, i + CHUNK);
      const ph = chunk.map(() => '?').join(', ');
      const authorRows = db
        .prepare(
          `SELECT session_key, is_self, LOWER(COALESCE(author_login, '')) AS author
           FROM timeline_events
           WHERE session_key IN (${ph}) AND (is_self = 1 OR author_login != '')`
        )
        .all(...chunk);
      for (const r of authorRows) {
        const sk = String(r.session_key || '');
        if (relatedMap.get(sk)) continue;
        const info = unresolvedBySession.get(sk);
        if (!info) continue;
        const a = String(r.author || '').trim().replace(/^@/, '').toLowerCase();
        if (Number(r.is_self) === 1 || (a && info.handleSet.has(a))) {
          relatedMap.set(sk, true);
        }
      }
    }

    const stillUnresolved = unresolvedKeys.filter((k) => !relatedMap.get(k));
    for (let i = 0; i < stillUnresolved.length; i += CHUNK) {
      const chunk = stillUnresolved.slice(i, i + CHUNK);
      const ph = chunk.map(() => '?').join(', ');
      const mentionRows = db
        .prepare(
          `SELECT session_key, body
           FROM timeline_events
           WHERE session_key IN (${ph}) AND body LIKE '%@%'`
        )
        .all(...chunk);
      for (const r of mentionRows) {
        const sk = String(r.session_key || '');
        if (relatedMap.get(sk)) continue;
        const info = unresolvedBySession.get(sk);
        if (!info) continue;
        if (matchMentionHandle(r.body || '', info.handles)) {
          relatedMap.set(sk, true);
        }
      }
    }

    return list.map((s) => ({
      ...s,
      related_to_me: Boolean(relatedMap.get(s.session_key)),
    }));
  }

  return {
    raw: db,
    close: () => db.close(),
    getKv,
    setKv,
    getSyncSeq,
    bumpSyncSeq,
    getActiveView,
    setActiveView,
    upsertSessions,
    getSession,
    findSessionByRepoNumber,
    listSessions,
    searchSessionsWithSnippets,
    annotateSessionsRelation,
    updateSessionFlags,
    incrementSessionUnread,
    markAllSessionsRead,
    hasTimelineEvent,
    getTimelineEvent,
    upsertTimelineEvents,
    listTimelineEvents,
    getIssueSession,
    bindIssueSession,
    unbindIssueSession,
    touchIssueSessionDispatch,
    seedInheritedLabelStates,
    reconcileProjectLabelStates,
    reconcileProjectAssigneeStates,
    clearProjectAssigneeSeed,
    reconcileWorkflowRuns,
    tryInsertWakeupClaim,
    updateWakeupStatus,
    getLastWakeupAtForSession,
    hasWakeupEvent,
    getWakeupLogByEventKey,
    reclaimStalePaneWakeups,
    listPendingPaneWakeups,
    countPendingPaneWakeupsByProject,
    listDueWakeups,
    claimPendingPaneWakeup,
    listWakeupLogs,
    getWakeupLogById,
    recordPausedEventKey,
    hasPausedEventKey,
    clearWakeupLogs,
    touchPaneSession,
    listActivePaneSessions,
    configurePaneScope,
    getPaneWakeupOwners,
    hasLivePaneWakeupOwner,
    getEtagEntry,
    setEtagEntry,
    deleteProjectData,
    hasDemoData,
    deleteDemoData,
  };
}
