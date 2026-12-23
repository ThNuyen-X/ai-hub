"use strict";
// Memory guard for agent turns: every agent root process (goose CLI, goose serve, live PTY shells) is
// placed in a Windows Job Object with a per-process and per-job commit limit, so a runaway command
// (e.g. python allocating 40 GB) fails inside its own session instead of exhausting the machine.
// The C# helper (job-guard.cs) is compiled once with the .NET Framework csc.exe and kept alive over stdio.
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

const MB = 1;
const DEFAULTS = {
  processLimitMB: Number(process.env.AI_HUB_PROC_MEM_MB) || 6144 * MB,
  jobLimitMB: Number(process.env.AI_HUB_SESSION_MEM_MB) || 8192 * MB,
  pollMs: 15000,
  lowCommitPercent: 12
};
const STATUS_NO_MEMORY = 0xC0000017;

function findCsc() {
  const root = process.env.WINDIR || "C:\\Windows";
  for (const p of [
    path.join(root, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(root, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe")
  ]) if (fs.existsSync(p)) return p;
  return "";
}

function runQuiet(cmd, args) {
  return new Promise(resolve => {
    let out = "";
    let child;
    try { child = spawn(cmd, args, { windowsHide: true }); } catch (e) { return resolve({ code: -1, out: String(e.message) }); }
    child.stdout.on("data", d => { out = (out + d).slice(-4000); });
    child.stderr.on("data", d => { out = (out + d).slice(-4000); });
    child.on("error", e => resolve({ code: -1, out: String(e.message) }));
    child.on("close", code => resolve({ code, out }));
  });
}

async function ensureHelperBinary({ source, binDir }) {
  source = path.resolve(source); // csc treats forward slashes as option prefixes
  binDir = path.resolve(binDir);
  const exe = path.join(binDir, "job-guard.exe");
  const srcStat = fs.statSync(source);
  try { if (fs.statSync(exe).mtimeMs >= srcStat.mtimeMs) return exe; } catch {}
  const csc = findCsc();
  if (!csc) throw new Error("csc.exe (.NET Framework 4) not found");
  fs.mkdirSync(binDir, { recursive: true });
  const tmp = exe + "." + process.pid + ".tmp.exe";
  const r = await runQuiet(csc, ["/nologo", "/optimize+", "/platform:x64", "/target:exe", "/out:" + tmp, source]);
  if (r.code !== 0 || !fs.existsSync(tmp)) throw new Error("csc failed: " + r.out.trim().slice(-800));
  try { fs.renameSync(tmp, exe); } catch (e) {
    try { fs.unlinkSync(tmp); } catch {}
    if (!fs.existsSync(exe)) throw e; // helper binary in use by another server instance: keep the existing one
  }
  return exe;
}

function createMemoryGuard(options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const log = opts.log || (() => {});
  const onLimit = opts.onLimit || (() => {});
  const onPressure = opts.onPressure || (() => {});
  const source = opts.source || path.join(__dirname, "job-guard.cs");
  const binDir = opts.binDir || path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || ".", "ai-hub", "bin");
  const spawnHelper = opts.spawnHelper || (exe => spawn(exe, [], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }));

  const owners = new Map();      // key -> { owner, pids:Set<number> }
  const pidKeys = new Map();     // pid -> key
  let helper = null;
  let ready = null;
  let disabledReason = process.platform !== "win32" ? "not Windows" : (opts.enabled === false ? "disabled" : "");
  let buffer = "";
  let pollTimer = null;
  let lastStats = null;
  let pressureActive = false;
  let nextKey = 1;
  let restarts = 0;
  const pendingKills = new Set();

  function handleLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.t === "stats") { handleStats(msg); return; }
    if (msg.t === "limit") {
      const entry = owners.get(msg.key);
      log(`[MEM GUARD] ${msg.kind} memory limit hit: ${msg.name || "pid " + msg.pid} (${msg.privMB} MB) in job ${msg.key}`);
      // A process that hits a commit limit only gets allocation failures and may spin; end it decisively,
      // but never the agent root itself (the agent should see the failed command and change approach).
      if (msg.pid && !(entry && entry.pids.has(msg.pid))) kill(msg.key, msg.pid);
      if (entry) onLimit(entry.owner, { pid: msg.pid, name: msg.name, privMB: msg.privMB, kind: msg.kind, limits: limitsMB() });
      return;
    }
    if (msg.t === "empty") { release(msg.key); return; }
    if (msg.t === "error") log(`[MEM GUARD] helper ${msg.cmd} error: ${msg.error}`);
  }

  function handleStats(msg) {
    lastStats = msg;
    const freePct = msg.commitTotalMB ? (msg.commitFreeMB / msg.commitTotalMB) * 100 : 100;
    const low = freePct < opts.lowCommitPercent;
    if (low !== pressureActive) {
      pressureActive = low;
      onPressure({ active: low, commitFreeMB: msg.commitFreeMB, commitTotalMB: msg.commitTotalMB, freeMB: msg.freeMB, totalMB: msg.totalMB, jobs: msg.jobs });
    }
    // Watchdog fallback for the job limit: if a session tree is close to its budget and the machine is
    // short on commit, stop the heaviest non-root process before Windows starts paging everything out.
    for (const job of msg.jobs || []) {
      const entry = owners.get(job.key);
      if (!entry || !job.topPid || entry.pids.has(job.topPid)) continue;
      if (low && job.topMB > opts.processLimitMB * 0.5 && !pendingKills.has(job.topPid)) {
        pendingKills.add(job.topPid);
        log(`[MEM GUARD] low commit (${msg.commitFreeMB} MB free): stopping ${job.topName} pid ${job.topPid} (${job.topMB} MB)`);
        kill(job.key, job.topPid);
        onLimit(entry.owner, { pid: job.topPid, name: job.topName, privMB: job.topMB, kind: "pressure", limits: limitsMB() });
      }
    }
  }

  function send(line) {
    if (!helper || !helper.stdin || helper.stdin.destroyed) return false;
    try { helper.stdin.write(line + "\n"); return true; } catch { return false; }
  }

  function start() {
    if (disabledReason) return Promise.resolve(false);
    if (ready) return ready;
    ready = (async () => {
      const exe = await ensureHelperBinary({ source, binDir });
      helper = spawnHelper(exe);
      buffer = "";
      helper.stdout.setEncoding("utf8");
      helper.stdout.on("data", chunk => {
        buffer += chunk;
        let i;
        while ((i = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, i).trim();
          buffer = buffer.slice(i + 1);
          if (line) handleLine(line);
        }
        if (buffer.length > 65536) buffer = "";
      });
      helper.on("error", e => log("[MEM GUARD] helper error: " + e.message));
      helper.on("exit", code => {
        log(`[MEM GUARD] helper exited (${code}); existing job limits stay enforced by Windows`);
        helper = null;
        ready = null;
        // Jobs keep their limits after the helper dies, but new turns need a helper again.
        if (restarts++ < 3 && !disabledReason) setTimeout(() => start().catch(() => {}), 2000).unref?.();
      });
      if (!pollTimer) {
        pollTimer = setInterval(() => send("stats"), opts.pollMs);
        pollTimer.unref?.();
      }
      send("stats");
      log(`[MEM GUARD] active: per-process ${opts.processLimitMB} MB, per-session ${opts.jobLimitMB} MB`);
      return true;
    })().catch(e => {
      disabledReason = e.message;
      ready = null;
      log("[MEM GUARD] disabled: " + e.message);
      return false;
    });
    return ready;
  }

  function keyFor(owner) {
    for (const [key, entry] of owners) if (entry.owner === owner) return key;
    const key = nextKey++;
    owners.set(key, { owner, pids: new Set() });
    return key;
  }

  // Places a root process (and every child it spawns afterwards) under the owner's memory budget.
  async function attach(owner, pid) {
    if (!owner || !pid || disabledReason) return false;
    if (pidKeys.has(pid)) return true;
    const ok = await start();
    if (!ok) return false;
    const key = keyFor(owner);
    const entry = owners.get(key);
    entry.pids.add(pid);
    pidKeys.set(pid, key);
    return send(`assign ${key} ${pid} ${Math.round(opts.processLimitMB)} ${Math.round(opts.jobLimitMB)}`);
  }

  function kill(key, pid) { send(`kill ${key} ${pid}`); setTimeout(() => pendingKills.delete(pid), 30000).unref?.(); }

  function release(key) {
    const entry = owners.get(key);
    if (!entry) return;
    for (const pid of entry.pids) pidKeys.delete(pid);
    owners.delete(key);
  }

  function limitsMB() { return { processMB: opts.processLimitMB, sessionMB: opts.jobLimitMB }; }

  function status() {
    return {
      enabled: !disabledReason && !!helper,
      disabledReason,
      limits: limitsMB(),
      pressure: pressureActive,
      jobs: owners.size,
      machine: lastStats ? { freeMB: lastStats.freeMB, totalMB: lastStats.totalMB, commitFreeMB: lastStats.commitFreeMB, commitTotalMB: lastStats.commitTotalMB } : null
    };
  }

  function close() {
    disabledReason = disabledReason || "closed";
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
    try { helper?.stdin.end(); } catch {}
    helper = null;
  }

  return { start, attach, status, close, isUnderPressure: () => pressureActive, _handleLine: handleLine };
}

function describeLimitEvent(info) {
  const name = info.name || ("PID " + info.pid);
  const why = info.kind === "pressure"
    ? `máy sắp hết bộ nhớ và tiến trình này đang dùng ${info.privMB} MB`
    : info.kind === "job"
      ? `phiên đã vượt ngân sách ${info.limits.sessionMB} MB`
      : `tiến trình vượt giới hạn ${info.limits.processMB} MB`;
  return `[MEMORY GUARD] Đã dừng ${name} vì ${why}. Lệnh này cấp phát quá nhiều RAM (thường do nạp file lớn/base64 vào bộ nhớ hoặc vòng lặp tích lũy); hãy đổi cách làm (stream/chia nhỏ/upload file riêng) thay vì chạy lại y nguyên.`;
}

module.exports = { createMemoryGuard, describeLimitEvent, ensureHelperBinary, STATUS_NO_MEMORY, DEFAULTS };
