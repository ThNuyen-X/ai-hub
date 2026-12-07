'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createThreadStore, sliceMergedConversation } = require('./session-threads.cjs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-hub-threads-test-'));
const storeFile = path.join(tmpDir, 'session-threads.json');

try {
  const store = createThreadStore(storeFile);

  // 1. Standalone session has no thread
  assert.equal(store.getThreadBySessionId('20261206_15'), null);
  assert.equal(store.getHeadSessionId('20261206_15'), '20261206_15');
  assert.deepEqual(store.getAllSegmentIds('20261206_15'), ['20261206_15']);
  assert.equal(store.isHiddenPredecessor('20261206_15'), false);

  // 2. Link Goose -> temp OpenCode handoff
  const t1 = store.linkHandoff({
    fromSessionId: '20261206_15',
    fromEngine: 'goose-acp',
    toSessionId: 'session_1765000000000',
    toEngine: 'opencode-server',
    title: 'Fix lỗi session'
  });
  assert.ok(t1 && t1.id);
  assert.equal(t1.segments.length, 2);
  assert.equal(t1.segments[0].family, 'goose');
  assert.equal(t1.segments[1].family, 'opencode');
  assert.equal(store.getHeadSessionId('20261206_15'), 'session_1765000000000');
  assert.equal(store.isHiddenPredecessor('20261206_15'), true);
  assert.equal(store.isHiddenPredecessor('session_1765000000000'), false);

  // 3. Replace temp ID with resolved OpenCode ID
  assert.equal(store.replaceSegmentId('session_1765000000000', 'ses_abc123'), true);
  assert.equal(store.getHeadSessionId('20261206_15'), 'ses_abc123');
  assert.equal(store.getHeadSessionId('ses_abc123'), 'ses_abc123');
  assert.deepEqual(store.getAllSegmentIds('20261206_15'), ['20261206_15', 'ses_abc123']);

  // 4. Chain a 3rd segment (OpenCode -> Goose CLI)
  const t2 = store.linkHandoff({
    fromSessionId: 'ses_abc123',
    fromEngine: 'opencode-server',
    toSessionId: '20261207_02',
    toEngine: 'goose-cli'
  });
  assert.equal(t2.id, t1.id);
  assert.equal(t2.segments.length, 3);
  assert.equal(store.getHeadSessionId('20261206_15'), '20261207_02');
  assert.equal(store.isHiddenPredecessor('ses_abc123'), true);
  assert.equal(store.isHiddenPredecessor('20261207_02'), false);

  // 5. Persistence across fresh store instance
  const reloaded = createThreadStore(storeFile);
  assert.deepEqual(reloaded.getAllSegmentIds('ses_abc123'), ['20261206_15', 'ses_abc123', '20261207_02']);
  assert.equal(reloaded.getThreadBySessionId('20261207_02').title, 'Fix lỗi session');

  // 6. mergeSessionsList collapses all 3 segments into 1 sidebar entry
  const rawList = [
    { id: 'standalone_1', name: 'Chat độc lập', date: '2026-12-07T02:00:00Z', isRunning: false },
    { id: '20261207_02', name: 'session_1765000009999', date: '2026-12-07T01:55:00Z', isRunning: true, queuedCount: 1 },
    { id: 'ses_abc123', name: 'Fix lỗi session', date: '2026-12-07T01:45:00Z', isRunning: false, queuedCount: 2 },
    { id: '20261206_15', name: 'Fix lỗi session', date: '2026-12-07T01:30:00Z', isRunning: false }
  ];
  const merged = reloaded.mergeSessionsList(rawList, n => /^session_\d+$/i.test(n || ''));
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'standalone_1');
  assert.equal(merged[1].id, '20261207_02');
  assert.equal(merged[1].name, 'Fix lỗi session');
  assert.equal(merged[1].isRunning, true);
  assert.equal(merged[1].queuedCount, 3);
  assert.equal(merged[1].segmentCount, 3);
  assert.equal(merged[1].threadSegments.length, 3);

  // 7. Rename & delete thread
  assert.equal(reloaded.renameThread('ses_abc123', 'Tên mới thống nhất'), true);
  assert.equal(reloaded.getThreadBySessionId('20261206_15').title, 'Tên mới thống nhất');
  const removed = reloaded.removeThreadBySessionId('ses_abc123');
  assert.deepEqual(removed, ['20261206_15', 'ses_abc123', '20261207_02']);
  assert.equal(reloaded.getThreadBySessionId('20261207_02'), null);

  // 8. sliceMergedConversation pagination
  const fakeConv = Array.from({ length: 10 }, (_, i) => ({ id: `m_${i}` }));
  const p1 = sliceMergedConversation(fakeConv, { limit: 4 });
  assert.deepEqual(p1.conversation.map(m => m.id), ['m_6', 'm_7', 'm_8', 'm_9']);
  assert.deepEqual(p1.historyPage, { hasMore: true, before: 6, limit: 4 });
  const p2 = sliceMergedConversation(fakeConv, { limit: 4, before: 6 });
  assert.deepEqual(p2.conversation.map(m => m.id), ['m_2', 'm_3', 'm_4', 'm_5']);
  assert.deepEqual(p2.historyPage, { hasMore: true, before: 2, limit: 4 });
  const p3 = sliceMergedConversation(fakeConv, { limit: 4, before: 2 });
  assert.deepEqual(p3.conversation.map(m => m.id), ['m_0', 'm_1']);
  assert.deepEqual(p3.historyPage, { hasMore: false, before: null, limit: 4 });

  // 9. Wiring checks in server.js and public/index.html
  const serverJs = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
  const indexHtml = fs.readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
  assert.ok(serverJs.includes("require(\"./session-threads.cjs\")"));
  assert.ok(serverJs.includes('sessionThreads.mergeSessionsList'));
  assert.ok(serverJs.includes('getMergedSessionDetail'));
  // Mid-session engine switching was removed: each session is locked to the engine that created it.
  assert.ok(!serverJs.includes('sessionThreads.linkHandoff'), 'server must not create new cross-engine handoffs');
  assert.ok(!serverJs.includes('buildCrossEngineHandoffContext'));
  assert.ok(serverJs.includes('engineIdForStoredSession(storedSession)'), 'resumed sessions use their stored engine');
  assert.ok(serverJs.includes("s.session_type IN ('user', 'acp')"), 'ACP sessions are listed in the sidebar');
  assert.ok(serverJs.includes('code: "ENGINE_UNAVAILABLE"'));
  assert.ok(indexHtml.includes('id="defaultEngineBtn"') && indexHtml.includes('id="defaultEngineMenu" role="listbox"'), 'default engine uses the themed combobox in sidebar settings');
  assert.ok(!/<select[^>]*defaultEngine/.test(indexHtml), 'no native <select> for the engine setting');
  assert.ok(indexHtml.includes('id="agentEngineBadge"'), 'composer shows a read-only engine badge');
  assert.ok(!indexHtml.includes('id="agentEngineMenu"'), 'no in-session engine picker');
  assert.ok(indexHtml.includes('window.sessionEngineTagHtml'), 'sidebar rows show the session engine');
  assert.ok(serverJs.includes('sessionThreads.replaceSegmentId'));
  assert.ok(indexHtml.includes("msg.role === 'engine_switch'"));
  assert.ok(indexHtml.includes('engine-switch-divider'));

  console.log('session-threads: all unified thread storage, merging, pagination and wiring tests passed');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
