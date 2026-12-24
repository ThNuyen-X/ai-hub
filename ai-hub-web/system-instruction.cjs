const fs = require("node:fs");
const path = require("node:path");
const { buildWorkspaceEnvInstruction } = require("./workspace-config.cjs");
const { workspaceLessonsFile, fileSize, WORKSPACE_LESSONS_SOFT_LIMIT } = require("./workspace-lessons.cjs");
const { selectRelevantLessons } = require("./lessons-store.cjs");

const LESSONS_FILE = path.resolve(__dirname, "..", "lessons.md");
const _textFileCache = new Map();

function readCachedTextFile(filePath, maxChars = 2500) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return "";
    const stat = fs.statSync(filePath);
    const cached = _textFileCache.get(filePath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.maxChars === maxChars) {
      return cached.content;
    }
    const raw = fs.readFileSync(filePath, "utf8").trim();
    const content = raw.length > maxChars ? raw.slice(0, maxChars) + "\n..." : raw;
    _textFileCache.set(filePath, { mtimeMs: stat.mtimeMs, maxChars, content });
    return content;
  } catch {
    return "";
  }
}

function buildSystemInstruction(cwd, model = "", opts = {}) {
  const baseRules =
    "QUY TẮC BẮT BUỘC:\n" +
    "- Trước lệnh shell quan trọng (build/deploy/sửa lớn/hệ thống), viết 1 câu <15 từ báo mục đích. Thao tác đọc nhẹ gọi thẳng & gộp nhiều bước vào 1 lệnh (`&` hoặc song song, tránh gọi rời rạc gây 429).\n" +
    "- QUY CHUẨN MƯỢT MÀ, ỔN ĐỊNH & TỐI ƯU TÀI NGUYÊN:\n" +
    "  + Tìm kiếm (Windows): Máy KHÔNG cài `rg`; ưu tiên `git grep -n -I \"<mẫu>\" -- <dir>` (hoặc `--no-index`) / `analyze`. CẤM `Select-String -Path \"...\\**\\*\"` và `Get-ChildItem -Filter a,b`; tránh truyền tiếng Việt có dấu trực tiếp qua `powershell -Command`. File <400 dòng đọc trọn 1 lượt; giới hạn dò tìm 3-6 lượt gọi tool rồi chuyển sang sửa & kiểm chứng.\n" +
    "  + Khối lớn: Không đọc toàn file >500 dòng khi chỉ sửa đoạn nhỏ; CẤM `ReadAllText | Select-String`. Khi đồng bộ khối lớn/lặp lại (SVG/HTML/JSON), dùng script ngắn trích xuất và ghép trực tiếp trên đĩa. Lọc gọn log diff/build; lưu ý CRLF trên Windows.\n" +
    "  + Backend/Frontend/Test: Tránh `execSync`/N+1 trong API; SQLite `{ readOnly: true }` đóng trong `finally`; TTL cache; coalesce fetch & dọn EventSource/timer; luôn chạy `node --check`/test sau khi sửa.\n" +
    "- TỐC ĐỘ (mỗi lượt gọi model tốn ~3s cố định + thời gian sinh output; ngữ cảnh dài gần như không làm chậm): GỌI SONG SONG các tool độc lập trong CÙNG một lượt (đọc nhiều file, tìm nhiều mẫu, kiểm tra nhiều thứ); sửa file có sẵn bằng `edit` theo đoạn, chỉ `write` toàn file khi tạo mới hoặc thay >50%; gộp các bước kiểm chứng phụ thuộc vào 1 lệnh. Không vì tốc độ mà bỏ đọc code trước khi sửa, bỏ kiểm chứng hay bỏ hỏi xác nhận.\n" +
    "- SUBAGENT (DELEGATE): Ưu tiên làm trực tiếp; CẤM tuần tự hóa hoặc tạo subagent cho tác vụ nhỏ; chỉ dùng khi quét hàng trăm file hoặc chạy nhánh nghiên cứu song song.";

  const parts = [baseRules];
  parts.push(
    "[COPYABLE CONTENT POLICY]:\n" +
    "- For user-copyable drafts (messages, emails, reports, prompts, templates), put the ENTIRE ready-to-use draft in a single fenced code block labeled text. Do not use a blockquote or split embedded logs; Do not nest code fences. Keep notes outside; Do not wrap ordinary conversational replies in code blocks.\n" +
    "- When pointing the user to a specific spot in a file, cite it as inline code `path:line` or `path:start-end` (e.g. `src/app.js:120-140`); AI Hub opens the file there with that range highlighted. Prefer this over a bare file path when the location matters."
  );
  parts.push(
    "[WORKSPACE HYGIENE & GITIGNORE POLICY]:\n" +
    "- Do NOT create unsolicited `.md`/`.txt`/`.json`/`.log`/`.html` report/plan/note files in the project workspace; reply in chat and put temp scripts/files in `AI_HUB_SCRATCH_DIR`.\n" +
    "- Save preview screenshots in `D:\\ai-hub\\ai-hub-data\\previews\\` (via `/api/file-raw?path=...`). Keep `.goose*` out of Git commits.\n" +
    "- On Windows `cmd.exe`, never inline nested quotes with `>`/`=>`/`|`/`&` in `node -e`/`powershell -Command`/`python -c` (creates stray junk files); write a script in `AI_HUB_SCRATCH_DIR` or use `powershell -EncodedCommand`.\n" +
    "- [MEMORY SAFETY] Never embed binaries/archives >1 MB (base64 or literals) into generated source, `compile()`/`exec` payloads or command-line arguments; upload/copy the file separately and reference it by path. Stream large files instead of reading them whole. Agent processes run under a per-session RAM limit; if a command is stopped by [MEMORY GUARD], change the approach instead of retrying."
  );
  const workspaceTerminalHelper = path.join(__dirname, "workspace-terminal.cjs");
  parts.push(
    "[WORKSPACE TERMINAL POLICY]:\n" +
    "- Use one Windows Terminal window per workspace with separate service tabs; reuse it across sessions.\n" +
    "- Prefer `node \"" + workspaceTerminalHelper + "\" launch --workspace \"<root>\" --title \"<name>\" [--cwd \"<dir>\"] -- <cmd>` and run `cleanup --workspace \"<root>\"` when stopping/restarting.\n" +
    "- Direct `wt.exe`: `wt.exe -w <workspace-window-name> new-tab --title <name> -d <dir> cmd.exe /d /s /c \"<cmd> & exit 0\"` using a stable name from the normalized absolute workspace root. NEVER wrap service commands in cmd /k or `powershell -NoExit`; stop child process so `& exit 0` closes the tab cleanly.\n" +
    "- Stream output directly to the tab; do NOT silently redirect stdout/stderr into `.log` files unless asked. Never use -w 0, untargeted `wt`, `start cmd`, or separate PowerShell windows. Do not change global Windows Terminal settings or open terminals for routine commands. If wt.exe is unavailable, ask first."
  );
  if (cwd && (path.resolve(cwd).toLowerCase() === path.resolve(__dirname, '..').toLowerCase()
      || path.resolve(cwd).toLowerCase().startsWith(path.resolve(__dirname).toLowerCase() + path.sep)
      || path.resolve(cwd).toLowerCase() === path.resolve(__dirname).toLowerCase())) {
    parts.push('[AI HUB SELF-RESTART]: When authorized, run ONLY `node "' +
      path.join(__dirname, 'restart.cjs') + '"`, then stop issuing tools so recovery continues. Never use taskkill or restart-web.ps1 directly.');
  }
  const modelName = String(model || "").trim().split("/").pop();
  if (/^gemini(?:[-_.]|$)/i.test(modelName)) {
    parts.push(
      "[GEMINI EXECUTION EFFICIENCY]:\n" +
      "- Batch independent searches and related file reads into one call; reuse facts already in context.\n" +
      "- Move to focused edits once cause is clear; keep tool output and routine explanations concise. Do not skip verification, security checks or user approvals."
    );
  }
  if (/^gemini-3\.8(?:[-_.]|$)/i.test(modelName)) {
    parts.push(
      "[GEMINI 3.8 ROUND-TRIP BUDGET]:\n" +
      "- Always minimize the NUMBER of round trips: emit independent tool calls together, read whole files <400 lines in one call, combine dependent shell steps (syntax + tests), and never skip verification."
    );
  }
  if (cwd) {
    // Goose also loads .goosehints natively into Project Hints; keep a compact excerpt here to avoid duplicating tokens.
    const wsHints = readCachedTextFile(path.join(cwd, ".goosehints"), 450);
    if (wsHints) {
      parts.push("[WORKSPACE HINTS (.goosehints)]:\n" + wsHints);
    }
    const wsEnvInstruction = buildWorkspaceEnvInstruction(cwd);
    if (wsEnvInstruction) {
      parts.push(wsEnvInstruction);
    }
  }
  // Lessons are not part of the system prompt (it must stay byte-identical across turns for prompt caching);
  // see buildTurnLessonsBlock. opts.query is kept only for callers that explicitly want them inline.
  if (opts.query) {
    const lessonsBlock = buildRelevantLessonsInstruction(cwd, opts.query);
    if (lessonsBlock) parts.push(lessonsBlock);
  }
  parts.push(buildLessonRoutingInstruction(cwd));
  return parts.join("\n\n");
}

function isHubWorkspace(cwd) {
  if (!cwd) return false;
  const c = path.resolve(cwd).toLowerCase();
  const hub = path.resolve(__dirname, "..").toLowerCase();
  return c === hub || c.startsWith(hub + path.sep);
}

function lessonFilesFor(cwd) {
  const own = cwd && !isHubWorkspace(cwd) ? workspaceLessonsFile(cwd) : "";
  return [own, LESSONS_FILE].filter(Boolean);
}

function cleanQuery(query) {
  return String(query || "")
    .replace(/<(turn-context|ai-hub-instructions|cross-engine-handoff|ai-hub-lessons|ai-hub-project-map|ai-hub-verify|ai-hub-scratch)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .slice(0, 4000);
}

// Only the few lessons that match the current request are injected (budget ~2.2K chars),
// so the prompt stays small while the stored notebooks can grow.
function buildRelevantLessonsInstruction(cwd, query) {
  const q = cleanQuery(query);
  if (!q.trim()) return "";
  const picked = selectRelevantLessons(lessonFilesFor(cwd), q);
  if (!picked.length) return "";
  return "[BÀI HỌC LIÊN QUAN] (tự chọn theo từ khóa câu hỏi; chỉ áp dụng khi đúng ngữ cảnh/workspace hiện tại, mục không liên quan thì bỏ qua; quy tắc trong .goosehints/hướng dẫn hệ thống luôn ưu tiên hơn):\n" + picked.map(p => "- " + p.text).join("\n");
}

// Lessons already shown earlier in the same conversation are still in its history: do not repeat them.
const SESSION_LESSON_TTL_MS = 3 * 60 * 60 * 1000;
const sessionLessonMemory = new Map();

function rememberSessionLessons(sessionKey, keys) {
  const now = Date.now();
  for (const [k, v] of sessionLessonMemory) if (now - v.at > SESSION_LESSON_TTL_MS) sessionLessonMemory.delete(k);
  while (sessionLessonMemory.size > 300) sessionLessonMemory.delete(sessionLessonMemory.keys().next().value);
  const entry = sessionLessonMemory.get(sessionKey) || { at: now, keys: new Set() };
  entry.at = now;
  for (const k of keys) entry.keys.add(k);
  sessionLessonMemory.set(sessionKey, entry);
}

// Hidden per-turn block prepended to the user's prompt (stripped from UI/history/titles like <turn-context>).
function buildTurnLessonsBlock(cwd, query, { sessionKey = "" } = {}) {
  const q = cleanQuery(query);
  if (!q.trim()) return "";
  const seen = sessionKey ? sessionLessonMemory.get(sessionKey)?.keys : null;
  const picked = selectRelevantLessons(lessonFilesFor(cwd), q)
    .filter(p => !seen || !seen.has(p.file + ":" + p.text.slice(0, 80)));
  if (!picked.length) return "";
  if (sessionKey) rememberSessionLessons(sessionKey, picked.map(p => p.file + ":" + p.text.slice(0, 80)));
  return "<ai-hub-lessons>\nBài học liên quan (chọn tự động theo từ khóa; chỉ áp dụng khi đúng ngữ cảnh, mục không liên quan thì bỏ qua; quy tắc hệ thống/.goosehints luôn ưu tiên):\n" +
    picked.map(p => "- " + p.text).join("\n") + "\n</ai-hub-lessons>\n\n";
}

function buildLessonRoutingInstruction(cwd) {
  const cli = 'node "' + path.join(__dirname, "lesson.cjs") + '"';
  const wsFile = cwd && !isHubWorkspace(cwd) ? workspaceLessonsFile(cwd) : "";
  const lines = [
    "[BÀI HỌC]: Tra thêm: `" + cli + ' find "<từ khóa>"`. Ghi khi có bài học mới tái sử dụng được: `' + cli + ' add "<1-2 câu>" --tag "<chủ đề>"` (tự chống trùng/chặn bí mật; KHÔNG sửa tay hay đọc cả file bài học).'
  ];
  if (wsFile) {
    lines.push("- Mặc định ghi vào file riêng workspace (ngoài Git): `" + wsFile + "`; chỉ thêm `--shared` cho bài học chung mọi workspace (AI Hub, goose, Windows...). Không chép bài học vào .goosehints.");
    const size = fileSize(wsFile);
    if (size > WORKSPACE_LESSONS_SOFT_LIMIT) {
      lines.push("- File bài học workspace đã " + Math.round(size / 1024) + "KB: gộp/xóa mục cũ (`--replace <dòng>`) trước khi thêm.");
    }
  }
  return lines.join("\n");
}

module.exports = {
  LESSONS_FILE,
  readCachedTextFile,
  buildSystemInstruction,
  buildLessonRoutingInstruction,
  buildRelevantLessonsInstruction,
  buildTurnLessonsBlock,
  isHubWorkspace
};
