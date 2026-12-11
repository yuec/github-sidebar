import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createJsonRpcClient(child) {
  let buffer = '';
  let nextId = 1;
  const pending = new Map();
  const nonJsonStdout = [];

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    while (true) {
      const idx = buffer.indexOf('\n');
      if (idx === -1) break;
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        nonJsonStdout.push(line);
        continue;
      }
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(`JSON-RPC error ${msg.error.code}: ${msg.error.message}`));
        } else {
          resolve(msg.result);
        }
      }
    }
  });

  function request(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for ${method}`));
      }, 10000);
      pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function notify(method, params = {}) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  return { request, notify, nonJsonStdout };
}

test('Built UI bundle dist/app.html is self-contained, under 10 MiB, repo has zero U+00B7, and src/ui has zero innerHTML or dangerouslySetInnerHTML', () => {
  const htmlPath = path.join(PLUGIN_ROOT, 'dist', 'app.html');
  assert.ok(fs.existsSync(htmlPath), 'dist/app.html must exist');
  const html = fs.readFileSync(htmlPath, 'utf8');
  assert.ok(html.includes('<style>') && html.includes('<script>'));
  assert.ok(!html.includes('<script src='));
  assert.ok(!html.includes('<link rel="stylesheet"'));
  assert.ok(Buffer.byteLength(html, 'utf8') < 10 * 1024 * 1024);

  const middotHits = [];
  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(full);
      else if (entry.isFile()) {
        const text = fs.readFileSync(full, 'utf8');
        if (text.includes('\u00b7')) middotHits.push(path.relative(PLUGIN_ROOT, full));
      }
    }
  }
  scan(PLUGIN_ROOT);
  assert.deepEqual(middotHits, [], `Repo files must NOT contain U+00B7: ${middotHits.join(', ')}`);

  const uiDir = path.join(PLUGIN_ROOT, 'src', 'ui');
  const unsafeHtmlHits = [];
  const forbiddenInner = 'inner' + 'HTML';
  const forbiddenDangerous = 'dangerouslySet' + 'InnerHTML';
  function scanUiFiles(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scanUiFiles(full);
      else if (entry.isFile() && /\.(mjs|js|ts|tsx)$/.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8');
        if (text.includes(forbiddenInner) || text.includes(forbiddenDangerous)) {
          unsafeHtmlHits.push(path.relative(PLUGIN_ROOT, full));
        }
      }
    }
  }
  scanUiFiles(uiDir);
  assert.deepEqual(unsafeHtmlHits, [], `src/ui must NOT use innerHTML or dangerouslySetInnerHTML: ${unsafeHtmlHits.join(', ')}`);

  const forbiddenToken = 'new-' + 'conversation';
  const newConvHits = [];
  for (const subDir of ['src', 'scripts']) {
    function scanCode(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scanCode(full);
        else if (entry.isFile() && /\.(mjs|js|ts|tsx|html|css|json)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8');
          if (text.includes(forbiddenToken)) newConvHits.push(path.relative(PLUGIN_ROOT, full));
        }
      }
    }
    scanCode(path.join(PLUGIN_ROOT, subDir));
  }
  assert.deepEqual(newConvHits, [], `src/ and scripts/ must NEVER reference ${forbiddenToken}: ${newConvHits.join(', ')}`);
});

test('Protocol: parseLabel, wake markers, heartbeat without brackets, and workflow YAML template', async () => {
  const {
    parseLabel,
    extractWakeMarkers,
    heartbeatBody,
    getWorkflowYamlTemplate,
    parseAgentApiConversationId,
  } = await import('../src/shared/protocol.mjs');

  assert.deepEqual(parseLabel('叫醒:yuec-ai'), {
    action: '派活',
    id: 'yuec-ai',
    label: '叫醒:yuec-ai',
    kind: 'builtin',
  });
  assert.deepEqual(parseLabel('评审：rev-bot'), {
    action: '评审',
    id: 'rev-bot',
    label: '评审：rev-bot',
    kind: 'builtin',
  });
  assert.equal(parseLabel('bug'), null);
  assert.deepEqual(
    parseLabel('ci-failed', [{ label: 'ci-failed', action: 'CI 失败', agentId: 'dev-1' }]),
    { action: 'CI 失败', id: 'dev-1', label: 'ci-failed', kind: 'custom' }
  );

  const markers = extractWakeMarkers('hello\n<!-- wake:yuec-ai:deliv-99 -->\nworld <!-- wake:rev:22 -->');
  assert.equal(markers.length, 2);
  assert.equal(markers[0].id, 'yuec-ai');
  assert.equal(markers[0].delivery, 'deliv-99');

  const hb = heartbeatBody('yuec-ai', { at: '2026-12-07T03:00:00Z', open: 3, host: 'mac-mini' });
  assert.ok(hb.includes('<!-- wake-agent:yuec-ai -->'));
  assert.equal(hb.includes('【'), false, 'Heartbeat body must NOT contain 【');
  assert.equal(hb.includes('】'), false, 'Heartbeat body must NOT contain 】');

  const yaml = getWorkflowYamlTemplate({ agentId: 'bot-a', defaultReviewer: 'rev-a', prInboxNumber: 77 });
  assert.ok(yaml.includes('pull_request_target:'));
  assert.ok(yaml.includes('<!-- wake:${targetId}:${delivery} -->'));
  assert.ok(yaml.includes('issue_number: 77'));

  assert.equal(
    parseAgentApiConversationId(JSON.stringify({ conversationId: '11111111-2222-3333-4444-555555555555' })),
    '11111111-2222-3333-4444-555555555555'
  );
  assert.equal(
    parseAgentApiConversationId('Created conversation aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'),
    'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  );
});

test('Label state machine: baseline防风暴, single-fire while active, clear on removal, re-wake on re-tag', async () => {
  const tmpData = makeTempDir('gw-label-state-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const db = openDatabase();

  try {
    db.upsertSessions([
      {
        session_key: 'acme/app#10',
        project_id: 'acme-app',
        repo: 'acme/app',
        number: 10,
        kind: 'issue',
        title: 'Task 10',
        state: 'open',
        last_event_at: Date.now(),
      },
    ]);

    const match10 = {
      stateKey: 'acme/app#10:派活',
      sessionKey: 'acme/app#10',
      number: 10,
      kind: 'issue',
      title: 'Task 10',
      html_url: 'https://github.com/acme/app/issues/10',
      action: '派活',
      labelName: '叫醒:dev',
      lastPreview: 'Task 10',
    };

    // 1. First sync with baselineOnly=true seeds without auto-triggering
    const r1 = db.reconcileProjectLabelStates('acme-app', [match10], { baselineOnly: true });
    assert.equal(r1.isBaseline, true);
    assert.equal(r1.baselineSeeded.length, 1);
    assert.equal(r1.newlyTriggered.length, 0);

    // 2. Second sync with same label still present -> does NOT re-trigger
    const r2 = db.reconcileProjectLabelStates('acme-app', [match10], { baselineOnly: true });
    assert.equal(r2.newlyTriggered.length, 0);

    // 3. Label removed -> cleared
    const r3 = db.reconcileProjectLabelStates('acme-app', [], { baselineOnly: true });
    assert.deepEqual(r3.clearedKeys, ['acme/app#10:派活']);

    // 4. Label re-applied -> triggers new generation!
    const r4 = db.reconcileProjectLabelStates('acme-app', [match10], { baselineOnly: true });
    assert.equal(r4.newlyTriggered.length, 1);
    assert.equal(r4.newlyTriggered[0].generation, 2);
    assert.equal(r4.newlyTriggered[0].eventKey, 'label:acme/app#10:派活#2');
  } finally {
    db.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
  }
});

test('ETag conditional caching handles gh api -i 200 and 304 exit code 1 cleanly', async () => {
  const tmpData = makeTempDir('gw-etag-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { ghApiRequest } = await import('../src/shared/github-client.mjs');
  const db = openDatabase();

  let callCount = 0;
  const mockGhRunner = async (_bin, args) => {
    callCount += 1;
    if (callCount === 1) {
      return {
        stdout: [
          'HTTP/2.0 200 OK\r',
          'ETag: W/"abc-123"\r',
          'Content-Type: application/json\r',
          '\r',
          JSON.stringify([{ number: 7, title: 'ETag test' }]),
        ].join('\n'),
        stderr: '',
      };
    }
    assert.ok(args.includes('If-None-Match: W/"abc-123"'), 'Second request must send If-None-Match');
    const err = new Error('gh exited with 1');
    err.code = 1;
    err.stdout = 'HTTP/2.0 304 Not Modified\r\nETag: "abc-123"\r\n\r\n';
    err.stderr = 'gh: HTTP 304';
    throw err;
  };

  try {
    const res1 = await ghApiRequest(db, 'repos/acme/app/issues?state=open', { runnerFn: mockGhRunner });
    assert.equal(res1.notModified, false);
    assert.equal(res1.etag, 'W/"abc-123"');
    assert.equal(res1.data[0].number, 7);

    const res2 = await ghApiRequest(db, 'repos/acme/app/issues?state=open', { runnerFn: mockGhRunner });
    assert.equal(res2.notModified, true);
    assert.equal(res2.fromCache, true);
    assert.equal(res2.data[0].number, 7);
  } finally {
    db.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
  }
});

test('Route modes normalize legacy per-issue to active-pane, support per-project & notify-only, enforce atomic claim, and never spawn new conversations', async () => {
  const tmpData = makeTempDir('gw-dispatch-');
  const mockBin = path.join(tmpData, 'mock-agentapi.mjs');
  const callsLog = path.join(tmpData, 'agentapi-calls.jsonl');
  const pwnMarker = path.join(tmpData, 'pwned');

  fs.writeFileSync(
    mockBin,
    `#!/usr/bin/env node
import fs from 'node:fs';
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify(argv) + '\\n');
console.log('ok');
`,
    { mode: 0o755 }
  );

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  process.env.GITHUB_WAKEUP_AGENTAPI_BIN = mockBin;
  process.env.GITHUB_WAKEUP_DISABLE_OSASCRIPT = '1';

  const { normalizeProject } = await import('../src/shared/config.mjs');
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { dispatchWakeupEvent } = await import('../src/shared/dispatcher.mjs');
  const db = openDatabase();

  try {
    const defaultProj = normalizeProject({ repo: 'acme/app' });
    assert.equal(defaultProj.routeMode, 'active-pane');
    assert.equal(defaultProj.watchMentions, true);
    assert.equal(defaultProj.watchPinnedComments, false);

    const migratedProj = normalizeProject({ repo: 'acme/legacy', routeMode: 'per-issue' });
    assert.equal(migratedProj.routeMode, 'active-pane');

    const proj = {
      id: 'acme-app',
      repo: 'acme/app',
      alias: '核心服务',
      agentId: 'dev-bot',
      routeMode: 'active-pane',
      projectConversationId: 'conv-fixed-project-999',
      model: 'pro',
      cooldownSec: 0,
    };

    const sess = {
      session_key: 'acme/app#42',
      project_id: 'acme-app',
      repo: 'acme/app',
      number: 42,
      kind: 'issue',
      title: `Fix $(touch ${pwnMarker}) bug`,
      html_url: 'https://github.com/acme/app/issues/42',
      last_preview: 'Need fix',
      muted: false,
      route_mode_override: '',
    };
    db.upsertSessions([sess]);

    // 1. Default active-pane -> queues pending_pane & atomic claim
    const d1 = await dispatchWakeupEvent(db, { notifyDesktop: false }, {
      project: proj,
      session: sess,
      action: '派活',
      matchedRule: 'label:叫醒:dev-bot',
      eventKey: 'evt-1',
    });
    assert.equal(d1.triggered, true);
    assert.equal(d1.routeMode, 'active-pane');
    assert.equal(d1.status, 'pending_pane');
    assert.equal(db.claimPendingPaneWakeup('evt-1', 'pane-A'), true);
    assert.equal(db.claimPendingPaneWakeup('evt-1', 'pane-B'), false, 'Only one pane may claim event');

    // Duplicate eventKey must be atomically blocked
    const dup = await dispatchWakeupEvent(db, { notifyDesktop: false }, {
      project: proj,
      session: sess,
      action: '派活',
      matchedRule: 'label:叫醒:dev-bot',
      eventKey: 'evt-1',
    });
    assert.equal(dup.triggered, false);
    assert.equal(dup.reason, 'already_processed');

    // 2. Legacy routeModeOverride='per-issue' normalizes safely to active-pane and never calls agentapi
    const d2 = await dispatchWakeupEvent(db, { notifyDesktop: false }, {
      project: proj,
      session: sess,
      action: '派活',
      matchedRule: 'manual',
      eventKey: 'evt-2',
      routeModeOverride: 'per-issue',
    });
    assert.equal(d2.triggered, true);
    assert.equal(d2.routeMode, 'active-pane');
    assert.equal(d2.status, 'pending_pane');

    // 3. per-project -> sends via send-message --as-user to projectConversationId
    const d3 = await dispatchWakeupEvent(db, { notifyDesktop: false }, {
      project: { ...proj, routeMode: 'per-project' },
      session: sess,
      action: '评审',
      matchedRule: 'manual',
      eventKey: 'evt-3',
    });
    assert.equal(d3.triggered, true);
    assert.equal(d3.routeMode, 'per-project');
    assert.equal(d3.conversationId, 'conv-fixed-project-999');
    assert.equal(fs.existsSync(pwnMarker), false, 'Shell metacharacters must never execute');

    // 4. notify-only -> notifies without calling agentapi
    let notifiedTitle = '';
    const d4 = await dispatchWakeupEvent(db, { notifyDesktop: true }, {
      project: { ...proj, routeMode: 'notify-only' },
      session: sess,
      action: 'CI 失败',
      matchedRule: 'workflow',
      eventKey: 'evt-4',
      notifyFn: async (title) => { notifiedTitle = title; return true; },
    });
    assert.equal(d4.triggered, true);
    assert.equal(d4.status, 'notified');
    assert.ok(notifiedTitle.includes('#42'));

    const calls = fs.readFileSync(callsLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 4), ['send-message', '--as-user', '--model=pro', 'conv-fixed-project-999']);
  } finally {
    db.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    delete process.env.GITHUB_WAKEUP_AGENTAPI_BIN;
    delete process.env.GITHUB_WAKEUP_DISABLE_OSASCRIPT;
  }
});

test('Sync & Heartbeat: baseline seeded, delivery marker dedup, heartbeat respects disabled default and PATCHes cleanly', async () => {
  const tmpData = makeTempDir('gw-sync-hb-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { syncAndDispatchProject } = await import('../src/shared/sync-engine.mjs');
  const { maintainProjectHeartbeat } = await import('../src/shared/github-client.mjs');
  const db = openDatabase();

  const patchBodies = [];
  const mockRunner = async (_bin, args, opts) => {
    const endpoint = args[args.length - 1];
    if (args.includes('PATCH')) {
      const payload = JSON.parse(opts.input);
      patchBodies.push(payload.body);
      return {
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify({ id: 7777, body: payload.body })}`,
        stderr: '',
      };
    }
    if (endpoint.includes('/issues?state=open')) {
      return {
        stdout: `HTTP/2.0 200 OK\r\nETag: "open-v1"\r\n\r\n${JSON.stringify([
          {
            number: 88,
            title: 'Inbox PR',
            body: 'Dispatch box',
            state: 'open',
            pull_request: {},
            user: { login: 'owner' },
            html_url: 'https://github.com/acme/demo/pull/88',
            labels: [{ name: '叫醒:bot1' }],
            updated_at: '2026-12-07T03:00:00Z',
          },
        ])}`,
        stderr: '',
      };
    }
    if (endpoint.includes('/issues/88/comments')) {
      return {
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify([
          {
            id: 501,
            user: { login: 'github-actions[bot]', type: 'Bot' },
            body: '<!-- wake:bot1:deliv-501 -->\nWake trace',
            html_url: 'https://github.com/acme/demo/pull/88#issuecomment-501',
            created_at: '2026-12-07T03:01:00Z',
          },
        ])}`,
        stderr: '',
      };
    }
    return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
  };

  try {
    const proj = {
      id: 'acme-demo',
      repo: 'acme/demo',
      alias: 'DemoRepo',
      agentId: 'bot1',
      enabled: true,
      routeMode: 'notify-only',
      baselineOnlyOnFirstSync: true,
      prInboxNumber: 88,
      heartbeatEnabled: false,
      heartbeatIssue: 10,
      heartbeatEveryMin: 60,
      inheritedBeatCommentId: 7777,
    };

    const res = await syncAndDispatchProject(db, { wakeupEnabled: true, notifyDesktop: false }, proj, {
      selfLogin: 'yuec',
      syncClosed: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(res.labelResult.isBaseline, true);
    assert.equal(res.dispatched.length, 0, 'First baseline sync must NOT dispatch storm');

    // Heartbeat disabled by default
    const hbOff = await maintainProjectHeartbeat(db, proj, 1, { force: true, clientOpts: { runnerFn: mockRunner } });
    assert.equal(hbOff.updated, false);
    assert.equal(patchBodies.length, 0);

    // When explicitly enabled, PATCHes existing comment without 【】
    const hbOn = await maintainProjectHeartbeat(
      db,
      { ...proj, heartbeatEnabled: true },
      1,
      { force: true, clientOpts: { runnerFn: mockRunner } }
    );
    assert.equal(hbOn.updated, true);
    assert.equal(patchBodies.length, 1);
    assert.equal(patchBodies[0].includes('【'), false);
    assert.equal(patchBodies[0].includes('】'), false);
  } finally {
    db.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
  }
});

test('Read-only wake-agent import preview & apply preserves original files and disables heartbeat by default', async () => {
  const tmpData = makeTempDir('gw-import-data-');
  const tmpLegacy = makeTempDir('gw-legacy-home-');
  const legacyCfg = {
    id: 'mock-ai',
    repo: 'acme/legacy-repo',
    cwd: '/tmp/legacy-repo',
    every: 5,
    cmd: null,
    heartbeat: 442,
    heartbeatEvery: 60,
  };
  const legacyState = {
    handled: { '12:派活': '2026-12-07T02:00:00Z' },
    beatComment: 99887766,
    beatAt: '2026-12-07T02:00:00Z',
  };
  fs.writeFileSync(path.join(tmpLegacy, 'mock-ai.json'), JSON.stringify(legacyCfg));
  fs.writeFileSync(path.join(tmpLegacy, 'mock-ai.state.json'), JSON.stringify(legacyState));

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  process.env.WAKE_AGENT_HOME = tmpLegacy;

  const { openDatabase } = await import('../src/shared/db.mjs');
  const { previewWakeAgentImport, applyWakeAgentImport } = await import('../src/shared/config.mjs');
  const db = openDatabase();

  try {
    const preview = previewWakeAgentImport('mock-ai');
    assert.equal(preview.found, true);
    assert.equal(preview.legacyState.beatComment, 99887766);
    assert.equal(preview.suggestedProject.heartbeatEnabled, false);

    const applied = applyWakeAgentImport(db, 'mock-ai');
    assert.equal(applied.imported, true);
    assert.equal(applied.project.repo, 'acme/legacy-repo');
    assert.equal(applied.project.heartbeatEnabled, false);
    const hbState = db.getKv(`heartbeat_state:${applied.project.id}`, null);
    assert.equal(hbState.beatCommentId, 99887766);

    // Original files untouched
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(tmpLegacy, 'mock-ai.json'), 'utf8')).id,
      'mock-ai'
    );
  } finally {
    db.close();
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpLegacy, { recursive: true, force: true });
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    delete process.env.WAKE_AGENT_HOME;
  }
});

test('MCP stdio server exposes all 13 tools, UI resource, dryRun guards, config/search, and clean stdout', async () => {
  const tmpData = makeTempDir('gw-mcp-');
  const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rpc = createJsonRpcClient(child);

  try {
    const initRes = await rpc.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
        },
      },
      clientInfo: { name: 'gw-test', version: '1.0.0' },
    });
    assert.ok(initRes.capabilities?.tools);
    assert.ok(initRes.capabilities?.resources);
    rpc.notify('notifications/initialized', {});

    const toolsList = await rpc.request('tools/list', {});
    const expectedModelTools = [
      'open_github_wakeup',
      'gh_wakeup_list_projects',
      'gh_wakeup_upsert_project',
      'gh_wakeup_remove_project',
      'gh_wakeup_list_sessions',
      'gh_wakeup_read_session',
      'gh_wakeup_mark_session',
      'gh_wakeup_reply',
      'gh_wakeup_sync_now',
      'gh_wakeup_trigger_issue',
      'gh_wakeup_status',
      'gh_wakeup_workflow_template',
      'gh_wakeup_update_config',
    ];
    for (const name of expectedModelTools) {
      assert.ok(toolsList.tools.some((t) => t.name === name), `Tool ${name} must exist`);
    }

    const openTool = toolsList.tools.find((t) => t.name === 'open_github_wakeup');
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://github-wakeup/app.html');
    assert.deepEqual(
      openTool._meta?.['com.google.antigravity/ui']?.entrypoints.map((e) => e.type),
      ['aux_pane', 'global']
    );

    const uiRes = await rpc.request('resources/read', { uri: 'ui://github-wakeup/app.html' });
    assert.equal(uiRes.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(uiRes.contents[0].text.includes('GitHub Wakeup'));

    // Demo bootstrap
    const openRes = await rpc.request('tools/call', { name: 'open_github_wakeup', arguments: {} });
    assert.equal(openRes.structuredContent.projects.length, 2);
    assert.equal(openRes.structuredContent.sessions.length, 5);

    // List, read, and mark sessions + status check
    const listRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_list_sessions',
      arguments: { filter: 'pending' },
    });
    assert.ok(listRes.structuredContent.sessions.length >= 2);

    const readRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_read_session',
      arguments: { repo: 'acme-cloud/billing-engine', number: 128 },
    });
    assert.equal(readRes.structuredContent.session.number, 128);
    assert.ok(readRes.structuredContent.timeline.length >= 2);

    const markRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_mark_session',
      arguments: {
        sessionKey: 'acme-cloud/billing-engine#134',
        markRead: true,
        pinned: true,
        bindConversationId: 'manual-bound-conv-99',
      },
    });
    assert.equal(markRes.structuredContent.session.unread_count, 0);
    assert.equal(markRes.structuredContent.session.pinned, true);
    assert.equal(markRes.structuredContent.session.bound_conversation_id, 'manual-bound-conv-99');

    const statusRes = await rpc.request('tools/call', { name: 'gh_wakeup_status', arguments: {} });
    assert.ok(statusRes.structuredContent.agentApi.bin);
    assert.equal(statusRes.structuredContent.wakeupEnabled, false);

    // Global config update & app_search_sessions timeline search
    const cfgUpRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_update_config',
      arguments: { wakeupEnabled: true, autoRegisterWorkspace: false, defaultAgentId: 'custom-ai' },
    });
    assert.equal(cfgUpRes.structuredContent.config.wakeupEnabled, true);
    assert.equal(cfgUpRes.structuredContent.config.autoRegisterWorkspace, false);
    assert.equal(cfgUpRes.structuredContent.config.defaultAgentId, 'custom-ai');

    const cfgResetRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_update_config',
      arguments: { wakeupEnabled: false, autoRegisterWorkspace: true, defaultAgentId: '' },
    });
    assert.equal(cfgResetRes.structuredContent.config.wakeupEnabled, false);

    const searchRes = await rpc.request('tools/call', {
      name: 'app_search_sessions',
      arguments: { query: 'IEEE754' },
    });
    assert.ok(
      searchRes.structuredContent.sessions.some((s) => s.session_key === 'acme-cloud/billing-engine#134'),
      'app_search_sessions must match text inside timeline_events.body'
    );

    // DryRun reply & trigger
    const replyDry = await rpc.request('tools/call', {
      name: 'gh_wakeup_reply',
      arguments: { sessionKey: 'acme-cloud/billing-engine#128', body: 'Dry run test', dryRun: true },
    });
    assert.equal(replyDry.structuredContent.dryRun, true);
    assert.equal(replyDry.structuredContent.posted, false);

    const trigDry = await rpc.request('tools/call', {
      name: 'gh_wakeup_trigger_issue',
      arguments: { sessionKey: 'acme-cloud/billing-engine#128', dryRun: true },
    });
    assert.equal(trigDry.structuredContent.dryRun, true);
    assert.ok(trigDry.structuredContent.prompt.includes('ref: repo=acme-cloud/billing-engine number=128'));

    // Workflow template
    const tplRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_workflow_template',
      arguments: { agentId: 'test-ai' },
    });
    assert.ok(tplRes.structuredContent.yaml.includes('name: Agent Wake'));

    // Project upsert & remove
    const upRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_upsert_project',
      arguments: { repo: 'acme/new-service', alias: 'NewSvc', agentId: 'dev-ai' },
    });
    assert.equal(upRes.structuredContent.project.repo, 'acme/new-service');
    assert.equal(upRes.structuredContent.project.heartbeatEnabled, false);

    const rmRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_remove_project',
      arguments: { projectId: upRes.structuredContent.project.id },
    });
    assert.equal(rmRes.structuredContent.removed.repo, 'acme/new-service');

    assert.deepEqual(rpc.nonJsonStdout, [], 'MCP server must not pollute stdout');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Sidecar boots in Demo mode, writes SQLite heartbeat, and shuts down cleanly on SIGTERM', async () => {
  const tmpData = makeTempDir('gw-sidecar-');
  const sidecarPath = path.join(PLUGIN_ROOT, 'src', 'sidecar', 'poller-sidecar.mjs');
  const child = spawn(process.execPath, [sidecarPath], {
    env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');

  try {
    let hb = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 200));
      if (fs.existsSync(path.join(tmpData, 'github-wakeup.db'))) {
        const db = openDatabase();
        hb = db.getKv('sidecar_heartbeat', null);
        db.close();
        if (hb && hb.pid === child.pid) break;
      }
    }
    assert.ok(hb, 'sidecar_heartbeat must be persisted');
    assert.equal(hb.pid, child.pid);
    assert.equal(hb.mode, 'demo');
    assert.equal(hb.wakeupEnabled, false);
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});


test('SQLite WAL concurrent connections, delivery marker deduplication, and workflow failure/recovery', async () => {
  const tmpData = makeTempDir('gw-wal-wf-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { syncAndDispatchProject } = await import('../src/shared/sync-engine.mjs');

  const db1 = openDatabase();
  const db2 = openDatabase();

  let pass = 0;
  const mockRunner = async (_bin, args) => {
    const endpoint = args[args.length - 1];
    if (endpoint.includes('/issues?state=open')) {
      return {
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify([
          {
            number: 90,
            title: 'CI PR',
            body: 'Check workflow',
            state: 'open',
            pull_request: {},
            user: { login: 'dev' },
            html_url: 'https://github.com/acme/wal/pull/90',
            labels: [],
            updated_at: `2026-12-07T04:0${pass}:00Z`,
          },
        ])}`,
        stderr: '',
      };
    }
    if (endpoint.includes('/issues/90/comments')) {
      const comments = pass >= 2 ? [
        {
          id: 901,
          user: { login: 'github-actions[bot]', type: 'Bot' },
          body: '<!-- wake:bot1:deliv-unique-901 -->\nTriggered once',
          created_at: '2026-12-07T04:02:00Z',
        },
        {
          id: 902,
          user: { login: 'github-actions[bot]', type: 'Bot' },
          body: '<!-- wake:bot1:deliv-unique-901 -->\nDuplicate delivery marker',
          created_at: '2026-12-07T04:02:05Z',
        },
      ] : [];
      return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(comments)}`, stderr: '' };
    }
    if (endpoint.includes('/actions/runs')) {
      const conclusion = pass === 1 ? 'success' : pass === 2 ? 'failure' : 'success';
      return {
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify({
          workflow_runs: [
            {
              id: 1000 + pass,
              workflow_id: 55,
              name: 'CI',
              head_branch: 'feat/x',
              status: 'completed',
              conclusion,
              pull_requests: [{ number: 90 }],
              html_url: `https://github.com/acme/wal/actions/runs/${1000 + pass}`,
              updated_at: `2026-12-07T04:0${pass}:00Z`,
            },
          ],
        })}`,
        stderr: '',
      };
    }
    return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
  };

  try {
    // Verify WAL concurrent reads/writes
    db1.upsertSessions([{ session_key: 'acme/wal#1', project_id: 'wal', repo: 'acme/wal', number: 1, kind: 'issue', title: 'WAL', state: 'open', last_event_at: 1000 }]);
    assert.equal(db2.getSession('acme/wal#1').title, 'WAL');

    const proj = {
      id: 'acme-wal',
      repo: 'acme/wal',
      alias: 'WAL',
      agentId: 'bot1',
      enabled: true,
      routeMode: 'notify-only',
      cooldownSec: 0,
      baselineOnlyOnFirstSync: true,
      watchWorkflows: true,
      heartbeatEnabled: false,
    };

    // Pass 1: baseline seeded (no wakeup dispatched)
    pass = 1;
    const r1 = await syncAndDispatchProject(db1, { wakeupEnabled: true, notifyDesktop: false }, proj, {
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r1.dispatched.length, 0);

    // Pass 2: duplicate delivery marker triggers only once + workflow failure triggers once
    pass = 2;
    const r2 = await syncAndDispatchProject(db1, { wakeupEnabled: true, notifyDesktop: false }, proj, {
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: mockRunner },
    });
    const triggered2 = r2.dispatched.filter((d) => d.triggered);
    assert.equal(triggered2.length, 2, 'Should trigger 1 for unique delivery marker and 1 for CI failure');

    // Pass 3: workflow recovery triggers once
    pass = 3;
    const r3 = await syncAndDispatchProject(db1, { wakeupEnabled: true, notifyDesktop: false }, proj, {
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r3.workflowTriggers.length, 1);
    assert.equal(r3.workflowTriggers[0].action, 'CI 恢复');
  } finally {
    db1.close();
    db2.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Two-level wakeupEnabled switch: default false pauses dispatch while keeping pending_wakeup, per-project false overrides global true, env override works', async () => {
  const tmpData = makeTempDir('gw-wakeup-switch-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { loadConfig } = await import('../src/shared/config.mjs');
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { syncAndDispatchProject } = await import('../src/shared/sync-engine.mjs');
  const db = openDatabase();

  const mockRunner = async (_bin, args) => {
    const endpoint = args[args.length - 1];
    if (endpoint.includes('/issues?state=open')) {
      return {
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify([
          {
            number: 55,
            title: 'Paused switch check',
            body: 'Should mark pending without dispatching',
            state: 'open',
            user: { login: 'dev' },
            html_url: 'https://github.com/acme/switch/issues/55',
            labels: [{ name: '叫醒:bot-x' }],
            updated_at: '2026-12-07T06:00:00Z',
          },
        ])}`,
        stderr: '',
      };
    }
    return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
  };

  try {
    const defaultCfg = loadConfig();
    assert.equal(defaultCfg.wakeupEnabled, false);
    assert.equal(defaultCfg.autoRegisterWorkspace, true);

    process.env.GITHUB_WAKEUP_ENABLED = 'true';
    assert.equal(loadConfig().wakeupEnabled, true);
    delete process.env.GITHUB_WAKEUP_ENABLED;

    const proj = {
      id: 'acme-switch',
      repo: 'acme/switch',
      alias: 'SwitchRepo',
      agentId: 'bot-x',
      enabled: true,
      wakeupEnabled: true,
      routeMode: 'notify-only',
      cooldownSec: 0,
      baselineOnlyOnFirstSync: false,
      heartbeatEnabled: false,
    };

    // 1. Global wakeupEnabled=false -> skip auto dispatch, keep pending_wakeup=true
    const resPaused = await syncAndDispatchProject(db, { wakeupEnabled: false, notifyDesktop: false }, proj, {
      syncClosed: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(resPaused.autoWakeActive, false);
    assert.equal(resPaused.dispatched.length, 0);
    assert.ok(resPaused.skippedPaused >= 1);
    assert.equal(db.getSession('acme/switch#55').pending_wakeup, true);

    // 2. Global wakeupEnabled=true, project wakeupEnabled=false -> still skipped
    const resProjPaused = await syncAndDispatchProject(
      db,
      { wakeupEnabled: true, notifyDesktop: false },
      { ...proj, wakeupEnabled: false },
      {
        syncClosed: false,
        force: true,
        clientOpts: { runnerFn: mockRunner },
      }
    );
    assert.equal(resProjPaused.autoWakeActive, false);
    assert.equal(resProjPaused.dispatched.length, 0);
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_ENABLED;
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Workspace auto-detection (read-only): direct & nested git repos, SSH/HTTPS remotes, ignores non-GitHub & unsafe dirs, respects dismissedAutoRepos', async () => {
  const tmpData = makeTempDir('gw-ws-data-');
  const tmpWs = makeTempDir('gw-ws-roots-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;

  function initTempGitRepo(dir, remoteUrl) {
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', remoteUrl], { cwd: dir, stdio: 'ignore' });
  }

  const directRepo = path.join(tmpWs, 'direct-ssh-repo');
  const parentDir = path.join(tmpWs, 'parent-group');
  const nestedHttpsRepo = path.join(parentDir, 'nested-https-repo');
  const nonGhRepo = path.join(parentDir, 'internal-gitlab');
  initTempGitRepo(directRepo, 'git@github.com:org-a/repo-one.git');
  initTempGitRepo(nestedHttpsRepo, 'https://github.com/org-b/repo-two.git');
  initTempGitRepo(nonGhRepo, 'https://gitlab.example.com/team/internal.git');

  const { openDatabase } = await import('../src/shared/db.mjs');
  const { loadConfig, removeProjectConfig, upsertProjectConfig } = await import('../src/shared/config.mjs');
  const { detectGitReposInPaths, ensureWorkspaceProjectsRegistered, inspectGitRepo, isSafeScanDir } = await import(
    '../src/shared/workspace.mjs'
  );
  const db = openDatabase();

  try {
    assert.equal(isSafeScanDir('/'), false);
    assert.equal(isSafeScanDir(os.homedir()), false);
    assert.equal(isSafeScanDir(directRepo), true);
    assert.equal(inspectGitRepo(nonGhRepo), null);

    const detected = detectGitReposInPaths([directRepo, parentDir]);
    assert.deepEqual(
      detected.map((d) => d.repo).sort(),
      ['org-a/repo-one', 'org-b/repo-two']
    );

    const reg1 = ensureWorkspaceProjectsRegistered(db, [directRepo, parentDir], { conversationId: 'conv-ws-1' });
    assert.equal(reg1.registeredProjects.length, 2);
    for (const proj of reg1.registeredProjects) {
      assert.equal(proj.autoDetected, true);
      assert.equal(proj.routeMode, 'active-pane');
      assert.equal(proj.watchMentions, true);
      assert.equal(proj.watchPinnedComments, false);
      assert.equal(proj.heartbeatEnabled, false);
      assert.equal(proj.baselineOnlyOnFirstSync, true);
      assert.equal(proj.wakeupEnabled, true);
      assert.equal(proj.sourceConversationId, 'conv-ws-1');
    }

    // Dismissing an auto-detected repo prevents automatic re-registration unless forced or manually added
    const oneProj = loadConfig().projects.find((p) => p.repo === 'org-a/repo-one');
    removeProjectConfig(oneProj.id, { rememberDismiss: true });
    assert.ok(loadConfig().dismissedAutoRepos.includes('org-a/repo-one'));

    const reg2 = ensureWorkspaceProjectsRegistered(db, [directRepo], { conversationId: 'conv-ws-2' });
    assert.equal(reg2.registeredProjects.length, 0);
    assert.equal(loadConfig().projects.some((p) => p.repo === 'org-a/repo-one'), false);

    // force: true overrides dismissal and re-registers
    const regForced = ensureWorkspaceProjectsRegistered(db, [directRepo], {
      conversationId: 'conv-ws-2',
      force: true,
    });
    assert.equal(regForced.registeredProjects.length, 1);
    assert.equal(loadConfig().dismissedAutoRepos.includes('org-a/repo-one'), false);

    // Manual upsert also clears dismissedAutoRepos
    removeProjectConfig(regForced.registeredProjects[0].id, { rememberDismiss: true });
    assert.ok(loadConfig().dismissedAutoRepos.includes('org-a/repo-one'));
    const manual = upsertProjectConfig({ repo: 'org-a/repo-one', alias: 'ManualOne' });
    assert.equal(manual.project.autoDetected, false);
    assert.equal(loadConfig().dismissedAutoRepos.includes('org-a/repo-one'), false);
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpWs, { recursive: true, force: true });
  }
});

test('Hook scripts/workspace-hook.mjs registers temp git repo read-only and writes active_workspace_context', async () => {
  const tmpData = makeTempDir('gw-hook-data-');
  const tmpRepo = makeTempDir('gw-hook-repo-');
  execFileSync('git', ['init'], { cwd: tmpRepo, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/hook-org/hook-app.git'], {
    cwd: tmpRepo,
    stdio: 'ignore',
  });
  const gitStatusBefore = execFileSync('git', ['status', '--porcelain'], { cwd: tmpRepo, encoding: 'utf8' });

  const hookPath = path.join(PLUGIN_ROOT, 'scripts', 'workspace-hook.mjs');
  const hookRes = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [hookPath], {
      env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      stdout += d;
    });
    child.stderr.on('data', (d) => {
      stderr += d;
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(
      JSON.stringify({
        conversationId: 'conv-hook-1',
        workspacePaths: [tmpRepo],
        cwd: tmpRepo,
      })
    );
  });

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { loadConfig } = await import('../src/shared/config.mjs');
  const db = openDatabase();

  try {
    assert.equal(hookRes.code, 0, `Hook failed with stderr: ${hookRes.stderr}`);
    assert.equal(hookRes.stdout.trim(), '{}');

    const ctx = db.getKv('active_workspace_context', null);
    assert.ok(ctx);
    assert.equal(ctx.conversationId, 'conv-hook-1');
    assert.equal(ctx.detectedRepos[0].repo, 'hook-org/hook-app');

    const cfg = loadConfig();
    const regProj = cfg.projects.find((p) => p.repo === 'hook-org/hook-app');
    assert.ok(regProj);
    assert.equal(regProj.autoDetected, true);
    assert.equal(regProj.heartbeatEnabled, false);
    assert.equal(regProj.sourceConversationId, 'conv-hook-1');

    const gitStatusAfter = execFileSync('git', ['status', '--porcelain'], { cwd: tmpRepo, encoding: 'utf8' });
    assert.equal(gitStatusAfter, gitStatusBefore, 'Hook must remain strictly read-only on target repo');
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('Demo safety: dispatchWakeupEvent on source=demo simulates routes without calling agentapi', async () => {
  const tmpData = makeTempDir('gw-demo-safe-');
  const mockBin = path.join(tmpData, 'mock-agentapi.mjs');
  const callsLog = path.join(tmpData, 'agentapi-calls.jsonl');
  fs.writeFileSync(
    mockBin,
    `#!/usr/bin/env node
import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');
console.log('{}');
`,
    { mode: 0o755 }
  );

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  process.env.GITHUB_WAKEUP_AGENTAPI_BIN = mockBin;
  process.env.GITHUB_WAKEUP_DISABLE_OSASCRIPT = '1';

  const { openDatabase } = await import('../src/shared/db.mjs');
  const { dispatchWakeupEvent } = await import('../src/shared/dispatcher.mjs');
  const db = openDatabase();

  try {
    const demoSess = {
      session_key: 'acme-cloud/billing-engine#128',
      project_id: 'demo-billing-engine',
      repo: 'acme-cloud/billing-engine',
      number: 128,
      kind: 'issue',
      title: 'Demo issue safety',
      html_url: 'https://github.com/acme-cloud/billing-engine/issues/128',
      last_preview: 'Demo',
      source: 'demo',
    };
    db.upsertSessions([demoSess]);

    for (const [idx, routeMode] of ['active-pane', 'per-project', 'notify-only', 'per-issue'].entries()) {
      const res = await dispatchWakeupEvent(db, { notifyDesktop: false }, {
        project: {
          id: 'demo-billing-engine',
          repo: 'acme-cloud/billing-engine',
          alias: 'DemoBilling',
          agentId: 'dev-bot',
          routeMode,
          projectConversationId: 'demo-project-conv',
          cooldownSec: 0,
        },
        session: demoSess,
        action: '派活',
        matchedRule: 'manual',
        eventKey: `demo-safe-${idx}`,
      });
      assert.equal(res.triggered, true);
      assert.equal(res.simulated, true);
      assert.notEqual(res.status, 'pending_pane');
    }
    assert.equal(fs.existsSync(callsLog), false, 'Demo sessions must never invoke agentapi');
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    delete process.env.GITHUB_WAKEUP_AGENTAPI_BIN;
    delete process.env.GITHUB_WAKEUP_DISABLE_OSASCRIPT;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('UI helpers: parseMessageIdentity detects multi-agent sender/recipient/intent & strips HTML noise without leaking raw tags', async () => {
  const { parseMessageIdentity, stripHtmlAndMarkdownToPlain } = await import(
    '../src/ui/message-parser.mjs'
  );
  const { preprocessGithubHtml, splitDetailsBlocks } = await import('../src/ui/markdown.mjs');

  const id1 = parseMessageIdentity({
    authorLogin: 'teammate',
    body: '【总控】【致 sk-ai】请评审：轻量工作流合成一条。\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_',
    projectAgentId: 'yuec-ai',
  });
  assert.equal(id1.displayName, '总控');
  assert.equal(id1.recipient, 'sk-ai');
  assert.equal(id1.viaAccount, 'teammate');
  assert.equal(id1.isMine, false);
  assert.equal(id1.cleanBody, '请评审：轻量工作流合成一条。');
  assert.deepEqual(id1.attribution, { label: 'Claude Code', url: 'https://claude.ai/code' });

  const id2 = parseMessageIdentity({
    authorLogin: 'yuec',
    isSelf: true,
    projectAgentId: 'yuec-ai',
    body: '【yuec-ai → 评审-线程】【进度】已修复',
  });
  assert.equal(id2.displayName, 'yuec-ai');
  assert.equal(id2.recipient, '评审-线程');
  assert.equal(id2.intent, '进度');
  assert.equal(id2.intentTone, 'info');
  assert.equal(id2.isMine, true);
  assert.equal(id2.cleanBody, '已修复');

  const id3 = parseMessageIdentity({
    authorLogin: 'teammate',
    body: '【认领】【sk-ai】接手 #514',
  });
  assert.equal(id3.displayName, 'sk-ai');
  assert.equal(id3.intent, '认领');
  assert.equal(id3.cleanBody, '接手 #514');

  const id4 = parseMessageIdentity({
    authorLogin: 'teammate',
    body: '【评审-线程】【批准】PR #571',
  });
  assert.equal(id4.displayName, '评审-线程');
  assert.equal(id4.intent, '批准');
  assert.equal(id4.intentTone, 'ok');
  assert.equal(id4.cleanBody, 'PR #571');

  const id5 = parseMessageIdentity({
    authorLogin: 'github-actions[bot]',
    isBot: true,
    body: '<!-- escalated:123 -->\n【bot】#515 求助 30 分钟没人回',
  });
  assert.equal(id5.isBotMessage, true);
  assert.equal(id5.displayName, 'github-actions');
  assert.equal(id5.botSeverity, 'warn');
  assert.equal(id5.hiddenLeadingComments.length, 1);

  for (const [login, expectedName] of [
    ['semanticdiff-com[bot]', 'semanticdiff'],
    ['chatgpt-codex-connector[bot]', 'codex'],
    ['coderabbitai[bot]', 'coderabbit'],
    ['github-actions[bot]', 'github-actions'],
  ]) {
    const bot = parseMessageIdentity({ authorLogin: login, body: 'ok' });
    assert.equal(bot.isBotMessage, true);
    assert.equal(bot.displayName, expectedName);
  }

  const sdRaw =
    'Review changes with &nbsp;<a href="https://app.semanticdiff.com/gh/a/b/pull/1/changes"><picture><source media="(prefers-color-scheme: dark)" srcset="x"><img src="y" alt="SemanticDiff"></picture></a>';
  const sdMd = preprocessGithubHtml(sdRaw);
  assert.equal(sdMd.includes('<picture>'), false);
  assert.equal(sdMd.includes('&nbsp;'), false);
  assert.ok(sdMd.includes('[SemanticDiff](https://app.semanticdiff.com/gh/a/b/pull/1/changes)'));
  const sdPlain = stripHtmlAndMarkdownToPlain(sdRaw, 100);
  assert.equal(sdPlain, 'Review changes with SemanticDiff');

  const codexRaw =
    '<details>\n<summary><strong>Codex Review Summary</strong>: ❌ Failed</summary>\n| Status | Commit |\n|---|---|\n| ❌ Failed <relative-time datetime="2026-12-07T05:54:15.117699Z">2026-12-07</relative-time><br/>Body | 0032c68 |\n</details>';
  const detSegs = splitDetailsBlocks(codexRaw);
  assert.equal(detSegs.length, 1);
  assert.equal(detSegs[0].type, 'details');
  assert.ok(detSegs[0].summary.includes('Codex Review Summary'));
  const detClean = preprocessGithubHtml(detSegs[0].body);
  assert.equal(detClean.includes('<relative-time'), false);
  assert.equal(detClean.includes('<br'), false);

  const codeSample = '```html\n<div>raw</div>\n<details><summary>x</summary>y</details>\n```';
  assert.equal(preprocessGithubHtml(codeSample), codeSample);
  const codeSegs = splitDetailsBlocks(codeSample);
  assert.equal(codeSegs.length, 1);
  assert.equal(codeSegs[0].type, 'markdown');
});

test('Full-repo @mention wakeup: covers Chinese text, quote/code exclusion, multi-account gh auth, body/comment/inline/review, closed/uncached issues, edits, self-loop guard, and baseline anti-storm', async () => {
  const tmpData = makeTempDir('gw-mentions-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { hasAtMention, matchMentionHandle } = await import('../src/shared/protocol.mjs');
  const { checkGhAuth } = await import('../src/shared/github-client.mjs');
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { syncAndDispatchProject } = await import('../src/shared/sync-engine.mjs');

  assert.equal(hasAtMention('请@yuec看一下', 'yuec'), true);
  assert.equal(hasAtMention('**@yuec** (@yuec)', 'yuec'), true);
  assert.equal(hasAtMention('@YUEC 帮忙看下', 'yuec'), true);
  assert.equal(hasAtMention('@yuec/sk 请确认', 'yuec'), true);
  assert.equal(hasAtMention('@yuec-ai 请处理', 'yuec'), false);
  assert.equal(hasAtMention('@yuec2 请处理', 'yuec'), false);
  assert.equal(hasAtMention('foo@yuec bar', 'yuec'), false);
  assert.equal(hasAtMention('user@yuec.com', 'yuec'), false);
  assert.equal(hasAtMention('用 `@yuec` 测试一下', 'yuec'), false);
  assert.equal(hasAtMention('```\n@yuec\n```', 'yuec'), false);
  assert.equal(hasAtMention('<!-- @yuec -->\n正文', 'yuec'), false);
  assert.equal(hasAtMention('> @yuec：\n> 引用原文', 'yuec'), false);
  assert.equal(hasAtMention('> @yuec：\n> 引用原文\n\n@yuec 收到请看下', 'yuec'), true);
  assert.equal(matchMentionHandle('请@yuec-ai 和 @yuec 看下', ['yuec', 'yuec-ai']), 'yuec');

  const multiAuth = await checkGhAuth({
    runnerFn: async () => ({
      stdout: [
        'github.com',
        '  ✓ Logged in to github.com account alt-bot (keyring)',
        '  - Active account: false',
        '  ✓ Logged in to github.com account yuec (keyring)',
        '  - Active account: true',
      ].join('\n'),
      stderr: '',
    }),
  });
  assert.equal(multiAuth.ok, true);
  assert.equal(multiAuth.userLogin, 'yuec');

  const db = openDatabase();
  let pass = 1;

  const mockRunner = async (_bin, args) => {
    const endpoint = args[args.length - 1];
    if (endpoint.includes('/issues?state=open')) {
      const items = [
        {
          number: 100,
          title: 'Baseline Historical Issue',
          body: '历史主楼已写 @yuec',
          state: 'open',
          user: { login: 'owner' },
          html_url: 'https://github.com/acme/mentions/issues/100',
          labels: [],
          created_at: '2026-12-07T02:00:00Z',
          updated_at: '2026-12-07T03:00:00Z',
        },
        {
          number: 101,
          title: 'Editable Comment Issue',
          body: '等待更新',
          state: 'open',
          user: { login: 'owner' },
          html_url: 'https://github.com/acme/mentions/issues/101',
          labels: [],
          created_at: '2026-12-07T02:30:00Z',
          updated_at: pass === 1 ? '2026-12-07T03:00:00Z' : '2026-12-07T03:05:00Z',
        },
      ];
      if (pass >= 2) {
        items.push(
          {
            number: 201,
            title: 'New Body Mention',
            body: '请 @yuec 看一下这个新需求',
            state: 'open',
            user: { login: 'teammate' },
            html_url: 'https://github.com/acme/mentions/issues/201',
            labels: [],
            created_at: '2026-12-07T03:02:00Z',
            updated_at: '2026-12-07T03:05:00Z',
          },
          {
            number: 202,
            title: 'New Feature PR',
            body: 'PR 主楼无提及',
            state: 'open',
            pull_request: {},
            user: { login: 'teammate' },
            html_url: 'https://github.com/acme/mentions/pull/202',
            labels: [],
            created_at: '2026-12-07T03:02:00Z',
            updated_at: '2026-12-07T03:05:00Z',
          }
        );
      }
      return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(items)}`, stderr: '' };
    }

    if (endpoint.includes('/issues/305') && !endpoint.includes('/comments')) {
      return {
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify({
          number: 305,
          title: 'Closed Historical Issue',
          body: 'Old issue body',
          state: 'closed',
          user: { login: 'owner' },
          html_url: 'https://github.com/acme/mentions/issues/305',
          labels: [],
          created_at: '2026-12-01T01:00:00Z',
          updated_at: '2026-12-07T03:03:00Z',
        })}`,
        stderr: '',
      };
    }

    if (endpoint.startsWith('repos/acme/mentions/issues/comments')) {
      if (pass === 1) {
        return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
      }
      const list = [
        {
          id: 2001,
          issue_url: 'https://api.github.com/repos/acme/mentions/issues/305',
          html_url: 'https://github.com/acme/mentions/issues/305#issuecomment-2001',
          user: { login: 'alice' },
          body: '在已关闭老问题里请@yuec看一眼',
          created_at: '2026-12-07T03:03:00Z',
          updated_at: '2026-12-07T03:03:00Z',
        },
        {
          id: 2002,
          issue_url: 'https://api.github.com/repos/acme/mentions/issues/202',
          html_url: 'https://github.com/acme/mentions/pull/202#issuecomment-2002',
          user: { login: 'yuec' },
          body: '@yuec 同账号自言自语不应触发',
          created_at: '2026-12-07T03:03:10Z',
          updated_at: '2026-12-07T03:03:10Z',
        },
        {
          id: 2003,
          issue_url: 'https://api.github.com/repos/acme/mentions/issues/202',
          html_url: 'https://github.com/acme/mentions/pull/202#issuecomment-2003',
          user: { login: 'bob' },
          body: '> @yuec：\n> 引用原文\n\n好的没问题',
          created_at: '2026-12-07T03:03:20Z',
          updated_at: '2026-12-07T03:03:20Z',
        },
        {
          id: 2004,
          issue_url: 'https://api.github.com/repos/acme/mentions/issues/202',
          html_url: 'https://github.com/acme/mentions/pull/202#issuecomment-2004',
          user: { login: 'carol' },
          body: '<!-- wake:sk-ai:d1 -->\n给 sk-ai 的同时也请 @yuec 确认',
          created_at: '2026-12-07T03:03:30Z',
          updated_at: '2026-12-07T03:03:30Z',
        },
        {
          id: 1001,
          issue_url: 'https://api.github.com/repos/acme/mentions/issues/101',
          html_url: 'https://github.com/acme/mentions/issues/101#issuecomment-1001',
          user: { login: 'alice' },
          body: '补充一下，请 @yuec 协助跟进',
          created_at: '2026-12-07T02:50:00Z',
          updated_at: '2026-12-07T03:05:00Z',
        },
      ];
      return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(list)}`, stderr: '' };
    }

    if (endpoint.startsWith('repos/acme/mentions/pulls/comments')) {
      if (pass === 1) {
        return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
      }
      const list = [
        {
          id: 3001,
          pull_request_url: 'https://api.github.com/repos/acme/mentions/pulls/202',
          html_url: 'https://github.com/acme/mentions/pull/202#discussion_r3001',
          user: { login: 'reviewer1' },
          path: 'src/api.ts',
          line: 42,
          body: '这里 @yuec 检查空指针',
          created_at: '2026-12-07T03:04:00Z',
          updated_at: '2026-12-07T03:04:00Z',
        },
      ];
      return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(list)}`, stderr: '' };
    }

    if (endpoint.includes('/issues/101/comments')) {
      const c = [
        {
          id: 1001,
          user: { login: 'alice' },
          body: pass === 1 ? '旧评论暂无提及' : '补充一下，请 @yuec 协助跟进',
          html_url: 'https://github.com/acme/mentions/issues/101#issuecomment-1001',
          created_at: '2026-12-07T02:50:00Z',
          updated_at: pass === 1 ? '2026-12-07T02:50:00Z' : '2026-12-07T03:05:00Z',
        },
      ];
      return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(c)}`, stderr: '' };
    }

    if (endpoint.includes('/pulls/202/reviews')) {
      const r =
        pass >= 2
          ? [
              {
                id: 4001,
                user: { login: 'reviewer2' },
                state: 'CHANGES_REQUESTED',
                body: '整体思路可以，请 @yuec 补一个单测',
                html_url: 'https://github.com/acme/mentions/pull/202#pullrequestreview-4001',
                submitted_at: '2026-12-07T03:04:30Z',
              },
            ]
          : [];
      return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(r)}`, stderr: '' };
    }

    if (endpoint.includes('/pulls/202/comments')) {
      const pc =
        pass >= 2
          ? [
              {
                id: 3001,
                user: { login: 'reviewer1' },
                path: 'src/api.ts',
                line: 42,
                body: '这里 @yuec 检查空指针',
                html_url: 'https://github.com/acme/mentions/pull/202#discussion_r3001',
                created_at: '2026-12-07T03:04:00Z',
                updated_at: '2026-12-07T03:04:00Z',
              },
            ]
          : [];
      return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(pc)}`, stderr: '' };
    }

    return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
  };

  try {
    const proj = {
      id: 'acme-mentions',
      repo: 'acme/mentions',
      alias: 'MentionsRepo',
      agentId: 'yuec-ai',
      enabled: true,
      routeMode: 'notify-only',
      cooldownSec: 0,
      baselineOnlyOnFirstSync: true,
      watchMentions: true,
      heartbeatEnabled: false,
    };

    // Pass 1: baseline seed -> zero triggers
    pass = 1;
    const r1 = await syncAndDispatchProject(db, { wakeupEnabled: true, notifyDesktop: false }, proj, {
      selfLogin: 'yuec',
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r1.dispatched.length, 0, 'Historical @mention in body must be seeded silently');

    // Pass 2: triggers body, closed/uncached issue comment, inline PR comment, PR review, edit, non-matching wake
    pass = 2;
    const r2 = await syncAndDispatchProject(db, { wakeupEnabled: true, notifyDesktop: false }, proj, {
      selfLogin: 'yuec',
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: mockRunner },
    });
    const triggered2 = r2.dispatched.filter((d) => d.triggered);
    assert.equal(triggered2.length, 6, `Expected 6 mention triggers, got ${triggered2.length}: ${JSON.stringify(triggered2)}`);

    const closedSess = db.getSession('acme/mentions#305');
    assert.ok(closedSess, 'Closed/uncached issue #305 should be fetched and saved');
    assert.equal(closedSess.state, 'closed');
    const inlineLog = db.listWakeupLogs(20).find((l) => l.session_key === 'acme/mentions#202' && l.event_key.includes('pr_comment:3001'));
    assert.ok(inlineLog?.prompt_preview.includes('src/api.ts:42'), 'Inline review comment log should include file:line');

    // Pass 3: re-poll same payload -> zero duplicate wakeups
    pass = 3;
    const r3 = await syncAndDispatchProject(db, { wakeupEnabled: true, notifyDesktop: false }, proj, {
      selfLogin: 'yuec',
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r3.dispatched.length, 0, 'Re-polling unchanged mentions must produce zero duplicates');
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Reliability: cooldown deferral & coalescing, refresh-before-poll mention recovery, paused-event guard, stale claiming_pane reclaim, bounded failed retry backoff, and latest-N / tail pagination', async () => {
  const tmpData = makeTempDir('gw-rel-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { dispatchWakeupEvent, MAX_AUTO_RETRIES } = await import('../src/shared/dispatcher.mjs');
  const { syncSessionDetail } = await import('../src/shared/github-client.mjs');
  const { flushPendingWakeupQueue, syncAndDispatchProject } = await import('../src/shared/sync-engine.mjs');
  const db = openDatabase();

  try {
    // Verify backward-compatible migration columns exist
    const wlCols = db.raw.prepare('PRAGMA table_info(wakeup_log)').all().map((c) => c.name);
    assert.ok(wlCols.includes('retry_count'));
    assert.ok(wlCols.includes('next_retry_at'));

    // 1. Cooldown deferral & coalescing
    const projRel = {
      id: 'acme-rel',
      repo: 'acme/rel',
      alias: 'Rel',
      agentId: 'yuec-ai',
      enabled: true,
      wakeupEnabled: true,
      routeMode: 'per-project',
      projectConversationId: 'conv-rel-1',
      cooldownSec: 60,
      baselineOnlyOnFirstSync: true,
      watchMentions: true,
    };
    const sessRel = {
      session_key: 'acme/rel#1',
      project_id: 'acme-rel',
      repo: 'acme/rel',
      number: 1,
      kind: 'issue',
      title: 'Rel Issue',
      state: 'open',
      html_url: 'https://github.com/acme/rel/issues/1',
      source: 'github',
    };
    db.upsertSessions([sessRel]);

    const sentPrompts = [];
    const okExec = async (_bin, args) => {
      sentPrompts.push(args[args.length - 1]);
      return { stdout: 'ok', stderr: '' };
    };
    const cfgRel = { wakeupEnabled: true, notifyDesktop: false, projects: [projRel] };
    const t0 = Date.now();

    const cd1 = await dispatchWakeupEvent(db, cfgRel, {
      project: projRel,
      session: sessRel,
      eventKey: 'evt-cd-1',
      summary: '第一条唤醒',
      nowMs: t0,
      execFn: okExec,
    });
    assert.equal(cd1.triggered, true);
    assert.equal(sentPrompts.length, 1);

    const cd2 = await dispatchWakeupEvent(db, cfgRel, {
      project: projRel,
      session: sessRel,
      eventKey: 'evt-cd-2',
      matchedRule: 'mention:@yuec',
      summary: '第二条冷却期补充',
      nowMs: t0 + 1000,
      execFn: okExec,
    });
    assert.equal(cd2.deferred, true);
    assert.equal(cd2.status, 'deferred');

    const cd3 = await dispatchWakeupEvent(db, cfgRel, {
      project: projRel,
      session: sessRel,
      eventKey: 'evt-cd-3',
      matchedRule: 'mention_inline:@yuec',
      summary: '第三条并发评论',
      nowMs: t0 + 2000,
      execFn: okExec,
    });
    assert.equal(cd3.deferred, true);

    const preFlush = await flushPendingWakeupQueue(db, cfgRel, { nowMs: t0 + 10_000, execFn: okExec });
    assert.equal(preFlush.processed, 0);
    assert.equal(sentPrompts.length, 1);

    const postFlush = await flushPendingWakeupQueue(db, cfgRel, { nowMs: t0 + 65_000, execFn: okExec });
    assert.equal(postFlush.processed, 1);
    assert.equal(sentPrompts.length, 2);
    assert.ok(sentPrompts[1].includes('第二条冷却期补充'));
    assert.ok(sentPrompts[1].includes('合并另外 1 条冷却期内唤醒事件'));
    assert.ok(sentPrompts[1].includes('第三条并发评论'));
    assert.ok(sentPrompts[1].includes('ref: repo=acme/rel'));
    assert.equal(db.getWakeupLogByEventKey('evt-cd-2').status, 'sent');
    assert.equal(db.getWakeupLogByEventKey('evt-cd-3').status, 'merged');

    // 2. Refresh-before-poll mention recovery + paused-event guard
    const projRefresh = {
      id: 'acme-refresh',
      repo: 'acme/refresh',
      alias: 'RefreshRepo',
      agentId: 'yuec-ai',
      enabled: true,
      wakeupEnabled: true,
      routeMode: 'notify-only',
      cooldownSec: 0,
      baselineOnlyOnFirstSync: true,
      watchMentions: true,
      heartbeatEnabled: false,
    };
    let refreshPass = 1;
    const refreshRunner = async (_bin, args) => {
      const endpoint = args[args.length - 1];
      if (endpoint.includes('/issues?state=open')) {
        return {
          stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify([
            {
              number: 12,
              title: 'Refresh Recovery Issue',
              body: 'Body',
              state: 'open',
              user: { login: 'owner' },
              html_url: 'https://github.com/acme/refresh/issues/12',
              labels: [],
              created_at: '2026-12-07T03:00:00Z',
              updated_at: refreshPass === 1 ? '2026-12-07T03:00:00Z' : '2026-12-07T03:05:00Z',
            },
          ])}`,
          stderr: '',
        };
      }
      if (endpoint.startsWith('repos/acme/refresh/issues/comments')) {
        const list = [];
        if (refreshPass >= 2) {
          list.push({
            id: 9001,
            issue_url: 'https://api.github.com/repos/acme/refresh/issues/12',
            html_url: 'https://github.com/acme/refresh/issues/12#issuecomment-9001',
            user: { login: 'alice' },
            body: '手动刷新先入库 @yuec',
            created_at: '2026-12-07T03:02:00Z',
            updated_at: '2026-12-07T03:02:00Z',
          });
        }
        if (refreshPass >= 3) {
          list.push({
            id: 9002,
            issue_url: 'https://api.github.com/repos/acme/refresh/issues/12',
            html_url: 'https://github.com/acme/refresh/issues/12#issuecomment-9002',
            user: { login: 'bob' },
            body: '暂停期间 @yuec 不应补发',
            created_at: '2026-12-07T03:04:00Z',
            updated_at: '2026-12-07T03:04:00Z',
          });
        }
        return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(list)}`, stderr: '' };
      }
      if (endpoint.includes('/issues/12/comments')) {
        const list =
          refreshPass >= 2
            ? [
                {
                  id: 9001,
                  user: { login: 'alice' },
                  body: '手动刷新先入库 @yuec',
                  html_url: 'https://github.com/acme/refresh/issues/12#issuecomment-9001',
                  created_at: '2026-12-07T03:02:00Z',
                  updated_at: '2026-12-07T03:02:00Z',
                },
              ]
            : [];
        return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(list)}`, stderr: '' };
      }
      return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
    };

    refreshPass = 1;
    await syncAndDispatchProject(db, { wakeupEnabled: true, notifyDesktop: false }, projRefresh, {
      selfLogin: 'yuec',
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: refreshRunner },
    });

    // Simulate raw syncSessionDetail pre-caching 9001 without dispatching triggers
    refreshPass = 2;
    await syncSessionDetail(db, projRefresh, 12, {
      isPr: false,
      selfLogin: 'yuec',
      force: true,
      baselineOnly: true,
      isProjectSeeded: true,
      projectBaselineMs: Date.parse('2026-12-07T03:00:00Z'),
      clientOpts: { runnerFn: refreshRunner },
    });
    const recRes = await syncAndDispatchProject(db, { wakeupEnabled: true, notifyDesktop: false }, projRefresh, {
      selfLogin: 'yuec',
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: refreshRunner },
    });
    assert.equal(recRes.dispatched.filter((d) => d.triggered).length, 1, 'Pre-cached post-baseline mention must still wake');

    // Paused mention should NOT replay after wakeupEnabled flips back to true
    refreshPass = 3;
    const pausedRes = await syncAndDispatchProject(db, { wakeupEnabled: false, notifyDesktop: false }, projRefresh, {
      selfLogin: 'yuec',
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: refreshRunner },
    });
    assert.equal(pausedRes.skippedPaused, 1);
    const resumedRes = await syncAndDispatchProject(db, { wakeupEnabled: true, notifyDesktop: false }, projRefresh, {
      selfLogin: 'yuec',
      force: true,
      syncClosed: false,
      clientOpts: { runnerFn: refreshRunner },
    });
    assert.equal(resumedRes.dispatched.length, 0, 'Paused event must NOT replay when auto-wakeup is re-enabled');

    // 3. Stale claiming_pane auto-reclaim
    const staleRes = await dispatchWakeupEvent(db, cfgRel, {
      project: projRel,
      session: sessRel,
      eventKey: 'evt-pane-stale',
      routeModeOverride: 'active-pane',
      ignoreCooldown: true,
    });
    assert.equal(staleRes.status, 'pending_pane');
    assert.equal(db.claimPendingPaneWakeup('evt-pane-stale', 'pane-dead'), true);
    db.raw
      .prepare('UPDATE wakeup_log SET updated_at = ? WHERE event_key = ?')
      .run(Date.now() - 90_000, 'evt-pane-stale');
    const pendingAfterReclaim = db.listPendingPaneWakeups(10, { reclaimStaleMs: 60_000 });
    assert.ok(pendingAfterReclaim.some((r) => r.event_key === 'evt-pane-stale'));
    assert.equal(db.getWakeupLogByEventKey('evt-pane-stale').status, 'pending_pane');

    // 4. Bounded failed retry backoff & non-retryable config errors
    let transientCalls = 0;
    const transientExec = async () => {
      transientCalls += 1;
      if (transientCalls <= 2) throw new Error('temporary network error');
      return { stdout: 'ok', stderr: '' };
    };
    const f1 = await dispatchWakeupEvent(db, cfgRel, {
      project: projRel,
      session: sessRel,
      eventKey: 'evt-retry-ok',
      ignoreCooldown: true,
      execFn: transientExec,
    });
    assert.equal(f1.triggered, false);
    assert.equal(f1.retryCount, 1);
    assert.ok(f1.nextRetryAt > Date.now());

    const row1 = db.getWakeupLogByEventKey('evt-retry-ok');
    await flushPendingWakeupQueue(db, cfgRel, { nowMs: row1.next_retry_at + 1, execFn: transientExec });
    const row2 = db.getWakeupLogByEventKey('evt-retry-ok');
    assert.equal(row2.status, 'failed');
    assert.equal(row2.retry_count, 2);

    await flushPendingWakeupQueue(db, cfgRel, { nowMs: row2.next_retry_at + 1, execFn: transientExec });
    const row3 = db.getWakeupLogByEventKey('evt-retry-ok');
    assert.equal(row3.status, 'sent');
    assert.equal(row3.next_retry_at, 0);

    const permFailExec = async () => {
      throw new Error('permanent 500');
    };
    await dispatchWakeupEvent(db, cfgRel, {
      project: projRel,
      session: sessRel,
      eventKey: 'evt-retry-perm',
      ignoreCooldown: true,
      execFn: permFailExec,
    });
    for (let i = 0; i < MAX_AUTO_RETRIES; i += 1) {
      const r = db.getWakeupLogByEventKey('evt-retry-perm');
      assert.ok(r.next_retry_at > 0);
      await flushPendingWakeupQueue(db, cfgRel, { nowMs: r.next_retry_at + 1, execFn: permFailExec });
    }
    const exhausted = db.getWakeupLogByEventKey('evt-retry-perm');
    assert.equal(exhausted.status, 'failed');
    assert.equal(exhausted.retry_count, MAX_AUTO_RETRIES);
    assert.equal(exhausted.next_retry_at, 0);

    const noConvRes = await dispatchWakeupEvent(db, cfgRel, {
      project: { ...projRel, projectConversationId: '' },
      session: sessRel,
      eventKey: 'evt-no-conv',
      ignoreCooldown: true,
    });
    assert.equal(noConvRes.reason, 'missing_project_conversation_id');
    assert.equal(db.getWakeupLogByEventKey('evt-no-conv').next_retry_at, 0);

    // 5. Latest-200 listTimelineEvents & Link rel="last" tail pagination
    db.upsertSessions([{ ...sessRel, session_key: 'acme/rel#50', number: 50 }]);
    const manyEvents = Array.from({ length: 250 }, (_, idx) => ({
      event_uid: `ev:${idx + 1}`,
      event_type: 'comment',
      author_login: 'user',
      body: `msg ${idx + 1}`,
      created_at_ms: 1000 + idx + 1,
    }));
    db.upsertTimelineEvents('acme/rel#50', manyEvents);
    const latest200 = db.listTimelineEvents('acme/rel#50', { limit: 200 });
    assert.equal(latest200.length, 200);
    assert.equal(latest200[0].event_uid, 'ev:51');
    assert.equal(latest200[199].event_uid, 'ev:250');

    db.upsertSessions([{ ...sessRel, session_key: 'acme/rel#99', number: 99 }]);
    const paginatedRunner = async (_bin, args) => {
      const endpoint = args[args.length - 1];
      if (endpoint === 'repos/acme/rel/issues/99/comments?per_page=100') {
        const page1 = Array.from({ length: 100 }, (_, i) => ({
          id: i + 1,
          user: { login: 'dev' },
          body: `old ${i + 1}`,
          created_at: '2026-12-07T01:00:00Z',
        }));
        return {
          stdout: `HTTP/2.0 200 OK\r\nLink: <https://api.github.com/repos/acme/rel/issues/99/comments?per_page=100&page=8>; rel="last"\r\n\r\n${JSON.stringify(page1)}`,
          stderr: '',
        };
      }
      if (endpoint.includes('page=8')) {
        return {
          stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify([
            {
              id: 801,
              user: { login: 'reviewer' },
              body: '第801楼 @yuec 看一下尾部评论',
              created_at: '2026-12-07T06:00:00Z',
            },
          ])}`,
          stderr: '',
        };
      }
      return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
    };
    const tailRes = await syncSessionDetail(db, projRel, 99, {
      isPr: false,
      selfLogin: 'yuec',
      force: true,
      baselineOnly: false,
      clientOpts: { runnerFn: paginatedRunner },
    });
    assert.ok(tailRes.triggers.some((t) => t.eventKey === 'mention:acme/rel#99:comment:801'));
    assert.ok(db.getTimelineEvent('acme/rel#99', 'comment:801'));
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Workspace preservation, hook empty-path safety, serverVersion, wakeupEnabled RPC, and fallback app_scan_workspace', async () => {
  const tmpData = makeTempDir('gw-ws-persist-data-');
  const tmpRepo = makeTempDir('gw-ws-persist-repo-');
  execFileSync('git', ['init'], { cwd: tmpRepo, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/persist-org/persist-app.git'], {
    cwd: tmpRepo,
    stdio: 'ignore',
  });

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { ensureWorkspaceProjectsRegistered } = await import('../src/shared/workspace.mjs');
  const manifestVersion = JSON.parse(
    fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8')
  ).version;

  let db = openDatabase();
  let child = null;

  try {
    // 1. Direct helper records last_detected_workspace_context and preserves it across no-workspace calls
    ensureWorkspaceProjectsRegistered(db, [tmpRepo], { conversationId: 'conv-ws-1' });
    assert.equal(
      db.getKv('last_detected_workspace_context', null)?.detectedRepos?.[0]?.repo,
      'persist-org/persist-app'
    );

    ensureWorkspaceProjectsRegistered(db, [], { conversationId: 'conv-noworkspace-1' });
    assert.equal(db.getKv('active_workspace_context', null)?.conversationId, 'conv-noworkspace-1');
    assert.equal(db.getKv('active_workspace_context', null)?.workspacePaths?.length, 0);
    assert.equal(
      db.getKv('last_detected_workspace_context', null)?.detectedRepos?.[0]?.repo,
      'persist-org/persist-app'
    );
    db.close();
    db = null;

    // 2. Hook cache hit keeps last_detected_workspace_context and subsequent empty-path hook does not wipe it
    const runHook = (payload) =>
      new Promise((resolve, reject) => {
        const hookProc = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'workspace-hook.mjs')], {
          env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        hookProc.stdout.setEncoding('utf8');
        hookProc.stderr.setEncoding('utf8');
        hookProc.stdout.on('data', (d) => {
          stdout += d;
        });
        hookProc.stderr.on('data', (d) => {
          stderr += d;
        });
        hookProc.on('error', reject);
        hookProc.on('exit', (code) => resolve({ code, stdout, stderr }));
        hookProc.stdin.end(JSON.stringify(payload));
      });

    const h1 = await runHook({ conversationId: 'conv-ws-2', workspacePaths: [tmpRepo], cwd: tmpRepo });
    assert.equal(h1.code, 0, h1.stderr);
    const h2 = await runHook({ conversationId: 'conv-ws-2', workspacePaths: [tmpRepo], cwd: tmpRepo });
    assert.equal(h2.code, 0, h2.stderr);
    const h3 = await runHook({ conversationId: 'conv-noworkspace-2', workspacePaths: [], cwd: '' });
    assert.equal(h3.code, 0, h3.stderr);

    db = openDatabase();
    assert.equal(db.getKv('active_workspace_context', null)?.conversationId, 'conv-noworkspace-2');
    assert.equal(
      db.getKv('last_detected_workspace_context', null)?.detectedRepos?.[0]?.repo,
      'persist-org/persist-app'
    );
    db.close();
    db = null;

    // 3. MCP server exposes serverVersion, wakeupEnabled roundtrip, safe invalid_path rejection, and fallback scan
    const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
    child = spawn(process.execPath, [serverPath], {
      env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rpc = createJsonRpcClient(child);

    await rpc.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
        },
      },
      clientInfo: { name: 'gw-test-18', version: '1.0.0' },
    });
    rpc.notify('notifications/initialized', {});

    const boot = await rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-test-18', refreshAuth: false },
    });
    assert.equal(boot.structuredContent.serverVersion, manifestVersion);
    assert.equal(typeof boot.structuredContent.config.wakeupEnabled, 'boolean');
    assert.equal(
      boot.structuredContent.lastDetectedWorkspace?.detectedRepos?.[0]?.repo,
      'persist-org/persist-app'
    );

    const saveRes = await rpc.request('tools/call', {
      name: 'app_save_global_settings',
      arguments: { wakeupEnabled: true },
    });
    assert.equal(saveRes.structuredContent.config.wakeupEnabled, true);

    const badScan = await rpc.request('tools/call', {
      name: 'app_scan_workspace',
      arguments: { workspacePath: '/', force: true },
    });
    assert.equal(badScan.structuredContent.scanSummary?.reason, 'invalid_path');
    assert.equal(
      badScan.structuredContent.lastDetectedWorkspace?.detectedRepos?.[0]?.repo,
      'persist-org/persist-app'
    );

    const fallbackScan = await rpc.request('tools/call', {
      name: 'app_scan_workspace',
      arguments: { force: true },
    });
    assert.equal(fallbackScan.structuredContent.scanSummary?.scanSource, 'recent');
    assert.equal(
      fallbackScan.structuredContent.scanSummary?.detectedRepos?.[0]?.repo,
      'persist-org/persist-app'
    );
    assert.equal(
      fallbackScan.structuredContent.lastDetectedWorkspace?.detectedRepos?.[0]?.repo,
      'persist-org/persist-app'
    );
    assert.equal(
      fallbackScan.structuredContent.activeWorkspace?.conversationId,
      'conv-noworkspace-2'
    );
    assert.equal(fallbackScan.structuredContent.workspaceSource, 'global_active');
    assert.deepEqual(rpc.nonJsonStdout, [], 'MCP server must not pollute stdout');
  } finally {
    if (db) db.close();
    if (child) {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('Transient gh auth errors retry once, avoid false keyring message, use differentiated cache TTLs, and UI retires raw YAML box', async () => {
  const tmpData = makeTempDir('gw-auth-resilience-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { checkGhAuth, formatGhAuthError } = await import('../src/shared/github-client.mjs');
  const { resolveGhAuthCached } = await import('../src/shared/sync-engine.mjs');
  const db = openDatabase();

  try {
    const eofText = [
      'github.com',
      '  X Failed to log in to github.com account yuec (keyring)',
      '  - Active account: true',
      '  - The token in keyring is invalid.',
      '  - To re-authenticate, run: gh auth refresh -h github.com',
      '  - Error: Get "https://api.github.com/": unexpected EOF',
    ].join('\n');

    // 1. Format & persistent transient classification without false keyring phrase or Command failed duplication
    const fmtTransient = formatGhAuthError(`Command failed: gh auth status\n${eofText}`, {
      userLogin: 'yuec',
    });
    assert.equal(fmtTransient.transient, true);
    assert.ok(fmtTransient.summary.includes('连接 GitHub 临时中断'));
    assert.ok(fmtTransient.summary.includes('未必失效'));
    assert.ok(!fmtTransient.summary.includes('token in keyring is invalid'));
    assert.ok(!fmtTransient.summary.includes('Command failed:'));

    const eofErr = Object.assign(new Error(`Command failed: gh auth status\n${eofText}`), {
      stderr: eofText,
      stdout: '',
    });

    const eofAuth = await checkGhAuth({
      db,
      retryOnTransient: false,
      runnerFn: async () => {
        throw eofErr;
      },
    });
    assert.equal(eofAuth.ok, false);
    assert.equal(eofAuth.transient, true);
    assert.equal(eofAuth.userLogin, 'yuec');
    assert.ok(eofAuth.summary.includes('unexpected EOF'));
    assert.ok(!eofAuth.summary.includes('token in keyring is invalid'));

    // 2. Automatic single retry recovers cleanly on transient EOF
    let retryCalls = 0;
    const recoveredAuth = await checkGhAuth({
      db,
      retryOnTransient: true,
      retryDelayMs: 0,
      runnerFn: async () => {
        retryCalls += 1;
        if (retryCalls === 1) throw eofErr;
        return {
          stdout: 'github.com\n  ✓ Logged in to github.com account yuec (keyring)\n  - Active account: true\n',
          stderr: '',
        };
      },
    });
    assert.equal(retryCalls, 2);
    assert.equal(recoveredAuth.ok, true);
    assert.equal(recoveredAuth.transient, false);
    assert.equal(recoveredAuth.userLogin, 'yuec');

    // 3. Non-transient failure omits duplicated stderr / Command failed wrapper
    const badCredText = 'github.com\n  X Failed to log in to github.com account baduser\n  - HTTP 401: Bad credentials';
    const badCredErr = Object.assign(new Error(`Command failed: gh auth status\n${badCredText}`), {
      stderr: badCredText,
      stdout: '',
    });
    const permFail = await checkGhAuth({
      db,
      retryOnTransient: false,
      runnerFn: async () => {
        throw badCredErr;
      },
    });
    assert.equal(permFail.ok, false);
    assert.equal(permFail.transient, false);
    assert.ok(!permFail.summary.includes('Command failed:'));
    assert.equal(permFail.summary.split('HTTP 401: Bad credentials').length - 1, 1);

    // 4. Differentiated cache TTLs: 10s transient, 30s permanent failure, 5m success
    let runnerMode = 'eof';
    let syncCalls = 0;
    const clientOpts = {
      retryOnTransient: false,
      runnerFn: async () => {
        syncCalls += 1;
        if (runnerMode === 'eof') throw eofErr;
        if (runnerMode === 'perm') throw badCredErr;
        return {
          stdout: 'github.com\n  ✓ Logged in to github.com account yuec (keyring)\n  - Active account: true\n',
          stderr: '',
        };
      },
    };

    const t0 = 1_000_000;
    const c1 = await resolveGhAuthCached(db, { clientOpts, nowMs: t0 });
    assert.equal(c1.ok, false);
    assert.equal(c1.transient, true);
    assert.equal(syncCalls, 1);

    // Within 10s -> cached transient failure reused
    await resolveGhAuthCached(db, { clientOpts, nowMs: t0 + 5_000 });
    assert.equal(syncCalls, 1);

    // After 11s -> transient failure expires -> hits non-transient failure (30s TTL)
    runnerMode = 'perm';
    const c2 = await resolveGhAuthCached(db, { clientOpts, nowMs: t0 + 11_000 });
    assert.equal(c2.ok, false);
    assert.equal(c2.transient, false);
    assert.equal(syncCalls, 2);

    // At +15s from c2 -> still cached (30s TTL)
    await resolveGhAuthCached(db, { clientOpts, nowMs: t0 + 26_000 });
    assert.equal(syncCalls, 2);

    // At +31s from c2 -> expires and succeeds (5m TTL)
    runnerMode = 'ok';
    const c3 = await resolveGhAuthCached(db, { clientOpts, nowMs: t0 + 42_000 });
    assert.equal(c3.ok, true);
    assert.equal(syncCalls, 3);

    // At +60s from c3 -> success still cached
    await resolveGhAuthCached(db, { clientOpts, nowMs: t0 + 102_000 });
    assert.equal(syncCalls, 3);

    // At +301s from c3 -> success cache expires
    await resolveGhAuthCached(db, { clientOpts, nowMs: t0 + 343_000 });
    assert.equal(syncCalls, 4);

    // 5. Built UI contains live quick rules switches, retires raw YAML <pre> box, and has zero U+00B7
    const html = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');
    const sheetSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'settings-sheet.tsx'),
      'utf8'
    );
    assert.ok(sheetSrc.includes('当前仓库唤醒规则'));
    assert.ok(
      html.includes('gw-qr-mentions') &&
        html.includes('gw-qr-workflows') &&
        html.includes('gw-qr-pinned')
    );
    assert.ok(!html.includes('max-h-[260px]'));
    assert.ok(!html.includes('\u00b7'));
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Background hook anti-hijack guard blocks subagents and unchanged PreInvocation while allowing new foreground prompts', async () => {
  const tmpData = makeTempDir('gw-hijack-data-');
  const tmpFgRepo = makeTempDir('gw-hijack-fg-');
  const tmpBgRepo = makeTempDir('gw-hijack-bg-');
  execFileSync('git', ['init'], { cwd: tmpFgRepo, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/fg-org/repo-fg.git'], {
    cwd: tmpFgRepo,
    stdio: 'ignore',
  });
  execFileSync('git', ['init'], { cwd: tmpBgRepo, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/bg-org/repo-bg.git'], {
    cwd: tmpBgRepo,
    stdio: 'ignore',
  });

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { loadConfig } = await import('../src/shared/config.mjs');
  const { shouldPromoteWorkspaceActive } = await import('../src/shared/workspace.mjs');

  const prevFg = { conversationId: 'conv-fg' };
  const cachedBg = { conversationId: 'conv-bg', lastUserInputSig: '定时巡检' };

  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-sub', parentConversationId: 'conv-fg', hookEventName: 'SessionStart', lastUserInput: '子代理任务' },
      null,
      prevFg
    ),
    false
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-sub', isSubagent: true, hookEventName: 'SessionStart', lastUserInput: '子代理任务' },
      null,
      prevFg
    ),
    false
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-bg', hookEventName: 'PreInvocation', lastUserInput: '定时巡检' },
      cachedBg,
      prevFg
    ),
    false
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-bg', hookEventName: 'PreInvocation', lastUserInput: '[GitHub Wakeup] acme/app#1' },
      cachedBg,
      prevFg
    ),
    false
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-fg2', hookEventName: 'SessionStart', lastUserInput: '打开新项目' },
      null,
      prevFg
    ),
    true
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-bg', hookEventName: 'PreInvocation', lastUserInput: '用户新发的消息' },
      cachedBg,
      prevFg
    ),
    true
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-fg', hookEventName: 'PreInvocation', lastUserInput: '重复也算同会话' },
      cachedBg,
      prevFg
    ),
    true
  );

  const runHook = (payload) =>
    new Promise((resolve, reject) => {
      const hookProc = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'workspace-hook.mjs')], {
        env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      hookProc.stderr.setEncoding('utf8');
      hookProc.stderr.on('data', (d) => {
        stderr += d;
      });
      hookProc.on('error', reject);
      hookProc.on('exit', (code) => resolve({ code, stderr }));
      hookProc.stdin.end(JSON.stringify(payload));
    });

  let db = null;
  try {
    // 1. Background conv-bg runs PreInvocation once with "定时巡检" -> caches lastUserInputSig
    const r1 = await runHook({
      conversationId: 'conv-bg',
      hookEventName: 'PreInvocation',
      lastUserInput: '定时巡检',
      workspacePaths: [tmpBgRepo],
      cwd: tmpBgRepo,
    });
    assert.equal(r1.code, 0, r1.stderr);

    // 2. User switches to foreground conv-fg and sends initial message
    const r2 = await runHook({
      conversationId: 'conv-fg',
      hookEventName: 'SessionStart',
      lastUserInput: '打开新项目',
      workspacePaths: [tmpFgRepo],
      cwd: tmpFgRepo,
    });
    assert.equal(r2.code, 0, r2.stderr);

    // 3. Background conv-bg runs repeated PreInvocation with unchanged "定时巡检" -> MUST NOT hijack active_workspace_context
    const r3 = await runHook({
      conversationId: 'conv-bg',
      hookEventName: 'PreInvocation',
      lastUserInput: '定时巡检',
      workspacePaths: [tmpBgRepo],
      cwd: tmpBgRepo,
    });
    assert.equal(r3.code, 0, r3.stderr);

    // 4. Subagent SessionStart MUST NOT hijack active_workspace_context
    const r4 = await runHook({
      conversationId: 'conv-sub',
      parentConversationId: 'conv-fg',
      hookEventName: 'SessionStart',
      lastUserInput: '子代理执行',
      workspacePaths: [tmpBgRepo],
      cwd: tmpBgRepo,
    });
    assert.equal(r4.code, 0, r4.stderr);

    db = openDatabase();
    const active = db.getKv('active_workspace_context', null);
    assert.equal(active?.conversationId, 'conv-fg');
    assert.equal(active?.detectedRepos?.[0]?.repo, 'fg-org/repo-fg');

    const cfg = loadConfig();
    assert.ok(cfg.projects.some((p) => p.repo === 'fg-org/repo-fg'));
    assert.ok(cfg.projects.some((p) => p.repo === 'bg-org/repo-bg'));
  } finally {
    if (db) db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpFgRepo, { recursive: true, force: true });
    fs.rmSync(tmpBgRepo, { recursive: true, force: true });
  }
});

test('Unsupported workspaces (non-GitHub remote, no-remote git, plain non-code folder) strip credentials and stay unregistered', async () => {
  const tmpData = makeTempDir('gw-unsup-data-');
  const tmpGitlab = makeTempDir('gw-unsup-gitlab-');
  const tmpNoRemote = makeTempDir('gw-unsup-noremote-');
  const tmpPlain = makeTempDir('gw-unsup-plain-');
  const tmpGithub = makeTempDir('gw-unsup-github-');

  execFileSync('git', ['init'], { cwd: tmpGitlab, stdio: 'ignore' });
  execFileSync(
    'git',
    ['remote', 'add', 'origin', 'https://alice:super-secret-token@gitlab.com/team/proj.git'],
    { cwd: tmpGitlab, stdio: 'ignore' }
  );
  execFileSync('git', ['init'], { cwd: tmpNoRemote, stdio: 'ignore' });
  fs.writeFileSync(path.join(tmpPlain, 'notes.txt'), 'plain non-code folder\n', 'utf8');
  execFileSync('git', ['init'], { cwd: tmpGithub, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/valid-org/valid-repo.git'], {
    cwd: tmpGithub,
    stdio: 'ignore',
  });

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { loadConfig } = await import('../src/shared/config.mjs');
  const { detectUnsupportedGitReposInPaths, ensureWorkspaceProjectsRegistered } = await import(
    '../src/shared/workspace.mjs'
  );
  const db = openDatabase();

  try {
    const glOnly = detectUnsupportedGitReposInPaths([tmpGitlab]);
    assert.equal(glOnly.length, 1);
    assert.equal(glOnly[0].reason, 'non_github_remote');
    assert.equal(glOnly[0].remoteHost, 'gitlab.com');
    const serialized = JSON.stringify(glOnly);
    assert.ok(!serialized.includes('alice'));
    assert.ok(!serialized.includes('super-secret-token'));

    const nrOnly = detectUnsupportedGitReposInPaths([tmpNoRemote]);
    assert.equal(nrOnly.length, 1);
    assert.equal(nrOnly[0].reason, 'no_remote');
    assert.equal(nrOnly[0].remoteHost, '');

    assert.deepEqual(detectUnsupportedGitReposInPaths([tmpPlain]), []);
    assert.deepEqual(detectUnsupportedGitReposInPaths([tmpGithub]), []);

    const glReg = ensureWorkspaceProjectsRegistered(db, [tmpGitlab], {
      conversationId: 'conv-gl',
    });
    assert.equal(glReg.detectedRepos.length, 0);
    assert.equal(glReg.context.unsupportedRepos?.length, 1);
    assert.equal(glReg.context.unsupportedRepos?.[0].remoteHost, 'gitlab.com');

    const cfgAfterGl = loadConfig();
    assert.equal(cfgAfterGl.projects.length, 0);

    const plainReg = ensureWorkspaceProjectsRegistered(db, [tmpPlain], {
      conversationId: 'conv-plain',
    });
    assert.equal(plainReg.detectedRepos.length, 0);
    assert.equal(plainReg.context.unsupportedRepos, undefined);
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpGitlab, { recursive: true, force: true });
    fs.rmSync(tmpNoRemote, { recursive: true, force: true });
    fs.rmSync(tmpPlain, { recursive: true, force: true });
    fs.rmSync(tmpGithub, { recursive: true, force: true });
  }
});

test('Strict repo-locked active-pane enforces fail-closed claiming, single-pane exclusivity, stale TTL, offline notify, and MCP scope RPCs', async () => {
  const tmpData = makeTempDir('gw-strict-pane-');
  const dbPath = path.join(tmpData, 'github-wakeup.db');

  // 1. Create legacy-schema DB (without project_id / receive_wakeup / pane_wakeup_owners) to verify migration
  const { DatabaseSync } = await import('node:sqlite');
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE pane_sessions (
      pane_id TEXT PRIMARY KEY,
      session_key TEXT DEFAULT '',
      last_seen_at INTEGER NOT NULL
    );
    INSERT INTO pane_sessions (pane_id, session_key, last_seen_at)
    VALUES ('legacy-pane', 'acme/alpha#1', 1000);
  `);
  legacyDb.close();

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase, PANE_OWNER_TTL_MS } = await import('../src/shared/db.mjs');
  const { upsertProjectConfig, saveConfig } = await import('../src/shared/config.mjs');
  const { dispatchWakeupEvent } = await import('../src/shared/dispatcher.mjs');

  const projAlpha = {
    id: 'proj-alpha',
    repo: 'acme/alpha',
    alias: 'alpha',
    agentId: 'dev-bot',
    routeMode: 'active-pane',
    enabled: true,
    wakeupEnabled: true,
    cooldownSec: 0,
  };
  const projBeta = {
    id: 'proj-beta',
    repo: 'acme/beta',
    alias: 'beta',
    agentId: 'dev-bot',
    routeMode: 'active-pane',
    enabled: true,
    wakeupEnabled: true,
    cooldownSec: 0,
  };
  saveConfig({ demoMode: false, demoCleared: true, wakeupEnabled: true, notifyDesktop: true });
  upsertProjectConfig(projAlpha);
  upsertProjectConfig(projBeta);

  const db = openDatabase();
  let mcpChild = null;
  try {
    const psCols = new Set(
      db.raw
        .prepare('PRAGMA table_info(pane_sessions)')
        .all()
        .map((c) => String(c.name))
    );
    assert.ok(psCols.has('project_id'), 'pane_sessions migrated with project_id');
    assert.ok(psCols.has('receive_wakeup'), 'pane_sessions migrated with receive_wakeup');
    const ownerTable = db.raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pane_wakeup_owners'")
      .get();
    assert.ok(ownerTable, 'pane_wakeup_owners table created');

    const sessAlpha = {
      session_key: 'acme/alpha#1',
      project_id: 'proj-alpha',
      repo: 'acme/alpha',
      number: 1,
      kind: 'issue',
      title: 'Alpha issue 1',
      state: 'open',
      author_login: 'alice',
      body: 'Need fix @dev-bot',
      html_url: 'https://github.com/acme/alpha/issues/1',
      last_preview: 'Need fix',
      muted: false,
      route_mode_override: '',
    };
    const sessBeta = {
      session_key: 'acme/beta#2',
      project_id: 'proj-beta',
      repo: 'acme/beta',
      number: 2,
      kind: 'pr',
      title: 'Beta PR 2',
      state: 'open',
      author_login: 'bob',
      body: 'Review @dev-bot',
      html_url: 'https://github.com/acme/beta/pull/2',
      last_preview: 'Review',
      muted: false,
      route_mode_override: '',
    };
    db.upsertSessions([sessAlpha, sessBeta]);

    // 2. Dispatch while no live pane owner -> triggers offline notification & fail-closed list/claim
    const offlineNotifies = [];
    const dAlpha = await dispatchWakeupEvent(
      db,
      { notifyDesktop: true },
      {
        project: projAlpha,
        session: sessAlpha,
        action: '提及',
        matchedRule: 'mention:@dev-bot',
        eventKey: 'evt-alpha-1',
        nowMs: 10_000,
        notifyFn: async (title, body) => {
          offlineNotifies.push({ title, body });
          return true;
        },
      }
    );
    assert.equal(dAlpha.status, 'pending_pane');
    assert.equal(dAlpha.hasLiveOwner, false);
    assert.equal(offlineNotifies.length, 1);
    assert.ok(offlineNotifies[0].title.includes('alpha'));
    assert.ok(offlineNotifies[0].body.includes('锁定该仓库'));
    assert.ok(
      db.getWakeupLogByEventKey('evt-alpha-1').detail.includes('当前无在线接收窗格')
    );

    await dispatchWakeupEvent(
      db,
      { notifyDesktop: false },
      {
        project: projBeta,
        session: sessBeta,
        action: '提及',
        matchedRule: 'mention:@dev-bot',
        eventKey: 'evt-beta-1',
        nowMs: 10_100,
      }
    );

    assert.deepEqual(db.countPendingPaneWakeupsByProject({ nowMs: 10_200 }), {
      'proj-alpha': 1,
      'proj-beta': 1,
    });
    assert.deepEqual(db.listPendingPaneWakeups(10, { requireOwner: true, nowMs: 10_200 }), []);
    assert.deepEqual(
      db.listPendingPaneWakeups(10, {
        requireOwner: true,
        projectId: 'proj-alpha',
        paneId: 'pane-unlocked',
        nowMs: 10_200,
      }),
      []
    );
    assert.equal(
      db.claimPendingPaneWakeup('evt-alpha-1', 'pane-unlocked', { requireOwner: true, nowMs: 10_200 }),
      false
    );
    assert.equal(
      db.claimPendingPaneWakeup('evt-alpha-1', 'pane-unlocked', {
        projectId: 'proj-alpha',
        requireOwner: true,
        nowMs: 10_200,
      }),
      false
    );

    // 3. Cross-repo locking & heartbeat preservation
    const lockA = db.configurePaneScope({
      paneId: 'pane-A',
      projectId: 'proj-alpha',
      sessionKey: 'acme/alpha#1',
      claimIfUnowned: true,
      nowMs: 11_000,
    });
    assert.deepEqual(lockA, {
      owned: true,
      ownerPaneId: 'pane-A',
      conflict: false,
      projectId: 'proj-alpha',
    });

    const lockB = db.configurePaneScope({
      paneId: 'pane-B',
      projectId: 'proj-beta',
      sessionKey: 'acme/beta#2',
      claimIfUnowned: true,
      nowMs: 11_000,
    });
    assert.deepEqual(lockB, {
      owned: true,
      ownerPaneId: 'pane-B',
      conflict: false,
      projectId: 'proj-beta',
    });

    // Heartbeat touchPaneSession with 2 args preserves project_id & receive_wakeup
    db.touchPaneSession('pane-A', 'acme/alpha#1', { nowMs: 12_000 });
    assert.equal(db.hasLivePaneWakeupOwner('proj-alpha', { nowMs: 12_000 }), true);

    // Dispatching while live owner exists suppresses offline-pane desktop notification
    const onlineNotifies = [];
    const dAlpha2 = await dispatchWakeupEvent(
      db,
      { notifyDesktop: true },
      {
        project: projAlpha,
        session: sessAlpha,
        action: '提及',
        matchedRule: 'mention:@dev-bot',
        eventKey: 'evt-alpha-2',
        nowMs: 12_100,
        notifyFn: async (title, body) => {
          onlineNotifies.push({ title, body });
          return true;
        },
      }
    );
    assert.equal(dAlpha2.hasLiveOwner, true);
    assert.equal(onlineNotifies.length, 0);

    const listA = db.listPendingPaneWakeups(10, {
      requireOwner: true,
      projectId: 'proj-alpha',
      paneId: 'pane-A',
      nowMs: 12_200,
    });
    assert.deepEqual(
      listA.map((x) => x.event_key),
      ['evt-alpha-1', 'evt-alpha-2']
    );

    // pane-B cannot claim evt-alpha-1 with proj-beta or even forged proj-alpha
    assert.equal(
      db.claimPendingPaneWakeup('evt-alpha-1', 'pane-B', {
        projectId: 'proj-beta',
        requireOwner: true,
        nowMs: 12_200,
      }),
      false
    );
    assert.equal(
      db.claimPendingPaneWakeup('evt-alpha-1', 'pane-B', {
        projectId: 'proj-alpha',
        requireOwner: true,
        nowMs: 12_200,
      }),
      false
    );
    assert.equal(
      db.claimPendingPaneWakeup('evt-alpha-1', 'pane-A', {
        projectId: 'proj-alpha',
        requireOwner: true,
        nowMs: 12_200,
      }),
      true
    );

    // 4. Same-repo conflict & explicit takeover (and single-pane-single-repo release)
    const conflictB = db.configurePaneScope({
      paneId: 'pane-B',
      projectId: 'proj-alpha',
      claimIfUnowned: true,
      nowMs: 13_000,
    });
    assert.deepEqual(conflictB, {
      owned: false,
      ownerPaneId: 'pane-A',
      conflict: true,
      projectId: 'proj-alpha',
    });
    assert.equal(
      db.hasLivePaneWakeupOwner('proj-beta', { nowMs: 13_000 }),
      false,
      'Switching pane-B off proj-beta releases proj-beta ownership'
    );
    assert.deepEqual(
      db.listPendingPaneWakeups(10, {
        requireOwner: true,
        projectId: 'proj-alpha',
        paneId: 'pane-B',
        nowMs: 13_000,
      }),
      []
    );
    assert.equal(
      db.claimPendingPaneWakeup('evt-alpha-2', 'pane-B', {
        projectId: 'proj-alpha',
        requireOwner: true,
        nowMs: 13_000,
      }),
      false
    );

    const takeoverB = db.configurePaneScope({
      paneId: 'pane-B',
      projectId: 'proj-alpha',
      forceTakeover: true,
      nowMs: 14_000,
    });
    assert.deepEqual(takeoverB, {
      owned: true,
      ownerPaneId: 'pane-B',
      conflict: false,
      projectId: 'proj-alpha',
    });
    assert.deepEqual(
      db.listPendingPaneWakeups(10, {
        requireOwner: true,
        projectId: 'proj-alpha',
        paneId: 'pane-A',
        nowMs: 14_000,
      }),
      []
    );
    assert.equal(
      db.claimPendingPaneWakeup('evt-alpha-2', 'pane-A', {
        projectId: 'proj-alpha',
        requireOwner: true,
        nowMs: 14_000,
      }),
      false
    );
    assert.deepEqual(
      db
        .listPendingPaneWakeups(10, {
          requireOwner: true,
          projectId: 'proj-alpha',
          paneId: 'pane-B',
          nowMs: 14_000,
        })
        .map((x) => x.event_key),
      ['evt-alpha-2']
    );

    // 5. Stale owner expiry beyond PANE_OWNER_TTL_MS
    const afterTtl = 14_000 + PANE_OWNER_TTL_MS + 1000;
    assert.equal(db.hasLivePaneWakeupOwner('proj-alpha', { nowMs: afterTtl }), false);
    assert.equal(db.getPaneWakeupOwners({ nowMs: afterTtl })['proj-alpha'], undefined);
    assert.equal(
      db.claimPendingPaneWakeup('evt-alpha-2', 'pane-B', {
        projectId: 'proj-alpha',
        requireOwner: true,
        nowMs: afterTtl,
      }),
      false
    );
    const reclaimA = db.configurePaneScope({
      paneId: 'pane-A',
      projectId: 'proj-alpha',
      claimIfUnowned: true,
      nowMs: afterTtl,
    });
    assert.equal(reclaimA.owned, true);

    // 6. Pause via receiveWakeup: false & deleteProjectData cleanup
    const pausedA = db.configurePaneScope({
      paneId: 'pane-A',
      projectId: 'proj-alpha',
      receiveWakeup: false,
      nowMs: afterTtl + 100,
    });
    assert.deepEqual(pausedA, {
      owned: false,
      ownerPaneId: null,
      conflict: false,
      projectId: 'proj-alpha',
    });
    db.configurePaneScope({
      paneId: 'pane-C',
      projectId: 'proj-beta',
      claimIfUnowned: true,
      nowMs: afterTtl + 200,
    });
    assert.equal(db.hasLivePaneWakeupOwner('proj-beta', { nowMs: afterTtl + 200 }), true);
    db.deleteProjectData('proj-beta');
    assert.equal(db.hasLivePaneWakeupOwner('proj-beta', { nowMs: afterTtl + 200 }), false);

    // 7. End-to-end MCP stdio enforcement (app_poll_updates / app_set_pane_scope / app_claim_pane_wakeup)
    const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
    mcpChild = spawn(process.execPath, [serverPath], {
      env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rpc = createJsonRpcClient(mcpChild);
    await rpc.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
        },
      },
      clientInfo: { name: 'gw-strict-test', version: '1.0.0' },
    });
    rpc.notify('notifications/initialized', {});

    const unpinnedPoll = await rpc.request('tools/call', {
      name: 'app_poll_updates',
      arguments: { paneId: 'mcp-pane-1', lastSeq: 0 },
    });
    assert.deepEqual(unpinnedPoll.structuredContent.pendingPaneWakeups, []);

    const missingLockClaim = await rpc.request('tools/call', {
      name: 'app_claim_pane_wakeup',
      arguments: { eventKey: 'evt-alpha-2', paneId: 'mcp-pane-1' },
    });
    assert.equal(missingLockClaim.structuredContent.claimed, false);
    assert.equal(missingLockClaim.structuredContent.reason, 'missing_project_lock');

    const scopeRes = await rpc.request('tools/call', {
      name: 'app_set_pane_scope',
      arguments: { paneId: 'mcp-pane-1', projectId: 'proj-alpha', forceTakeover: true },
    });
    assert.equal(scopeRes.structuredContent.paneScope.owned, true);
    assert.ok(
      scopeRes.structuredContent.pendingPaneWakeups.some((w) => w.event_key === 'evt-alpha-2')
    );

    const standbyRes = await rpc.request('tools/call', {
      name: 'app_set_pane_scope',
      arguments: { paneId: 'mcp-pane-2', projectId: 'proj-alpha', claimIfUnowned: true },
    });
    assert.equal(standbyRes.structuredContent.paneScope.owned, false);
    assert.equal(standbyRes.structuredContent.paneScope.conflict, true);
    assert.deepEqual(standbyRes.structuredContent.pendingPaneWakeups, []);

    const claimByStandby = await rpc.request('tools/call', {
      name: 'app_claim_pane_wakeup',
      arguments: { eventKey: 'evt-alpha-2', paneId: 'mcp-pane-2', projectId: 'proj-alpha' },
    });
    assert.equal(claimByStandby.structuredContent.claimed, false);

    const claimByOwner = await rpc.request('tools/call', {
      name: 'app_claim_pane_wakeup',
      arguments: { eventKey: 'evt-alpha-2', paneId: 'mcp-pane-1', projectId: 'proj-alpha' },
    });
    assert.equal(claimByOwner.structuredContent.claimed, true);

    // 8. UI source & dist checks
    const sidebarSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'session-sidebar.tsx'),
      'utf8'
    );
    const sheetSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'settings-sheet.tsx'),
      'utf8'
    );
    const mcpSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs'),
      'utf8'
    );
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');
    assert.ok(sidebarSrc.includes('本窗格接收唤醒'));
    assert.ok(sidebarSrc.includes('切到此窗格'));
    assert.ok(sheetSrc.includes('严格锁仓模式'));
    assert.ok(mcpSrc.includes("'app_set_pane_scope'"));
    assert.ok(mcpSrc.includes('requireOwner: true'));
    assert.ok(distHtml.includes('gw-pane-lock-bar'));
    assert.ok(!distHtml.includes('\u00b7'));
  } finally {
    if (mcpChild && !mcpChild.killed) {
      mcpChild.kill('SIGTERM');
    }
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Transient gh api retry, formatted sync errors, fast backoff, live aggregation, and wrapped diagnostics UI', async () => {
  const tmpData = makeTempDir('gw-sync-retry-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { ghApiRequest, formatGhApiError } = await import('../src/shared/github-client.mjs');
  const { getAggregatedSyncError } = await import('../src/shared/sync-engine.mjs');
  const { computeTransientSyncRetryDelayMs } = await import('../src/sidecar/poller-sidecar.mjs');
  const db = openDatabase();

  try {
    // 1. formatGhApiError extracts concise tail reason for transient failures and keeps summary ahead of URL
    const tlsFmt = formatGhApiError(
      'gh api repos/acme/alpha/issues?state=open&sort=updated&direction=desc&per_page=100 failed: Get "https://api.github.com/repos/acme/alpha/issues?state=open&sort=updated&direction=desc&per_page=100": net/http: TLS handshake timeout'
    );
    assert.equal(tlsFmt.transient, true);
    assert.ok(tlsFmt.reason.includes('TLS handshake timeout'));
    assert.ok(tlsFmt.summary.includes('网络临时中断'));
    assert.ok(tlsFmt.summary.includes('TLS handshake timeout'));
    assert.ok(!tlsFmt.summary.startsWith('gh api'));

    const eofFmt = formatGhApiError(
      'gh api repos/acme/beta/issues failed: Get "https://api.github.com/repos/acme/beta/issues": EOF'
    );
    assert.equal(eofFmt.transient, true);
    assert.equal(eofFmt.reason, 'EOF');

    const notFoundFmt = formatGhApiError('gh api repos/acme/alpha/issues failed (404): Not Found');
    assert.equal(notFoundFmt.transient, false);

    // 2. ghApiRequest retries GET once on transient network error, never retries 404 or POST
    let getRetryCalls = 0;
    const retriedRes = await ghApiRequest(db, 'repos/acme/alpha/issues', {
      useEtag: false,
      retryOnTransient: true,
      retryDelayMs: 5,
      runnerFn: async () => {
        getRetryCalls += 1;
        if (getRetryCalls === 1) {
          const e = new Error('Command failed');
          e.stderr =
            'Get "https://api.github.com/repos/acme/alpha/issues": net/http: TLS handshake timeout';
          throw e;
        }
        return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
      },
    });
    assert.equal(retriedRes.status, 200);
    assert.deepEqual(retriedRes.data, []);
    assert.equal(getRetryCalls, 2);

    let get404Calls = 0;
    await assert.rejects(
      () =>
        ghApiRequest(db, 'repos/acme/alpha/issues/999', {
          useEtag: false,
          retryOnTransient: true,
          retryDelayMs: 5,
          runnerFn: async () => {
            get404Calls += 1;
            return { stdout: 'HTTP/2.0 404 Not Found\r\n\r\n{"message":"Not Found"}', stderr: '' };
          },
        }),
      /404/
    );
    assert.equal(get404Calls, 1);

    let postCalls = 0;
    await assert.rejects(
      () =>
        ghApiRequest(db, 'repos/acme/alpha/issues/1/comments', {
          method: 'POST',
          body: { body: 'hi' },
          useEtag: false,
          retryOnTransient: true,
          retryDelayMs: 5,
          runnerFn: async () => {
            postCalls += 1;
            const e = new Error('Command failed');
            e.stderr = 'Post "https://api.github.com/repos/acme/alpha/issues/1/comments": EOF';
            throw e;
          },
        }),
      /EOF/
    );
    assert.equal(postCalls, 1);

    // 3. Fast transient retry backoff schedule
    assert.equal(computeTransientSyncRetryDelayMs(1, 300_000), 15_000);
    assert.equal(computeTransientSyncRetryDelayMs(2, 300_000), 30_000);
    assert.equal(computeTransientSyncRetryDelayMs(3, 300_000), 60_000);
    assert.equal(computeTransientSyncRetryDelayMs(5, 300_000), 60_000);
    assert.equal(computeTransientSyncRetryDelayMs(3, 20_000), 20_000);

    // 4. getAggregatedSyncError formats legacy errors, ignores disabled repos, clears when reset, orders non-transient first
    const projects = [
      { id: 'proj-alpha', repo: 'acme/alpha', alias: 'alpha', enabled: true },
      { id: 'proj-beta', repo: 'acme/beta', alias: 'beta', enabled: true },
      { id: 'proj-disabled', repo: 'acme/disabled', alias: 'disabled', enabled: false },
    ];
    db.setKv('project_sync:proj-alpha', {
      syncedAt: 2000,
      lastError:
        'gh api repos/acme/alpha/issues?state=open&sort=updated&direction=desc&per_page=100 failed: Get "https://api.github.com/repos/acme/alpha/issues": net/http: TLS handshake timeout',
    });
    db.setKv('project_sync:proj-disabled', {
      syncedAt: 3000,
      lastError: 'should be ignored because project disabled',
    });
    const aggSingle = getAggregatedSyncError(db, projects);
    assert.equal(aggSingle.lastErrorTransient, true);
    assert.equal(aggSingle.errors.length, 1);
    assert.ok(aggSingle.lastError.startsWith('acme/alpha: 网络临时中断 (net/http: TLS handshake timeout)'));

    db.setKv('project_sync:proj-beta', {
      syncedAt: 1000,
      lastError: 'gh api repos/acme/beta/issues failed (403): Resource not accessible by integration',
      lastErrorRaw:
        'gh api repos/acme/beta/issues failed (403): Resource not accessible by integration',
      lastErrorTransient: false,
    });
    const aggMixed = getAggregatedSyncError(db, projects);
    assert.equal(aggMixed.lastErrorTransient, false);
    assert.equal(aggMixed.errors.length, 2);
    assert.equal(aggMixed.errors[0].projectId, 'proj-beta');
    assert.ok(aggMixed.lastError.includes('另有 1 个仓库异常'));

    db.setKv('project_sync:proj-alpha', { syncedAt: 4000, lastError: '' });
    db.setKv('project_sync:proj-beta', { syncedAt: 4000, lastError: '' });
    const aggCleared = getAggregatedSyncError(db, projects);
    assert.equal(aggCleared.lastError, '');
    assert.equal(aggCleared.errors.length, 0);

    // 5. UI & bundle static assertions
    const appSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'src', 'ui', 'App.tsx'), 'utf8');
    const sheetSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'settings-sheet.tsx'),
      'utf8'
    );
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');
    assert.ok(sheetSrc.includes('gw-diag-error-box'));
    assert.ok(sheetSrc.includes('break-words'));
    assert.ok(!sheetSrc.includes('truncate rounded-md border border-amber-500/30'));
    assert.ok(appSrc.includes('TLS handshake'));
    assert.ok(appSrc.includes('立即重试'));
    assert.ok(distHtml.includes('gw-diag-error-box'));
    assert.ok(!distHtml.includes('\u00b7'));
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('Edge-triggered watchAssignees allows self-assignment without loops/storms, and listSessions sorts strictly by time desc', async () => {
  const tmpData = makeTempDir('gw-assignees-sort-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { normalizeProject } = await import('../src/shared/config.mjs');
  const { syncProject } = await import('../src/shared/github-client.mjs');
  const db = openDatabase();

  let openFeed = [];
  let pass = 0;
  const mockRunner = async (_bin, args) => {
    const endpoint = String(args[args.length - 1] || '');
    if (endpoint.includes('/issues?state=open')) {
      return {
        stdout: `HTTP/2.0 200 OK\r\nETag: "open-${pass}"\r\n\r\n${JSON.stringify(openFeed)}`,
        stderr: '',
      };
    }
    return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
  };

  try {
    // 1. Default watchAssignees is false
    const defaultsProj = normalizeProject({ repo: 'acme/alpha', agentId: 'dev-bot' });
    assert.equal(defaultsProj.watchAssignees, false);

    const projAlpha = {
      ...defaultsProj,
      id: 'proj-alpha',
      alias: 'alpha',
      enabled: true,
      wakeupEnabled: true,
      watchMentions: false,
      watchWorkflows: false,
      watchPinnedComments: false,
      watchAssignees: true,
      baselineOnlyOnFirstSync: true,
      routeMode: 'active-pane',
    };

    // Simulate already-synced repo (project_seeded exists, assignee_seeded does NOT)
    db.setKv('project_seeded:proj-alpha', { seededAt: 1000 });
    db.setKv('project_baseline:proj-alpha', { baselineMs: 1000, seededAt: 1000 });

    // Pass 1: enabling watchAssignees seeds existing open assigned #10 without flooding
    pass = 1;
    openFeed = [
      {
        number: 10,
        title: 'Existing assigned issue',
        body: 'Old backlog',
        state: 'open',
        user: { login: 'alice' },
        assignees: [{ login: 'alice' }],
        labels: [],
        html_url: 'https://github.com/acme/alpha/issues/10',
        created_at: '2026-12-08T01:00:00Z',
        updated_at: '2026-12-08T01:00:00Z',
      },
    ];
    const r1 = await syncProject(db, projAlpha, {
      selfLogin: 'alice',
      syncClosed: false,
      force: true,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r1.detailTriggers.length, 0);
    assert.equal(r1.assigneeResult.isBaseline, true);
    assert.equal(r1.assigneeResult.baselineSeeded.length, 1);
    assert.equal(
      db.getWakeupLogByEventKey('assignee:acme/alpha#10::alice#1')?.status,
      'seeded'
    );
    assert.equal(db.getSession('acme/alpha#10')?.pending_wakeup, false);

    // Pass 2: new self-authored + self-assigned #11 triggers ONCE
    pass = 2;
    openFeed = [
      ...openFeed,
      {
        number: 11,
        title: 'Self assigned new issue',
        body: 'Fix sidebar sorting',
        state: 'open',
        user: { login: 'alice' },
        assignees: [{ login: 'alice' }],
        labels: [],
        html_url: 'https://github.com/acme/alpha/issues/11',
        created_at: '2026-12-08T02:00:00Z',
        updated_at: '2026-12-08T02:00:00Z',
      },
    ];
    const r2 = await syncProject(db, projAlpha, {
      selfLogin: 'alice',
      syncClosed: false,
      force: true,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r2.detailTriggers.length, 1);
    assert.equal(r2.detailTriggers[0].action, '指派');
    assert.equal(r2.detailTriggers[0].matchedRule, 'assignee:@alice');
    assert.equal(r2.detailTriggers[0].eventKey, 'assignee:acme/alpha#11::alice#1');
    assert.equal(db.getSession('acme/alpha#11')?.pending_action, '指派');

    // Pass 3: repeated sync while still assigned never loops
    pass = 3;
    const r3 = await syncProject(db, projAlpha, {
      selfLogin: 'alice',
      syncClosed: false,
      force: true,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r3.detailTriggers.length, 0);

    // Pass 4: unassigning #11 and #10 resets #11 without clobbering label pending_wakeup on #10
    pass = 4;
    db.updateSessionFlags('acme/alpha#10', { pending_wakeup: true, pending_action: '派活' });
    openFeed = [
      {
        ...openFeed[0],
        assignees: [],
        labels: [{ name: '叫醒:dev-bot' }],
      },
      {
        ...openFeed[1],
        assignees: [],
      },
    ];
    const r4 = await syncProject(db, projAlpha, {
      selfLogin: 'alice',
      syncClosed: false,
      force: true,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r4.assigneeResult.clearedKeys.length, 2);
    assert.equal(db.getSession('acme/alpha#11')?.pending_wakeup, false);
    assert.equal(db.getSession('acme/alpha#10')?.pending_wakeup, true);
    assert.equal(db.getSession('acme/alpha#10')?.pending_action, '派活');
    const st11Cleared = db.raw
      .prepare("SELECT active FROM assignee_states WHERE session_key = 'acme/alpha#11'")
      .get();
    assert.equal(st11Cleared?.active, 0);

    // Pass 5: re-assigning #11 fires generation #2
    pass = 5;
    openFeed = [
      openFeed[0],
      {
        ...openFeed[1],
        assignees: [{ login: 'alice' }],
      },
    ];
    const r5 = await syncProject(db, projAlpha, {
      selfLogin: 'alice',
      syncClosed: false,
      force: true,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r5.detailTriggers.length, 1);
    assert.equal(r5.detailTriggers[0].eventKey, 'assignee:acme/alpha#11::alice#2');

    // Pass 6 & 7: disabling watchAssignees clears seed; re-enabling seeds backlog assigned while OFF
    pass = 6;
    await syncProject(
      db,
      { ...projAlpha, watchAssignees: false },
      {
        selfLogin: 'alice',
        syncClosed: false,
        force: true,
        clientOpts: { runnerFn: mockRunner },
      }
    );
    assert.equal(db.getKv('assignee_seeded:proj-alpha', null), null);

    pass = 7;
    openFeed = [
      ...openFeed,
      {
        number: 12,
        title: 'Assigned while disabled',
        body: 'Backlog item',
        state: 'open',
        user: { login: 'alice' },
        assignees: [{ login: 'alice' }],
        labels: [],
        html_url: 'https://github.com/acme/alpha/issues/12',
        created_at: '2026-12-08T03:00:00Z',
        updated_at: '2026-12-08T03:00:00Z',
      },
    ];
    const r7 = await syncProject(db, projAlpha, {
      selfLogin: 'alice',
      syncClosed: false,
      force: true,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r7.detailTriggers.length, 0);
    assert.equal(r7.assigneeResult.isBaseline, true);
    assert.equal(
      db.getWakeupLogByEventKey('assignee:acme/alpha#12::alice#1')?.status,
      'seeded'
    );

    // Muted issue suppression
    pass = 8;
    db.upsertSessions([
      {
        session_key: 'acme/alpha#13',
        project_id: 'proj-alpha',
        repo: 'acme/alpha',
        number: 13,
        kind: 'issue',
        title: 'Muted issue',
        body: 'muted',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/alpha/issues/13',
        last_event_at: 100,
        updated_at_iso: '2026-12-08T03:30:00Z',
        muted: true,
        source: 'github',
      },
    ]);
    openFeed = [
      ...openFeed,
      {
        number: 13,
        title: 'Muted issue',
        body: 'muted',
        state: 'open',
        user: { login: 'alice' },
        assignees: [{ login: 'alice' }],
        labels: [],
        html_url: 'https://github.com/acme/alpha/issues/13',
        created_at: '2026-12-08T03:30:00Z',
        updated_at: '2026-12-08T03:30:00Z',
      },
    ];
    const r8 = await syncProject(db, projAlpha, {
      selfLogin: 'alice',
      syncClosed: false,
      force: true,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r8.detailTriggers.length, 0);

    // deleteProjectData removes assignee_states rows
    db.deleteProjectData('proj-alpha');
    const leftRows = db.raw
      .prepare("SELECT COUNT(*) AS cnt FROM assignee_states WHERE project_id = 'proj-alpha'")
      .get();
    assert.equal(Number(leftRows.cnt), 0);

    // 2. Strict time-descending listSessions ordering (unread/pending/pinned do NOT lift old items)
    db.upsertSessions([
      {
        session_key: 'acme/beta#1',
        project_id: 'proj-beta',
        repo: 'acme/beta',
        number: 1,
        kind: 'issue',
        title: 'Old unread pinned pending',
        body: 'old',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/beta/issues/1',
        last_event_at: 1000,
        updated_at_iso: '2026-12-07T01:00:00Z',
        unread_count: 5,
        pinned: true,
        pending_wakeup: true,
        source: 'github',
      },
      {
        session_key: 'acme/beta#2',
        project_id: 'proj-beta',
        repo: 'acme/beta',
        number: 2,
        kind: 'issue',
        title: 'Middle read',
        body: 'mid',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/beta/issues/2',
        last_event_at: 2000,
        updated_at_iso: '2026-12-07T02:00:00Z',
        unread_count: 0,
        source: 'github',
      },
      {
        session_key: 'acme/beta#3',
        project_id: 'proj-beta',
        repo: 'acme/beta',
        number: 3,
        kind: 'issue',
        title: 'Newest read',
        body: 'new',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/beta/issues/3',
        last_event_at: 3000,
        updated_at_iso: '2026-12-07T03:00:00Z',
        unread_count: 0,
        source: 'github',
      },
      {
        session_key: 'acme/beta#5',
        project_id: 'proj-beta',
        repo: 'acme/beta',
        number: 5,
        kind: 'issue',
        title: 'Tie low',
        body: 'tie',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/beta/issues/5',
        last_event_at: 4000,
        updated_at_iso: '2026-12-07T04:00:00Z',
        unread_count: 0,
        source: 'github',
      },
      {
        session_key: 'acme/beta#12',
        project_id: 'proj-beta',
        repo: 'acme/beta',
        number: 12,
        kind: 'issue',
        title: 'Tie high',
        body: 'tie',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/beta/issues/12',
        last_event_at: 4000,
        updated_at_iso: '2026-12-07T04:00:00Z',
        unread_count: 0,
        source: 'github',
      },
    ]);
    const sortedBeta = db.listSessions({ projectId: 'proj-beta' });
    assert.deepEqual(
      sortedBeta.map((s) => s.number),
      [12, 5, 3, 2, 1]
    );

    // 3. MCP/UI/bundle static assertions
    const mcpSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs'),
      'utf8'
    );
    const sheetSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'settings-sheet.tsx'),
      'utf8'
    );
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');
    assert.ok(mcpSrc.includes('watchAssignees:'));
    assert.ok(sheetSrc.includes('指派给我自动唤醒'));
    assert.ok(sheetSrc.includes('支持自己指派给自己'));
    assert.ok(distHtml.includes('gw-qr-assignees'));
    assert.ok(!distHtml.includes('\u00b7'));
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('markAllSessionsRead & app_mark_all_read clear unread_count cleanly while preserving pending_wakeup, pinned, and muted', async () => {
  const tmpData = makeTempDir('gw-mark-all-read-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { saveConfig, upsertProjectConfig } = await import('../src/shared/config.mjs');
  const db = openDatabase();
  let mcpChild = null;

  try {
    saveConfig({ demoMode: false, demoCleared: true, wakeupEnabled: false });
    upsertProjectConfig({ id: 'proj-alpha', repo: 'acme/alpha', alias: 'alpha', agentId: 'dev-bot' });
    upsertProjectConfig({ id: 'proj-beta', repo: 'acme/beta', alias: 'beta', agentId: 'dev-bot' });

    db.upsertSessions([
      {
        session_key: 'acme/alpha#1',
        project_id: 'proj-alpha',
        repo: 'acme/alpha',
        number: 1,
        kind: 'issue',
        title: 'Unread pending pinned',
        body: 'body 1',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/alpha/issues/1',
        last_event_at: 3000,
        updated_at_iso: '2026-12-08T01:00:00Z',
        unread_count: 3,
        pending_wakeup: true,
        pending_action: '派活',
        pinned: true,
        source: 'github',
      },
      {
        session_key: 'acme/alpha#2',
        project_id: 'proj-alpha',
        repo: 'acme/alpha',
        number: 2,
        kind: 'pr',
        title: 'Unread muted',
        body: 'body 2',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/alpha/pull/2',
        last_event_at: 2000,
        updated_at_iso: '2026-12-08T00:50:00Z',
        unread_count: 1,
        muted: true,
        source: 'github',
      },
      {
        session_key: 'acme/beta#3',
        project_id: 'proj-beta',
        repo: 'acme/beta',
        number: 3,
        kind: 'issue',
        title: 'Beta unread',
        body: 'body 3',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/beta/issues/3',
        last_event_at: 1000,
        updated_at_iso: '2026-12-08T00:40:00Z',
        unread_count: 4,
        source: 'github',
      },
    ]);

    const seqBefore = db.getSyncSeq();
    const resAlpha = db.markAllSessionsRead({ projectId: 'proj-alpha' });
    assert.equal(resAlpha.updated, 2);
    assert.ok(db.getSyncSeq() > seqBefore);

    const s1 = db.getSession('acme/alpha#1');
    const s2 = db.getSession('acme/alpha#2');
    const s3 = db.getSession('acme/beta#3');
    assert.equal(s1?.unread_count, 0);
    assert.equal(s1?.pending_wakeup, true);
    assert.equal(s1?.pending_action, '派活');
    assert.equal(s1?.pinned, true);
    assert.equal(s2?.unread_count, 0);
    assert.equal(s2?.muted, true);
    assert.equal(s3?.unread_count, 4);

    assert.equal(db.markAllSessionsRead({ projectId: 'proj-alpha' }).updated, 0);
    assert.equal(db.markAllSessionsRead({ projectIds: [] }).updated, 0);
    assert.equal(db.getSession('acme/beta#3')?.unread_count, 4);
    assert.equal(db.markAllSessionsRead().updated, 1);
    assert.equal(db.getSession('acme/beta#3')?.unread_count, 0);

    // Re-seed unread across both projects for MCP stdio app_mark_all_read verification
    db.updateSessionFlags('acme/alpha#1', { unread_count: 2 });
    db.updateSessionFlags('acme/beta#3', { unread_count: 5 });

    const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
    mcpChild = spawn(process.execPath, [serverPath], {
      env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rpc = createJsonRpcClient(mcpChild);
    await rpc.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
        },
      },
      clientInfo: { name: 'gw-mark-read-test', version: '1.0.0' },
    });
    rpc.notify('notifications/initialized', {});

    const rpcRes = await rpc.request('tools/call', {
      name: 'app_mark_all_read',
      arguments: { projectId: 'proj-alpha', paneId: 'pane-mark-1' },
    });
    assert.equal(rpcRes.structuredContent.markAllReadResult.updated, 1);
    assert.equal(db.getSession('acme/alpha#1')?.unread_count, 0);
    assert.equal(db.getSession('acme/beta#3')?.unread_count, 5);

    const sidebarSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'session-sidebar.tsx'),
      'utf8'
    );
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');
    assert.ok(sidebarSrc.includes('全部标为已读'));
    assert.ok(distHtml.includes('gw-mark-all-read-btn'));
    assert.ok(!distHtml.includes('\u00b7'));
  } finally {
    if (mcpChild && !mcpChild.killed) {
      mcpChild.kill('SIGTERM');
    }
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('full-text search covers s.body, t.body, authors, multi-term AND, LIKE escaping, snippets, and right-panel search UI markers', async () => {
  const tmpData = makeTempDir('gw-search-fulltext-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase, tokenizeSearchTerms, escapeSqlLike, buildSearchSnippet } = await import(
    '../src/shared/db.mjs'
  );
  const { saveConfig, upsertProjectConfig } = await import('../src/shared/config.mjs');
  const db = openDatabase();
  let mcpChild = null;

  try {
    assert.deepEqual(tokenizeSearchTerms('  Alpha   beta ALPHA beta  '), ['alpha', 'beta']);
    assert.equal(escapeSqlLike('100%_foo\\bar'), '100\\%\\_foo\\\\bar');
    const longText =
      '<!-- hidden comment --> Start of long opening body that leads up to the uniqueMarker term in the middle and continues with lots of extra context well past the snippet length limit.';
    const snippet = buildSearchSnippet(longText, ['uniquemarker'], 60);
    assert.ok(snippet.includes('uniqueMarker'));
    assert.ok(!snippet.includes('<!--'));
    assert.ok(!snippet.includes('\u00b7'));

    saveConfig({ demoMode: false, demoCleared: true, wakeupEnabled: false });
    upsertProjectConfig({ id: 'proj-alpha', repo: 'acme/alpha', alias: 'alpha', agentId: 'dev-bot' });
    upsertProjectConfig({ id: 'proj-beta', repo: 'acme/beta', alias: 'beta', agentId: 'dev-bot' });

    db.upsertSessions([
      {
        session_key: 'acme/alpha#101',
        project_id: 'proj-alpha',
        repo: 'acme/alpha',
        number: 101,
        kind: 'issue',
        title: 'Auth fix',
        body: 'Investigate OAuth token expiry in staging environment',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/alpha/issues/101',
        labels: [{ name: 'bug', color: 'd93f0b' }],
        last_event_at: 2000,
        updated_at_iso: '2026-12-08T01:00:00Z',
        unread_count: 5,
        source: 'github',
      },
      {
        session_key: 'acme/alpha#102',
        project_id: 'proj-alpha',
        repo: 'acme/alpha',
        number: 102,
        kind: 'pr',
        title: 'Payment retry logic',
        body: 'Initial opening summary without search target',
        state: 'open',
        author_login: 'bob',
        html_url: 'https://github.com/acme/alpha/pull/102',
        last_event_at: 4000,
        updated_at_iso: '2026-12-08T02:00:00Z',
        unread_count: 0,
        source: 'github',
      },
      {
        session_key: 'acme/beta#103',
        project_id: 'proj-beta',
        repo: 'acme/beta',
        number: 103,
        kind: 'issue',
        title: 'Beta webhook handler',
        body: 'Cross repo canary_trace details inside beta opening body',
        state: 'open',
        author_login: 'alice',
        html_url: 'https://github.com/acme/beta/issues/103',
        last_event_at: 5000,
        updated_at_iso: '2026-12-08T03:00:00Z',
        unread_count: 0,
        source: 'github',
      },
    ]);

    db.upsertTimelineEvents('acme/alpha#101', [
      {
        event_uid: 'ev-c1',
        event_type: 'comment',
        author_login: 'bob',
        body: 'Reproduced 100% failure on foo_bar and path a\\b during verification.',
        created_at_ms: 1900,
      },
    ]);
    db.upsertTimelineEvents('acme/alpha#102', [
      {
        event_uid: 'ev-c2',
        event_type: 'comment',
        author_login: 'alice',
        body: 'First status update before canary check.',
        created_at_ms: 3500,
      },
      {
        event_uid: 'ev-c3',
        event_type: 'comment',
        author_login: 'charlie',
        body: 'Retry backoff token canary_trace succeeded after three attempts.',
        created_at_ms: 3900,
      },
    ]);

    // 1. Opening s.body search & snippet
    const bodyHits = db.searchSessionsWithSnippets({ query: 'expiry' });
    assert.deepEqual(
      bodyHits.map((s) => s.session_key),
      ['acme/alpha#101']
    );
    assert.equal(bodyHits[0].match_source, 'body');
    assert.equal(bodyHits[0].match_author, 'alice');
    assert.equal(bodyHits[0].match_event_uid, '');
    assert.ok(bodyHits[0].match_snippet.includes('expiry'));

    // 2. Comment t.body search & snippet with project scoping + time-desc sort regardless of unread_count
    const commentHitsAlpha = db.searchSessionsWithSnippets({
      projectId: 'proj-alpha',
      query: 'canary_trace',
    });
    assert.deepEqual(
      commentHitsAlpha.map((s) => s.session_key),
      ['acme/alpha#102']
    );
    assert.equal(commentHitsAlpha[0].match_source, 'comment');
    assert.equal(commentHitsAlpha[0].match_author, 'charlie');
    assert.equal(commentHitsAlpha[0].match_event_uid, 'ev-c3');
    assert.equal(commentHitsAlpha[0].match_count, 1);
    assert.ok(commentHitsAlpha[0].match_snippet.includes('canary_trace'));

    // Strictly time-descending even when unread=5 is older than unread=0
    const alphaOrdered = db.listSessions({ projectId: 'proj-alpha' });
    assert.deepEqual(
      alphaOrdered.map((s) => s.session_key),
      ['acme/alpha#102', 'acme/alpha#101']
    );

    // 3. Author search (session author & timeline author)
    assert.deepEqual(
      db.listSessions({ query: 'charlie' }).map((s) => s.session_key),
      ['acme/alpha#102']
    );
    assert.deepEqual(
      db.listSessions({ query: 'alice' }).map((s) => s.session_key),
      ['acme/beta#103', 'acme/alpha#101', 'acme/alpha#102'].sort((a, b) => {
        const order = { 'acme/beta#103': 0, 'acme/alpha#102': 1, 'acme/alpha#101': 2 };
        return order[a] - order[b];
      })
    );

    // 4. Multi-term AND across title + comment
    assert.deepEqual(
      db.listSessions({ query: 'payment canary_trace' }).map((s) => s.session_key),
      ['acme/alpha#102']
    );
    assert.deepEqual(db.listSessions({ query: 'payment nonexistent_xyz' }), []);

    // 5. SQLite LIKE wildcard escaping
    assert.deepEqual(
      db.listSessions({ query: '100%' }).map((s) => s.session_key),
      ['acme/alpha#101']
    );
    assert.deepEqual(
      db.listSessions({ query: 'foo_bar' }).map((s) => s.session_key),
      ['acme/alpha#101']
    );
    assert.deepEqual(
      db.listSessions({ query: 'a\\b' }).map((s) => s.session_key),
      ['acme/alpha#101']
    );

    // 6. #number & title meta source
    assert.deepEqual(
      db.listSessions({ query: '#102' }).map((s) => s.session_key),
      ['acme/alpha#102']
    );
    const titleHit = db.searchSessionsWithSnippets({ query: 'webhook' });
    assert.equal(titleHit[0].match_source, 'title');
    const metaHit = db.searchSessionsWithSnippets({ query: 'bug' });
    assert.equal(metaHit[0].match_source, 'meta');

    // 7. MCP stdio app_search_sessions with projectId scoping and snippets
    const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
    mcpChild = spawn(process.execPath, [serverPath], {
      env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rpc = createJsonRpcClient(mcpChild);
    await rpc.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
        },
      },
      clientInfo: { name: 'gw-search-test', version: '1.0.0' },
    });
    rpc.notify('notifications/initialized', {});

    const rpcSearch = await rpc.request('tools/call', {
      name: 'app_search_sessions',
      arguments: { query: 'canary_trace', projectId: 'proj-alpha', filter: 'all', limit: 50 },
    });
    const returned = rpcSearch.structuredContent.sessions;
    assert.equal(returned.length, 1);
    assert.equal(returned[0].session_key, 'acme/alpha#102');
    assert.equal(returned[0].match_source, 'comment');
    assert.equal(returned[0].match_author, 'charlie');
    assert.equal(returned[0].match_event_uid, 'ev-c3');
    assert.equal(returned[0].match_count, 1);
    assert.ok(returned[0].match_snippet.includes('canary_trace'));

    // 8. UI source labels, built dist/app.html markers, zero middle dots, zero innerHTML
    const headerSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'conversation-header.tsx'),
      'utf8'
    );
    const appSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'src', 'ui', 'App.tsx'), 'utf8');
    const sidebarSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'session-sidebar.tsx'),
      'utf8'
    );
    const highlightSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'lib', 'highlight.tsx'),
      'utf8'
    );
    const mdViewSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'markdown-view.tsx'),
      'utf8'
    );
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');

    assert.ok(headerSrc.includes('仅看命中'));
    assert.ok(headerSrc.includes('搜索当前会话消息内容'));
    assert.ok(headerSrc.includes('在当前会话中搜索'));
    assert.ok(appSrc.includes('compareSemver'));
    assert.ok(appSrc.includes('插件已更新至'));
    assert.ok(sidebarSrc.includes('gw-search-snippet'));
    for (const marker of [
      'gw-thread-search-toggle',
      'gw-thread-search-bar',
      'gw-thread-search-input',
      'gw-search-snippet',
      'gw-search-mark',
    ]) {
      assert.ok(distHtml.includes(marker), `dist/app.html missing marker ${marker}`);
    }
    assert.ok(!distHtml.includes('\u00b7'));
    for (const src of [headerSrc, appSrc, sidebarSrc, highlightSrc, mdViewSrc]) {
      assert.ok(!src.includes('\u00b7'));
      assert.ok(!src.includes('innerHTML'));
      assert.ok(!src.includes('dangerouslySetInnerHTML'));
    }
  } finally {
    if (mcpChild && !mcpChild.killed) {
      mcpChild.kill('SIGTERM');
    }
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('per-repo git/gh login auto-sync resolves multi-account identity dynamically and removes hardcoded handles', async () => {
  const tmpData = makeTempDir('gw-repo-auth-sync-');
  const tmpRepos = makeTempDir('gw-repo-gitcfg-');
  const prevGlobalGitCfg = process.env.GIT_CONFIG_GLOBAL;
  const prevNoSysGitCfg = process.env.GIT_CONFIG_NOSYSTEM;
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  process.env.GIT_CONFIG_GLOBAL = '/dev/null';
  process.env.GIT_CONFIG_NOSYSTEM = '1';

  const {
    isValidGitHubLogin,
    parseGitHubNoreplyLogin,
    parseHttpsRemoteUsername,
    detectRepoGitHubIdentity,
  } = await import('../src/shared/workspace.mjs');
  const { checkGhAuth } = await import('../src/shared/github-client.mjs');
  const { normalizeProject, upsertProjectConfig } = await import('../src/shared/config.mjs');

  try {
    // 1. Validation & parser unit checks
    assert.equal(isValidGitHubLogin('alice-dev'), true);
    assert.equal(isValidGitHubLogin('@bob99'), true);
    assert.equal(isValidGitHubLogin('Alice Smith'), false);
    assert.equal(isValidGitHubLogin('git'), false);
    assert.equal(isValidGitHubLogin('x-access-token'), false);
    assert.equal(isValidGitHubLogin('alice@example.com'), false);
    assert.equal(isValidGitHubLogin(''), false);

    assert.equal(
      parseGitHubNoreplyLogin('123456+alice-dev@users.noreply.github.com'),
      'alice-dev'
    );
    assert.equal(parseGitHubNoreplyLogin('bob@users.noreply.github.com'), 'bob');
    assert.equal(parseGitHubNoreplyLogin('dev@company.com'), '');

    assert.equal(
      parseHttpsRemoteUsername('https://bob-work@github.com/acme/alpha.git'),
      'bob-work'
    );
    assert.equal(
      parseHttpsRemoteUsername('https://x-access-token@github.com/acme/alpha.git'),
      ''
    );
    assert.equal(parseHttpsRemoteUsername('git@github.com:acme/alpha.git'), '');

    // 2. Real git repos priority check
    const initRepo = (name, cfgCmds = []) => {
      const dir = path.join(tmpRepos, name);
      fs.mkdirSync(dir, { recursive: true });
      execFileSync('git', ['-C', dir, 'init'], { stdio: 'ignore' });
      for (const args of cfgCmds) {
        execFileSync('git', ['-C', dir, 'config', ...args], { stdio: 'ignore' });
      }
      return dir;
    };

    const r1 = initRepo('r1', [
      ['--local', 'github.user', 'work-dev'],
      ['--local', 'user.email', '99+other@users.noreply.github.com'],
    ]);
    const i1 = detectRepoGitHubIdentity(r1, {
      ghLogin: 'personal-acc',
      ghAccounts: ['personal-acc', 'work-dev'],
      skipCache: true,
    });
    assert.equal(i1.login, 'work-dev');
    assert.equal(i1.source, 'git_local_github_user');

    const r2 = initRepo('r2', [
      ['--local', 'user.email', '42+alice-bot@users.noreply.github.com'],
      ['--local', 'user.name', 'Alice Smith'],
    ]);
    const i2 = detectRepoGitHubIdentity(r2, { ghLogin: 'fallback-gh', skipCache: true });
    assert.equal(i2.login, 'alice-bot');
    assert.equal(i2.source, 'git_local_noreply');

    const r3 = initRepo('r3', [['--local', 'user.name', 'WorkDev']]);
    const i3 = detectRepoGitHubIdentity(r3, {
      ghLogin: 'personal-acc',
      ghAccounts: ['personal-acc', 'workdev'],
      skipCache: true,
    });
    assert.equal(i3.login, 'workdev');
    assert.equal(i3.source, 'git_local_matched_gh');

    const r4 = initRepo('r4', [['--local', 'user.name', 'Alice Smith']]);
    const i4 = detectRepoGitHubIdentity(r4, { ghLogin: 'personal-acc', skipCache: true });
    assert.equal(i4.login, 'personal-acc');
    assert.equal(i4.source, 'gh_cli');
    assert.equal(i4.gitLocalUserName, '');

    const r5 = initRepo('r5', [['--local', 'user.name', 'bob-local']]);
    const i5 = detectRepoGitHubIdentity(r5, { ghLogin: '', skipCache: true });
    assert.equal(i5.login, 'bob-local');
    assert.equal(i5.source, 'git_local_user_name');

    // 3. Config defaults allow empty agentId & clearing back to auto-sync
    const norm = normalizeProject({ repo: 'acme/alpha' });
    assert.equal(norm.agentId, '');
    upsertProjectConfig({ repo: 'acme/alpha', agentId: 'old-bot' });
    const cleared = upsertProjectConfig({ repo: 'acme/alpha', agentId: '' });
    assert.equal(cleared.project.agentId, '');

    // 4. Multi-account checkGhAuth returns accounts[] alongside active userLogin
    const multiAuth = await checkGhAuth({
      runnerFn: async () => ({
        stdout: [
          'github.com',
          '  ✓ Logged in to github.com account work-dev (keyring)',
          '  - Active account: false',
          '  ✓ Logged in to github.com account alice (keyring)',
          '  - Active account: true',
        ].join('\n'),
        stderr: '',
      }),
    });
    assert.equal(multiAuth.ok, true);
    assert.equal(multiAuth.userLogin, 'alice');
    assert.deepEqual(multiAuth.accounts, ['work-dev', 'alice']);

    // 5. Verify zero hardcoded personal handles remain in runtime/UI sources
    for (const rel of [
      'src/shared/config.mjs',
      'src/shared/workspace.mjs',
      'src/shared/protocol.mjs',
      'src/server/mcp-server.mjs',
      'src/ui/components/settings-sheet.tsx',
      'src/ui/message-parser.mjs',
    ]) {
      const txt = fs.readFileSync(path.join(PLUGIN_ROOT, rel), 'utf8');
      assert.ok(!txt.toLowerCase().includes('yuec'), `${rel} still contains hardcoded yuec`);
    }
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');
    assert.ok(distHtml.includes('gw-account-sync-badge'));
    assert.ok(!distHtml.includes('\u00b7'));
  } finally {
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    if (prevGlobalGitCfg === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = prevGlobalGitCfg;
    if (prevNoSysGitCfg === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
    else process.env.GIT_CONFIG_NOSYSTEM = prevNoSysGitCfg;
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpRepos, { recursive: true, force: true });
  }
});

test('default account-related filtering marks assignees/reviewers/mentions/labels accurately and fails open without login', async () => {
  const tmpData = makeTempDir('gw-only-mine-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase, labelMatchesAnyHandle } = await import('../src/shared/db.mjs');
  const { saveConfig, upsertProjectConfig } = await import('../src/shared/config.mjs');
  const db = openDatabase();
  let mcpChild = null;

  try {
    assert.equal(labelMatchesAnyHandle('负责人:alice', ['alice']), true);
    assert.equal(labelMatchesAnyHandle('叫醒:alice', ['alice']), true);
    assert.equal(labelMatchesAnyHandle('alice', ['alice']), true);
    assert.equal(labelMatchesAnyHandle('负责人:bob', ['alice']), false);
    assert.equal(labelMatchesAnyHandle('bug', ['alice']), false);
    assert.equal(labelMatchesAnyHandle('alice2', ['alice']), false);

    saveConfig({ demoMode: false, demoCleared: true, wakeupEnabled: false });
    const { project } = upsertProjectConfig({
      id: 'proj-alpha',
      repo: 'acme/alpha',
      alias: 'alpha',
      agentId: '',
    });

    db.upsertSessions([
      {
        session_key: 'acme/alpha#1',
        project_id: project.id,
        repo: 'acme/alpha',
        number: 1,
        kind: 'issue',
        title: 'Created by alice',
        body: 'Authored directly',
        state: 'open',
        author_login: 'alice',
        assignees: ['bob'],
        last_event_at: 9000,
        source: 'github',
      },
      {
        session_key: 'acme/alpha#2',
        project_id: project.id,
        repo: 'acme/alpha',
        number: 2,
        kind: 'issue',
        title: 'Assigned to alice',
        body: 'Teammate authored',
        state: 'open',
        author_login: 'bob',
        assignees: ['alice'],
        last_event_at: 8000,
        source: 'github',
      },
      {
        session_key: 'acme/alpha#3',
        project_id: project.id,
        repo: 'acme/alpha',
        number: 3,
        kind: 'pr',
        title: 'PR requesting alice review',
        body: 'Teammate PR',
        state: 'open',
        author_login: 'bob',
        reviewers: ['alice'],
        last_event_at: 7000,
        source: 'github',
      },
      {
        session_key: 'acme/alpha#4',
        project_id: project.id,
        repo: 'acme/alpha',
        number: 4,
        kind: 'issue',
        title: 'Timeline @mention for alice',
        body: 'No direct metadata match',
        state: 'open',
        author_login: 'bob',
        last_event_at: 6000,
        source: 'github',
      },
      {
        session_key: 'acme/alpha#5',
        project_id: project.id,
        repo: 'acme/alpha',
        number: 5,
        kind: 'issue',
        title: 'Labeled for alice',
        body: 'Label match only',
        state: 'open',
        author_login: 'bob',
        labels: [{ name: '负责人:alice' }],
        last_event_at: 5000,
        source: 'github',
      },
      {
        session_key: 'acme/alpha#6',
        project_id: project.id,
        repo: 'acme/alpha',
        number: 6,
        kind: 'pr',
        title: 'Unrelated teammate PR with CI failure',
        body: 'No relation to alice',
        state: 'open',
        author_login: 'bob',
        assignees: ['carol'],
        reviewers: ['dave'],
        pending_wakeup: true,
        pending_action: 'CI 失败',
        last_event_at: 4000,
        source: 'github',
      },
      {
        session_key: 'acme/alpha#7',
        project_id: project.id,
        repo: 'acme/alpha',
        number: 7,
        kind: 'issue',
        title: 'Unrelated teammate Issue',
        body: 'Completely unrelated',
        state: 'open',
        author_login: 'bob',
        last_event_at: 3000,
        source: 'github',
      },
    ]);

    db.upsertTimelineEvents('acme/alpha#4', [
      {
        event_uid: 'c-mention-alice',
        event_type: 'comment',
        author_login: 'bob',
        body: 'cc @alice please take a look',
        created_at_ms: 6100,
      },
    ]);

    // Verify partial upsert omitting assignees preserves ['alice'], and explicit [] clears it
    db.upsertSessions([
      {
        session_key: 'acme/alpha#2',
        project_id: project.id,
        repo: 'acme/alpha',
        number: 2,
        kind: 'issue',
        title: 'Assigned to alice (updated)',
        state: 'open',
        last_event_at: 8100,
        source: 'github',
      },
    ]);
    assert.deepEqual(db.getSession('acme/alpha#2')?.assignees, ['alice']);
    db.upsertSessions([
      {
        session_key: 'acme/alpha#1',
        project_id: project.id,
        repo: 'acme/alpha',
        number: 1,
        kind: 'issue',
        title: 'Created by alice',
        state: 'open',
        assignees: [],
        last_event_at: 9000,
        source: 'github',
      },
    ]);
    assert.deepEqual(db.getSession('acme/alpha#1')?.assignees, []);

    const projWithLogin = [{ ...project, resolvedLogin: 'alice' }];
    const annotated = db.annotateSessionsRelation(db.listSessions(), projWithLogin, {
      ghLogin: 'alice',
    });
    const relByNum = Object.fromEntries(annotated.map((s) => [s.number, s.related_to_me]));
    assert.deepEqual(relByNum, {
      1: true,
      2: true,
      3: true,
      4: true,
      5: true,
      6: false,
      7: false,
    });

    // Fail-open when no account login is detected
    const failOpen = db.annotateSessionsRelation(db.listSessions(), [project], { ghLogin: '' });
    assert.ok(failOpen.every((s) => s.related_to_me === true));

    // Cache active gh user for MCP stdio test
    db.setKv('gh_auth_cache', { ok: true, userLogin: 'alice', accounts: ['alice'] });

    const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
    mcpChild = spawn(process.execPath, [serverPath], {
      env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rpc = createJsonRpcClient(mcpChild);
    await rpc.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
        },
      },
      clientInfo: { name: 'gw-only-mine-test', version: '1.0.0' },
    });
    rpc.notify('notifications/initialized', {});

    const allRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_list_sessions',
      arguments: { limit: 50 },
    });
    assert.equal(allRes.structuredContent.sessions.length, 7);
    assert.equal(
      allRes.structuredContent.sessions.find((s) => s.number === 7)?.related_to_me,
      false
    );

    const mineRes = await rpc.request('tools/call', {
      name: 'gh_wakeup_list_sessions',
      arguments: { onlyMine: true, limit: 50 },
    });
    assert.deepEqual(
      mineRes.structuredContent.sessions.map((s) => s.number),
      [1, 2, 3, 4, 5]
    );

    const searchRes = await rpc.request('tools/call', {
      name: 'app_search_sessions',
      arguments: { query: 'unrelated', limit: 50 },
    });
    assert.equal(searchRes.structuredContent.sessions.length, 2);
    assert.ok(searchRes.structuredContent.sessions.every((s) => s.related_to_me === false));

    const appSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'src', 'ui', 'App.tsx'), 'utf8');
    const sidebarSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'session-sidebar.tsx'),
      'utf8'
    );
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');
    assert.ok(appSrc.includes('const [onlyMine, setOnlyMine] = React.useState(true);'));
    assert.ok(sidebarSrc.includes('与我相关'));
    assert.ok(sidebarSrc.includes('看全部'));
    assert.ok(sidebarSrc.includes('仅看我的'));
    assert.ok(distHtml.includes('gw-only-mine-bar'));
    assert.ok(distHtml.includes('gw-only-mine-toggle'));
    assert.ok(!distHtml.includes('\u00b7'));
  } finally {
    if (mcpChild && !mcpChild.killed) {
      mcpChild.kill('SIGTERM');
    }
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('polling interval defaults to 30s (min 15s) and syncProject skips unchanged watched details and throttles closed sync', async () => {
  const tmpData = makeTempDir('gw-slim-poll-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { DEFAULT_GLOBAL_CONFIG, normalizeProject } = await import('../src/shared/config.mjs');
  const { CLOSED_SYNC_INTERVAL_MS, syncProject } = await import('../src/shared/github-client.mjs');
  const db = openDatabase();

  let openFeed = [];
  let closedFeed = [];
  let calls = [];
  const mockRunner = async (_bin, args) => {
    const endpoint = String(args[args.length - 1] || '');
    calls.push(endpoint);
    if (endpoint.includes('/issues?state=open')) {
      return {
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(openFeed)}`,
        stderr: '',
      };
    }
    if (endpoint.includes('/issues?state=closed')) {
      return {
        stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(closedFeed)}`,
        stderr: '',
      };
    }
    return { stdout: 'HTTP/2.0 200 OK\r\n\r\n[]', stderr: '' };
  };

  try {
    // 1. Default 30s & clamp bounds [15, 3600]
    assert.equal(CLOSED_SYNC_INTERVAL_MS, 300_000);
    assert.equal(DEFAULT_GLOBAL_CONFIG.defaultPollIntervalSec, 30);
    assert.equal(normalizeProject({ repo: 'acme/slim' }).pollIntervalSec, 30);
    assert.equal(normalizeProject({ repo: 'acme/slim', pollIntervalSec: 5 }).pollIntervalSec, 15);
    assert.equal(
      normalizeProject({ repo: 'acme/slim', pollIntervalSec: 9999 }).pollIntervalSec,
      3600
    );

    const projSlim = {
      ...normalizeProject({ repo: 'acme/slim', agentId: 'alice' }),
      id: 'proj-slim',
      alias: 'slim',
      enabled: true,
      wakeupEnabled: true,
      prInboxNumber: 2,
      watchMentions: false,
      watchAssignees: false,
      watchWorkflows: false,
      watchPinnedComments: false,
      baselineOnlyOnFirstSync: true,
      routeMode: 'active-pane',
    };

    const makeOpenIssue = (number, { updatedAt = '2026-12-08T01:00:00Z', comments = 0 } = {}) => ({
      number,
      title: `Issue ${number}`,
      body: `Opening ${number}`,
      state: 'open',
      user: { login: 'bob' },
      assignees: [],
      labels: [],
      comments,
      html_url: `https://github.com/acme/slim/issues/${number}`,
      created_at: '2026-12-08T01:00:00Z',
      updated_at: updatedAt,
    });

    // Pass 1: Initial sync seeds open + closed + unseeded open item details
    openFeed = [makeOpenIssue(1), makeOpenIssue(2)];
    closedFeed = [];
    calls = [];
    const r1 = await syncProject(db, projSlim, {
      selfLogin: 'alice',
      syncClosed: true,
      force: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r1.closedSynced, true);
    assert.equal(r1.detailSyncedCount, 2);

    // Mark #1 pinned+participated and active_view; #2 is already prInboxNumber=2
    db.updateSessionFlags('acme/slim#1', { pinned: true, participated: true });
    db.setActiveView('proj-slim', 'acme/slim#1');

    // Pass 2: Idle background poll (!force) with unchanged items -> ONLY 1 open call!
    calls = [];
    const r2 = await syncProject(db, projSlim, {
      selfLogin: 'alice',
      syncClosed: true,
      force: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r2.closedSynced, false);
    assert.equal(r2.detailSyncedCount, 0);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('/issues?state=open'));

    // Pass 3: Comment count delta on #1 (!force) refreshes ONLY #1 detail, skips #2 and closed
    openFeed = [makeOpenIssue(1, { comments: 1 }), makeOpenIssue(2)];
    calls = [];
    const r3 = await syncProject(db, projSlim, {
      selfLogin: 'alice',
      syncClosed: true,
      force: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r3.closedSynced, false);
    assert.equal(r3.detailSyncedCount, 1);
    assert.ok(calls.some((c) => c.includes('/issues/1/comments')));
    assert.ok(!calls.some((c) => c.includes('/issues/2/comments')));

    // Pass 4: Previously open item #2 disappears from open feed -> immediate closed sync
    openFeed = [makeOpenIssue(1, { comments: 1 })];
    calls = [];
    const r4 = await syncProject(db, projSlim, {
      selfLogin: 'alice',
      syncClosed: true,
      force: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r4.closedSynced, true);
    assert.equal(r4.detailSyncedCount, 0);
    assert.ok(calls.some((c) => c.includes('/issues?state=closed')));

    // Pass 5: Manual refresh (force: true) forces closed + watched/active_view detail
    calls = [];
    const r5 = await syncProject(db, projSlim, {
      selfLogin: 'alice',
      syncClosed: true,
      force: true,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r5.closedSynced, true);
    assert.equal(r5.detailSyncedCount, 1);
    assert.ok(calls.some((c) => c.includes('/issues?state=closed')));
    assert.ok(calls.some((c) => c.includes('/issues/1/comments')));

    // Pass 6: Backdating closed_sync timestamp > 5 min triggers scheduled closed sync even on !force
    db.setKv('closed_sync:proj-slim', { syncedAt: Date.now() - CLOSED_SYNC_INTERVAL_MS - 1000 });
    calls = [];
    const r6 = await syncProject(db, projSlim, {
      selfLogin: 'alice',
      syncClosed: true,
      force: false,
      clientOpts: { runnerFn: mockRunner },
    });
    assert.equal(r6.closedSynced, true);
    assert.equal(r6.detailSyncedCount, 0);

    const sheetSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'settings-sheet.tsx'),
      'utf8'
    );
    assert.ok(sheetSrc.includes("useState('30')"));
    assert.ok(!sheetSrc.includes('\u00b7'));
  } finally {
    db.close();
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('unbound workspace stays browse-only without blocking banner and persists manual repoScope across restarts', async () => {
  const tmpData = makeTempDir('gw-unbound-scope-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { saveConfig, upsertProjectConfig } = await import('../src/shared/config.mjs');

  saveConfig({
    demoMode: false,
    demoCleared: true,
    wakeupEnabled: true,
    notifyDesktop: true,
    defaultPollIntervalSec: 30,
  });
  upsertProjectConfig({
    id: 'acme-one',
    repo: 'acme/one',
    alias: 'one',
    agentId: 'alice',
    routeMode: 'active-pane',
    enabled: true,
    wakeupEnabled: true,
  });
  upsertProjectConfig({
    id: 'acme-two',
    repo: 'acme/two',
    alias: 'two',
    agentId: 'bob',
    routeMode: 'active-pane',
    enabled: true,
    wakeupEnabled: true,
  });

  const db = openDatabase();
  const now = Date.now();
  db.setKv('workspace_context:conv-unbound-1', {
    conversationId: 'conv-unbound-1',
    workspacePaths: [],
    detectedRepos: [],
    unsupportedRepos: [],
    projectIds: [],
    updatedAt: now,
  });
  db.setKv('workspace_context:conv-unbound-2', {
    conversationId: 'conv-unbound-2',
    workspacePaths: [],
    detectedRepos: [],
    unsupportedRepos: [],
    projectIds: [],
    updatedAt: now,
  });
  db.setKv('workspace_context:conv-bound-2', {
    conversationId: 'conv-bound-2',
    workspacePaths: ['/tmp/acme-two'],
    detectedRepos: [{ repo: 'acme/two', rootDir: '/tmp/acme-two', alias: 'two' }],
    unsupportedRepos: [],
    projectIds: ['acme-two'],
    updatedAt: now,
  });
  db.setKv('workspace_context:conv-unsupported', {
    conversationId: 'conv-unsupported',
    workspacePaths: ['/tmp/non-github-dir'],
    detectedRepos: [],
    unsupportedRepos: [{ rootDir: '/tmp/non-github-dir', remoteHost: 'gitlab.example.com' }],
    projectIds: [],
    updatedAt: now,
  });
  db.setKv('active_workspace_context', {
    conversationId: 'conv-unbound-1',
    workspacePaths: [],
    detectedRepos: [],
    unsupportedRepos: [],
    projectIds: [],
    updatedAt: now,
  });
  db.close();

  const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
  let child1 = null;
  let child2 = null;

  const startServer = async (clientName) => {
    const child = spawn(process.execPath, [serverPath], {
      env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rpc = createJsonRpcClient(child);
    await rpc.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
        },
      },
      clientInfo: { name: clientName, version: '1.0.0' },
    });
    rpc.notify('notifications/initialized', {});
    return { child, rpc };
  };

  try {
    const s1 = await startServer('gw-scope-test-1');
    child1 = s1.child;

    const setAll = await s1.rpc.request('tools/call', {
      name: 'app_set_pane_scope',
      arguments: {
        paneId: 'pane-u1',
        projectId: '',
        receiveWakeup: false,
        uiScope: 'all',
      },
      _meta: { conversationId: 'conv-unbound-1' },
    });
    assert.equal(setAll.structuredContent.savedRepoScope, 'all');
    assert.equal(setAll.structuredContent.paneScope.owned, false);

    const bootAll = await s1.rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-u1', refreshAuth: false },
      _meta: { conversationId: 'conv-unbound-1' },
    });
    assert.equal(bootAll.structuredContent.savedRepoScope, 'all');

    const setOne = await s1.rpc.request('tools/call', {
      name: 'app_set_pane_scope',
      arguments: {
        paneId: 'pane-u1',
        projectId: 'acme-one',
        claimIfUnowned: true,
        uiScope: 'acme-one',
      },
      _meta: { conversationId: 'conv-unbound-1' },
    });
    assert.equal(setOne.structuredContent.savedRepoScope, 'acme-one');
    assert.equal(setOne.structuredContent.paneScope.owned, true);

    // Unmount cleanup omits uiScope and must not clobber saved uiScope
    const cleanup = await s1.rpc.request('tools/call', {
      name: 'app_set_pane_scope',
      arguments: { paneId: 'pane-u1', projectId: '', receiveWakeup: false },
      _meta: { conversationId: 'conv-unbound-1' },
    });
    assert.deepEqual(cleanup.structuredContent.paneWakeupOwners, {});

    child1.kill('SIGTERM');
    await new Promise((resolve) => child1.once('exit', resolve));
    child1 = null;

    // Simulate process restart with fresh server instance
    const s2 = await startServer('gw-scope-test-2');
    child2 = s2.child;

    const restartUnbound1 = await s2.rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-u1-restarted', refreshAuth: false },
      _meta: { conversationId: 'conv-unbound-1' },
    });
    assert.equal(restartUnbound1.structuredContent.savedRepoScope, 'acme-one');
    assert.deepEqual(
      restartUnbound1.structuredContent.paneWakeupOwners,
      {},
      'Restored single-repo scope must stay browse-only on boot without claiming wakeup ownership'
    );

    const restartUnbound2 = await s2.rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-u2-restarted', refreshAuth: false },
      _meta: { conversationId: 'conv-unbound-2' },
    });
    assert.equal(
      restartUnbound2.structuredContent.savedRepoScope,
      '',
      'Different unbound chat must not inherit another conversation repo scope'
    );
    assert.deepEqual(restartUnbound2.structuredContent.paneWakeupOwners, {});

    const restartBound = await s2.rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-b2', refreshAuth: false },
      _meta: { conversationId: 'conv-bound-2' },
    });
    assert.equal(
      restartBound.structuredContent.savedRepoScope,
      '',
      'Repo-bound chat must not inherit unbound fallback scope'
    );

    const restartUnsupported = await s2.rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-unsup', refreshAuth: false },
      _meta: { conversationId: 'conv-unsupported' },
    });
    assert.equal(
      restartUnsupported.structuredContent.savedRepoScope,
      '',
      'Explicit non-GitHub workspace must stay in auto warning mode'
    );

    await s2.rpc.request('tools/call', {
      name: 'app_set_pane_scope',
      arguments: {
        paneId: 'pane-u1-restarted',
        projectId: '',
        receiveWakeup: false,
        uiScope: 'auto',
      },
      _meta: { conversationId: 'conv-unbound-1' },
    });
    const backToAuto = await s2.rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-u1-restarted', refreshAuth: false },
      _meta: { conversationId: 'conv-unbound-1' },
    });
    assert.equal(backToAuto.structuredContent.savedRepoScope, 'auto');

    // UI source & bundle checks
    const appSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'src', 'ui', 'App.tsx'), 'utf8');
    const sidebarSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'session-sidebar.tsx'),
      'utf8'
    );
    const typesSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'src', 'ui', 'lib', 'types.ts'), 'utf8');
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');

    assert.ok(appSrc.includes('hasExplicitWorkspacePaths'));
    assert.ok(appSrc.includes('isUnboundWorkspaceBrowse'));
    assert.ok(appSrc.includes('readStoredRepoScope'));
    assert.ok(appSrc.includes('hydratedScopeRef'));
    assert.ok(appSrc.includes('gw:repoScope'));
    assert.ok(typesSrc.includes('savedRepoScope?: string;'));
    assert.ok(sidebarSrc.includes('当前会话无工作区 (仅浏览)'));
    assert.ok(sidebarSrc.includes('自动跟随（未绑定，浏览全部）'));
    assert.ok(sidebarSrc.includes('gw-unbound-workspace-hint'));
    assert.ok(distHtml.includes('gw:repoScope'));
    assert.ok(/\\u5f53\\u524d\\u4f1a\\u8bdd\\u65e0\\u5de5\\u4f5c\\u533a/i.test(distHtml));
    assert.ok(/\\u81ea\\u52a8\\u8ddf\\u968f\\uff08\\u672a\\u7ed1\\u5b9a\\uff0c\\u6d4f\\u89c8\\u5168\\u90e8\\uff09/i.test(distHtml));
    assert.ok(distHtml.includes('gw-unbound-workspace-hint'));
    assert.ok(!distHtml.includes('\u00b7'));
    assert.ok(!appSrc.includes('\u00b7'));
    assert.ok(!sidebarSrc.includes('\u00b7'));
  } finally {
    if (child1 && !child1.killed) {
      child1.kill('SIGTERM');
      await new Promise((resolve) => child1.once('exit', resolve));
    }
    if (child2 && !child2.killed) {
      child2.kill('SIGTERM');
      await new Promise((resolve) => child2.once('exit', resolve));
    }
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});

test('empty SessionStart never hijacks active workspace and explicit conversationId binds side-pane + diagnostics cleanly', async () => {
  const tmpData = makeTempDir('gw-sessionstart-conv-');
  const tmpFgRepo = makeTempDir('gw-ss-fg-');
  const tmpBgRepo = makeTempDir('gw-ss-bg-');
  execFileSync('git', ['init'], { cwd: tmpFgRepo, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/fg-org/repo-fg.git'], {
    cwd: tmpFgRepo,
    stdio: 'ignore',
  });
  execFileSync('git', ['init'], { cwd: tmpBgRepo, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/bg-org/repo-bg.git'], {
    cwd: tmpBgRepo,
    stdio: 'ignore',
  });

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { loadConfig, saveConfig, upsertProjectConfig } = await import('../src/shared/config.mjs');
  const { shouldPromoteWorkspaceActive } = await import('../src/shared/workspace.mjs');

  const prevFg = { conversationId: 'conv-fg' };

  // 1. Unit checks on shouldPromoteWorkspaceActive for SessionStart
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-bg-empty', hookEventName: 'SessionStart', lastUserInput: '' },
      null,
      prevFg
    ),
    false
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-bg-missing', hookEventName: 'SessionStart' },
      null,
      prevFg
    ),
    false
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-bg-space', hookEventName: 'SessionStart', lastUserInput: '   \n\t ' },
      null,
      prevFg
    ),
    false
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-first', hookEventName: 'SessionStart', lastUserInput: '' },
      null,
      null
    ),
    true
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-fg', hookEventName: 'SessionStart', lastUserInput: '' },
      prevFg,
      prevFg
    ),
    true
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-user', hookEventName: 'SessionStart', lastUserInput: '打开新功能' },
      null,
      prevFg
    ),
    true
  );
  assert.equal(
    shouldPromoteWorkspaceActive(
      { conversationId: 'conv-wake', hookEventName: 'SessionStart', lastUserInput: '[GitHub Wakeup] acme/one#1' },
      null,
      prevFg
    ),
    false
  );

  const runHook = (payload) =>
    new Promise((resolve, reject) => {
      const hookProc = spawn(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'workspace-hook.mjs')], {
        env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      hookProc.stderr.setEncoding('utf8');
      hookProc.stderr.on('data', (d) => {
        stderr += d;
      });
      hookProc.on('error', reject);
      hookProc.on('exit', (code) => resolve({ code, stderr }));
      hookProc.stdin.end(JSON.stringify(payload));
    });

  let db = null;
  let mcpChild = null;
  try {
    // 2. Real workspace-hook.mjs flow
    const hFg = await runHook({
      conversationId: 'conv-fg',
      hookEventName: 'SessionStart',
      lastUserInput: '开始处理 fg-org',
      workspacePaths: [tmpFgRepo],
      cwd: tmpFgRepo,
    });
    assert.equal(hFg.code, 0, hFg.stderr);

    const hBgEmpty = await runHook({
      conversationId: 'conv-bg-empty',
      hookEventName: 'SessionStart',
      lastUserInput: '',
      workspacePaths: [tmpBgRepo],
      cwd: tmpBgRepo,
    });
    assert.equal(hBgEmpty.code, 0, hBgEmpty.stderr);

    db = openDatabase();
    const activeAfterEmpty = db.getKv('active_workspace_context', null);
    assert.equal(activeAfterEmpty?.conversationId, 'conv-fg');
    assert.equal(activeAfterEmpty?.detectedRepos?.[0]?.repo, 'fg-org/repo-fg');

    const bgCtx = db.getKv('workspace_context:conv-bg-empty', null);
    assert.equal(bgCtx?.detectedRepos?.[0]?.repo, 'bg-org/repo-bg');
    assert.ok(loadConfig().projects.some((p) => p.repo === 'bg-org/repo-bg'));
    db.close();
    db = null;

    const hBgPrompt = await runHook({
      conversationId: 'conv-bg-empty',
      hookEventName: 'PreInvocation',
      lastUserInput: '切到后台仓库修复',
      workspacePaths: [tmpBgRepo],
      cwd: tmpBgRepo,
    });
    assert.equal(hBgPrompt.code, 0, hBgPrompt.stderr);

    db = openDatabase();
    const activeAfterPrompt = db.getKv('active_workspace_context', null);
    assert.equal(activeAfterPrompt?.conversationId, 'conv-bg-empty');
    assert.equal(activeAfterPrompt?.detectedRepos?.[0]?.repo, 'bg-org/repo-bg');

    // 3. Seed sanitized acme/one & acme/two contexts for MCP conversationId binding tests
    saveConfig({
      demoMode: false,
      demoCleared: true,
      wakeupEnabled: true,
      notifyDesktop: true,
      defaultPollIntervalSec: 30,
    });
    upsertProjectConfig({
      id: 'acme-one',
      repo: 'acme/one',
      alias: 'one',
      agentId: 'alice',
      routeMode: 'active-pane',
      enabled: true,
      wakeupEnabled: true,
    });
    upsertProjectConfig({
      id: 'acme-two',
      repo: 'acme/two',
      alias: 'two',
      agentId: 'bob',
      routeMode: 'active-pane',
      enabled: true,
      wakeupEnabled: true,
    });

    const now = Date.now();
    db.setKv('workspace_context:conv-bound-a', {
      conversationId: 'conv-bound-a',
      workspacePaths: ['/tmp/acme-one'],
      detectedRepos: [{ repo: 'acme/one', rootDir: '/tmp/acme-one', alias: 'one' }],
      unsupportedRepos: [],
      projectIds: ['acme-one'],
      updatedAt: now,
    });
    const otherWs = {
      conversationId: 'conv-other',
      workspacePaths: ['/tmp/acme-two'],
      detectedRepos: [{ repo: 'acme/two', rootDir: '/tmp/acme-two', alias: 'two' }],
      unsupportedRepos: [],
      projectIds: ['acme-two'],
      updatedAt: now,
    };
    db.setKv('workspace_context:conv-other', otherWs);
    db.setKv('active_workspace_context', otherWs);
    db.close();
    db = null;

    const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
    mcpChild = spawn(process.execPath, [serverPath], {
      env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rpc = createJsonRpcClient(mcpChild);
    await rpc.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
        },
      },
      clientInfo: { name: 'gw-conv-bind-test', version: '1.0.0' },
    });
    rpc.notify('notifications/initialized', {});

    const openBound = await rpc.request('tools/call', {
      name: 'open_github_wakeup',
      arguments: { conversationId: 'conv-bound-a' },
    });
    assert.equal(openBound.structuredContent.boundConversationId, 'conv-bound-a');
    assert.equal(openBound.structuredContent.workspaceSource, 'conversation');
    assert.equal(openBound.structuredContent.activeWorkspace?.conversationId, 'conv-bound-a');

    const bootBound = await rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-b1', refreshAuth: false, conversationId: 'conv-bound-a' },
    });
    assert.equal(bootBound.structuredContent.boundConversationId, 'conv-bound-a');
    assert.equal(bootBound.structuredContent.workspaceSource, 'conversation');

    const pollBound = await rpc.request('tools/call', {
      name: 'app_poll_updates',
      arguments: { paneId: 'pane-b1', lastSeq: -1, conversationId: 'conv-bound-a' },
    });
    assert.equal(pollBound.structuredContent.changed, true);
    assert.equal(pollBound.structuredContent.workspaceSource, 'conversation');
    assert.equal(pollBound.structuredContent.boundConversationId, 'conv-bound-a');

    const scopeBound = await rpc.request('tools/call', {
      name: 'app_set_pane_scope',
      arguments: {
        paneId: 'pane-b1',
        projectId: 'acme-one',
        claimIfUnowned: true,
        uiScope: 'acme-one',
        conversationId: 'conv-bound-a',
      },
    });
    assert.equal(scopeBound.structuredContent.savedRepoScope, 'acme-one');

    const bootBoundSaved = await rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-b1', refreshAuth: false, conversationId: 'conv-bound-a' },
    });
    assert.equal(bootBoundSaved.structuredContent.savedRepoScope, 'acme-one');
    assert.equal(bootBoundSaved.structuredContent.workspaceSource, 'conversation');

    const bootGlobal = await rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-global', refreshAuth: false },
    });
    assert.equal(bootGlobal.structuredContent.workspaceSource, 'global_active');
    assert.equal(bootGlobal.structuredContent.boundConversationId, '');
    assert.equal(bootGlobal.structuredContent.activeWorkspace?.conversationId, 'conv-other');
    assert.equal(bootGlobal.structuredContent.savedRepoScope, '');

    const bootInvalid = await rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-invalid', refreshAuth: false, conversationId: '../bad conv' },
    });
    assert.equal(bootInvalid.structuredContent.boundConversationId, '');
    assert.equal(bootInvalid.structuredContent.workspaceSource, 'global_active');

    const diagBound = await rpc.request('tools/call', {
      name: 'app_get_diagnostics',
      arguments: { conversationId: 'conv-bound-a' },
    });
    assert.equal(diagBound.structuredContent.hostContext?.hasConversationId, true);
    assert.equal(diagBound.structuredContent.hostContext?.source, 'arg');
    assert.equal(typeof diagBound.structuredContent.hostContext?.supportsRoots, 'boolean');
    assert.ok(Array.isArray(diagBound.structuredContent.hostContext?.metaKeys));

    const diagUnbound = await rpc.request('tools/call', {
      name: 'app_get_diagnostics',
      arguments: {},
    });
    assert.equal(diagUnbound.structuredContent.hostContext?.hasConversationId, false);
    assert.equal(diagUnbound.structuredContent.hostContext?.source, 'none');
    assert.equal(typeof diagUnbound.structuredContent.hostContext?.supportsRoots, 'boolean');
    assert.ok(Array.isArray(diagUnbound.structuredContent.hostContext?.metaKeys));

    // 4. UI source & bundle checks
    const appSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'src', 'ui', 'App.tsx'), 'utf8');
    const sheetSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'settings-sheet.tsx'),
      'utf8'
    );
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');

    assert.ok(appSrc.includes('boundConversationIdRef'));
    assert.ok(appSrc.includes('ignoreGlobalWorkspaceOverwrite'));
    assert.ok(sheetSrc.includes('会话上下文透传'));
    assert.ok(sheetSrc.includes('宿主未透传本窗格所属会话 ID'));
    assert.ok(distHtml.includes('gw-host-context-diag'));
    assert.ok(!distHtml.includes('\u00b7'));
    assert.ok(!sheetSrc.includes('\u00b7'));
  } finally {
    if (db) db.close();
    if (mcpChild && !mcpChild.killed) {
      mcpChild.kill('SIGTERM');
      await new Promise((resolve) => mcpChild.once('exit', resolve));
    }
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpFgRepo, { recursive: true, force: true });
    fs.rmSync(tmpBgRepo, { recursive: true, force: true });
  }
});

test('3-in-1 repo picker: URL normalization, ETag user/repos listing, app_list_github_repos/app_pick_local_folder, and UI checks', async () => {
  const tmpData = makeTempDir('gw-picker-data-');
  const tmpBin = makeTempDir('gw-picker-bin-');
  const tmpSuggestedDir = makeTempDir('gw-picker-repo-');
  fs.chmodSync(tmpBin, 0o755);

  const fakeGhPath = path.join(tmpBin, 'gh');
  fs.writeFileSync(
    fakeGhPath,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
const mode = process.env.GW_TEST_GH_MODE || 'unauth';
if (args[0] === 'auth' && args[1] === 'status') {
  if (mode === 'unauth') {
    process.stderr.write('You are not logged into any GitHub hosts.\\n');
    process.exit(1);
  }
  process.stdout.write('github.com\\n  Logged in to github.com account alice (keyring)\\n  - Active account: true\\n');
  process.exit(0);
}
if (args[0] === 'api') {
  if (mode === 'unauth') {
    process.stderr.write('HTTP 401: Requires authentication\\n');
    process.exit(1);
  }
  const body = JSON.stringify([
    {
      full_name: 'acme/one',
      name: 'one',
      owner: { login: 'acme' },
      description: 'Repo One',
      private: false,
      archived: false,
      pushed_at: '2026-12-08T10:00:00Z',
      html_url: 'https://github.com/acme/one',
      default_branch: 'main',
      open_issues_count: 3,
      permissions: { pull: true, push: true, admin: true },
    },
    {
      full_name: 'octo/private-app',
      name: 'private-app',
      owner: { login: 'octo' },
      description: 'Private App Repo',
      private: true,
      archived: false,
      pushed_at: '2026-12-08T12:00:00Z',
      html_url: 'https://github.com/octo/private-app',
      default_branch: 'main',
      open_issues_count: 1,
      permissions: { pull: true, push: false, admin: false },
    },
  ]);
  process.stdout.write('HTTP/2.0 200 OK\\r\\netag: "gh-repos-1"\\r\\n\\r\\n' + body);
  process.exit(0);
}
process.exit(1);
`,
    { mode: 0o755 }
  );
  fs.chmodSync(fakeGhPath, 0o755);

  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { saveConfig, upsertProjectConfig } = await import('../src/shared/config.mjs');
  const { parseGitHubRepoInput, listAccessibleGitHubRepos } = await import(
    '../src/shared/github-client.mjs'
  );

  // 1. parseGitHubRepoInput unit checks
  assert.equal(parseGitHubRepoInput('octo/alpha'), 'octo/alpha');
  assert.equal(parseGitHubRepoInput('https://github.com/octo/alpha.git'), 'octo/alpha');
  assert.equal(parseGitHubRepoInput('http://github.com/octo/private-app/issues/42'), 'octo/private-app');
  assert.equal(parseGitHubRepoInput('git@github.com:acme/one.git'), 'acme/one');
  assert.equal(parseGitHubRepoInput('ssh://git@github.com/acme/two.git'), 'acme/two');
  assert.equal(parseGitHubRepoInput('github.com/octo/alpha'), 'octo/alpha');
  assert.equal(parseGitHubRepoInput('https://gitlab.com/octo/alpha'), '');
  assert.equal(parseGitHubRepoInput('gitee.com/octo/alpha'), '');
  assert.equal(parseGitHubRepoInput('git@gitlab.com:octo/alpha.git'), '');
  assert.equal(parseGitHubRepoInput('invalid repo/name'), '');
  assert.equal(parseGitHubRepoInput('just-one-word'), '');

  let db = openDatabase();
  let childUnauth = null;
  let childAuth = null;

  try {
    // 2. listAccessibleGitHubRepos with mocked fetchFn (mapping, sorting, filter, 304, HTTP error)
    let callIdx = 0;
    const sampleItems = [
      {
        full_name: 'octo/archived-old',
        name: 'archived-old',
        owner: { login: 'octo' },
        description: 'Old archived project',
        private: false,
        archived: true,
        pushed_at: '2026-12-08T15:00:00Z',
        html_url: 'https://github.com/octo/archived-old',
        default_branch: 'main',
        open_issues_count: 0,
        permissions: { pull: true, push: false, admin: false },
      },
      {
        full_name: 'octo/alpha',
        name: 'alpha',
        owner: { login: 'octo' },
        description: 'Active alpha toolkit',
        private: false,
        archived: false,
        pushed_at: '2026-12-07T08:00:00Z',
        html_url: 'https://github.com/octo/alpha',
        default_branch: 'main',
        open_issues_count: 5,
        permissions: { pull: true, push: true, admin: false },
      },
      {
        full_name: 'octo/private-app',
        name: 'private-app',
        owner: { login: 'octo' },
        description: 'Private flagship app',
        private: true,
        archived: false,
        pushed_at: '2026-12-08T09:00:00Z',
        html_url: 'https://github.com/octo/private-app',
        default_branch: 'main',
        open_issues_count: 2,
        permissions: { pull: true, push: true, admin: true },
      },
    ];
    const mockFetch = async (_url, init) => {
      callIdx += 1;
      if (callIdx === 1) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ etag: '"etag-list-1"' }),
          text: async () => JSON.stringify(sampleItems),
        };
      }
      if (callIdx === 2) {
        assert.equal(init.headers['If-None-Match'], '"etag-list-1"');
        return {
          ok: false,
          status: 304,
          headers: new Headers({ etag: '"etag-list-1"' }),
          text: async () => '',
        };
      }
      if (callIdx === 3) {
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          text: async () => JSON.stringify({ message: 'Bad credentials' }),
        };
      }
      return {
        ok: false,
        status: 500,
        headers: new Headers(),
        text: async () => JSON.stringify({ message: 'Internal Error' }),
      };
    };

    const listRes1 = await listAccessibleGitHubRepos(db, {
      fetchFn: mockFetch,
      token: 'tok-test',
    });
    assert.equal(listRes1.ok, true);
    assert.equal(listRes1.fromCache, false);
    // Non-archived newest pushed first, archived sorted last
    assert.deepEqual(
      listRes1.repos.map((r) => r.repo),
      ['octo/private-app', 'octo/alpha', 'octo/archived-old']
    );
    assert.equal(listRes1.repos[0].isPrivate, true);
    assert.equal(listRes1.repos[2].archived, true);

    const listRes304 = await listAccessibleGitHubRepos(db, {
      query: 'flagship',
      fetchFn: mockFetch,
      token: 'tok-test',
    });
    assert.equal(listRes304.ok, true);
    assert.equal(listRes304.fromCache, true);
    assert.deepEqual(
      listRes304.repos.map((r) => r.repo),
      ['octo/private-app']
    );

    const err401 = await listAccessibleGitHubRepos(db, {
      force: true,
      fetchFn: mockFetch,
      token: 'tok-bad',
    });
    assert.equal(err401.ok, false);
    assert.ok(err401.error.includes('401') || err401.error.includes('Bad credentials'));

    const err500 = await listAccessibleGitHubRepos(db, {
      force: true,
      fetchFn: mockFetch,
      token: 'tok-err',
    });
    assert.equal(err500.ok, false);
    assert.ok(err500.error.includes('500') || err500.error.includes('Internal Error'));

    // 3. Seed config + local detected path map for MCP stdio tests
    saveConfig({
      demoMode: true,
      demoCleared: false,
      wakeupEnabled: true,
      notifyDesktop: true,
      defaultPollIntervalSec: 30,
    });
    upsertProjectConfig(
      {
        id: 'acme-one',
        repo: 'acme/one',
        alias: 'one',
        agentId: 'alice',
        routeMode: 'active-pane',
        enabled: true,
        wakeupEnabled: true,
      },
      { preserveDemoOnAuto: true }
    );
    db.setKv('workspace_context:conv-pick', {
      conversationId: 'conv-pick',
      workspacePaths: [tmpSuggestedDir],
      detectedRepos: [{ repo: 'octo/private-app', rootDir: tmpSuggestedDir, alias: 'private-app' }],
      unsupportedRepos: [],
      projectIds: [],
      updatedAt: Date.now(),
    });
    db.close();
    db = null;

    const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
    const spawnMcpWithGh = async (ghMode) => {
      const child = spawn(process.execPath, [serverPath], {
        env: {
          ...process.env,
          GITHUB_WAKEUP_DATA_DIR: tmpData,
          PATH: `${tmpBin}:${process.env.PATH || ''}`,
          GITHUB_TOKEN: '',
          GW_TEST_GH_MODE: ghMode,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const rpc = createJsonRpcClient(child);
      await rpc.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {
          extensions: {
            'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
          },
        },
        clientInfo: { name: `gw-picker-${ghMode}`, version: '1.0.0' },
      });
      rpc.notify('notifications/initialized', {});
      return { child, rpc };
    };

    // Unauthenticated MCP server check
    const sUnauth = await spawnMcpWithGh('unauth');
    childUnauth = sUnauth.child;
    const toolsList = await sUnauth.rpc.request('tools/list', {});
    const expectedModelTools = [
      'open_github_wakeup',
      'gh_wakeup_list_projects',
      'gh_wakeup_upsert_project',
      'gh_wakeup_remove_project',
      'gh_wakeup_list_sessions',
      'gh_wakeup_read_session',
      'gh_wakeup_mark_session',
      'gh_wakeup_reply',
      'gh_wakeup_sync_now',
      'gh_wakeup_trigger_issue',
      'gh_wakeup_status',
      'gh_wakeup_workflow_template',
      'gh_wakeup_update_config',
    ];
    for (const name of expectedModelTools) {
      assert.ok(toolsList.tools.some((t) => t.name === name), `Tool ${name} missing`);
    }
    const modelVisibleTools = toolsList.tools.filter((t) => !t._meta?.ui?.visibility?.includes('app'));
    assert.equal(modelVisibleTools.length, 13);

    const listToolDef = toolsList.tools.find((t) => t.name === 'app_list_github_repos');
    const pickToolDef = toolsList.tools.find((t) => t.name === 'app_pick_local_folder');
    assert.deepEqual(listToolDef?._meta?.ui?.visibility, ['app']);
    assert.deepEqual(pickToolDef?._meta?.ui?.visibility, ['app']);

    const unauthCatalog = await sUnauth.rpc.request('tools/call', {
      name: 'app_list_github_repos',
      arguments: { force: true },
    });
    assert.equal(unauthCatalog.structuredContent.ok, false);
    assert.equal(unauthCatalog.structuredContent.authRequired, true);

    childUnauth.kill('SIGTERM');
    await new Promise((resolve) => childUnauth.once('exit', resolve));
    childUnauth = null;

    // Authenticated MCP server check
    const sAuth = await spawnMcpWithGh('ok');
    childAuth = sAuth.child;

    const authCatalog = await sAuth.rpc.request('tools/call', {
      name: 'app_list_github_repos',
      arguments: { force: true },
    });
    assert.equal(authCatalog.structuredContent.ok, true);
    assert.equal(authCatalog.structuredContent.authRequired, false);
    assert.equal(authCatalog.structuredContent.ghAuth?.userLogin, 'alice');
    const acmeItem = authCatalog.structuredContent.repos.find((r) => r.repo === 'acme/one');
    const octoItem = authCatalog.structuredContent.repos.find((r) => r.repo === 'octo/private-app');
    assert.equal(acmeItem?.configuredProjectId, 'acme-one');
    assert.equal(octoItem?.suggestedCwd, tmpSuggestedDir);

    const upRes = await sAuth.rpc.request('tools/call', {
      name: 'app_upsert_project',
      arguments: {
        project: {
          repo: 'octo/private-app',
          alias: 'private-app',
          wakeupEnabled: false,
          routeMode: 'active-pane',
        },
        conversationId: 'conv-pick',
      },
    });
    assert.equal(upRes.structuredContent.savedProject?.repo, 'octo/private-app');
    assert.equal(upRes.structuredContent.savedProject?.wakeupEnabled, false);
    assert.equal(upRes.structuredContent.config?.demoMode, false);
    assert.equal(upRes.structuredContent.config?.demoCleared, true);

    // 4. UI source & dist/app.html checks
    const pickerSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'repo-picker.tsx'),
      'utf8'
    );
    const sidebarSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'session-sidebar.tsx'),
      'utf8'
    );
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');

    assert.ok(pickerSrc.includes('授权读取仓库列表'));
    assert.ok(pickerSrc.includes('创建单仓 PAT'));
    assert.ok(pickerSrc.includes('parseGitHubRepoInputClient'));
    assert.ok(!pickerSrc.includes('innerHTML'));
    assert.ok(!pickerSrc.includes('dangerouslySetInnerHTML'));
    assert.ok(!pickerSrc.includes('\u00b7'));
    assert.ok(sidebarSrc.includes('gw-quick-bind-bar'));
    assert.ok(!sidebarSrc.includes('\u00b7'));
    assert.ok(distHtml.includes('gw-quick-bind-bar'));
    assert.ok(distHtml.includes('gw-authorize-repo-list-btn'));
    assert.ok(distHtml.includes('gw-confirm-repo-pick-btn'));
    assert.ok(distHtml.includes('gw-pick-local-folder-btn'));
    assert.ok(!distHtml.includes('\u00b7'));
  } finally {
    if (db) db.close();
    if (childUnauth && !childUnauth.killed) {
      childUnauth.kill('SIGTERM');
      await new Promise((resolve) => childUnauth.once('exit', resolve));
    }
    if (childAuth && !childAuth.killed) {
      childAuth.kill('SIGTERM');
      await new Promise((resolve) => childAuth.once('exit', resolve));
    }
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
    fs.rmSync(tmpBin, { recursive: true, force: true });
    fs.rmSync(tmpSuggestedDir, { recursive: true, force: true });
  }
});

test('strict per-pane isolation: global_active hides isCurrentWorkspace & savedRepoScope, activeView isolates per paneId, and initial repo gate markers exist', async () => {
  const tmpData = makeTempDir('gw-pane-isolation-');
  process.env.GITHUB_WAKEUP_DATA_DIR = tmpData;
  const { openDatabase } = await import('../src/shared/db.mjs');
  const { saveConfig, upsertProjectConfig } = await import('../src/shared/config.mjs');

  saveConfig({
    demoMode: false,
    demoCleared: true,
    wakeupEnabled: true,
    notifyDesktop: true,
    defaultPollIntervalSec: 30,
  });
  upsertProjectConfig({
    id: 'acme-one',
    repo: 'acme/one',
    alias: 'one',
    agentId: 'alice',
    routeMode: 'active-pane',
    enabled: true,
    wakeupEnabled: true,
  });
  upsertProjectConfig({
    id: 'acme-two',
    repo: 'acme/two',
    alias: 'two',
    agentId: 'bob',
    routeMode: 'active-pane',
    enabled: true,
    wakeupEnabled: true,
  });

  let db = openDatabase();
  const now = Date.now();
  db.upsertSessions([
    {
      session_key: 'acme/one#1',
      project_id: 'acme-one',
      repo: 'acme/one',
      number: 1,
      kind: 'issue',
      title: 'Issue 1 in acme/one',
      state: 'open',
      last_event_at: now,
    },
    {
      session_key: 'acme/two#2',
      project_id: 'acme-two',
      repo: 'acme/two',
      number: 2,
      kind: 'issue',
      title: 'Issue 2 in acme/two',
      state: 'open',
      last_event_at: now - 1000,
    },
  ]);

  const wsConvA = {
    conversationId: 'conv-a',
    workspacePaths: ['/tmp/acme-one'],
    detectedRepos: [{ repo: 'acme/one', rootDir: '/tmp/acme-one', alias: 'one' }],
    unsupportedRepos: [],
    projectIds: ['acme-one'],
    updatedAt: now,
  };
  db.setKv('workspace_context:conv-a', wsConvA);
  db.setKv('active_workspace_context', wsConvA);
  db.setKv('last_manual_repo_scope', 'acme-one');
  db.close();
  db = null;

  const serverPath = path.join(PLUGIN_ROOT, 'src', 'server', 'mcp-server.mjs');
  const mcpChild = spawn(process.execPath, [serverPath], {
    env: { ...process.env, GITHUB_WAKEUP_DATA_DIR: tmpData },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const rpc = createJsonRpcClient(mcpChild);

  try {
    await rpc.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {
        extensions: {
          'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
        },
      },
      clientInfo: { name: 'gw-pane-isolation-test', version: '1.0.0' },
    });
    rpc.notify('notifications/initialized', {});

    const bootAnon = await rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-anon', refreshAuth: false },
    });
    assert.equal(bootAnon.structuredContent.workspaceSource, 'global_active');
    assert.equal(bootAnon.structuredContent.savedRepoScope, '');
    assert.ok(
      bootAnon.structuredContent.projects.every((p) => p.isCurrentWorkspace === false),
      'Anonymous global_active panes must not label any project as current'
    );

    const bootConvA = await rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-conv-a', refreshAuth: false, conversationId: 'conv-a' },
    });
    assert.equal(bootConvA.structuredContent.workspaceSource, 'conversation');
    assert.equal(
      bootConvA.structuredContent.projects.find((p) => p.id === 'acme-one')?.isCurrentWorkspace,
      true
    );
    assert.equal(
      bootConvA.structuredContent.projects.find((p) => p.id === 'acme-two')?.isCurrentWorkspace,
      false
    );

    const selA = await rpc.request('tools/call', {
      name: 'app_select_session',
      arguments: { sessionKey: 'acme/one#1', paneId: 'pane-A' },
    });
    assert.equal(selA.structuredContent.viewPaneId, 'pane-A');
    assert.equal(selA.structuredContent.activeSession?.session_key, 'acme/one#1');

    const selB = await rpc.request('tools/call', {
      name: 'app_select_session',
      arguments: { sessionKey: 'acme/two#2', paneId: 'pane-B' },
    });
    assert.equal(selB.structuredContent.viewPaneId, 'pane-B');
    assert.equal(selB.structuredContent.activeSession?.session_key, 'acme/two#2');

    const bootPaneA = await rpc.request('tools/call', {
      name: 'app_bootstrap',
      arguments: { paneId: 'pane-A', projectId: 'acme-one', refreshAuth: false },
    });
    assert.equal(bootPaneA.structuredContent.viewPaneId, 'pane-A');
    assert.equal(bootPaneA.structuredContent.activeSession?.session_key, 'acme/one#1');

    const pollPaneB = await rpc.request('tools/call', {
      name: 'app_poll_updates',
      arguments: { paneId: 'pane-B', projectId: 'acme-two', lastSeq: -1 },
    });
    assert.equal(pollPaneB.structuredContent.viewPaneId, 'pane-B');
    assert.equal(pollPaneB.structuredContent.activeSession?.session_key, 'acme/two#2');

    // UI source & bundle checks
    const appSrc = fs.readFileSync(path.join(PLUGIN_ROOT, 'src', 'ui', 'App.tsx'), 'utf8');
    const pickerSrc = fs.readFileSync(
      path.join(PLUGIN_ROOT, 'src', 'ui', 'components', 'repo-picker.tsx'),
      'utf8'
    );
    const distHtml = fs.readFileSync(path.join(PLUGIN_ROOT, 'dist', 'app.html'), 'utf8');
    assert.ok(appSrc.includes('needsInitialRepoSelection'));
    assert.ok(appSrc.includes('paneRepoConfirmed'));
    assert.ok(appSrc.includes('gw-initial-repo-gate'));
    assert.ok(appSrc.includes('viewPaneId'));
    assert.ok(pickerSrc.includes('gw-gate-browse-all-btn'));
    assert.ok(distHtml.includes('gw-initial-repo-gate'));
    assert.ok(distHtml.includes('gw-gate-browse-all-btn'));
    assert.ok(!distHtml.includes('\u00b7'));
    assert.ok(!appSrc.includes('\u00b7'));
  } finally {
    if (mcpChild && !mcpChild.killed) {
      mcpChild.kill('SIGTERM');
      await new Promise((resolve) => mcpChild.once('exit', resolve));
    }
    delete process.env.GITHUB_WAKEUP_DATA_DIR;
    fs.rmSync(tmpData, { recursive: true, force: true });
  }
});
