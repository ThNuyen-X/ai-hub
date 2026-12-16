// ==============================================================================
// AI HUB REMOTE CONTROLLER DAEMON (ANDROID PWA + UPTIME ALERT + POWER SCHEDULER)
// Lightweight & Resilient Remote Control Service for Windows & Tailscale
// ==============================================================================
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { spawn, exec, execFile, execSync } = require("node:child_process");
const systemMonitor = require("./system-monitor.cjs");
const routerTunnel = require("./router-tunnel.cjs");

// Remote chạy tiến trình riêng (nó bật/tắt/restart AI Hub 39999) nên dùng cổng kề 39998.
const PORT = parseInt(process.env.AI_REMOTE_PORT || "39998", 10);
const HOST = process.env.AI_REMOTE_HOST || "0.0.0.0";
const AI_HUB_DIR = "D:\\ai-hub";
const AI_HUB_WEB_DIR = path.join(AI_HUB_DIR, "ai-hub-web");
const START_WEB_BAT = path.join(AI_HUB_DIR, "start-web.bat");
const WORKSPACES_JSON = path.join(AI_HUB_WEB_DIR, "workspaces.json");
const SCREEN_OFF_EXE = path.join(__dirname, "screen-off.exe");
const PUBLIC_DIR = path.join(__dirname, "public");
const CONFIG_FILE = path.join(__dirname, "remote-config.json");

// ==============================================================================
// CONFIGURATION & PERSISTENT STATE
// ==============================================================================
const DEFAULT_CONFIG = {
  uptimeAlert: {
    enabled: true,
    thresholdMinutes: 180,     // Cảnh báo khi máy hoạt động liên tục >= 3 giờ (180 phút)
    autoShutdownMinutes: 0,    // 0 = chỉ thông báo, >0 = tự tắt máy khi đạt ngưỡng này
    snoozeUntil: 0,
    lastAutoShutdownBootId: 0
  },
  schedule: {
    countdownActive: false,
    countdownTargetAt: 0,
    countdownDurationMin: 0,
    countdownAction: "shutdown", // "shutdown" | "restart" | "screen-off" | "lock"
    dailyEnabled: false,
    dailyTime: "23:30",          // HH:MM
    dailyRepeat: "daily",        // "daily" | "once"
    dailyAction: "shutdown",     // "shutdown" | "restart" | "sleep" | "hibernate"
    lastTriggeredDate: "",
    wakeEnabled: false,
    wakeTime: "07:00",           // HH:MM, danh thuc may dang Sleep/Hibernate
    wakeRepeat: "daily",         // "daily" | "once"
    wakeOnceAt: 0,
    waitAiIdle: true             // Đợi phiên AI chạy xong mới tắt máy
  },

};

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
      const merged = {
        uptimeAlert: Object.assign({}, DEFAULT_CONFIG.uptimeAlert, raw.uptimeAlert || {}),
        schedule: Object.assign({}, DEFAULT_CONFIG.schedule, raw.schedule || {})
      };
      // Nếu hẹn giờ đếm ngược cũ đã quá hạn khi máy tắt trước đó thì dọn sạch
      if (merged.schedule.countdownActive && merged.schedule.countdownTargetAt < Date.now() - 60000) {
        merged.schedule.countdownActive = false;
        merged.schedule.countdownTargetAt = 0;
      }
      return merged;
    }
  } catch (err) {
    console.warn("[CONFIG LOAD WARN]", err.message);
  }
  const initial = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  saveConfig(initial);
  return initial;
}

function saveConfig(cfg = remoteConfig) {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), "utf8");
  } catch (err) {
    console.error("[CONFIG SAVE ERROR]", err.message);
  }
}

let remoteConfig = loadConfig();

// State management
let shutdownState = {
  active: false,
  type: null, // "shutdown" | "restart"
  secondsLeft: 0,
  timerId: null
};

let waitingForAiIdleReason = null;
let cachedTailscaleIp = { value: null, lastChecked: 0 };
let cachedBattery = { value: null, lastChecked: 0 };
let cachedAiHubStatus = { value: null, lastChecked: 0 };
let cachedAiHubEnv = null;
let activePromptJob = null;

function formatDurationVi(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const parts = [];
  if (days > 0) parts.push(`${days} ngày`);
  if (hours > 0) parts.push(`${hours} giờ`);
  if (mins > 0 || parts.length === 0) parts.push(`${mins} phút`);
  return parts.join(" ");
}

function getTodayDateString(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

// ==============================================================================
// SYSTEM & AI HUB HELPERS
// ==============================================================================
function getTailscaleIp() {
  const now = Date.now();
  if (cachedTailscaleIp.value && now - cachedTailscaleIp.lastChecked < 60000) {
    return cachedTailscaleIp.value;
  }
  const nets = os.networkInterfaces();
  let lanFallback = null;
  for (const name of Object.keys(nets)) {
    for (const netInfo of nets[name]) {
      if (netInfo.family === "IPv4" && !netInfo.internal) {
        if (netInfo.address.startsWith("100.")) {
          cachedTailscaleIp = { value: netInfo.address, lastChecked: now };
          return netInfo.address;
        }
        if (!lanFallback) lanFallback = netInfo.address;
      }
    }
  }
  cachedTailscaleIp = { value: lanFallback || "127.0.0.1", lastChecked: now };
  return cachedTailscaleIp.value;
}

function getBatteryInfo(callback) {
  const now = Date.now();
  if (cachedBattery.value !== null && now - cachedBattery.lastChecked < 30000) {
    return callback(cachedBattery.value);
  }
  const cmd = `powershell -NoProfile -NonInteractive -Command "$b = Get-CimInstance Win32_Battery; if ($b) { [PSCustomObject]@{Percent=$b.EstimatedChargeRemaining; Status=$b.BatteryStatus} | ConvertTo-Json -Compress } else { '{}' }"`;
  exec(cmd, { timeout: 3000 }, (err, stdout) => {
    let result = { hasBattery: false, percent: null, isCharging: false };
    if (!err && stdout.trim()) {
      try {
        const parsed = JSON.parse(stdout.trim());
        if (typeof parsed.Percent === "number") {
          result.hasBattery = true;
          result.percent = parsed.Percent;
          result.isCharging = parsed.Status === 2 || parsed.Status === 6 || parsed.Status === 7 || parsed.Status === 8;
        }
      } catch {}
    }
    cachedBattery = { value: result, lastChecked: now };
    callback(result);
  });
}

function checkAiHubServerStatus(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && cachedAiHubStatus.value && now - cachedAiHubStatus.lastChecked < 8000) {
    return Promise.resolve(cachedAiHubStatus.value);
  }
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(800);
    socket.on("connect", () => {
      socket.destroy();
      exec(`powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort 39999 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess"`, { timeout: 1500 }, (err, stdout) => {
        const pid = stdout ? parseInt(stdout.trim(), 10) : null;
        const val = { running: true, port: 39999, pid: Number.isInteger(pid) ? pid : null };
        cachedAiHubStatus = { value: val, lastChecked: Date.now() };
        resolve(val);
      });
    });
    socket.on("error", () => {
      socket.destroy();
      const val = { running: false, port: 39999, pid: null };
      cachedAiHubStatus = { value: val, lastChecked: Date.now() };
      resolve(val);
    });
    socket.on("timeout", () => {
      socket.destroy();
      const val = { running: false, port: 39999, pid: null };
      cachedAiHubStatus = { value: val, lastChecked: Date.now() };
      resolve(val);
    });
    socket.connect(39999, "127.0.0.1");
  });
}

// Kiểm tra xem có phiên AI nào đang chạy trên AI Remote hoặc AI Hub Web không
async function isAnyAiSessionRunning() {
  if (activePromptJob) return true;
  try {
    const res = await fetch("http://127.0.0.1:39999/api/sessions", {
      signal: AbortSignal.timeout(1500)
    });
    if (res.ok) {
      const data = await res.json();
      const list = Array.isArray(data) ? data : (Array.isArray(data.sessions) ? data.sessions : []);
      if (list.some(s => s && (s.isRunning || s.running || s.status === "running"))) {
        return true;
      }
    }
  } catch {}
  return false;
}

function getAiHubEnvironment() {
  if (cachedAiHubEnv) return cachedAiHubEnv;
  try {
    // execSync already runs through cmd.exe; nesting \"...\" breaks cmd quoting.
    const cmd = `call "${START_WEB_BAT}" --export-env >nul && set`;
    const out = execSync(cmd, { encoding: "utf8", timeout: 5000 });
    const env = Object.assign({}, process.env);
    out.split(/\r?\n/).forEach(line => {
      const match = line.match(/^([A-Za-z0-9_]+)=(.*)$/);
      if (match) {
        env[match[1]] = match[2];
      }
    });
    cachedAiHubEnv = env;
    return env;
  } catch (err) {
    console.error("[ENV LOAD ERROR]", err.message);
    return process.env;
  }
}

async function startAiHubServer() {
  const currentStatus = await checkAiHubServerStatus(true);
  if (currentStatus.running) {
    return { ok: true, message: "AI Hub Server đã đang chạy.", pid: currentStatus.pid };
  }
  const env = getAiHubEnvironment();
  const serverJs = path.join(AI_HUB_WEB_DIR, "server.js");

  const child = spawn(process.execPath, [serverJs], {
    cwd: AI_HUB_WEB_DIR,
    env: env,
    detached: true,
    stdio: "ignore"
  });
  child.unref();

  await new Promise(r => setTimeout(r, 1000));
  const newStatus = await checkAiHubServerStatus(true);
  return {
    ok: newStatus.running,
    message: newStatus.running ? "Khởi động AI Hub Server thành công!" : "Đã kích hoạt khởi động server.",
    pid: child.pid || newStatus.pid
  };
}

async function stopAiHubServer() {
  const currentStatus = await checkAiHubServerStatus(true);
  if (!currentStatus.running) {
    return { ok: true, message: "AI Hub Server hiện không chạy." };
  }
  if (currentStatus.pid) {
    try {
      execSync(`taskkill /PID ${currentStatus.pid} /F /T`, { timeout: 3000 });
    } catch (err) {
      console.warn("[TASKKILL ERROR]", err.message);
    }
  }
  await new Promise(r => setTimeout(r, 800));
  const afterStatus = await checkAiHubServerStatus(true);
  return {
    ok: !afterStatus.running,
    message: !afterStatus.running ? "Đã tắt AI Hub Server thành công!" : "Đang chờ tắt server..."
  };
}

async function restartAiHubServer() {
  await stopAiHubServer();
  await new Promise(r => setTimeout(r, 1000));
  return await startAiHubServer();
}

function turnOffScreen() {
  if (fs.existsSync(SCREEN_OFF_EXE)) {
    const child = spawn(SCREEN_OFF_EXE, [], { detached: true, stdio: "ignore" });
    child.unref();
    return { ok: true, message: "Đã tắt màn hình laptop." };
  } else {
    const cmd = `powershell -NoProfile -Command "(Add-Type '[DllImport(\\"user32.dll\\")]public static extern int SendMessage(int hWnd,int hMsg,int wParam,int lParam);' -Name a -Pas)::SendMessage(-1,0x0112,0xF170,2)"`;
    exec(cmd);
    return { ok: true, message: "Đã tắt màn hình laptop (PowerShell)." };
  }
}

function lockWindows() {
  exec("rundll32.exe user32.dll,LockWorkStation");
  return { ok: true, message: "Đã khóa màn hình laptop." };
}

const SUSPEND_TYPES = new Set(["sleep", "hibernate"]);

// Cua so dem nguoc hien tren laptop (xem countdown-popup.ps1)
const COUNTDOWN_POPUP_SCRIPT = path.join(__dirname, "countdown-popup.ps1");
const POPUP_TITLES = {
  shutdown: "Máy sắp tắt",
  restart: "Máy sắp khởi động lại",
  sleep: "Máy sắp ngủ",
  hibernate: "Máy sắp ngủ đông"
};
let countdownPopup = null;

function closeCountdownPopup() {
  if (!countdownPopup) return;
  try { countdownPopup.kill(); } catch {}
  countdownPopup = null;
}

function showCountdownPopup(type, note) {
  closeCountdownPopup();
  try {
    const child = spawn("powershell.exe", [
      "-NoProfile", "-STA", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass",
      "-File", COUNTDOWN_POPUP_SCRIPT, "-Port", String(PORT)
    ], {
      windowsHide: true,
      stdio: "ignore",
      env: Object.assign({}, process.env, {
        POPUP_TYPE: type || "shutdown",
        POPUP_TITLE: POPUP_TITLES[type] || POPUP_TITLES.shutdown,
        POPUP_NOTE: note || "Lệnh từ Bò Tót Remote",
        POPUP_HINT: "Nhấn Esc để hủy",
        POPUP_CANCEL: "Hủy"
      })
    });
    child.on("exit", () => { if (countdownPopup === child) countdownPopup = null; });
    child.on("error", () => { if (countdownPopup === child) countdownPopup = null; });
    countdownPopup = child;
  } catch (err) {
    console.warn("[COUNTDOWN POPUP WARN]", err.message);
  }
}

function runSuspend(type) {
  if (type === "hibernate") {
    exec("shutdown.exe /h");
    return;
  }
  // PowerState.Suspend = Sleep (S3). Tham so cuoi false = khong ep buoc.
  execFile("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.Application]::SetSuspendState([System.Windows.Forms.PowerState]::Suspend, $false, $false)"
  ], { windowsHide: true }, () => {});
}

function scheduleSuspend(type, seconds, popupNote = "") {
  if (shutdownState.active) {
    abortSystemShutdown();
  }
  const safeSeconds = Math.max(5, Math.min(3600, Math.floor(Number(seconds) || 30)));
  shutdownState = {
    active: true,
    type: type,
    secondsLeft: safeSeconds,
    timerId: setInterval(() => {
      shutdownState.secondsLeft -= 1;
      if (shutdownState.secondsLeft > 0) return;
      clearInterval(shutdownState.timerId);
      shutdownState = { active: false, type: null, secondsLeft: 0, timerId: null };
      closeCountdownPopup();
      runSuspend(type);
    }, 1000)
  };
  showCountdownPopup(type, popupNote);
  const label = type === "hibernate" ? "ngủ đông (Hibernate)" : "ngủ (Sleep)";
  return {
    ok: true,
    type: type,
    secondsLeft: safeSeconds,
    message: `Máy sẽ ${label} sau ${safeSeconds} giây. Bạn có thể bấm HỦY trên điện thoại.`
  };
}

function triggerSystemShutdown(type = "shutdown", seconds = 30, reasonText = "", popupNote = "") {
  if (type === "screen-off") {
    return turnOffScreen();
  }
  if (type === "lock") {
    return lockWindows();
  }
  if (SUSPEND_TYPES.has(type)) {
    return scheduleSuspend(type, seconds, popupNote);
  }
  if (shutdownState.active) {
    abortSystemShutdown();
  }
  const safeSeconds = Math.max(5, Math.min(3600, Math.floor(Number(seconds) || 30)));
  const flag = type === "restart" ? "/r" : "/s";
  const comment = reasonText || (type === "restart" ? "Yeu cau Restart tu Bo Tot Remote" : "Yeu cau Tat May tu Bo Tot Remote");
  exec(`shutdown.exe ${flag} /t ${safeSeconds} /c "${comment}"`);

  shutdownState = {
    active: true,
    type: type,
    secondsLeft: safeSeconds,
    timerId: setInterval(() => {
      shutdownState.secondsLeft -= 1;
      if (shutdownState.secondsLeft <= 0) {
        clearInterval(shutdownState.timerId);
        shutdownState.timerId = null;
      }
    }, 1000)
  };

  showCountdownPopup(type, popupNote);

  const actionVi = type === "restart" ? "khởi động lại" : "tắt máy";


  return {
    ok: true,
    type: type,
    secondsLeft: safeSeconds,
    message: `Đang chuẩn bị ${actionVi} sau ${safeSeconds} giây. Bạn có thể bấm HỦY trên điện thoại.`
  };
}

function abortSystemShutdown() {
  exec("shutdown.exe /a");
  closeCountdownPopup();
  if (shutdownState.timerId) {
    clearInterval(shutdownState.timerId);
  }
  shutdownState = {
    active: false,
    type: null,
    secondsLeft: 0,
    timerId: null
  };
  waitingForAiIdleReason = null;
  return { ok: true, message: "Đã hủy tắt máy thành công!" };
}

// ==============================================================================
// BACKGROUND MONITOR: UPTIME ALERT & POWER SCHEDULER (CHẠY MỖI 10 GIÂY)
// ==============================================================================
async function evaluateUptimeAndSchedules() {
  const now = Date.now();
  const uptimeSec = Math.floor(os.uptime());
  const uptimeMin = Math.floor(uptimeSec / 60);
  const upCfg = remoteConfig.uptimeAlert;
  const schCfg = remoteConfig.schedule;

  // 1. KIỂM TRA CẢNH BÁO MÁY HOẠT ĐỘNG LÂU (UPTIME ALERT)
  if (upCfg.enabled && upCfg.thresholdMinutes > 0 && uptimeMin >= upCfg.thresholdMinutes) {
    const isSnoozed = upCfg.snoozeUntil && now < upCfg.snoozeUntil;
    // Tự động tắt máy nếu vượt ngưỡng autoShutdownMinutes
    if (upCfg.autoShutdownMinutes > 0 && uptimeMin >= upCfg.autoShutdownMinutes && !shutdownState.active && ! isSnoozed) {
      const bootId = Math.floor((now - uptimeSec * 1000) / 60000);
      if (upCfg.lastAutoShutdownBootId !== bootId) {
        if (schCfg.waitAiIdle && await isAnyAiSessionRunning()) {
          waitingForAiIdleReason = `Đang đợi phiên AI hoàn tất để tự tắt máy (đã chạy ${formatDurationVi(uptimeSec)})`;
        } else {
          waitingForAiIdleReason = null;
          upCfg.lastAutoShutdownBootId = bootId;
          saveConfig();
          triggerSystemShutdown("shutdown", 60, `Tu dong tat may do hoat dong qua ${upCfg.autoShutdownMinutes} phut`, `Máy đã bật quá ${upCfg.autoShutdownMinutes} phút`);
        }
      }
    }
  }

  // 2. KIỂM TRA HẸN GIỜ ĐẾM NGƯỢC (COUNTDOWN SCHEDULE)
  if (schCfg.countdownActive && schCfg.countdownTargetAt > 0) {
    const msLeft = schCfg.countdownTargetAt - now;

    // Đến giờ thực thi
    if (msLeft <= 0) {
      if (schCfg.waitAiIdle && !["screen-off", "lock"].includes(schCfg.countdownAction) && await isAnyAiSessionRunning()) {
        waitingForAiIdleReason = "Đã đến giờ hẹn tắt máy — đang đợi phiên AI chạy xong...";
      } else {
        waitingForAiIdleReason = null;
        const actionToRun = schCfg.countdownAction || "shutdown";
        schCfg.countdownActive = false;
        schCfg.countdownTargetAt = 0;
        saveConfig();
        triggerSystemShutdown(actionToRun, 45, "Thuc thi hen gio tu Bo Tot Remote", "Đến giờ hẹn đếm ngược");
      }
    }
  }

  // 3. KIỂM TRA LỊCH TẮT CỐ ĐỊNH HÀNG NGÀY (DAILY SCHEDULE)
  if (schCfg.dailyEnabled && schCfg.dailyTime) {
    const d = new Date(now);
    const todayStr = getTodayDateString(d);
    const [targetH, targetM] = String(schCfg.dailyTime).split(":").map(Number);

    if (Number.isInteger(targetH) && Number.isInteger(targetM)) {
      const targetToday = new Date(d.getFullYear(), d.getMonth(), d.getDate(), targetH, targetM, 0, 0).getTime();
      const diffMs = targetToday - now;

      // Đến giờ hẹn (trong cửa sổ 15 phút kể từ giờ hẹn và chưa chạy hôm nay)
      if (diffMs <= 0 && diffMs >= -900000 && schCfg.lastTriggeredDate !== todayStr && !shutdownState.active) {
        if (schCfg.waitAiIdle && await isAnyAiSessionRunning()) {
          waitingForAiIdleReason = `Đến lịch ${schCfg.dailyTime} — đang đợi phiên AI chạy xong...`;
        } else {
          waitingForAiIdleReason = null;
          schCfg.lastTriggeredDate = todayStr;
          if (schCfg.dailyRepeat === "once") {
            schCfg.dailyEnabled = false;
          }
          saveConfig();
          triggerSystemShutdown(schCfg.dailyAction || "shutdown", 45, `Lich tat may dinh ky luc ${schCfg.dailyTime}`, `Đến lịch đã đặt lúc ${schCfg.dailyTime}`);
        }
      }
    }
  }

  if (schCfg.wakeEnabled && schCfg.wakeRepeat === "once" && schCfg.wakeOnceAt && now > schCfg.wakeOnceAt + 1800000) {
    schCfg.wakeEnabled = false;
    schCfg.wakeOnceAt = 0;
    saveConfig();
    syncWakeTask().catch(() => {});
  }
}

setInterval(() => {
  evaluateUptimeAndSchedules().catch(err => console.warn("[SCHEDULER WARN]", err.message));
}, 10000);

// ==============================================================================
// BRIDGE: LẮNG NGHE SỰ KIỆN HOÀN TẤT PHIÊN TỪ AI HUB WEB (PORT 39999)
// ==============================================================================
// ==============================================================================
// MODELS & WORKSPACES
// ==============================================================================
const AVAILABLE_MODELS = [
  { id: "ag/claude-sonnet-5-5-high", name: "Claude Sonnet 5.5", provider: "Anthropic", tag: "Refactor sâu & tự sửa bug", badge: "Khuyên dùng", icon: "claude" },
  { id: "cx/gpt-6.1-sol", name: "GPT-6.1 Sol (Codex)", provider: "OpenAI", tag: "Code chuẩn, tư duy sâu", badge: "Codex", icon: "openai", default: true },
  { id: "claude-code", name: "Claude Code", provider: "Anthropic", tag: "Agent tự hành chính chủ Claude", badge: "Agent CLI", icon: "claude" },
  { id: "ag/gemini-4-argon-high", name: "Gemini 4 Argon", provider: "DeepMind", tag: "Mô hình suy luận cao cấp", badge: "Argon High", icon: "gemini" },
  { id: "ag/claude-opus-5-5-high", name: "Claude Opus 5.5", provider: "Anthropic", tag: "Tư duy cấu trúc & phân tích phức tạp", badge: "Opus High", icon: "claude" },
  { id: "ag/gpt-oss-120b-medium", name: "GPT OSS 120B", provider: "Antigravity", tag: "Mã nguồn mở linh hoạt", badge: "Open Source", icon: "openai" }
];

function getWorkspaces() {
  try {
    if (fs.existsSync(WORKSPACES_JSON)) {
      const data = JSON.parse(fs.readFileSync(WORKSPACES_JSON, "utf8"));
      if (Array.isArray(data)) return data;
    }
  } catch {}
  return [AI_HUB_DIR, "C:\\Users\\Admin\\OneDrive\\Desktop"];
}

// ==============================================================================
// LỊCH BẬT MÁY: đồng bộ cấu hình với Windows Task Scheduler (WakeToRun)
// ==============================================================================
const WAKE_TASK_NAME = "BoTotRemoteWake";
const WAKE_TASK_SCRIPT = path.join(__dirname, "wake-task.ps1");
const KEEP_AWAKE_SCRIPT = path.join(__dirname, "keep-awake.ps1");
const WAKE_KEEP_AWAKE_MIN = 20;
let wakeSyncState = { ok: null, message: "", timersAllowed: null };

function nextOccurrenceMs(hhmm, nowMs = Date.now()) {
  const [h, m] = String(hhmm).split(":").map(Number);
  const d = new Date(nowMs);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
  return d.getTime();
}

function formatLocalIso(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
}

// true = Windows cho phep wake timer khi cắm sạc, false = chặn, null = không đọc được
function readWakeTimersAllowed() {
  return new Promise((resolve) => {
    execFile("powercfg", ["/query", "SCHEME_CURRENT", "SUB_SLEEP", "RTCWAKE"], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      const m = !err && /Current AC Power Setting Index:\s*0x([0-9a-f]+)/i.exec(stdout || "");
      resolve(m ? parseInt(m[1], 16) === 1 : null);
    });
  });
}

function syncWakeTask() {
  const sch = remoteConfig.schedule;
  const now = Date.now();
  let mode = "off";
  let at = "";
  if (sch.wakeEnabled && /^([01]\d|2[0-3]):[0-5]\d$/.test(sch.wakeTime || "")) {
    if (sch.wakeRepeat === "once") {
      if (sch.wakeOnceAt > now) {
        mode = "once";
        at = formatLocalIso(sch.wakeOnceAt);
      } else {
        sch.wakeEnabled = false;
        sch.wakeOnceAt = 0;
        saveConfig();
      }
    } else {
      mode = "daily";
      at = formatLocalIso(nextOccurrenceMs(sch.wakeTime, now));
    }
  }
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", WAKE_TASK_SCRIPT], {
      windowsHide: true,
      timeout: 20000,
      env: Object.assign({}, process.env, {
        WAKE_MODE: mode,
        WAKE_AT: at,
        WAKE_TASK: WAKE_TASK_NAME,
        WAKE_SCRIPT: KEEP_AWAKE_SCRIPT,
        WAKE_MINUTES: String(WAKE_KEEP_AWAKE_MIN)
      })
    }, async (err, stdout, stderr) => {
      if (err) {
        const detail = String(stderr || err.message || "").trim().split(/\r?\n/)[0].slice(0, 200);
        wakeSyncState = { ok: false, message: detail, timersAllowed: null };
        return resolve(wakeSyncState);
      }
      const timersAllowed = mode === "off" ? null : await readWakeTimersAllowed();
      wakeSyncState = {
        ok: true,
        message: mode === "off" ? "" : `Đã đặt lịch đánh thức lúc ${at.slice(11, 16)}`,
        timersAllowed
      };
      resolve(wakeSyncState);
    });
  });
}

function buildStatusScheduleSummary() {
  const now = Date.now();
  const uptimeSeconds = Math.floor(os.uptime());
  const uptimeMinutes = Math.floor(uptimeSeconds / 60);
  const upCfg = remoteConfig.uptimeAlert;
  const schCfg = remoteConfig.schedule;
  const countdownRemainingSec = (schCfg.countdownActive && schCfg.countdownTargetAt > now)
    ? Math.max(0, Math.ceil((schCfg.countdownTargetAt - now) / 1000))
    : 0;
  const snoozeRemainingSec = (upCfg.snoozeUntil && upCfg.snoozeUntil > now)
    ? Math.max(0, Math.ceil((upCfg.snoozeUntil - now) / 1000))
    : 0;

  return {
    uptimeSeconds,
    uptimeMinutes,
    uptimeFormatted: formatDurationVi(uptimeSeconds),
    bootTime: now - uptimeSeconds * 1000,
    uptimeAlert: {
      enabled: upCfg.enabled,
      thresholdMinutes: upCfg.thresholdMinutes,
      autoShutdownMinutes: upCfg.autoShutdownMinutes,
      isOverThreshold: Boolean(upCfg.enabled && upCfg.thresholdMinutes > 0 && uptimeMinutes >= upCfg.thresholdMinutes),
      snoozeRemainingSec,
    },
    schedule: {
      countdownActive: schCfg.countdownActive && countdownRemainingSec > 0,
      countdownTargetAt: schCfg.countdownTargetAt,
      countdownRemainingSec,
      countdownDurationMin: schCfg.countdownDurationMin,
      countdownAction: schCfg.countdownAction,
      dailyEnabled: schCfg.dailyEnabled,
      dailyTime: schCfg.dailyTime,
      dailyRepeat: schCfg.dailyRepeat,
      dailyAction: schCfg.dailyAction,
      wakeEnabled: schCfg.wakeEnabled,
      wakeTime: schCfg.wakeTime,
      wakeRepeat: schCfg.wakeRepeat,
      wakeSync: wakeSyncState,
      waitAiIdle: schCfg.waitAiIdle,
      waitingForAiIdleReason
    },

  };
}

// MIME types cho file tĩnh PWA
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

// ==============================================================================
// HTTP SERVER & ROUTING
// ==============================================================================
const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

  const readJson = () => new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => { body += chunk; if (body.length > 1e6) req.destroy(); });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { resolve({}); }
    });
    req.on("error", reject);
  });

  const sendJson = (data, statusCode = 200) => {
    res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
  };

  // --- 1. TRẠNG THÁI TỔNG QUAN HỆ THỐNG, UPTIME, LỊCH TẮT & AI HUB ---
  if (req.method === "GET" && pathname === "/api/status") {
    const snap = systemMonitor.getSnapshot();
    const respond = async (battery) => {
      const hubStatus = await checkAiHubServerStatus();
      const summary = buildStatusScheduleSummary();
      sendJson({
        tailscaleIp: getTailscaleIp(),
        hostname: os.hostname(),
        platform: snap.os.name,
        os: snap.os,
        bootAt: snap.bootAt,
        cpu: snap.cpu,
        memory: snap.memory,
        disk: snap.disk,
        battery,
        presence: snap.presence,
        monitor: snap.monitor,
        aiHub: hubStatus,
        shutdownState: {
          active: shutdownState.active,
          type: shutdownState.type,
          secondsLeft: Math.max(0, shutdownState.secondsLeft)
        },
        activePrompt: activePromptJob ? {
          workspace: activePromptJob.workspace,
          model: activePromptJob.model,
          startedAt: activePromptJob.startedAt
        } : null,
        ...summary
      });
    };
    if (snap.power) {
      respond(snap.power);
    } else {
      getBatteryInfo((b) => respond({ ...b, acOnline: null, saver: false }));
    }
    return;
  }

  // --- 2. CẤU HÌNH CẢNH BÁO UPTIME, LỊCH TẮT MÁY & THÔNG BÁO ANDROID ---
  if (req.method === "GET" && pathname === "/api/config") {
    return sendJson({
      ok: true,
      config: remoteConfig
    });
  }

  if (req.method === "POST" && pathname === "/api/config") {
    readJson().then(async (body) => {
      const sch = remoteConfig.schedule;
      const wakeBefore = [sch.wakeEnabled, sch.wakeTime, sch.wakeRepeat].join("|");
      if (body.uptimeAlert && typeof body.uptimeAlert === "object") {
        const u = body.uptimeAlert;
        if (typeof u.enabled === "boolean") remoteConfig.uptimeAlert.enabled = u.enabled;
        if (typeof u.thresholdMinutes === "number") remoteConfig.uptimeAlert.thresholdMinutes = Math.max(10, Math.min(2880, Math.round(u.thresholdMinutes)));
        if (typeof u.autoShutdownMinutes === "number") remoteConfig.uptimeAlert.autoShutdownMinutes = Math.max(0, Math.min(2880, Math.round(u.autoShutdownMinutes)));
      }
      if (body.schedule && typeof body.schedule === "object") {
        const s = body.schedule;
        if (typeof s.dailyEnabled === "boolean") remoteConfig.schedule.dailyEnabled = s.dailyEnabled;
        if (typeof s.dailyTime === "string" && /^\d{2}:\d{2}$/.test(s.dailyTime.trim())) {
          remoteConfig.schedule.dailyTime = s.dailyTime.trim();
          remoteConfig.schedule.lastTriggeredDate = "";
        }
        if (s.dailyRepeat === "daily" || s.dailyRepeat === "once") remoteConfig.schedule.dailyRepeat = s.dailyRepeat;
        if (["shutdown", "restart", "sleep", "hibernate"].includes(s.dailyAction)) remoteConfig.schedule.dailyAction = s.dailyAction;
        if (typeof s.waitAiIdle === "boolean") remoteConfig.schedule.waitAiIdle = s.waitAiIdle;
        if (typeof s.wakeEnabled === "boolean") sch.wakeEnabled = s.wakeEnabled;
        if (typeof s.wakeTime === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s.wakeTime.trim())) sch.wakeTime = s.wakeTime.trim();
        if (s.wakeRepeat === "daily" || s.wakeRepeat === "once") sch.wakeRepeat = s.wakeRepeat;
      }
      if ([sch.wakeEnabled, sch.wakeTime, sch.wakeRepeat].join("|") !== wakeBefore) {
        sch.wakeOnceAt = (sch.wakeEnabled && sch.wakeRepeat === "once") ? nextOccurrenceMs(sch.wakeTime) : 0;
        await syncWakeTask();
      }
      saveConfig();
      evaluateUptimeAndSchedules().catch(() => {});
      sendJson({
        ok: true,
        message: "Đã lưu cấu hình thành công!",
        ...buildStatusScheduleSummary()
      });
    });
    return;
  }

  // Đặt / Hủy hẹn giờ đếm ngược tắt máy
  if (req.method === "POST" && pathname === "/api/schedule/countdown") {
    readJson().then((body) => {
      const minutes = Number(body.minutes) || 0;
      const action = ["shutdown", "restart", "screen-off", "lock", "sleep", "hibernate"].includes(body.action) ? body.action : "shutdown";
      if (body.cancel || minutes <= 0) {
        remoteConfig.schedule.countdownActive = false;
        remoteConfig.schedule.countdownTargetAt = 0;
        remoteConfig.schedule.countdownDurationMin = 0;
        waitingForAiIdleReason = null;
        saveConfig();
        return sendJson({
          ok: true,
          message: "Đã hủy hẹn giờ đếm ngược.",
          ...buildStatusScheduleSummary()
        });
      }

      const safeMin = Math.max(1, Math.min(1440, Math.round(minutes)));
      const targetAt = Date.now() + safeMin * 60000;
      remoteConfig.schedule.countdownActive = true;
      remoteConfig.schedule.countdownTargetAt = targetAt;
      remoteConfig.schedule.countdownDurationMin = safeMin;
      remoteConfig.schedule.countdownAction = action;
      if (typeof body.waitAiIdle === "boolean") {
        remoteConfig.schedule.waitAiIdle = body.waitAiIdle;
      }
      saveConfig();

      const actionLabel = ({ restart: "khởi động lại", "screen-off": "tắt màn hình", lock: "khóa máy", sleep: "cho máy ngủ", hibernate: "ngủ đông" })[action] || "tắt máy";
      const timeStr = new Date(targetAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
      sendJson({
        ok: true,
        message: `Đã hẹn giờ ${actionLabel} sau ${safeMin} phút (${timeStr}).`,
        ...buildStatusScheduleSummary()
      });
    });
    return;
  }

  // Tạm hoãn cảnh báo máy hoạt động lâu hoặc lùi hẹn giờ tắt máy
  if (req.method === "POST" && pathname === "/api/schedule/snooze") {
    readJson().then((body) => {
      const minutes = Math.max(5, Math.min(720, Number(body.minutes) || 60));
      const now = Date.now();
      remoteConfig.uptimeAlert.snoozeUntil = now + minutes * 60000;
      if (remoteConfig.schedule.countdownActive && remoteConfig.schedule.countdownTargetAt > now) {
        remoteConfig.schedule.countdownTargetAt += minutes * 60000;
      }
      if (shutdownState.active) {
        abortSystemShutdown();
      }
      saveConfig();
      sendJson({
        ok: true,
        message: `Đã tạm hoãn cảnh báo trong ${minutes} phút.`,
        ...buildStatusScheduleSummary()
      });
    });
    return;
  }

  // 2. Danh sách workspaces & models
  if (req.method === "GET" && pathname === "/api/models") {
    return sendJson({ models: AVAILABLE_MODELS });
  }

  if (req.method === "GET" && pathname === "/api/workspaces") {
    return sendJson({ workspaces: getWorkspaces() });
  }

  // 3. Điều khiển AI Hub
  if (req.method === "POST" && pathname === "/api/hub/start") {
    startAiHubServer().then(result => sendJson(result)).catch(err => sendJson({ ok: false, error: err.message }, 500));
    return;
  }
  if (req.method === "POST" && pathname === "/api/hub/stop") {
    stopAiHubServer().then(result => sendJson(result)).catch(err => sendJson({ ok: false, error: err.message }, 500));
    return;
  }
  if (req.method === "POST" && pathname === "/api/hub/restart") {
    restartAiHubServer().then(result => sendJson(result)).catch(err => sendJson({ ok: false, error: err.message }, 500));
    return;
  }

  // 4. Điều khiển Hệ Thống
  if (req.method === "POST" && pathname === "/api/system/screen-off") {
    return sendJson(turnOffScreen());
  }
  if (req.method === "POST" && pathname === "/api/system/lock") {
    return sendJson(lockWindows());
  }
  if (req.method === "POST" && pathname === "/api/system/shutdown") {
    readJson().then(body => {
      const timeout = typeof body.timeout === "number" ? body.timeout : 30;
      sendJson(triggerSystemShutdown("shutdown", timeout));
    });
    return;
  }
  if (req.method === "POST" && pathname === "/api/system/restart") {
    readJson().then(body => {
      const timeout = typeof body.timeout === "number" ? body.timeout : 30;
      sendJson(triggerSystemShutdown("restart", timeout));
    });
    return;
  }
  if (req.method === "GET" && pathname === "/api/shutdown-state") {
    return sendJson({ active: shutdownState.active, type: shutdownState.type, secondsLeft: Math.max(0, shutdownState.secondsLeft) });
  }
  if (req.method === "POST" && (pathname === "/api/system/sleep" || pathname === "/api/system/hibernate")) {
    readJson().then(body => {
      const timeout = typeof body.timeout === "number" ? body.timeout : 30;
      sendJson(triggerSystemShutdown(pathname.endsWith("hibernate") ? "hibernate" : "sleep", timeout));
    });
    return;
  }
  if (req.method === "POST" && pathname === "/api/system/abort-shutdown") {
    return sendJson(abortSystemShutdown());
  }

  // 5. Hủy Prompt đang chạy
  if (req.method === "POST" && pathname === "/api/prompt/abort") {
    if (activePromptJob && activePromptJob.process) {
      try {
        execSync(`taskkill /PID ${activePromptJob.process.pid} /F /T`);
      } catch {}
      activePromptJob = null;
      return sendJson({ ok: true, message: "Đã hủy tiến trình prompt thành công." });
    }
    return sendJson({ ok: true, message: "Không có prompt nào đang chạy." });
  }

  // 6. Chạy Prompt từ xa (Realtime Stream SSE)
  if (req.method === "POST" && pathname === "/api/prompt/run") {
    readJson().then(body => {
      const { workspace, model, prompt } = body;
      if (!prompt || !prompt.trim()) {
        return sendJson({ ok: false, error: "Prompt không được để trống." }, 400);
      }

      if (activePromptJob) {
        return sendJson({ ok: false, error: "Đang có một prompt khác đang chạy. Hãy đợi hoặc bấm Hủy." }, 409);
      }

      const targetDir = (workspace && fs.existsSync(workspace)) ? workspace : AI_HUB_DIR;
      const env = Object.assign({}, getAiHubEnvironment());

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
      });

      const sendEvent = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };

      sendEvent("start", { workspace: targetDir, model, prompt });

      let execCmd = "";
      let execArgs = [];

      const systemInstruction = "QUY TAC BAT BUOC: Tra loi ngan gon, truc tiep, thuc thi chuan xac.";
      const gooseExe = env.GOOSE_PATH || "goose.exe";

      if (model === "claude-code") {
        execCmd = (process.platform === "win32" ? "claude.cmd" : "claude");
        execArgs = ["-p", prompt];
      } else {
        execCmd = gooseExe;
        let gooseModel = model || "cx/gpt-6.1-sol";
        if (model === "goose-gemini-flash" || model === "ag/gemini-3.8-flash") gooseModel = "cx/gpt-6.1-sol";
        else if (model === "goose-claude-sonnet") gooseModel = "ag/claude-sonnet-5-5-high";
        else if (model === "goose-codex") gooseModel = "cx/gpt-6.1-sol";
        else if (model === "goose-gemini-argon") gooseModel = "ag/gemini-4-argon-high";

        env.GOOSE_PROVIDER = "openai";
        env.GOOSE_MODEL = gooseModel;
        execArgs = ["run", "-t", prompt, "--provider", "openai", "--model", gooseModel, "--no-session", "--system", systemInstruction];
      }

      sendEvent("log", { text: `[START] Đang khởi chạy Agent: ${model} tại: ${targetDir}...\n` });

      const child = spawn(execCmd, execArgs, {
        cwd: targetDir,
        env: env,
        shell: (model === "claude-code"),
      });

      activePromptJob = {
        process: child,
        workspace: targetDir,
        model: model,
        startedAt: Date.now()
      };

      child.stdout.on("data", chunk => {
        sendEvent("log", { text: chunk.toString("utf8") });
      });

      child.stderr.on("data", chunk => {
        sendEvent("log", { text: chunk.toString("utf8") });
      });

      child.on("close", code => {
        activePromptJob = null;
        sendEvent("done", { code: code });
        res.end();

      });

      child.on("error", err => {
        activePromptJob = null;
        sendEvent("error", { message: err.message });
        res.end();
      });

      req.on("close", () => {});
    });
    return;
  }

  // --- STATIC FILES (PWA) ---
  let filePath = path.join(PUBLIC_DIR, pathname === "/" ? "index.html" : pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      filePath = path.join(PUBLIC_DIR, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    const isDynamic = (ext === ".html" || ext === ".js" || ext === ".json" || ext === ".webmanifest" || ext === ".svg");
    res.writeHead(200, {
      "Content-Type": contentType,
      "Cache-Control": isDynamic ? "no-cache, no-store, must-revalidate, max-age=0" : "public, max-age=86400",
      "Pragma": "no-cache",
      "Expires": "0"
    });
    fs.createReadStream(filePath).pipe(res);
  });
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.log(`[INFO] Port ${PORT} đã có tiến trình Bò Tót Remote khác đang chạy. Tự động thoát an toàn.`);
    process.exit(0);
  } else {
    console.error("[SERVER ERROR]", err);
  }
});

for (const sig of ["exit", "SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    systemMonitor.stop();
    routerTunnel.stop();
    if (sig !== "exit") process.exit(0);
  });
}

server.listen(PORT, HOST, () => {
  systemMonitor.start();
  syncWakeTask().catch(() => {});
  const ip = getTailscaleIp();
  console.log("========================================================");
  console.log("    AI HUB REMOTE CONTROLLER DAEMON DANG CHAY");
  console.log("========================================================");
  console.log(`- Cong Daemon   : ${PORT}`);
  console.log(`- Truy cap local: http://127.0.0.1:${PORT}`);
  console.log(`- Qua Tailscale : http://${ip}:${PORT}`);
  console.log("========================================================");
  routerTunnel.start();
});
