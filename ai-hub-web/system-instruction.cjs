const fs = require("node:fs");
const path = require("node:path");
const { buildWorkspaceEnvInstruction } = require("./workspace-config.cjs");
const { workspaceLessonsFile, fileSize, WORKSPACE_LESSONS_SOFT_LIMIT } = require("./workspace-lessons.cjs");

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

function buildSystemInstruction(cwd, model = "") {
  const baseRules =
    "QUY TẮC BẮT BUỘC:\n" +
    "- Trước lệnh shell quan trọng (build/deploy/sửa lớn/hệ thống), viết 1 câu <15 từ báo mục đích. Thao tác đọc nhẹ gọi thẳng & gộp nhiều bước vào 1 lệnh (`&` hoặc song song, tránh gọi rời rạc gây 429).\n" +
    "- QUY CHUẨN MƯỢT MÀ, ỔN ĐỊNH & TỐI ƯU TÀI NGUYÊN:\n" +
    "  + Tìm kiếm (Windows): Máy KHÔNG cài `rg`; ưu tiên `git grep -n -I \"<mẫu>\" -- <dir>` (hoặc `--no-index`) / `analyze`. CẤM `Select-String -Path \"...\\**\\*\"` và `Get-ChildItem -Filter a,b`; tránh truyền tiếng Việt có dấu trực tiếp qua `powershell -Command`. File <400 dòng đọc trọn 1 lượt; giới hạn dò tìm 3-6 lượt gọi tool rồi chuyển sang sửa & kiểm chứng.\n" +
    "  + Khối lớn: Không đọc toàn file >500 dòng khi chỉ sửa đoạn nhỏ; CẤM `ReadAllText | Select-String`. Khi đồng bộ khối lớn/lặp lại (SVG/HTML/JSON), dùng script ngắn trích xuất và ghép trực tiếp trên đĩa. Lọc gọn log diff/build; lưu ý CRLF trên Windows.\n" +
    "  + Backend/Frontend/Test: Tránh `execSync`/N+1 trong API; SQLite `{ readOnly: true }` đóng trong `finally`; TTL cache; coalesce fetch & dọn EventSource/timer; luôn chạy `node --check`/test sau khi sửa; ghi bài học mới đúng nơi theo mục [GHI BÀI HỌC].\n" +
    "- SUBAGENT (DELEGATE): Ưu tiên làm trực tiếp; CẤM tuần tự hóa hoặc tạo subagent cho tác vụ nhỏ; chỉ dùng khi quét hàng trăm file hoặc chạy nhánh nghiên cứu song song.";

  const parts = [baseRules];
  parts.push(
    "[COPYABLE CONTENT POLICY]:\n" +
    "- For user-copyable drafts (messages, emails, reports, prompts, templates), put the ENTIRE ready-to-use draft in a single fenced code block labeled text. Do not use a blockquote or split embedded logs; Do not nest code fences. Keep notes outside; Do not wrap ordinary conversational replies in code blocks."
  );
  parts.push(
    "[WORKSPACE HYGIENE & GITIGNORE POLICY]:\n" +
    "- Do NOT create unsolicited `.md`/`.txt`/`.json`/`.log`/`.html` report/plan/note files in the project workspace; reply in chat and put temp scripts/files in `AI_HUB_SCRATCH_DIR`.\n" +
    "- Save preview screenshots in `D:\\ai-hub\\ai-hub-data\\previews\\` (via `/api/file-raw?path=...`). Keep `.goose*` out of Git commits.\n" +
    "- On Windows `cmd.exe`, never inline nested quotes with `>`/`=>`/`|`/`&` in `node -e`/`powershell -Command`/`python -c` (creates stray junk files); write a script in `AI_HUB_SCRATCH_DIR` or use `powershell -EncodedCommand`."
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
  const lessons = readCachedTextFile(LESSONS_FILE, 800);
  if (lessons) {
    parts.push("[BÀI HỌC THỰC CHIẾN CHUNG (" + LESSONS_FILE + ")]:\n" + lessons);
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

function buildLessonRoutingInstruction(cwd) {
  const lines = [
    "[GHI BÀI HỌC - ĐÚNG NƠI, GỌN]:",
    "- `" + LESSONS_FILE + "` (repo AI Hub công khai): CHỈ bài học dùng chung mọi workspace (AI Hub, goose/OpenCode, 9Router, Windows/cmd/PowerShell, kỹ thuật tổng quát không gắn dự án)."
  ];
  const wsFile = workspaceLessonsFile(cwd);
  if (wsFile && !isHubWorkspace(cwd)) {
    lines.push("- Bài học riêng của workspace này (hạ tầng, IP/host, UAT/PROD, khách hàng, nghiệp vụ, lỗ hổng, quy trình deploy): ghi vào `" + wsFile + "` (ngoài Git; tạo file nếu chưa có; đọc lại khi cần). KHÔNG ghi vào lessons.md chung và KHÔNG chép vào .goosehints/AGENTS.md của dự án.");
    const size = fileSize(wsFile);
    if (size > WORKSPACE_LESSONS_SOFT_LIMIT) {
      lines.push("- File bài học workspace đã " + Math.round(size / 1024) + "KB: trước khi thêm mục mới, gộp/xóa mục trùng hoặc lỗi thời để giữ dưới ~" + Math.round(WORKSPACE_LESSONS_SOFT_LIMIT / 1024) + "KB.");
    }
  }
  lines.push("- Chỉ ghi khi có bài học mới, tái sử dụng được; 1-2 dòng/mục; sửa/gộp mục cũ thay vì thêm trùng. Không ghi mật khẩu, token, khóa, thông tin đăng nhập; không ghi nhật ký sự cố hay số liệu đo một lần.");
  lines.push("- .goosehints chỉ chứa quy tắc ổn định, ngắn (<2KB); không chép bài học/nhật ký vào đó.");
  return lines.join("\n");
}

module.exports = {
  LESSONS_FILE,
  readCachedTextFile,
  buildSystemInstruction,
  buildLessonRoutingInstruction
};
