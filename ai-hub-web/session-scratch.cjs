'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { workspaceKey } = require('./workspace-path.cjs');

function key(value) {
  const text = String(value || 'session');
  return text.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) + '-' +
    createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function resolveScratchRoot(env = process.env) {
  // Configuration values are not expanded by Node like they are by cmd.exe.
  const fallback = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'ai-hub', 'scratch');
  const configured = env.AI_HUB_SCRATCH_ROOT || path.join(env.LOCALAPPDATA || process.env.LOCALAPPDATA || os.tmpdir(), 'ai-hub', 'scratch');
  const source = { ...process.env, ...env };
  const expanded = configured.replace(/%([^%]+)%/g, (match, name) => {
    const found = Object.keys(source).find(k => k.toLowerCase() === name.toLowerCase());
    return found ? source[found] : match;
  });
  // Never create literal placeholder directories or pass percent paths to Goose.
  return path.resolve(expanded.includes('%') ? fallback : expanded);
}

function createTurnScratch(cwd, sessionId, env = process.env) {
  const root = resolveScratchRoot(env);
  const workspace = path.join(root, key(workspaceKey(cwd)));
  const session = path.join(workspace, key(sessionId));
  const dir = path.join(session, randomUUID());
  fs.mkdirSync(dir, { recursive: true });
  const token = randomUUID();
  fs.writeFileSync(path.join(dir, '.ai-hub-owned'), token, { flag: 'wx' });
  return { root, workspace, session, dir, token };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Names produced by key(): workspace and session levels of the scratch tree.
const KEY_DIR_RE = /^[a-zA-Z0-9_-]{1,48}-[0-9a-f]{12}$/;
// Root-level entries that are not scratch: the AI Hub Chrome default download directory.
const PROTECTED_ROOT_ENTRIES = new Set(['up_file']);
const DEFAULT_STRAY_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

// Newest mtime inside an entry (bounded walk so huge build trees cannot stall startup).
async function newestMtimeMs(target, budget = { left: 20000 }) {
  const st = await fsp.lstat(target).catch(() => null);
  if (!st) return 0;
  let newest = st.mtimeMs;
  if (!st.isDirectory() || st.isSymbolicLink()) return newest;
  const entries = await fsp.readdir(target, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (--budget.left <= 0) return Number.POSITIVE_INFINITY; // too big to judge: treat as recent, keep it
    newest = Math.max(newest, await newestMtimeMs(path.join(target, ent.name), budget));
    if (newest === Number.POSITIVE_INFINITY) return newest;
  }
  return newest;
}

// Files an agent wrote outside its turn directory (scratch root, workspace or session level) are never
// owned by a turn, so the turn cleanup cannot reach them. Remove them once untouched for strayMaxAgeMs.
async function removeStray(target, strayMaxAgeMs, now, stats) {
  if (!(strayMaxAgeMs > 0)) { stats.skipped += 1; return; }
  if (now - await newestMtimeMs(target) < strayMaxAgeMs) { stats.skipped += 1; return; }
  try {
    await fsp.rm(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
    stats.strays += 1;
  } catch {
    stats.skipped += 1;
  }
}

async function cleanupTurnScratch(scratch) {
  if (!scratch) return false;
  try {
    // Only remove the exact, uniquely owned turn directory; never scan project files.
    const relative = path.relative(scratch.root, scratch.dir);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
    for (const dir of [scratch.root, scratch.workspace, scratch.session, scratch.dir]) {
      if ((await fsp.lstat(dir)).isSymbolicLink()) return false;
    }
    const markerPath = path.join(scratch.dir, '.ai-hub-owned');
    if (await fsp.readFile(markerPath, 'utf8') !== scratch.token) return false;
    // Remove children first while keeping .ai-hub-owned intact so retries still verify ownership if a file is locked on Windows.
    const entries = await fsp.readdir(scratch.dir).catch(() => []);
    for (const name of entries) {
      if (name === '.ai-hub-owned') continue;
      await fsp.rm(path.join(scratch.dir, name), { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
    }
    await fsp.rm(scratch.dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 400 });
    for (const dir of [scratch.session, scratch.workspace]) {
      try { await fsp.rmdir(dir); } catch { /* Another turn may still own files here. */ }
    }
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[SCRATCH CLEANUP] ' + error.message);
    return false;
  }
}

function normalizeDirKey(dirPath) {
  const resolved = path.resolve(String(dirPath || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

async function sweepStaleScratch(root, { activeDirs = [], maxAgeMs = 30 * 60 * 1000, strayMaxAgeMs = DEFAULT_STRAY_MAX_AGE_MS, now = Date.now() } = {}) {
  const stats = { removed: 0, strays: 0, skipped: 0 };
  if (!root) return stats;
  try {
    const resolvedRoot = path.resolve(root);
    const rootStat = await fsp.lstat(resolvedRoot).catch(() => null);
    if (!rootStat || !rootStat.isDirectory() || rootStat.isSymbolicLink()) return stats;
    const activeSet = new Set((activeDirs || []).filter(Boolean).map(normalizeDirKey));

    const wsEntries = await fsp.readdir(resolvedRoot, { withFileTypes: true }).catch(() => []);
    for (const wsEnt of wsEntries) {
      const wsDir = path.join(resolvedRoot, wsEnt.name);
      if (wsEnt.isSymbolicLink() || PROTECTED_ROOT_ENTRIES.has(wsEnt.name.toLowerCase())) continue;
      if (wsEnt.isDirectory() && wsEnt.name === '__pycache__') {
        await fsp.rm(wsDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
        continue;
      }
      if (!wsEnt.isDirectory() || !KEY_DIR_RE.test(wsEnt.name)) {
        await removeStray(wsDir, strayMaxAgeMs, now, stats);
        continue;
      }
      const sessEntries = await fsp.readdir(wsDir, { withFileTypes: true }).catch(() => []);
      for (const sessEnt of sessEntries) {
        if (sessEnt.isSymbolicLink()) continue;
        const sessDir = path.join(wsDir, sessEnt.name);
        if (!sessEnt.isDirectory() || !KEY_DIR_RE.test(sessEnt.name)) {
          await removeStray(sessDir, strayMaxAgeMs, now, stats);
          continue;
        }
        const turnEntries = await fsp.readdir(sessDir, { withFileTypes: true }).catch(() => []);
        for (const turnEnt of turnEntries) {
          if (turnEnt.isSymbolicLink()) continue;
          const turnDir = path.join(sessDir, turnEnt.name);
          if (activeSet.has(normalizeDirKey(turnDir))) {
            stats.skipped += 1;
            continue;
          }
          if (!turnEnt.isDirectory()) {
            await removeStray(turnDir, strayMaxAgeMs, now, stats);
            continue;
          }
          const markerPath = path.join(turnDir, '.ai-hub-owned');
          const markerStat = await fsp.lstat(markerPath).catch(() => null);
          const hasMarker = Boolean(markerStat && markerStat.isFile() && !markerStat.isSymbolicLink());
          if (!hasMarker && !UUID_RE.test(turnEnt.name)) {
            await removeStray(turnDir, strayMaxAgeMs, now, stats);
            continue;
          }
          const turnStat = await fsp.lstat(turnDir).catch(() => null);
          const lastMtime = Math.max(hasMarker ? markerStat.mtimeMs : 0, turnStat ? turnStat.mtimeMs : 0);
          if (maxAgeMs > 0 && (now - lastMtime) < maxAgeMs) {
            stats.skipped += 1;
            continue;
          }
          try {
            await fsp.rm(turnDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
            stats.removed += 1;
          } catch {
            stats.skipped += 1;
          }
        }
        try { await fsp.rmdir(sessDir); } catch { /* Non-empty session dir. */ }
      }
      try { await fsp.rmdir(wsDir); } catch { /* Non-empty workspace dir. */ }
    }
  } catch (error) {
    console.warn('[SCRATCH SWEEP] ' + error.message);
  }
  return stats;
}

function scratchInstruction(dir) {
  return '\n\n[AI HUB SCRATCH FILES]:\nAI_HUB_SCRATCH_DIR=' + JSON.stringify(dir) +
    '\nStore ALL disposable helper scripts, OCR output, image crops, screenshots, debug logs and scratch files in this absolute directory, NOT the project workspace (including target/). Never write temporary files directly into the shared scratch root or workspace/session parent directories; only use the exact AI_HUB_SCRATCH_DIR above, which is isolated for this workspace, session and turn. Do not hardcode a shared scratch path. Use absolute output paths; running a script from scratch does not change its working directory. TEMP, TMP and TMPDIR point here too. Never place deliverables or files needed for a follow-up here: move those to an appropriate persistent location and tell the user. This turn directory is automatically deleted after the agent process closes. Do not delete or modify other sessions\' scratch directories.';
}

// Per-turn hidden block with the literal turn directory. File tools (write/edit) and Node do not expand
// %AI_HUB_SCRATCH_DIR%, and a resumed session only remembers stale paths from earlier turns, so without the
// literal path agents guessed and wrote straight into the shared scratch root. Sent in the user turn, not
// --system, so the provider prompt cache stays valid.
function scratchTurnBlock(dir) {
  if (!dir) return '';
  return '<ai-hub-scratch>\nAI_HUB_SCRATCH_DIR của lượt này (đường dẫn tuyệt đối, đã expand; thư mục của lượt trước đã bị xoá):\n' + dir +
    '\nMọi file tạm (script, SQL, patch, ảnh cắt, log, dump) ghi vào ĐÚNG thư mục này bằng đường dẫn tuyệt đối trên. CẤM ghi vào thư mục gốc scratch hay thư mục workspace/phiên cha.\n</ai-hub-scratch>\n\n';
}

// Static, cache-stable scratch policy for --system (actual per-turn path is injected via env.AI_HUB_SCRATCH_DIR/TEMP/TMP).
function scratchPolicyInstruction() {
  return '\n\n[AI HUB SCRATCH FILES]:\nStore ALL disposable helper scripts, OCR output, image crops, screenshots, debug logs and scratch files in the turn-isolated directory provided by environment variable AI_HUB_SCRATCH_DIR (TEMP/TMP/TMPDIR point there too; use %AI_HUB_SCRATCH_DIR% in cmd, $env:AI_HUB_SCRATCH_DIR in PowerShell, or process.env.AI_HUB_SCRATCH_DIR in Node), NOT the project workspace (including target/). Never write temporary files directly into the shared scratch root or workspace/session parent directories, and never place deliverables or follow-up files in scratch (this turn directory is automatically deleted after the agent process closes). Do not delete or modify other sessions\' scratch directories.';
}

module.exports = { resolveScratchRoot, createTurnScratch, cleanupTurnScratch, sweepStaleScratch, scratchInstruction, scratchPolicyInstruction, scratchTurnBlock, DEFAULT_STRAY_MAX_AGE_MS };
