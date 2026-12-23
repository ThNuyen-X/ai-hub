"use strict";
// External liveness watchdog for one AI Hub server process. Spawned detached by server.js with the
// server PID; exits as soon as that PID is gone (manual stop, restart.cjs, tray restart), so it never
// resurrects a server that was stopped on purpose. It only acts when the server process is ALIVE but
// unresponsive: it requests the checkpoint-based restart. If the server cannot checkpoint,
// the watchdog logs the failure rather than terminating a process by PID.
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1];
  return out;
}

function createWatchdog({
  pid, port, intervalMs = 20000, probeTimeoutMs = 10000, maxFailures = 5,
  logDir, checkpointPath, isAlive, probe, requestRestart, now = Date.now, log
}) {
  let failures = 0;
  const write = log || (msg => {
    try { fs.mkdirSync(logDir, { recursive: true }); fs.appendFileSync(path.join(logDir, "watchdog.log"), new Date(now()).toISOString() + " " + msg + "\n"); } catch {}
  });
  function restartInProgress() {
    try { return now() - fs.statSync(checkpointPath).mtimeMs < 3 * 60 * 1000; } catch { return false; }
  }
  // Returns "exit" when the watchdog should stop, otherwise "ok" / "fail" / "relaunched".
  async function tick() {
    if (!isAlive(pid)) { write(`server pid ${pid} is gone; watchdog exiting`); return "exit"; }
    let ok = false;
    try { ok = await probe(port, probeTimeoutMs); } catch { ok = false; }
    if (ok) { if (failures) write(`server pid ${pid} responsive again after ${failures} failed probe(s)`); failures = 0; return "ok"; }
    failures++;
    write(`server pid ${pid} unresponsive (${failures}/${maxFailures})`);
    if (failures < maxFailures) return "fail";
    if (restartInProgress()) { write("restart checkpoint is fresh; leaving recovery to restart worker"); failures = 0; return "fail"; }
    if (!isAlive(pid)) return "exit";
    failures = 0;
    try { await requestRestart(pid); write("checkpoint restart scheduled"); return "scheduled"; }
    catch (e) { write("checkpoint restart failed: " + e.message); return "fail"; }
  }
  return { tick, get failures() { return failures; } };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pid = Number(args.pid);
  const port = Number(args.port) || 39999;
  if (!pid) process.exit(2);
  const logDir = path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || ".", "ai-hub", "logs");
  const wd = createWatchdog({
    pid, port, logDir,
    checkpointPath: path.join(process.env.LOCALAPPDATA || ".", "ai-hub", "restart-recovery.json"),
    isAlive: p => { try { process.kill(p, 0); return true; } catch (e) { return e.code === "EPERM"; } },
    probe: async (p, ms) => {
      const r = await fetch(`http://127.0.0.1:${p}/api/health`, { signal: AbortSignal.timeout(ms) });
      if (!r.ok || !r.headers.get("content-type")?.startsWith("application/json")) {
        await r.body?.cancel();
        return false;
      }
      const body = await r.json();
      return body.ok === true && body.pid === pid;
    },
    requestRestart: expectedPid => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(__dirname, "restart.cjs")], {
        stdio: "ignore", windowsHide: true,
        env: { ...process.env, PORT: String(port), AI_HUB_EXPECTED_RESTART_PID: String(expectedPid) }
      });
      child.once("error", reject);
      child.once("close", code => code === 0 ? resolve() : reject(new Error(`restart exited ${code}`)));
    })
  });
  // Give a fresh server time to finish startup before the first probe.
  await new Promise(r => setTimeout(r, 30000));
  for (;;) {
    if ((await wd.tick()) === "exit") break;
    await new Promise(r => setTimeout(r, 20000));
  }
  process.exit(0);
}

if (require.main === module) main().catch(() => process.exit(1));

function startWatchdog({ pid = process.pid, port, spawnImpl = spawn } = {}) {
  const child = spawnImpl(process.execPath, [__filename, "--pid", String(pid), "--port", String(port)],
    { detached: true, stdio: "ignore", windowsHide: true });
  child.unref?.();
  return child;
}

module.exports = { createWatchdog, startWatchdog };
