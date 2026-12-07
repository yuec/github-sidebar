import { DatabaseSync } from 'node:sqlite';
import { getDbPath } from './paths.mjs';

let sharedDb = null;

function parseJsonSafe(str, fallback = null) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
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
      route_mode_override TEXT DEFAULT '',
      source TEXT DEFAULT 'github',
      synced_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_project
      ON sessions (project_id, pinned DESC, pending_wakeup DESC, unread_count DESC, last_event_at DESC);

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
      last_seen_at INTEGER NOT NULL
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
      participated, route_mode_override, source, synced_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      source = excluded.source,
      synced_at = excluded.synced_at
  `);

  function mapSessionRow(r) {
    if (!r) return null;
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

    const q = String(query || '').trim().toLowerCase();
    if (q) {
      const numCandidate = q.startsWith('#') ? q.slice(1) : q;
      const like = `%${q}%`;
      clauses.push(`(
        LOWER(s.title) LIKE ?
        OR LOWER(s.repo) LIKE ?
        OR LOWER(s.labels_json) LIKE ?
        OR LOWER(s.last_preview) LIKE ?
        OR CAST(s.number AS TEXT) = ?
        OR EXISTS (
          SELECT 1 FROM timeline_events t
          WHERE t.session_key = s.session_key AND LOWER(t.body) LIKE ?
        )
      )`);
      params.push(like, like, like, like, numCandidate, like);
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
        ORDER BY s.pinned DESC,
                 (CASE WHEN s.pending_wakeup = 1 OR s.unread_count > 0 THEN 1 ELSE 0 END) DESC,
                 s.last_event_at DESC,
                 s.number DESC
        LIMIT ?
      `)
      .all(...params, lim);

    return rows.map(mapSessionRow);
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

  function listPendingPaneWakeups(limit = 10, { reclaimStaleMs = 60_000, nowMs = Date.now() } = {}) {
    reclaimStalePaneWakeups(reclaimStaleMs, nowMs);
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
      .all(Math.max(1, Math.min(50, Number(limit) || 10)));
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

  function claimPendingPaneWakeup(eventKey, paneId) {
    const res = db
      .prepare(`
        UPDATE wakeup_log
        SET status = 'claiming_pane', target_conversation_id = ?, updated_at = ?
        WHERE event_key = ? AND status = 'pending_pane'
      `)
      .run(String(paneId || ''), Date.now(), String(eventKey));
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

  function touchPaneSession(paneId, sessionKey = '') {
    if (!paneId) return;
    db.prepare(`
      INSERT INTO pane_sessions (pane_id, session_key, last_seen_at)
      VALUES (?, ?, ?)
      ON CONFLICT(pane_id) DO UPDATE SET
        session_key = excluded.session_key,
        last_seen_at = excluded.last_seen_at
    `).run(String(paneId), String(sessionKey || ''), Date.now());
  }

  function listActivePaneSessions(maxAgeMs = 30000) {
    const cutoff = Date.now() - Math.max(1000, Number(maxAgeMs) || 30000);
    return db
      .prepare('SELECT pane_id, session_key, last_seen_at FROM pane_sessions WHERE last_seen_at >= ?')
      .all(cutoff);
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
      db.prepare('DELETE FROM workflow_states WHERE project_id = ?').run(pid);
      db.prepare('DELETE FROM wakeup_log WHERE project_id = ?').run(pid);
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
      db.prepare("DELETE FROM workflow_states WHERE project_id LIKE 'demo-%'").run();
      db.prepare("DELETE FROM wakeup_log WHERE project_id LIKE 'demo-%'").run();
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
    updateSessionFlags,
    incrementSessionUnread,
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
    reconcileWorkflowRuns,
    tryInsertWakeupClaim,
    updateWakeupStatus,
    getLastWakeupAtForSession,
    hasWakeupEvent,
    getWakeupLogByEventKey,
    reclaimStalePaneWakeups,
    listPendingPaneWakeups,
    listDueWakeups,
    claimPendingPaneWakeup,
    listWakeupLogs,
    getWakeupLogById,
    recordPausedEventKey,
    hasPausedEventKey,
    clearWakeupLogs,
    touchPaneSession,
    listActivePaneSessions,
    getEtagEntry,
    setEtagEntry,
    deleteProjectData,
    hasDemoData,
    deleteDemoData,
  };
}
