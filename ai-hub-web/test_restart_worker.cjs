const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const helper = fs.readFileSync(path.join(__dirname, 'restart.cjs'), 'utf8');
const worker = fs.readFileSync(path.join(__dirname, 'restart-web.ps1'), 'utf8');
const control = fs.readFileSync(path.join(__dirname, '..', 'AiHubControl.cs'), 'utf8');
const identity = control.slice(control.indexOf('internal static int[] ServerIds()'), control.indexOf('[STAThread]'));
assert.ok(identity.includes('GetPidOnPort(port)'));
assert.ok(!identity.includes('server.pid'), 'PID file must not imply server readiness');
assert.ok(!identity.includes('GetProcessById(cachedServerPid)'), 'Stale cached PID must not imply readiness');
assert.ok(control.includes('isRunning = isRunning && httpOk;'));
assert.ok(control.includes('finally { refreshing = false; }'));
assert.equal((control.match(/await WaitForServerReady\(\);/g) || []).length, 2);
assert.ok(!control.includes('Task.Run(async () => await RestartServer())'));
// Worker output is appended to restart-worker.log by the worker itself (WMI launch has no inherited handles).
assert.ok(helper.includes("stdio: ['ignore', 'pipe', 'pipe']"));
assert.ok(helper.includes("child.stdout.on('data', d => logLine(String(d)))"));
// Worker must escape the calling agent's Job Objects (KILL_ON_JOB_CLOSE), with a detached-spawn fallback.
assert.ok(helper.includes('Win32_Process -MethodName Create'));
assert.ok(helper.includes("'--worker', '--port', port, '--source-port', sourcePort"));
assert.ok(helper.includes("child.once('exit'"));
assert.ok(worker.includes('Replacement server confirmed HTTP 200.'));
console.log('Restart worker/control source guards passed (not a production restart smoke test).');
