'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTurnScratch, cleanupTurnScratch, sweepStaleScratch, scratchInstruction } = require('./session-scratch.cjs');
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-scratch-test-'));
  try {
    const env = { AI_HUB_SCRATCH_ROOT: root };
    const a = createTurnScratch('D:/project', '../../session', env);
    const b = createTurnScratch('D:/project', '../../session', env);
    const c = createTurnScratch('E:/project', '../../session', env);
    assert.equal(a.session, b.session);
    assert.notEqual(a.dir, b.dir);
    assert.notEqual(a.workspace, c.workspace);
    fs.writeFileSync(path.join(a.dir, 'crop.png'), 'scratch');
    fs.writeFileSync(path.join(b.dir, 'helper.py'), 'keep while running');
    assert.equal(await cleanupTurnScratch(a), true);
    assert.equal(fs.existsSync(a.dir), false);
    assert.equal(fs.existsSync(b.dir), true);
    assert.equal(await cleanupTurnScratch({ ...b, token: 'wrong' }), false);
    assert.equal(await cleanupTurnScratch(b), true);
    assert.equal(await cleanupTurnScratch(c), true);
    assert.equal(await cleanupTurnScratch(a), false);
    assert.ok(scratchInstruction(a.dir).includes('NOT the project workspace'));
    assert.ok(scratchInstruction(a.dir).includes('deliverables'));
    assert.ok(scratchInstruction(a.dir).includes('Never write temporary files directly into the shared scratch root'));
    assert.ok(scratchInstruction(a.dir).includes('only use the exact AI_HUB_SCRATCH_DIR above'));
    const expanded = createTurnScratch('D:/project', 'expanded', {
      LOCALAPPDATA: root,
      AI_HUB_SCRATCH_ROOT: '%localappdata%/ai-hub/scratch'
    });
    assert.equal(expanded.root, path.join(root, 'ai-hub', 'scratch'));
    assert.equal(expanded.dir.includes('%'), false);
    assert.equal(await cleanupTurnScratch(expanded), true);
    const unresolved = createTurnScratch('D:/project', 'unresolved', {
      AI_HUB_SCRATCH_ROOT: '%AI_HUB_UNKNOWN_SCRATCH_VARIABLE%/scratch'
    });
    assert.equal(unresolved.dir.includes('%'), false);
    assert.equal(await cleanupTurnScratch(unresolved), true);

    // Sweep stale owned scratch turns while preserving active and unowned directories.
    const oldTurn = createTurnScratch('D:/sweep', 'old-session', env);
    const activeTurn = createTurnScratch('D:/sweep', 'active-session', env);
    const unownedTurn = path.join(oldTurn.session, 'manual-dir');
    fs.mkdirSync(unownedTurn, { recursive: true });
    fs.writeFileSync(path.join(oldTurn.dir, 'temp.txt'), 'stale');
    const past = new Date(Date.now() - 3600000);
    fs.utimesSync(path.join(oldTurn.dir, '.ai-hub-owned'), past, past);
    fs.utimesSync(oldTurn.dir, past, past);
    const swept = await sweepStaleScratch(root, { activeDirs: [activeTurn.dir], maxAgeMs: 60000 });
    assert.equal(swept.removed, 1);
    assert.equal(fs.existsSync(oldTurn.dir), false);
    assert.equal(fs.existsSync(activeTurn.dir), true);
    assert.equal(fs.existsSync(unownedTurn), true);
    assert.equal(await cleanupTurnScratch(activeTurn), true);

    // Stray files written outside turn dirs (root/workspace/session level) are removed once old;
    // recent strays, up_file (Chrome downloads) and live turns stay.
    const { scratchTurnBlock } = require('./session-scratch.cjs');
    const live = createTurnScratch('D:/stray', 'live', env);
    const old = new Date(Date.now() - 10 * 86400000);
    const mk = (p, isDir) => { if (isDir) fs.mkdirSync(p, { recursive: true }); else fs.writeFileSync(p, 'x'); return p; };
    const oldRootFile = mk(path.join(root, 'fix21.js'));
    const oldRootDir = mk(path.join(root, 'wb'), true); mk(path.join(oldRootDir, 'inner.py'));
    const oldWsFile = mk(path.join(live.workspace, 'q1.sql'));
    const oldSessFile = mk(path.join(live.session, 'probe.py'));
    const recentRootFile = mk(path.join(root, 'fresh.py'));
    const upFile = mk(path.join(root, 'up_file'), true); mk(path.join(upFile, 'download.xlsx'));
    const liveFile = mk(path.join(live.dir, 'helper.py'));
    for (const p of [oldRootFile, path.join(oldRootDir, 'inner.py'), oldRootDir, oldWsFile, oldSessFile, path.join(upFile, 'download.xlsx'), upFile]) fs.utimesSync(p, old, old);
    const strayRes = await sweepStaleScratch(root, { activeDirs: [live.dir], maxAgeMs: 60000, strayMaxAgeMs: 86400000 });
    assert.equal(strayRes.strays, 4);
    for (const p of [oldRootFile, oldRootDir, oldWsFile, oldSessFile]) assert.equal(fs.existsSync(p), false, p);
    for (const p of [recentRootFile, path.join(upFile, 'download.xlsx'), liveFile]) assert.equal(fs.existsSync(p), true, p);
    assert.equal((await sweepStaleScratch(root, { activeDirs: [live.dir], strayMaxAgeMs: 0 })).strays, 0);
    assert.ok(scratchTurnBlock(live.dir).includes(live.dir));
    assert.ok(scratchTurnBlock(live.dir).startsWith('<ai-hub-scratch>'));
    assert.equal(scratchTurnBlock(''), '');
    assert.equal(await cleanupTurnScratch(live), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  console.log('Scratch: workspace/session isolation, per-turn ownership and safe cleanup passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
