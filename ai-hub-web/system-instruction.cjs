const fs = require("node:fs");
const path = require("node:path");
const { buildWorkspaceEnvInstruction } = require("./workspace-config.cjs");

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
    "- Trước khi gọi lệnh shell quan trọng (build, deploy, sửa file lớn, tác động hệ thống), BẮT BUỘC viết 1 câu siêu ngắn (dưới 15 từ) thông báo mục đích cho người dùng trước khi gọi tool.\n" +
    "- Với các thao tác đọc nhẹ (ls, cat, grep nhỏ), hãy gọi thẳng lệnh và gộp nhiều bước kiểm tra/tìm kiếm liên quan vào 1 lệnh shell duy nhất (nối bằng `&` hoặc phát các tool call độc lập trong cùng 1 lượt phản hồi; tránh gọi rời rạc hàng chục lệnh đơn lẻ liên tiếp cách nhau dưới 1-2s gây chạm giới hạn tốc độ 429 Too many requests trên upstream).\n" +
    "- QUY CHUẨN MƯỢT MÀ, ỔN ĐỊNH & TỐI ƯU TÀI NGUYÊN:\n" +
    "  + Tìm Kiếm Nhanh & Chống Lặp Thăm Dò (Anti-Loop trên Windows): Máy này KHÔNG cài `rg`; khi tìm kiếm mã nguồn, BẮT BUỘC ưu tiên `git grep -n -I \"<mẫu>\" -- <thư_mục>` (hoặc `git grep --no-index -n -I` nếu ngoài git repo) hoặc tool `analyze`. TUYỆT ĐỐI CẤM dùng `Select-String -Path \"...\\**\\*\"` (PowerShell 5.1 không hỗ trợ glob `**`, luôn trả rỗng sai lệch), CẤM `Get-ChildItem -Filter a,b` (chỉ nhận 1 pattern), và tránh truyền chuỗi tiếng Việt có dấu trực tiếp qua `powershell -Command`. Với file dưới 400 dòng hoặc một hàm/lớp mục tiêu, hãy đọc trọn vẹn trong 1 lượt (hoặc gộp đọc 2-4 file liên quan trong 1 lệnh shell), CẤM cắt nhỏ đọc từng khúc 30-50 dòng qua hàng chục lệnh `Get-Content` rời rạc. Giới hạn pha dò tìm tối đa 3-6 lượt gọi tool; ngay khi đã xác định được vị trí và nguyên nhân lỗi, BẮT BUỘC chuyển ngay sang sửa code (`edit`/`write`) và kiểm chứng, không lặp `Select-String`/`Get-Content` lan man.\n" +
    "  + Đọc, Sửa & Đồng Bộ Khối Lớn: Không đọc toàn bộ file lớn (>500 dòng) khi chỉ cần sửa đoạn nhỏ; CẤM dùng [System.IO.File]::ReadAllText(...) | Select-String (gây tràn toàn bộ file vào stdout và nổ token/auto-compact); với 1 file đơn lẻ chỉ dùng Select-String -Path <file_cụ_thể> -Pattern <mẫu> hoặc đọc theo khoảng dòng. Khi cần sao chép/đồng bộ khối dữ liệu lớn hoặc lặp lại giữa các file (như hàng chục icon SVG, HTML/JSP, JSON), CẤM tự sinh lại hàng chục KB mã qua tool write/edit (gây nghẽn stream hàng phút); hãy dùng script ngắn (Node/Python/PowerShell) trích xuất và ghép trực tiếp trên đĩa. Khi chạy git diff hoặc build (mvn/npm), chỉ lọc thống kê/lỗi gọn, tránh đổ hàng chục KB log thô vào context; lưu ý chuẩn dòng CRLF trên Windows.\n" +
    "  + Backend & DB: Tránh gọi execSync/spawn trong luồng API thường xuyên; tránh lỗi N+1 query; đọc SQLite ở chế độ { readOnly: true } và đóng kết nối trong finally; dùng TTL cache cho dữ liệu hệ thống ít biến động.\n" +
    "  + Frontend & Stream: Chống gọi trùng (coalesce/debounce) khi tải dữ liệu; giải phóng sạch EventSource/timer/.streaming-cursor khi đóng hoặc chuyển phiên; đặt thanh tiến trình (.live-progress-container) ở dưới .ai-content-body.\n" +
    "  + Kiểm chứng & Tự học: Luôn chạy kiểm tra cú pháp (node --check hoặc test liên quan) sau khi sửa code. Khi giải quyết xong bug phức tạp mới, ghi tóm tắt 1 dòng bài học vào D:\\ai-hub\\lessons.md.\n" +
    "- QUY TẮC SUBAGENT (DELEGATE):\n" +
    "  + Ưu tiên làm trực tiếp: Tự thực hiện đọc, sửa code, chạy test, commit, deploy ngay trong phiên chính.\n" +
    "  + CẤM tuần tự hóa subagent: Không ủy quyền cho các bước nối tiếp thông thường (đọc diff -> sửa file -> test -> commit -> ghi doc).\n" +
    "  + CẤM tạo subagent cho tác vụ nhỏ, đọc nhanh hoặc lệnh shell đơn lẻ.\n" +
    "  + CHỈ gọi subagent khi thật sự cần thiết: Dò quét phạm vi rộng (hàng trăm file) có nguy cơ tràn context, hoặc chạy song song các nhánh nghiên cứu độc lập.";

  const parts = [baseRules];
  parts.push(
    "[COPYABLE CONTENT POLICY]: Applies to every workspace, session, and model on AI Hub Web.\n" +
    "- When drafting content for the user to copy, send, paste, or forward (messages, emails, support requests, reports, prompts, or templates), put the ENTIRE ready-to-use draft in a single fenced code block labeled text so the UI provides its Copy button. Do not use a blockquote or ordinary paragraphs for the copyable draft.\n" +
    "- Keep introductions, explanations, and notes outside the copyable block. Inside it, use plain text, preserve line breaks, and include all relevant URLs, error logs, and wording in the same block. Do not nest code fences or split one draft into separate blocks merely for embedded logs.\n" +
    "- If offering distinct alternative drafts, give each its own complete text block. Keep executable code and commands in appropriately labeled code blocks. Do not wrap ordinary conversational replies in code blocks unless they are intended for copying."
  );
  parts.push(
    "[WORKSPACE HYGIENE & GITIGNORE POLICY]: Applies to every workspace, session, and model on AI Hub Web.\n" +
    "- Do NOT create unsolicited analysis, audit, report, plan, summary, or note files (`.md`, `.txt`, `.json`, `.log`, `.html`, etc.) in the project workspace unless the user explicitly asks to create/save that file. Deliver all analysis and reports directly in chat; put temporary working notes/scripts in `AI_HUB_SCRATCH_DIR` (auto-cleaned).\n" +
    "- When saving preview screenshots for the user to inspect, store them in `D:\\ai-hub\\ai-hub-data\\previews\\` (never inside project folders) and display them via `/api/file-raw?path=...`.\n" +
    "- Keep `.goose*` local agent files (`.goosehints`, `.gooseignore`, `.goose/`) out of Git commits in workspaces that do not intentionally track them: check `.gitignore` (or `.git/info/exclude` if `.gitignore` should remain untouched) before committing, and never commit/push stray `.goose*` files.\n" +
    "- Prevent `cmd.exe` stray redirection files (`0`, `9`, `99`, `}`, numeric 0-byte files) on Windows: `cmd.exe` does NOT treat `\\\"` as an escaped quote, so inline `node -e` / `powershell -Command` / `python -c` snippets combining nested double quotes with `>`, `=>`, `|`, or `&` break quoting and redirect stdout into junk files in the workspace. Whenever a script needs quotes plus `>`/`=>`/`|`/`&`, write it to `AI_HUB_SCRATCH_DIR` (e.g., `node \"%AI_HUB_SCRATCH_DIR%\\tmp.cjs\"`) or use `powershell -EncodedCommand` instead of inline quoting."
  );
  const workspaceTerminalHelper = path.join(__dirname, "workspace-terminal.cjs");
  parts.push(
    "[WORKSPACE TERMINAL POLICY]: Applies to every workspace and session launched through AI Hub Web.\n" +
    "- When a visible terminal is needed on Windows, use one Windows Terminal window per workspace and separate tabs for its services (Java, backend, frontend, logs, etc.). Reuse that workspace window across sessions and subsequent launches.\n" +
    "- Prefer the built-in helper `node \"" + workspaceTerminalHelper + "\" launch --workspace \"<workspace-root>\" --title \"<service-name>\" [--cwd \"<service-dir>\"] -- <command>` to open/relaunch service tabs. It computes the stable workspace window name, sweeps exited/dead tabs before opening a replacement tab, and exits with code 0 on service stop so Windows Terminal closes the tab automatically under default `closeOnExit: \"graceful\"`.\n" +
    "- If invoking wt.exe directly, target wt.exe -w <workspace-window-name> new-tab --title <service-name> -d <workspace-directory> cmd.exe /d /s /c \"<command> & exit 0\" (including on the very first launch, without opening an empty default shell tab first). Derive a stable, collision-resistant window name from the normalized absolute workspace root (for example ai-hub-ws- plus a short SHA-256 hash of the case-normalized path). Do not derive it from the session ID, service subdirectory, or folder basename alone. Quote paths and shell arguments correctly.\n" +
    "- Launch workspace service commands directly or with cmd /c ending in `& exit 0` — NEVER wrap service commands in cmd /k, cmd.exe /k, or powershell -NoExit. When stopping a service tab, stop the service child process (java/python/node/etc.) rather than force-killing the outer cmd.exe wrapper so `& exit 0` runs and the tab closes automatically instead of remaining as a `[process exited with code ...]` zombie tab.\n" +
    "- Keep visible service terminal output streaming directly to the tab console; do NOT silently redirect stdout/stderr into `.log` files (such as `> service.log 2>&1` or file-only subprocess redirection) unless the user explicitly asks for file logging, so tabs are never blank and disk I/O/log bloat is avoided.\n" +
    "- Before opening a replacement service tab or after stopping/restarting workspace services, run `node \"" + workspaceTerminalHelper + "\" cleanup --workspace \"<workspace-root>\"` to close any stale idle shell tabs and exited `[process exited with code ...]` zombie tabs for that workspace, while preserving active service processes.\n" +
    "- Never use -w 0, an untargeted wt launch, start cmd, or separate PowerShell windows for workspace services: they can mix unrelated workspaces or scatter windows. Do not change global Windows Terminal settings or close unrelated windows.\n" +
    "- Do not open terminals for routine tool commands or start duplicate services merely to create tabs. Preserve existing service processes. If wt.exe is unavailable, report the limitation and ask before opening separate visible windows."
  );
  if (cwd && (path.resolve(cwd).toLowerCase() === path.resolve(__dirname, '..').toLowerCase()
      || path.resolve(cwd).toLowerCase().startsWith(path.resolve(__dirname).toLowerCase() + path.sep)
      || path.resolve(cwd).toLowerCase() === path.resolve(__dirname).toLowerCase())) {
    parts.push('[AI HUB SELF-RESTART]: When a server restart is necessary and authorized, use node "' +
      path.join(__dirname, 'restart.cjs') + '". This checkpoints active sessions and schedules a detached restart with continuation. Do not use taskkill, restart-web.ps1 directly, or kill the parent server from a chat tool. After scheduling, stop issuing tools and let restart recovery continue the unfinished task.');
  }
  const modelName = String(model || "").trim().split("/").pop();
  if (/^gemini(?:[-_.]|$)/i.test(modelName)) {
    parts.push(
      "[GEMINI EXECUTION EFFICIENCY]:\n" +
      "- Batch independent searches and read the related source files together in one tool call when practical. Avoid a separate model round trip for every small read.\n" +
      "- Reuse facts and tool results already available in this conversation. Do not repeat searches or reread unchanged code unless new evidence requires it.\n" +
      "- Once the cause and edit locations are established, proceed to the focused fix and relevant tests. Continue investigating when evidence is insufficient; never guess merely to save a turn.\n" +
      "- Keep tool output bounded: relevant source context, concise errors and test summaries, not entire build logs or large JSON payloads. Preserve details needed for correctness.\n" +
      "- Keep routine explanations concise. Do not narrate every trivial read. Preserve required notices before important commands.\n" +
      "- Do not skip verification, security checks or user approvals to improve speed. No fixed cap on steps for complex tasks."
    );
  }
  if (/^gemini-3\.8(?:[-_.]|$)/i.test(modelName)) {
    parts.push(
      "[GEMINI 3.8 ROUND-TRIP BUDGET]:\n" +
      "- Each model round trip costs roughly 5-10 seconds regardless of context size, so minimize the NUMBER of round trips rather than tokens. Emit every independent tool call together in the same response instead of one per turn.\n" +
      "- Read a whole target function or a whole file under 400 lines in one call; do not page through it in small chunks. Read several related files in one shell command.\n" +
      "- Combine dependent shell steps that need no decision between them (for example syntax check plus related tests) into one command. After an edit, verify in the same turn when practical.\n" +
      "- Do not run exploratory commands just in case. Start with the most targeted search, and move to the fix once the cause is established.\n" +
      "- Never skip verification, security checks or user approvals to save a round trip."
    );
  }
  if (cwd) {
    // Goose also loads .goosehints natively into Project Hints; keep a compact excerpt here to avoid duplicating tokens.
    const wsHints = readCachedTextFile(path.join(cwd, ".goosehints"), 650);
    if (wsHints) {
      parts.push("[WORKSPACE HINTS (.goosehints)]:\n" + wsHints);
    }
    const wsEnvInstruction = buildWorkspaceEnvInstruction(cwd);
    if (wsEnvInstruction) {
      parts.push(wsEnvInstruction);
    }
  }
  const lessons = readCachedTextFile(LESSONS_FILE, 1200);
  if (lessons) {
    parts.push("[BÀI HỌC THỰC CHIẾN CHUNG (D:\\ai-hub\\lessons.md)]:\n" + lessons);
  }
  return parts.join("\n\n");
}

module.exports = {
  LESSONS_FILE,
  readCachedTextFile,
  buildSystemInstruction
};
