const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const argValue = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : ''; };
// A WMI-launched worker gets a fresh environment, so ports travel as arguments.
const port = argValue('--port') || process.env.PORT || '39999';
const sourcePort = argValue('--source-port') || process.env.AI_HUB_RESTART_FROM_PORT || port;
const migrating = sourcePort !== port;
// During a migration the old wildcard listener may be shadowed on 127.0.0.1.
const sourceHost = migrating ? '127.0.0.2' : '127.0.0.1';

if (process.argv.includes('--worker')) {
  // This process is detached from the chat tool before the old server is stopped.
  const logFile = path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || '.', 'ai-hub', 'logs', 'restart-worker.log');
  const logLine = text => { try { fs.appendFileSync(logFile, text.endsWith('\n') ? text : text + '\n'); } catch {} };
  setTimeout(() => {
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
      path.join(__dirname, 'restart-web.ps1'), '-Port', String(port), '-SourcePort', String(sourcePort)], {
      // SourcePort is passed explicitly; strip the env hint so the replacement server does not inherit it.
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'AI_HUB_RESTART_FROM_PORT'))
    });
    child.stdout.on('data', d => logLine(String(d)));
    child.stderr.on('data', d => logLine(String(d)));
    logLine(new Date().toISOString() + ' Restart PowerShell worker started.');
    child.once('error', error => { logLine('Restart worker failed: ' + error.message); process.exitCode = 1; });
    child.once('exit', (code, signal) => {
      logLine(new Date().toISOString() + ` Restart worker exited: code=${code} signal=${signal}`);
      if (code !== 0) process.exitCode = 1;
      // The replacement server inherits these pipe handles, so they never reach EOF;
      // release them and exit instead of lingering for the new server's lifetime.
      try { child.stdout.destroy(); child.stderr.destroy(); } catch {}
      setTimeout(() => process.exit(process.exitCode || 0), 300).unref();
    });
  }, 2000);
} else {
  (async () => {
    const response = await fetch(`http://${sourceHost}:${sourcePort}/api/restart-checkpoint`, {
      method: 'POST', headers: {
        'Content-Type': 'application/json',
        ...(process.env.AI_HUB_EXPECTED_RESTART_PID ? { 'X-AI-Hub-Expected-Pid': process.env.AI_HUB_EXPECTED_RESTART_PID } : {})
      },
      body: '{}', signal: AbortSignal.timeout(15000)
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || 'Checkpoint failed');
    const logDir = path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || '.', 'ai-hub', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, 'restart-worker.log');
    // The caller is usually a goose shell tool. Its process tree lives in Windows Job Objects that are torn down
    // (KILL_ON_JOB_CLOSE) as soon as the agent exits, and `detached` does NOT leave a job. The worker kills the old
    // server, the agent then dies, and the job silently takes the worker with it before the replacement starts.
    // Win32_Process.Create (WMI) starts the worker under WmiPrvSE, outside every job of the caller.
    let launchedVia = '';
    try {
      const pid = await launchOutsideJobs();
      launchedVia = 'wmi pid ' + pid;
    } catch (error) {
      const log = fs.openSync(logFile, 'a');
      try {
        fs.writeSync(log, new Date().toISOString() + ' WMI worker launch failed (' + error.message + '); falling back to detached spawn.\n');
        const worker = spawn(process.execPath, [__filename, '--worker', '--port', port, '--source-port', sourcePort], {
          detached: true, stdio: ['ignore', log, log], windowsHide: true, env: process.env
        });
        await new Promise((resolve, reject) => {
          worker.once('spawn', resolve);
          worker.once('error', reject);
        });
        worker.unref();
        launchedVia = 'detached pid ' + worker.pid;
      } finally { fs.closeSync(log); }
    }
    fs.appendFileSync(logFile, new Date().toISOString() + ' Restart worker launched (' + launchedVia + ').\n');
    console.log(`Restart scheduled; ${result.sessions} session(s) checkpointed for continuation.`);
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}

function launchOutsideJobs() {
  const q = value => '"' + String(value).replace(/"/g, '') + '"';
  // cmd /s /c "<cmd>": outer quotes are stripped, so the quoted node path stays intact.
  const inner = [q(process.execPath), q(__filename), '--worker', '--port', String(Number(port) || 39999),
    '--source-port', String(Number(sourcePort) || 39999)].join(' ');
  const commandLine = (process.env.ComSpec || 'cmd.exe') + ' /d /s /c "' + inner + '"';
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    '$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }',
    '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:AI_HUB_WORKER_CMD; CurrentDirectory = $env:AI_HUB_WORKER_CWD; ProcessStartupInformation = $startup }',
    "if ($r.ReturnValue -ne 0) { throw ('Win32_Process.Create returned ' + $r.ReturnValue) }",
    'Write-Output $r.ProcessId'
  ].join('; ');
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, AI_HUB_WORKER_CMD: commandLine, AI_HUB_WORKER_CWD: __dirname }
    });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('WMI launch timed out')); }, 20000);
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('close', code => {
      clearTimeout(timer);
      const pid = Number(String(out).trim().split(/\s+/).pop());
      if (code === 0 && pid > 0) resolve(pid);
      else reject(new Error((err || out || 'exit ' + code).trim().slice(0, 300)));
    });
  });
}
