"use strict";
// Compact, auto-generated workspace map injected once at the start of a NEW session (hidden <ai-hub-project-map> block).
// Goal: the agent stops spending its first 3-7 tool calls on `dir`/`grep` orientation. Built asynchronously
// (never blocks the API thread), cached per workspace and invalidated when git HEAD / file count changes.
// Disable with AI_HUB_PROJECT_MAP=0.
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");

const MAX_CHARS = 4500;          // ~1.2k tokens
const MAX_FILES = 6000;
// Fallback only (watcher + turn invalidation are the primary refresh); a rebuild costs ~40-200ms.
const TTL_MS = 60 * 1000;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "bin", "obj", "target", ".next", ".nuxt",
  "coverage", "vendor", "__pycache__", ".venv", "venv", ".idea", ".vs", ".vscode", ".goose", ".serena", "packages"]);
const SOURCE_EXT = new Set([".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx", ".vue", ".svelte", ".py", ".cs", ".java", ".kt",
  ".go", ".rs", ".php", ".rb", ".html", ".css", ".scss", ".sql", ".ps1", ".bat", ".cmd", ".sh", ".c", ".cpp", ".h", ".dart", ".swift"]);
const MANIFESTS = ["package.json", "pyproject.toml", "requirements.txt", "go.mod", "Cargo.toml", "pom.xml", "build.gradle",
  "composer.json", "Gemfile", "docker-compose.yml", "Dockerfile", "Makefile"];

const VENDORISH_RE = /(^|\/)(assets|static|vendor|vendors|lib|libs|third[_-]?party|external|generated|migrations|fixtures|stickers|icons?|fonts?)\/|\.min\.|[.-](bundle|unify|chunk)\.|\.d\.ts$|(^|\/)js\/[^/]*(player|map|gl|tableau|jquery|lodash)[^/]*\.js$/i;

const cache = new Map();      // key(cwd) -> { map, stamp, at, dirty }
const building = new Map();   // key(cwd) -> Promise
const changedAt = new Map();  // key(cwd) -> ms of the last known change
const lastUsed = new Map();   // key(cwd) -> { cwd, at } (workspaces that recently opened sessions / edited files)

function enabled(env = process.env) {
  return String(env.AI_HUB_PROJECT_MAP ?? "1") !== "0";
}

function cacheKey(cwd) {
  return path.resolve(cwd || ".").toLowerCase();
}

function run(cmd, args, cwd, timeout = 5000) {
  return new Promise(resolve => {
    execFile(cmd, args, { cwd, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" },
      (err, stdout) => resolve(err ? null : String(stdout || "")));
  });
}

async function listFiles(cwd) {
  const head = await run("git", ["rev-parse", "--short", "HEAD"], cwd, 3000);
  if (head) {
    const out = await run("git", ["ls-files", "--cached", "--others", "--exclude-standard"], cwd, 8000);
    if (out) {
      const files = out.split(/\r?\n/).filter(Boolean)
        .filter(f => !f.split("/").some(seg => SKIP_DIRS.has(seg)))
        .slice(0, MAX_FILES);
      return { git: true, head: head.trim(), files };
    }
  }
  // Non-git workspace: bounded breadth-first walk.
  const files = [];
  const queue = [{ dir: cwd, rel: "", depth: 0 }];
  while (queue.length && files.length < MAX_FILES) {
    const { dir, rel, depth } = queue.shift();
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith(".") && e.name !== ".goosehints") continue;
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && depth < 4) queue.push({ dir: path.join(dir, e.name), rel: r, depth: depth + 1 });
      } else if (e.isFile()) {
        files.push(r);
        if (files.length >= MAX_FILES) break;
      }
    }
  }
  return { git: false, head: "", files };
}

async function countLines(file) {
  try {
    const st = await fsp.stat(file);
    if (st.size > 4 * 1024 * 1024) return { lines: -1, size: st.size };
    const buf = await fsp.readFile(file);
    let n = 0;
    for (let i = 0; i < buf.length; i++) if (buf[i] === 10) n++;
    return { lines: n + (buf.length && buf[buf.length - 1] !== 10 ? 1 : 0), size: st.size };
  } catch {
    return { lines: 0, size: 0 };
  }
}

function summarizeDirs(files) {
  const counts = new Map();
  for (const f of files) {
    const parts = f.split("/");
    const top = parts.length > 1 ? parts[0] + "/" : "(root)";
    counts.set(top, (counts.get(top) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18);
}

async function readScripts(cwd, files) {
  const out = [];
  const pkgs = files.filter(f => /(^|\/)package\.json$/.test(f) && f.split("/").length <= 2).slice(0, 3);
  for (const rel of pkgs) {
    try {
      const pkg = JSON.parse(await fsp.readFile(path.join(cwd, rel), "utf8"));
      const scripts = Object.entries(pkg.scripts || {}).slice(0, 8).map(([k, v]) => `${k}: ${String(v).slice(0, 80)}`);
      if (scripts.length) out.push(`${rel} → ${scripts.join(" | ")}`);
    } catch {}
  }
  return out;
}

async function buildProjectMap(cwd) {
  const root = path.resolve(cwd);
  const { git, head, files } = await listFiles(root);
  if (!files.length) return { map: "", stamp: "empty" };

  // Hand-written code only: skip vendored/minified/asset files that would crowd out the real entry points.
  const sources = files.filter(f => SOURCE_EXT.has(path.extname(f).toLowerCase()) && !VENDORISH_RE.test(f));
  const sized = [];
  for (const rel of sources.slice(0, 3000)) {
    try {
      const size = (await fsp.stat(path.join(root, rel))).size;
      if (size <= 1.5 * 1024 * 1024) sized.push({ rel, size });
    } catch {}
  }
  sized.sort((a, b) => b.size - a.size);
  const largest = [];
  for (const f of sized.slice(0, 15)) {
    const { lines } = await countLines(path.join(root, f.rel));
    largest.push(`${f.rel} (${lines < 0 ? Math.round(f.size / 1024) + "KB" : lines + " dòng"})`);
  }

  const tests = files.filter(f => /(^|\/)(tests?|__tests__|spec)\//i.test(f) || /(^|\/)test_[^/]+\.|\.(test|spec)\.[a-z]+$/i.test(path.basename(f)) || /(^|\/)test_/.test(f));
  const testDirs = summarizeDirs(tests).slice(0, 5).map(([d, n]) => `${d} (${n})`);
  const manifests = files.filter(f => MANIFESTS.includes(path.basename(f)) && f.split("/").length <= 2).slice(0, 10);
  const scripts = await readScripts(root, files);
  const hints = files.filter(f => /(^|\/)(\.goosehints|AGENTS\.md|CLAUDE\.md|README\.md)$/i.test(f) && f.split("/").length <= 2).slice(0, 6);

  const lines = [
    `Bản đồ dự án tự sinh${git ? " (git HEAD " + head + ")" : ""}: ${files.length}${files.length >= MAX_FILES ? "+" : ""} file. Dùng để định hướng nhanh, KHÔNG cần dò lại cấu trúc; vẫn đọc nội dung file trước khi sửa.`,
    "Thư mục chính (số file): " + summarizeDirs(files).map(([d, n]) => `${d} ${n}`).join(", "),
    largest.length ? "File nguồn lớn nhất: " + largest.join(", ") : "",
    manifests.length ? "Manifest: " + manifests.join(", ") : "",
    scripts.length ? "Scripts: " + scripts.join(" ; ") : "",
    testDirs.length ? "Test: " + testDirs.join(", ") : "",
    hints.length ? "Tài liệu/hints: " + hints.join(", ") : ""
  ].filter(Boolean);
  let map = lines.join("\n");
  if (map.length > MAX_CHARS) map = map.slice(0, MAX_CHARS) + "…";
  return { map, stamp: `${head}:${files.length}` };
}

// Kick off (or join) an async build; never throws. force=true ignores the TTL.
function warm(cwd, { force = false } = {}) {
  if (!enabled() || !cwd) return Promise.resolve("");
  const key = cacheKey(cwd);
  const hit = cache.get(key);
  if (!force && hit && !hit.dirty && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.map);
  if (building.has(key)) return building.get(key);
  stats.builds++;
  const startedAt = Date.now();
  const p = buildProjectMap(cwd)
    // A change that landed while this build was scanning keeps the entry dirty (no lost update).
    .then(res => { cache.set(key, { ...res, at: Date.now(), dirty: (changedAt.get(key) || 0) >= startedAt }); return res.map; })
    .catch(() => "")
    .finally(() => building.delete(key));
  building.set(key, p);
  return p;
}

// Synchronous accessor for the launch path: returns the cached map (possibly slightly stale) and refreshes in background.
function getCached(cwd) {
  if (!enabled() || !cwd) return "";
  const hit = cache.get(cacheKey(cwd));
  if (!hit || hit.dirty || Date.now() - hit.at >= TTL_MS) warm(cwd);
  return hit?.map || "";
}

function buildProjectMapBlock(cwd) {
  try {
    if (!cwd || !fs.existsSync(cwd)) return "";
  } catch { return ""; }
  watchWorkspace(cwd);
  touch(cwd);
  const map = getCached(cwd);
  if (!map) return "";
  // Tell the agent how fresh the snapshot is, so it can judge whether to re-check structure.
  const hit = cache.get(cacheKey(cwd));
  const ageSec = hit ? Math.max(0, Math.round((Date.now() - hit.at) / 1000)) : 0;
  const age = ageSec < 60 ? ageSec + " giây" : Math.round(ageSec / 60) + " phút";
  return "<ai-hub-project-map>\n(Ảnh chụp cách đây " + age + (hit?.dirty ? ", đang cập nhật" : "") + ")\n" + map + "\n</ai-hub-project-map>\n\n";
}

// Event-driven freshness: builds take ~40-200ms, so instead of waiting for the TTL we rebuild in the
// background shortly after the workspace changes (OS file watcher, debounced) or a turn edits files.
// The TTL remains only as a fallback when watching is unavailable.
// Throttle (not pure debounce): a session that edits files non-stop would otherwise keep resetting the
// timer and never rebuild, or - with a short debounce - rebuild every 1.5s. Here a workspace rebuilds at
// most once per MIN_REBUILD_INTERVAL_MS, the first change in a quiet period is picked up after QUIET_MS.
const QUIET_MS = 1500;
const MIN_REBUILD_INTERVAL_MS = 10 * 1000;
const MAX_WATCHERS = 16;
const watchers = new Map();      // key -> fs.FSWatcher
const rebuildTimers = new Map(); // key -> timeout
const lastRebuildAt = new Map(); // key -> ms
const stats = { builds: 0 };

function scheduleRebuild(cwd) {
  const key = cacheKey(cwd);
  const hit = cache.get(key);
  if (hit) hit.dirty = true;
  changedAt.set(key, Date.now());
  if (rebuildTimers.has(key)) return; // one pending rebuild covers every change until it runs
  const sinceLast = Date.now() - (lastRebuildAt.get(key) || 0);
  const delay = Math.max(QUIET_MS, MIN_REBUILD_INTERVAL_MS - sinceLast);
  const t = setTimeout(() => {
    rebuildTimers.delete(key);
    lastRebuildAt.set(key, Date.now());
    // If a build is already in flight it may predate this change: rebuild again once it settles.
    const inflight = building.get(key);
    if (inflight) inflight.then(() => warm(cwd, { force: true }));
    else warm(cwd, { force: true });
  }, delay);
  if (t.unref) t.unref();
  rebuildTimers.set(key, t);
}

// In-place content edits only shift line counts of the "largest files" list; mark the map stale (so the
// next new session triggers a rebuild via getCached) without spending a rebuild on every save.
function markStale(cwd) {
  const key = cacheKey(cwd);
  const hit = cache.get(key);
  if (hit) hit.dirty = true;
  changedAt.set(key, Date.now());
}

// Edits made outside AI Hub (editor, git pull) are invisible without a watcher. Keep maps of workspaces
// used in the last 30 min at most ~1 TTL old by refreshing stale ones in the background, so a session
// opened after an idle period does not get a minutes-old snapshot. Cost: one async build per active
// workspace per minute (~40-200ms each); idle workspaces cost nothing.
const ACTIVE_WINDOW_MS = 30 * 60 * 1000;
let refreshTimer = null;
function touch(cwd) {
  if (!enabled() || !cwd) return;
  lastUsed.set(cacheKey(cwd), { cwd, at: Date.now() });
  if (refreshTimer) return;
  refreshTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, u] of lastUsed) {
      if (now - u.at > ACTIVE_WINDOW_MS) { lastUsed.delete(key); continue; }
      const hit = cache.get(key);
      if (!hit || hit.dirty || now - hit.at >= TTL_MS) warm(u.cwd);
    }
    if (!lastUsed.size) { clearInterval(refreshTimer); refreshTimer = null; }
  }, TTL_MS);
  if (refreshTimer.unref) refreshTimer.unref();
}

// Only structural changes matter for the map: ignore noise from .git internals and build/dependency dirs.
function isRelevantChange(filename) {
  if (!filename) return true;
  const parts = String(filename).split(/[\\/]/);
  return !parts.some(seg => SKIP_DIRS.has(seg));
}

function watchWorkspace(cwd) {
  // Opt-in: on Windows a recursive watcher holds a handle on the workspace root, so the user could not
  // delete/rename that folder while AI Hub runs. Turn invalidation + a 60s TTL cover freshness without it.
  if (!enabled() || !cwd || String(process.env.AI_HUB_PROJECT_MAP_WATCH ?? "0") !== "1") return false;
  const key = cacheKey(cwd);
  if (watchers.has(key)) return true;
  if (watchers.size >= MAX_WATCHERS) return false;
  // A drive root (e.g. E:\) would fire for every write on the disk; rely on turn invalidation + TTL there.
  const resolved = path.resolve(cwd);
  if (path.parse(resolved).root.toLowerCase() === (resolved.endsWith(path.sep) ? resolved : resolved + path.sep).toLowerCase()) return false;
  try {
    const w = fs.watch(cwd, { recursive: true, persistent: false }, (event, filename) => {
      if (!isRelevantChange(filename)) return;
      // "rename" = file created/deleted/renamed (structure changed); "change" = content saved in place.
      if (event === "rename") scheduleRebuild(cwd);
      else markStale(cwd);
    });
    w.on("error", () => { try { w.close(); } catch {} watchers.delete(key); });
    watchers.set(key, w);
    return true;
  } catch {
    return false;
  }
}

// Called when a turn changed files (covers workspaces without an active watcher).
function invalidate(cwd) {
  if (!enabled() || !cwd) return;
  touch(cwd);
  scheduleRebuild(cwd);
}

function closeWatchers() {
  for (const w of watchers.values()) { try { w.close(); } catch {} }
  watchers.clear();
  for (const t of rebuildTimers.values()) clearTimeout(t);
  rebuildTimers.clear();
  lastRebuildAt.clear();
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  lastUsed.clear();
}

module.exports = { buildProjectMap, buildProjectMapBlock, invalidate, watchWorkspace, closeWatchers, warm, getCached, enabled, _cache: cache, _watchers: watchers, _stats: stats };
