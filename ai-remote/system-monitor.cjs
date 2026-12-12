"use strict";
// Giám sát trạng thái máy cho AI Hub Remote.
// - sysmon.exe (biên dịch từ sysmon.cs bằng csc .NET 4) chạy nền, nhận sự kiện nguồn/phiên
//   của Windows và in 1 dòng JSON mỗi 2s hoặc khi có thay đổi -> không spawn PowerShell mỗi lần poll.
// - CPU load, RAM, đĩa, phiên bản OS lấy bằng API Node (không tốn tiến trình con).

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFile } = require("node:child_process");

const SRC = path.join(__dirname, "sysmon.cs");
const EXE = path.join(__dirname, "sysmon.exe");
const CSC_CANDIDATES = [
  "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe",
  "C:\\Windows\\Microsoft.NET\\Framework\\v4.0.30319\\csc.exe"
];
const STALE_MS = 10000;

let child = null;
let stopped = false;
let restartDelay = 2000;
let restartTimer = null;
let latest = null;
let latestAt = 0;
let helperError = "";
let startedAt = 0;

let cpuPrev = sampleCpu();
let cpuPercent = null;
let cpuTimer = null;
let diskCache = { value: null, at: 0 };

function sampleCpu() {
  let idle = 0, total = 0;
  for (const c of os.cpus()) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

function updateCpu() {
  const cur = sampleCpu();
  const dTotal = cur.total - cpuPrev.total;
  const dIdle = cur.idle - cpuPrev.idle;
  if (dTotal > 0) cpuPercent = Math.max(0, Math.min(100, Math.round((1 - dIdle / dTotal) * 100)));
  cpuPrev = cur;
}

function getDisk() {
  const now = Date.now();
  if (diskCache.value && now - diskCache.at < 60000) return diskCache.value;
  let value = null;
  try {
    const root = path.parse(process.env.SystemDrive ? process.env.SystemDrive + "\\" : __dirname).root;
    const s = fs.statfsSync(root);
    const totalGB = (s.blocks * s.bsize) / 1073741824;
    const freeGB = (s.bavail * s.bsize) / 1073741824;
    value = {
      drive: root.replace(/\\$/, ""),
      totalGB: Math.round(totalGB),
      freeGB: Math.round(freeGB * 10) / 10,
      percent: totalGB > 0 ? Math.round(((totalGB - freeGB) / totalGB) * 100) : null
    };
  } catch {}
  diskCache = { value, at: now };
  return value;
}

function getOsName() {
  const release = os.release(); // 10.0.22631
  const build = Number(release.split(".")[2] || 0);
  let name = (typeof os.version === "function" ? os.version() : "") || "Windows";
  if (build >= 22000) name = name.replace(/Windows 10/i, "Windows 11");
  return { name, build: release };
}

function findCsc() {
  return CSC_CANDIDATES.find((p) => fs.existsSync(p)) || "";
}

function needsBuild() {
  try {
    if (!fs.existsSync(EXE)) return true;
    return fs.statSync(SRC).mtimeMs > fs.statSync(EXE).mtimeMs;
  } catch {
    return !fs.existsSync(EXE);
  }
}

function buildHelper(callback) {
  if (!needsBuild()) return callback(null);
  const csc = findCsc();
  if (!csc) return callback(new Error("Không tìm thấy csc.exe (.NET Framework 4)"));
  const tmp = EXE + ".build.exe";
  execFile(csc, ["/nologo", "/target:winexe", "/optimize+", `/out:${tmp}`, "/r:System.Windows.Forms.dll", SRC],
    { timeout: 60000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        try { fs.unlinkSync(tmp); } catch {}
        return callback(new Error(("Build sysmon thất bại: " + (stdout || stderr || err.message)).slice(0, 400)));
      }
      try {
        fs.renameSync(tmp, EXE);
      } catch (e) {
        // exe cũ đang chạy bởi tiến trình khác -> dùng tạm bản cũ
        try { fs.unlinkSync(tmp); } catch {}
        if (!fs.existsSync(EXE)) return callback(e);
      }
      callback(null);
    });
}

function scheduleRestart() {
  if (stopped || restartTimer) return;
  restartTimer = setTimeout(() => {
    restartTimer = null;
    startHelper();
  }, restartDelay);
  restartDelay = Math.min(restartDelay * 2, 60000);
}

function startHelper() {
  if (stopped || child) return;
  if (process.platform !== "win32") { helperError = "Chỉ hỗ trợ Windows"; return; }
  buildHelper((err) => {
    if (err) { helperError = err.message; return scheduleRestart(); }
    if (stopped || child) return;
    let buf = "";
    try {
      child = spawn(EXE, [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch (e) {
      helperError = e.message;
      child = null;
      return scheduleRestart();
    }
    startedAt = Date.now();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          latest = JSON.parse(line);
          latestAt = Date.now();
          helperError = "";
          restartDelay = 2000;
        } catch {}
      }
      if (buf.length > 65536) buf = "";
    });
    child.on("error", (e) => { helperError = e.message; });
    child.on("exit", (code) => {
      child = null;
      if (!stopped) {
        helperError = helperError || `sysmon thoát (mã ${code})`;
        scheduleRestart();
      }
    });
  });
}

function start() {
  stopped = false;
  if (!cpuTimer) {
    cpuTimer = setInterval(updateCpu, 3000);
    cpuTimer.unref();
  }
  startHelper();
}

function stop() {
  stopped = true;
  if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
  if (cpuTimer) { clearInterval(cpuTimer); cpuTimer = null; }
  if (child) {
    try { child.stdin.end(); } catch {}
    const c = child;
    setTimeout(() => { try { c.kill(); } catch {} }, 1500).unref();
    child = null;
  }
}

const tri = (v) => (v === 1 ? true : v === 0 ? false : null);
const ts = (v) => (typeof v === "number" && v > 0 ? v : null);

// Chuyển dữ liệu thô của helper thành mô tả trạng thái dễ hiển thị.
function describePresence(raw, now = Date.now()) {
  if (!raw) return null;
  const display = raw.display === 0 ? "off" : raw.display === 1 ? "on" : raw.display === 2 ? "dimmed" : "unknown";
  const locked = tri(raw.locked);
  const idleSec = typeof raw.idleMs === "number" && raw.idleMs >= 0 ? Math.round(raw.idleMs / 1000) : null;
  const lid = raw.lid === 0 ? "closed" : raw.lid === 1 ? "open" : "unknown";
  let state = "active";
  if (display === "off") state = "screen_off";
  else if (locked === true) state = "locked";
  else if (display === "dimmed") state = "dimmed";
  else if (idleSec !== null && idleSec >= 300) state = "idle";
  return {
    state,
    display,
    displaySince: ts(raw.displayAt),
    locked,
    lockedSince: ts(raw.lockedAt),
    idleSec,
    lid,
    lidSince: ts(raw.lidAt),
    userPresent: raw.presence === 0 ? true : raw.presence === 2 ? false : null,
    lastSuspendAt: ts(raw.suspendAt),
    lastResumeAt: ts(raw.resumeAt)
  };
}

function describePower(raw) {
  if (!raw) return null;
  const hasBattery = typeof raw.batteryFlag === "number" && raw.batteryFlag !== 128 && raw.batteryFlag !== 255 && raw.battery !== 255;
  const acOnline = raw.ac === 1 ? true : raw.ac === 0 ? false : null;
  return {
    acOnline,
    hasBattery,
    percent: hasBattery ? raw.battery : null,
    isCharging: hasBattery ? (raw.batteryFlag & 8) === 8 : false,
    secondsLeft: hasBattery && raw.batteryLifeSec > 0 ? raw.batteryLifeSec : null,
    saver: raw.saver === 1
  };
}

function getSnapshot() {
  const now = Date.now();
  const fresh = latest && now - latestAt < STALE_MS;
  const totalMem = os.totalmem();
  const usedMem = totalMem - os.freemem();
  const cpus = os.cpus();
  return {
    monitor: {
      ok: !!fresh,
      error: fresh ? "" : (helperError || (latest ? "Dữ liệu sysmon đã cũ" : "sysmon đang khởi động")),
      updatedAt: latestAt || null,
      helperStartedAt: startedAt || null
    },
    presence: fresh ? describePresence(latest, now) : null,
    power: latest ? describePower(latest) : null,
    os: getOsName(),
    bootAt: Math.round(now - os.uptime() * 1000),
    cpu: {
      model: cpus[0] ? cpus[0].model.trim() : "Unknown CPU",
      cores: cpus.length,
      percent: cpuPercent
    },
    memory: {
      totalMB: Math.round(totalMem / 1048576),
      usedMB: Math.round(usedMem / 1048576),
      percent: Math.round((usedMem / totalMem) * 100)
    },
    disk: getDisk()
  };
}

module.exports = { start, stop, getSnapshot, describePresence, describePower, getOsName, EXE, SRC };
