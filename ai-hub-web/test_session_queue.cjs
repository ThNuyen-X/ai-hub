const fs = require('node:fs');
const vm = require('node:vm');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { MAX_SESSION_QUEUE, createSessionQueue } = require('./session-queue.cjs');
// User-visible prompt (AI Hub may prepend hidden agent-only blocks such as <ai-hub-lessons>).
function promptOf(args) { const a = args.find((x) => String(x).startsWith('--text=')); const i = args.indexOf('--text'); const raw = a ? a.slice(7) : (i >= 0 ? args[i + 1] : undefined); return raw === undefined ? raw : require('./engine-handoff.cjs').stripHiddenPromptBlocks(raw); }

// 1. Unit tests for session-queue.cjs (FIFO, max 5 limit, alias rekeying, remove, clear, disk persistence)
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hub-queue-test-'));
const persistFile = path.join(tmpDir, 'session-queues.json');
try {
  const q = createSessionQueue({ persistPath: persistFile });
  assert.equal(q.maxQueue, 5);
  assert.equal(MAX_SESSION_QUEUE, 5);

  for (let i = 1; i <= 5; i++) {
    const r = q.enqueue(['session_temp_1'], 'session_temp_1', {
      prompt: `Question ${i}`,
      titlePrompt: `Question ${i}`,
      model: 'cx/gpt-6.1-sol',
      cwd: __dirname
    });
    assert.equal(r.ok, true, `Enqueue #${i} must succeed`);
    assert.equal(r.item.position, i);
    assert.equal(r.items.length, i);
  }

  // 6th prompt must be rejected with full=true
  const sixth = q.enqueue(['session_temp_1'], 'session_temp_1', { prompt: 'Question 6' });
  assert.equal(sixth.ok, false);
  assert.equal(sixth.full, true);
  assert.equal(sixth.items.length, 5);

  // Alias rekeying from temp session name to resolved DB session ID
  const rekeyed = q.rekey(['session_temp_1', '20261128_99'], '20261128_99');
  assert.equal(rekeyed.length, 5);
  assert.equal(q.count(['session_temp_1']), 5);
  assert.equal(q.count(['20261128_99']), 5);

  // Disk persistence reload check
  const qReloaded = createSessionQueue({ persistPath: persistFile });
  assert.equal(qReloaded.count(['20261128_99']), 5);

  // Remove middle item (#3)
  const thirdId = rekeyed[2].id;
  const afterRemove = q.remove(['20261128_99'], thirdId, '20261128_99');
  assert.equal(afterRemove.length, 4);
  assert.deepEqual(afterRemove.map(x => x.prompt), ['Question 1', 'Question 2', 'Question 4', 'Question 5']);

  // FIFO shift order
  const s1 = q.shift(['session_temp_1', '20261128_99'], '20261128_99');
  assert.equal(s1.prompt, 'Question 1');
  const s2 = q.shift(['20261128_99'], '20261128_99');
  assert.equal(s2.prompt, 'Question 2');
  assert.equal(q.count(['20261128_99']), 2);

  q.clear(['20261128_99'], '20261128_99');
  assert.equal(q.count(['20261128_99']), 0);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 2. Integration test with server.js (/api/chat queueWhenBusy, max 5, /api/session/queue, auto-drain FIFO on turn finish)
const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT, working_dir TEXT, created_at TEXT, updated_at TEXT, user_set_name BOOLEAN, archived_at TEXT, session_type TEXT, parent_session_id TEXT, provider_name TEXT, model_config_json TEXT);
CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content_json TEXT);
CREATE TABLE usage_ledger (session_id TEXT);`);
const insert = db.prepare("INSERT INTO sessions (id, name, working_dir, created_at, updated_at, session_type) VALUES (?, ?, ?, ?, ?, 'user')");
insert.run('20261128_10', 'Queue test chat', __dirname, '2026-11-28', '2026-11-28');

const children = [];
const scheduledTimeouts = [];
let handler;
const context = vm.createContext({
  require(name) {
    if (name === './browser-mcp.cjs') return { browserAvailable: () => false, BROWSER_INSTRUCTION: '' };
    if (name === 'node:http') return { createServer(callback) { handler = callback; return {}; } };
    if (name === 'node:fs') return {
      ...fs,
      existsSync: () => true,
      readFileSync: (p, enc) => String(p).endsWith('session-queues.json') ? '{}' : '[]',
      writeFileSync() {},
      mkdirSync() {}
    };
    if (name === 'node:sqlite') return { DatabaseSync: function () {
      return { prepare: sql => db.prepare(sql), exec: sql => db.exec(sql), close() {} };
    } };
    if (name === 'node:child_process') return {
      execSync() {},
      spawn(executable, args) {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.pid = 700 + children.length;
        child.args = args;
        children.push(child);
        return child;
      }
    };
    return require(name);
  },
  process: { env: { APPDATA: 'test', NINE_ROUTER_KEY: 'test' }, cwd: () => __dirname, kill() {}, platform: 'win32', on: () => {} },
  console: { log() {}, warn() {}, error() {} },
  __dirname, URL,
  setTimeout(fn, ms) {
    const t = { fn, ms, unref() {} };
    if (ms <= 100) scheduledTimeouts.push(t);
    return t;
  },
  clearTimeout() {},
  clearInterval() {},
  setInterval: () => ({ unref() {} })
});

const serverSource = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
vm.runInContext(serverSource.slice(0, serverSource.indexOf('\nserver.listen(')), context);

function requestJson(method, urlPath, payload = null) {
  const req = new EventEmitter();
  req.method = method;
  req.url = urlPath;
  req.headers = { host: 'localhost' };
  const res = new EventEmitter();
  res.chunks = '';
  res.setHeader = () => {};
  res.writeHead = code => { res.status = code; };
  res.write = text => { res.chunks += text; };
  res.end = text => { res.chunks += text || ''; res.ended = true; };
  handler(req, res);
  if (payload !== null) {
    req.emit('data', JSON.stringify(payload));
  }
  req.emit('end');
  return { status: res.status, body: res.chunks ? JSON.parse(res.chunks) : {} };
}

function flushNextTurnTimers() {
  while (scheduledTimeouts.length > 0) {
    const t = scheduledTimeouts.shift();
    t.fn();
  }
}

// Start initial turn
const startRes = requestJson('POST', '/api/chat', {
  sessionId: '20261128_10',
  prompt: 'Initial running prompt',
  workspace: __dirname,
  streamMode: 'eventsource'
});
assert.equal(startRes.status, 200);
assert.equal(children.length, 1);
assert.equal(promptOf(children[0].args), 'Initial running prompt');

// While running, enqueue 5 prompts on server
for (let i = 1; i <= 5; i++) {
  const qRes = requestJson('POST', '/api/chat', {
    sessionId: '20261128_10',
    prompt: `Server queued prompt #${i}`,
    titlePrompt: `Queued #${i}`,
    workspace: __dirname,
    queueWhenBusy: true,
    streamMode: 'eventsource'
  });
  assert.equal(qRes.status, 200);
  assert.equal(qRes.body.ok, true);
  assert.equal(qRes.body.queued, true);
  assert.equal(qRes.body.queuedPrompts.length, i);
  assert.equal(children.length, 1, 'Queued prompt must not spawn duplicate process while session is busy');
}

// 6th queued prompt while running must return HTTP 429 full
const overflowRes = requestJson('POST', '/api/chat', {
  sessionId: '20261128_10',
  prompt: 'Overflow prompt #6',
  workspace: __dirname,
  queueWhenBusy: true,
  streamMode: 'eventsource'
});
assert.equal(overflowRes.status, 429);
assert.equal(overflowRes.body.full, true);
assert.equal(overflowRes.body.queuedPrompts.length, 5);

// /api/session and /api/session/queue must return the server-stored queue
const detailRes = requestJson('GET', '/api/session?id=20261128_10');
assert.equal(detailRes.status, 200);
assert.equal(detailRes.body.queuedPrompts.length, 5);

// Remove prompt #4 via /api/session/queue/remove
const fourthId = detailRes.body.queuedPrompts[3].id;
const removeRes = requestJson('POST', '/api/session/queue/remove', {
  sessionId: '20261128_10',
  queueId: fourthId
});
assert.equal(removeRes.status, 200);
assert.equal(removeRes.body.queuedPrompts.length, 4);

// When current turn finishes, server must automatically shift & run queued prompts one by one in FIFO order
const expectedPrompts = [
  'Server queued prompt #1',
  'Server queued prompt #2',
  'Server queued prompt #3',
  'Server queued prompt #5'
];
for (let idx = 0; idx < expectedPrompts.length; idx++) {
  const currentChild = children[children.length - 1];
  currentChild.emit('close', 0);
  flushNextTurnTimers();
  assert.equal(children.length, idx + 2, `Queued prompt step ${idx + 1} must auto-launch on server`);
  const nextChild = children[children.length - 1];
  assert.equal(promptOf(nextChild.args), expectedPrompts[idx]);
}

// After last queued prompt finishes, queue is empty and no more processes spawn
children[children.length - 1].emit('close', 0);
flushNextTurnTimers();
assert.equal(children.length, 5);
const emptyQueueRes = requestJson('GET', '/api/session/queue?sessionId=20261128_10');
assert.equal(emptyQueueRes.body.queuedPrompts.length, 0);

// A stale tab trying to enqueue after completion must get a visible, retryable error.
const late = requestJson('POST', '/api/chat', {
  sessionId: '20261128_10', prompt: 'Late follow-up', workspace: __dirname,
  queueWhenBusy: true, streamMode: 'eventsource'
});
assert.equal(late.status, 409);
assert.equal(children.length, 5, 'Queue-only request must not silently start a turn');

// 2b. Test editing queue item pauses auto-run when chat reaches it, and resumes automatically when edit finishes
const startEditTurn = requestJson('POST', '/api/chat', {
  sessionId: '20261128_10',
  prompt: 'Running turn before edited queue',
  workspace: __dirname,
  streamMode: 'eventsource'
});
assert.equal(startEditTurn.status, 200);
assert.equal(children.length, 6);

const qEdit1 = requestJson('POST', '/api/chat', {
  sessionId: '20261128_10',
  prompt: 'Original queued prompt A',
  titlePrompt: 'Original queued prompt A',
  workspace: __dirname,
  queueWhenBusy: true,
  streamMode: 'eventsource'
});
assert.equal(qEdit1.status, 200);
const editItemAId = qEdit1.body.queuedItem.id;

const qEdit2 = requestJson('POST', '/api/chat', {
  sessionId: '20261128_10',
  prompt: 'Original queued prompt B',
  titlePrompt: 'Original queued prompt B',
  workspace: __dirname,
  queueWhenBusy: true,
  streamMode: 'eventsource'
});
assert.equal(qEdit2.status, 200);
const editItemBId = qEdit2.body.queuedItem.id;

// User clicks "Edit this queue item" on item A -> sets editing: true
const beginEditRes = requestJson('POST', '/api/session/queue/update', {
  sessionId: '20261128_10',
  queueId: editItemAId,
  editing: true
});
assert.equal(beginEditRes.status, 200);
assert.equal(beginEditRes.body.ok, true);
assert.equal(beginEditRes.body.queuedPrompts[0].editing, true);

// Current running turn finishes while item A (#1) is still being edited -> MUST PAUSE and not spawn process
children[children.length - 1].emit('close', 0);
flushNextTurnTimers();
assert.equal(children.length, 6, 'Queue must pause when head item is being edited');

const pausedCheck = requestJson('GET', '/api/session/queue?sessionId=20261128_10');
assert.equal(pausedCheck.status, 200);
assert.equal(pausedCheck.body.queuePausedForEdit, true);
assert.equal(pausedCheck.body.queuedPrompts.length, 2);

// User finishes editing item A in chat input and saves -> MUST RESUME immediately with updated prompt
const finishEditRes = requestJson('POST', '/api/session/queue/update', {
  sessionId: '20261128_10',
  queueId: editItemAId,
  prompt: 'Edited queued prompt A (updated)',
  titlePrompt: 'Edited queued prompt A (updated)',
  editing: false
});
assert.equal(finishEditRes.status, 200);
assert.equal(finishEditRes.body.ok, true);
assert.equal(finishEditRes.body.resumed, true);
assert.equal(children.length, 7, 'Saving edited head item while paused must auto-resume execution');
assert.equal(promptOf(children[children.length - 1].args), 'Edited queued prompt A (updated)');
assert.equal(finishEditRes.body.queuedPrompts.length, 1);
assert.equal(finishEditRes.body.queuedPrompts[0].id, editItemBId);

// 2c. Test "Stop current & Run this queued item immediately" (/api/session/queue/run-now)
const qEdit3 = requestJson('POST', '/api/chat', {
  sessionId: '20261128_10',
  prompt: 'Queued prompt C (run me now)',
  titlePrompt: 'Queued prompt C (run me now)',
  workspace: __dirname,
  queueWhenBusy: true,
  streamMode: 'eventsource'
});
assert.equal(qEdit3.status, 200);
const editItemCId = qEdit3.body.queuedItem.id;
assert.equal(qEdit3.body.queuedPrompts.length, 2);

// Run item C (#2) immediately while turn 7 is still running
const runNowRes = requestJson('POST', '/api/session/queue/run-now', {
  sessionId: '20261128_10',
  queueId: editItemCId
});
assert.equal(runNowRes.status, 200);
assert.equal(runNowRes.body.ok, true);
assert.equal(runNowRes.body.started, true);
assert.equal(children.length, 8, 'run-now must stop active turn and immediately spawn selected queued item');
assert.equal(promptOf(children[children.length - 1].args), 'Queued prompt C (run me now)');
assert.equal(runNowRes.body.queuedPrompts.length, 1, 'Remaining queued item B must stay in queue');
assert.equal(runNowRes.body.queuedPrompts[0].id, editItemBId);

// Clean up remaining turn & queue
children[children.length - 1].emit('close', 0);
flushNextTurnTimers();
assert.equal(children.length, 9, 'Remaining queued item B runs after run-now turn finishes');
children[children.length - 1].emit('close', 0);
flushNextTurnTimers();

// 2d. Regression test: two sessions with identical human-readable display names must NEVER steal each other's queue via GET /api/sessions
insert.run('20261125_9', 'tôi đã mở sẵn các trang như này ở 1 chrome profile...', __dirname, '2026-11-25', '2026-11-25');
insert.run('20261130_1', 'tôi đã mở sẵn các trang như này ở 1 chrome profile...', __dirname, '2026-11-30', '2026-11-30');
const dupStart = requestJson('POST', '/api/chat', {
  sessionId: '20261130_1',
  prompt: 'Deploy SSO images',
  workspace: __dirname,
  streamMode: 'eventsource'
});
assert.equal(dupStart.status, 200);
assert.equal(children.length, 10);

const dupQueue = requestJson('POST', '/api/chat', {
  sessionId: '20261130_1',
  prompt: 'Auto-connect VPN if needed and deploy',
  workspace: __dirname,
  queueWhenBusy: true,
  streamMode: 'eventsource'
});
assert.equal(dupQueue.status, 200);
assert.equal(dupQueue.body.queued, true);

// Polling GET /api/sessions must keep queuedCount=1 on 20261130_1 and 0 on 20261125_9
const sessionsPoll = requestJson('GET', '/api/sessions');
assert.equal(sessionsPoll.status, 200);
const sNew = sessionsPoll.body.find(s => s.id === '20261130_1');
const sOld = sessionsPoll.body.find(s => s.id === '20261125_9');
assert.equal(sNew?.queuedCount, 1, 'Queue must stay attached to 20261130_1 after GET /api/sessions');
assert.equal(sOld?.queuedCount, undefined, 'Older session with identical display name must not steal queue');

// When 20261130_1 finishes, its queued prompt must auto-run immediately
children[children.length - 1].emit('close', 0);
flushNextTurnTimers();
assert.equal(children.length, 11, '20261130_1 queued prompt must auto-run after GET /api/sessions poll');
assert.equal(promptOf(children[children.length - 1].args), 'Auto-connect VPN if needed and deploy');
children[children.length - 1].emit('close', 0);
flushNextTurnTimers();

// 3. Frontend guard checks
const html = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
assert.ok(html.includes('id="sessionPromptQueueBar"'), 'index.html must include server prompt queue banner');
assert.ok(html.includes('id="queueItemActionCard"'), 'index.html must include floating queue action card');
assert.ok(html.includes('id="queueEditingBanner"'), 'index.html must include queue editing banner on chat composer');
assert.ok(html.includes('openQueueItemActionCard('), 'Queue rows must open floating action card on click');
assert.ok(html.includes('runServerQueuedPromptNow('), 'Floating card must support stopping current and running queued item immediately');
assert.ok(html.includes('startEditServerQueuedPrompt('), 'Floating card must support filling queued prompt into chat input for editing');
assert.ok(html.includes('const shouldDisableQueue = isFull || isEmptyInput;'), 'Queue button must be disabled when input is empty or queue is full');
assert.ok(html.includes('queueWhenBusy: true'), 'sendMessage must send queueWhenBusy: true when isGenerating');
assert.ok(html.includes("hubSource.addEventListener('session_queue_updated'"), 'Hub SSE must sync session_queue_updated');

db.close();
console.log('Session prompt queue: server-only storage, max 5 limit, alias rekeying, remove/clear and automatic FIFO execution passed');
