const fs = require('node:fs');
const path = require('node:path');

const mb = n => Math.round((n || 0) / 1048576);

function installRuntimeDiagnostics(logDir, runtime = process, options = {}) {
  const file = path.join(logDir, 'runtime.log');
  const previous = path.join(logDir, 'runtime.previous.log');
  const intervalMs = options.intervalMs || 60000;
  function record(event, details = {}) {
    try {
      fs.mkdirSync(logDir, { recursive: true });
      if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) {
        fs.renameSync(file, previous);
      }
      const memory = runtime.memoryUsage();
      fs.appendFileSync(file, JSON.stringify({
        time: new Date().toISOString(), pid: runtime.pid, event,
        rssMB: mb(memory.rss),
        heapMB: mb(memory.heapUsed), ...details
      }) + '\n');
    } catch { /* Diagnostics must not interrupt the server. */ }
  }
  // Heartbeat also captures native memory and live libuv resources so leaks outside the JS heap
  // (child pipes, sockets, timers, PTYs) can be traced to a time window.
  function heartbeat() {
    const details = {};
    try {
      const memory = runtime.memoryUsage();
      details.heapTotalMB = mb(memory.heapTotal);
      details.externalMB = mb(memory.external);
      details.arrayBuffersMB = mb(memory.arrayBuffers);
    } catch {}
    try {
      if (typeof runtime.getActiveResourcesInfo === 'function') {
        const counts = {};
        for (const type of runtime.getActiveResourcesInfo()) counts[type] = (counts[type] || 0) + 1;
        details.resources = counts;
      }
    } catch {}
    try { if (typeof options.extra === 'function') Object.assign(details, options.extra()); } catch {}
    record('heartbeat', details);
  }
  record('start', { node: runtime.version, parentPid: runtime.ppid });
  // Observe fatal exceptions without suppressing Node's normal crash behavior.
  runtime.on('uncaughtExceptionMonitor', (error, origin) => {
    record('uncaught_exception', { origin, error: String(error.stack || error).slice(0, 12000) });
  });
  runtime.on('warning', warning => {
    record('warning', { error: String(warning.stack || warning).slice(0, 12000) });
  });
  runtime.on('exit', code => record('exit', { code }));
  const timer = setInterval(heartbeat, intervalMs);
  timer.unref();
  return { record, heartbeat, stop: () => clearInterval(timer) };
}

module.exports = { installRuntimeDiagnostics };
