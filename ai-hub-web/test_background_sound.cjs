'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(__dirname + '/public/index.html', 'utf8');
const start = html.indexOf("hubSource.addEventListener('session_turn_completed', (e) => {");
const end = html.indexOf("hubSource.addEventListener('session_stopped'", start);
assert.ok(start > 0 && end > start);
let handler, chimes = 0, refreshes = 0;
const context = vm.createContext({
  hubSource: { addEventListener: (_, fn) => { handler = fn; } },
  currentSessionId: 'current', isGenerating: false,
  lastStreamedTurnSessionId: 'current', lastTurnCompletedAt: Date.now(),
  currentSessionTitle: { innerText: 'Current' }, currentWorkspace: 'D:\\ai-hub',
  recordUnreadCompletion() {}, updateSessionUrl() {}, selectSession() {},
  soundEffects: { playChime: () => { chimes++; } },
  loadWorkspaceTree: () => { refreshes++; }
});
vm.runInContext(html.slice(start, end), context);
handler({ data: JSON.stringify({ sessionId: 'other', cwd: 'D:\\other-workspace' }) });
assert.equal(chimes, 1, 'Other workspace completion must chime');
handler({ data: JSON.stringify({ sessionId: 'current' }) });
assert.equal(chimes, 1, 'Selected session must not duplicate its existing stream chime');
context.currentSessionId = 'temporary';
handler({ data: JSON.stringify({ sessionId: 'real', tempName: 'temporary' }) });
assert.equal(chimes, 1, 'Selected alias must not duplicate stream chime');
assert.equal(context.currentSessionId, 'real');
context.currentSessionId = null;
handler({ data: JSON.stringify({ sessionId: 'another' }) });
assert.equal(chimes, 2, 'Completion must chime even with no selected session');
assert.equal(refreshes, 4);

const soundStart = html.indexOf('    const soundEffects = {');
const soundEnd = html.indexOf('    function updateSoundUI()', soundStart);
assert.ok(soundStart > 0 && soundEnd > soundStart);
let sharedStorage = new Map();
let tabAChimes = 0;
let tabBChimes = 0;
function createTabContext(onChime, currentSession) {
  const ctx = vm.createContext({
    hubSource: { addEventListener: (_, fn) => { ctx._handler = fn; } },
    currentSessionId: currentSession,
    isGenerating: false,
    lastStreamedTurnSessionId: currentSession,
    lastTurnCompletedAt: Date.now(),
    currentSessionTitle: { innerText: 'Current' },
    currentWorkspace: 'D:\\ai-hub',
    recordUnreadCompletion() {},
    updateSessionUrl() {},
    selectSession() {},
    loadWorkspaceTree() {},
    localStorage: {
      getItem: k => sharedStorage.get(k) || null,
      setItem: (k, v) => sharedStorage.set(k, v)
    },
    window: {}
  });
  vm.runInContext(html.slice(soundStart, soundEnd) + '\nthis.soundEffects = soundEffects;', ctx);
  ctx.soundEffects.enabled = true;
  ctx.soundEffects.playChime = onChime;
  vm.runInContext(html.slice(start, end), ctx);
  return ctx;
}

const tabA = createTabContext(() => { tabAChimes++; }, 'session-1');
const tabB = createTabContext(() => { tabBChimes++; }, 'session-2');

// Case 1: Tab A streams session-1 and plays completion chime; Tab B receives global session_turn_completed for session-1
assert.equal(tabA.soundEffects.playCompletionChime(['session-1', 'temp-1']), true);
tabB._handler({ data: JSON.stringify({ sessionId: 'session-1', tempName: 'temp-1', cwd: 'D:\\ai-hub' }) });
assert.equal(tabAChimes + tabBChimes, 1, 'Two tabs on the same browser must only play one completion sound');

// Case 2: Background session-3 completes while neither Tab A nor Tab B has it selected
tabA._handler({ data: JSON.stringify({ sessionId: 'session-3', cwd: 'D:\\ai-hub' }) });
tabB._handler({ data: JSON.stringify({ sessionId: 'session-3', cwd: 'D:\\ai-hub' }) });
assert.equal(tabAChimes + tabBChimes, 2, 'Background session completion across two tabs must only chime once');

for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) new vm.Script(script[1]);
console.log('Background sound: other workspace, selected stream isolation, multi-tab dedup, aliases and no selected session passed');
