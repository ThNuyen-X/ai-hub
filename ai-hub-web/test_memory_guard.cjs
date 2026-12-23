// Regression: a runaway grandchild of an agent turn must be stopped by the Job Object memory guard
// (python.exe allocating ~40 GB once exhausted the machine and froze AI Hub).
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { createMemoryGuard, describeLimitEvent } = require("./memory-guard.cjs");

async function main() {
  const msg = describeLimitEvent({ name: "python.exe", pid: 1, privMB: 6200, kind: "process", limits: { processMB: 6144, sessionMB: 8192 } });
  assert.ok(msg.includes("[MEMORY GUARD]") && msg.includes("python.exe") && msg.includes("6144"));

  if (process.platform !== "win32") { console.log("test_memory_guard: skipped (not Windows)"); return; }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "memguard-"));
  const limits = [];
  const guard = createMemoryGuard({
    processLimitMB: 150, jobLimitMB: 300, pollMs: 60000,
    binDir: path.join(tmp, "bin"),
    onLimit: (owner, info) => limits.push({ owner, info })
  });
  const owner = { id: "turn" };
  try {
    // Root "agent" (node) spawns a grandchild that keeps allocating 10 MB chunks until it fails.
    const eater = path.join(tmp, "eat.cjs");
    fs.writeFileSync(eater, "const k=[];const t=setInterval(()=>{try{k.push(Buffer.alloc(10*1048576,1));}catch(e){console.log('ALLOC_FAILED');process.exit(3);}if(k.length>60){console.log('NOT_LIMITED');process.exit(0);}},20);");
    const rootScript = path.join(tmp, "root.cjs");
    fs.writeFileSync(rootScript, "setTimeout(()=>{const c=require('child_process').spawn(process.execPath,[" + JSON.stringify(eater) + "],{stdio:'inherit'});c.on('exit',code=>{console.log('CHILD_EXIT',code);process.exit(0);});},700);");
    const root = spawn(process.execPath, [rootScript], { windowsHide: true });
    let out = "";
    root.stdout.on("data", d => { out += d; });
    root.stderr.on("data", d => { out += d; });
    assert.strictEqual(await guard.attach(owner, root.pid), true, "guard should attach (csc/job helper available)");
    const code = await new Promise(r => root.on("close", r));
    await new Promise(r => setTimeout(r, 500));
    assert.strictEqual(code, 0, "agent root process must survive; output=" + out);
    assert.ok(!out.includes("NOT_LIMITED"), "grandchild must not exceed the limit; output=" + out);
    assert.ok(/CHILD_EXIT (?!0\b)/.test(out), "grandchild should have failed/been stopped; output=" + out);
    assert.ok(limits.some(l => l.owner === owner && l.info.kind === "process"), "limit notification expected");
    assert.strictEqual(guard.status().enabled, true);
    console.log("test_memory_guard: OK");
  } finally {
    guard.close();
    setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }, 300);
  }
}
main().catch(e => { console.error("test_memory_guard: FAIL", e.message); process.exitCode = 1; });
