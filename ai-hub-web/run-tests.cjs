#!/usr/bin/env node
// Parallel regression runner for ai-hub-web: same test_*.cjs files as the serial `for %f in (test_*.cjs)` loop,
// run with bounded concurrency. Prints only failures (with their output) plus a one-line summary; exit code 1 on failure.
// Usage: node run-tests.cjs [--serial] [--jobs N] [filter...]
"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

// Tests that bind fixed ports / shared global files and must not overlap with each other.
const EXCLUSIVE = new Set([
  "test_restart_recovery.cjs", "test_restart_worker_behavior.cjs", "test_hub_watchdog.cjs", "test_memory_guard.cjs",
  "test_workspace_terminal.cjs", "test_live_terminal.cjs", "test_browser_mcp.cjs", "test_browser_sso.cjs", "test_browser_dev.cjs"
]);
const TIMEOUT_MS = 180000;

const args = process.argv.slice(2);
const serial = args.includes("--serial");
const jIdx = args.indexOf("--jobs");
const jobs = serial ? 1 : Math.max(1, Number(jIdx >= 0 ? args[jIdx + 1] : 0) || Math.min(8, Math.max(2, os.cpus().length - 1)));
const filters = args.filter((a, i) => !a.startsWith("--") && !(jIdx >= 0 && i === jIdx + 1));

const files = fs.readdirSync(__dirname).filter(f => /^test_.*\.cjs$/.test(f))
  .filter(f => !filters.length || filters.some(x => f.includes(x))).sort();

function runOne(file) {
  return new Promise(resolve => {
    const start = Date.now();
    let out = "";
    const child = spawn(process.execPath, [file], { cwd: __dirname, windowsHide: true, env: process.env });
    child.stdout.on("data", d => { if (out.length < 20000) out += d; });
    child.stderr.on("data", d => { if (out.length < 20000) out += d; });
    const timer = setTimeout(() => { out += "\n[run-tests] TIMEOUT after " + TIMEOUT_MS / 1000 + "s"; try { child.kill(); } catch {} }, TIMEOUT_MS);
    child.on("close", code => { clearTimeout(timer); resolve({ file, code, ms: Date.now() - start, out }); });
    child.on("error", e => { clearTimeout(timer); resolve({ file, code: -1, ms: Date.now() - start, out: e.message }); });
  });
}

(async () => {
  const t0 = Date.now();
  const shared = files.filter(f => !EXCLUSIVE.has(f));
  const exclusive = files.filter(f => EXCLUSIVE.has(f));
  const results = [];
  let next = 0;
  async function worker() { while (next < shared.length) results.push(await runOne(shared[next++])); }
  // Exclusive tests run one at a time alongside the parallel pool (they only conflict with each other).
  async function exclusiveLane() { for (const f of exclusive) results.push(await runOne(f)); }
  await Promise.all([exclusiveLane(), ...Array.from({ length: Math.max(1, jobs - 1) }, worker)]);
  const failed = results.filter(r => r.code !== 0);
  for (const r of failed) console.log(`\n✗ ${r.file} (exit ${r.code}, ${(r.ms / 1000).toFixed(1)}s)\n${r.out.trim().split(/\r?\n/).slice(-25).join("\n")}`);
  const slow = [...results].sort((a, b) => b.ms - a.ms).slice(0, 3).map(r => `${r.file} ${(r.ms / 1000).toFixed(1)}s`).join(", ");
  console.log(`\n${failed.length ? "FAIL" : "PASS"} ${results.length - failed.length}/${results.length} tests in ${((Date.now() - t0) / 1000).toFixed(1)}s (jobs=${jobs}; slowest: ${slow})`);
  process.exitCode = failed.length ? 1 : 0;
})();
