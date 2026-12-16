# Bài Học Thực Chiến Chung (AI Hub Global Memory)

> Chỉ bài học dùng chung mọi workspace: AI Hub, goose/OpenCode, 9Router, Windows/cmd/PowerShell, kỹ thuật web tổng quát. Bài học riêng dự án (hạ tầng, IP, khách hàng, nghiệp vụ, lỗ hổng) ghi vào file của workspace trong `ai-hub-data/workspace-lessons/` (ngoài Git).
> Thêm/tìm bằng `node ai-hub-web/lesson.cjs add|find` (chống trùng, chặn bí mật/IP nội bộ). Mỗi mục 1 dòng, ≤420 ký tự, có `[chủ đề]`. AI Hub chỉ nạp vào prompt vài mục khớp với câu hỏi, nên đừng chép quy tắc chung vào đây.

## Windows / Shell
- [Windows / CRLF] File trên Windows thường dùng CRLF: khi tool `edit` báo không khớp hoặc script Node tìm-thay nhiều dòng, chuẩn hóa `\r\n` rồi khôi phục EOL gốc; cho script dừng sạch thay vì để thay đổi dở dang.
- [cmd.exe inline script] Trong cmd, `\"` không thoát ngoặc kép nên `&`/`|`/`>` trong `node -e`/`python -c` bị cắt lệnh hoặc tạo file rác: viết script `.cjs` trong scratch. `set VAR=1 && ...` gán cả dấu cách ("1 "): dùng `set VAR=1&& ...`; không đặt nháy quanh giá trị `set VAR=a b`.
- [Windows / tiếng Việt] Không ghi tiếng Việt qua `cmd echo` hay truyền thẳng vào `powershell -Command` (mất dấu thành `?`): ghi file bằng Node/UTF-8. PS 5.1 `Set-Content -Encoding UTF8` thêm BOM, làm hỏng JSON cấu hình (vd Docker settings-store.json): ghi UTF-8 không BOM.
- [Windows search] Máy không có `rg`; PS 5.1 `Select-String -Path "...\**\*"` không hỗ trợ `**` (luôn rỗng, gây lặp dò tìm): dùng `git grep -n -I` và đọc trọn hàm/file <400 dòng; cấm `ReadAllText | Select-String` (đổ cả file vào context).
- [Tooling / scratch path] Tool write và Node không expand `%AI_HUB_SCRATCH_DIR%` (tạo thư mục rác trong workspace): luôn dùng đường dẫn tuyệt đối đã expand, từ chối đường dẫn còn `%...%`.
- [Clipboard / PowerShell 5.1] Lệnh CMD có `cd /d` và `&&` muốn dán vào PowerShell phải bọc trong `cmd.exe /d /s /c '<lệnh>'` (nhân đôi nháy đơn bên trong) và thử bằng chính powershell.exe.
- [Windows file open] Không dùng `cmd /c start` với windowsVerbatimArguments cho đường dẫn tài liệu; dùng PowerShell `Invoke-Item -LiteralPath` qua -EncodedCommand và chờ lỗi khởi chạy trước khi báo thành công. Dotfile (.env): `path.extname` trả rỗng, xét `basename.startsWith('.')`.
- [Windows file diffs] Ghi nhanh cùng kích thước có thể giữ nguyên mtime/ctime: so sánh nội dung khi chốt diff và test với mtime giữ nguyên.
- [Windows process] Stop-Process dọn handle bất đồng bộ: chờ ≤3s có retry trước khi kiểm Get-Process. `GetProcessById` mở handle lười: truy cập `.Handle` sớm, so StartTime với CIM CreationDate, dispose trong finally.
- [Windows listener shadowing] Dev server trên 127.0.0.1:<port> che server bind 0.0.0.0 cùng port: dùng loopback riêng (127.0.0.2) cho gọi nội bộ; không dừng tiến trình của workspace khác.
- [Windows scratch cleanup] `fs.rm` recursive gặp file khóa có thể đã xóa `.ai-hub-owned` khiến retry bỏ sót: xóa file con trước, marker sau cùng, và quét thư mục scratch cũ khi khởi động.
- [Docker Desktop disk] Prune xong phải `fstrim -av` qua container privileged (nsenter -t 1 -m), `wsl --shutdown` rồi diskpart `compact vdisk` mới thu nhỏ docker_data.vhdx.
- [Windows power scheduler] Tách task WakeToRun khỏi task tắt máy; cache dò task, tuần tự hóa cập nhật, khôi phục AC wake khi rollback. Import ScheduledTasks trước khi định nghĩa mock để auto-load không đè mock.
- [Long commands] Tool call bị timeout ~300s: tách build/push và rollout thành lệnh riêng, việc >5 phút chạy qua workspace-terminal launch; script xem trạng thái phải import hàm mà không chạy lại main().

## goose / OpenCode / Engine
- [goose CLI args] Truyền `--text=${prompt}` / `--system=${...}` thành 1 arg; prompt bắt đầu bằng "- " bị clap hiểu là flag (exit 2, dễ nhầm với lỗi 429/provider).
- [goose context limit] Model custom qua 9Router không có trong catalog nên goose dùng limit 128K (compact sớm ~98K): đặt `GOOSE_CONTEXT_LIMIT=400000`. Tin nhắn nội bộ (userVisible=false, Conversation Summary) hiển thị thành thẻ 1 dòng đóng/mở kèm câu hỏi gốc.
- [goose vision catalog] name_builder chỉ bỏ hậu tố -(low|medium|high|xhigh) cho o*/gpt-5/6: đồng bộ alias biến thể (gemini-*, claude-*, [1m], thinking) vào model_catalog/models_dev_api.json kèm modality image để read_image không bị bỏ.
- [goose hang / watchdog] goose.exe có thể không thoát sau `complete` (giữ pipe) nên `close` không bắn: finalize qua `exit` + watchdog 8s (idempotent), completeTimer frontend 9.5s. Im lặng: cảnh báo 3 phút, kill sau 10 phút nếu không có tool chạy; timer phải unref().
- [goose write diff] Tool write ghi đè cả file và chỉ lưu {path, content} nên diff phía client luôn ra +N -0: đánh dấu isFullWrite và đồng bộ (coalesce) với git diff/snapshot phiên để số +/- khớp popup.
- [Resumed extensions] Kiểm tên extension đã lưu trong phiên trước khi thêm lại qua CLI (SQLite readOnly, đóng trong finally); bỏ qua tra cứu khi tính năng đang tắt.
- [OpenCode headless] Fetch mặc định timeout header 300s làm Hub tách khỏi daemon đang bận: dùng node:http hủy được cho /message; hiện permission.asked, kiểm /permission khi resume; chỉ cho external_directory logs của Hub; abort phiên daemon khi lỗi transport.
- [Agent-only blocks] Khối `<ai-hub-instructions>`, `<cross-engine-handoff>`, `<turn-context>` phải được lọc ở mọi nơi hiển thị/so sánh prompt (handoff, session-history, normalizePromptForCompare); tóm tắt handoff gộp mỗi lượt thành câu hỏi + trả lời cuối + 1 tag tool.
- [Handoff model] Không hardcode model không có trong /v1/models (luôn 429): dùng model thật + fallback và trả `detail` lỗi về UI.

## 9Router / Model
- [Model verification] /v1/models và HTTP 200 không chứng minh model dùng được (có thể là thông báo ngừng hỗ trợ hoặc ảnh rỗng): kiểm text + streaming tool call + vòng tool result. Alias không liệt kê vẫn có thể chạy; 1 lần timeout không kết luận; retry 429 tuần tự.
- [Gemini variants] Hậu tố -high ép suy luận tối đa cả ở bước tool nhẹ (chậm 2-3 lần): ưu tiên bản không hậu tố (adaptive) hoặc -medium/-low; timeout kiểm tra kết nối ≥60s. Argon dễ dính safety false-positive với tác vụ bảo mật. Đổi ID model cần normalizeModelId ở cả client và server.
- [9Router latency] Mỗi lượt gọi tốn nền ~5-10s upstream dù prompt nhỏ, thêm 100K token chỉ +~2.5s: đòn bẩy là GIẢM SỐ LƯỢT (gộp tool call, đọc trọn file), không phải cắt context.
- [9Router quota routing] OAuth active không có nghĩa còn quota: xem fetchAvailableModels theo connection; fill-first + quota gần 0 hoặc upstream treo có thể kẹt trước fallback. Giảm nhẹ bằng PUT API đổi priority (lưu priority gốc), kiểm cả text và tool_calls.
- [9Router bundle patch] Bundle minify đổi tên chunk/biến mỗi bản: giữ profile theo phiên bản (checksum + tên biến), chạy check trên tarball `npm pack` trước khi cài, giữ bản gốc để rollback và chỉ restart gateway.
- [9Router stream errors] response.failed tổng hợp thiếu sequence_number che lỗi stream_disconnected thật: vá cả nhánh terminal và timeout, kiểm lại sau mỗi lần nâng cấp 9Router.
- [9Router usage/cache] Usage trả về client không kèm cached_tokens (goose ghi cache 0%, ước phí quá cao) dù prompt cache có hoạt động: đối chiếu usageHistory trên gateway trước khi kết luận.
- [Kiro kr/*] Tool schema `properties: {}` làm Kiro cắt stream trước tool_call: chèn tham số `reason` bắt buộc ở proxy (normalizeEmptyParamToolsForKiro). Kiro trả 429 "reset after 1s" khi tool call dồn dập: điều nhịp anti-burst + auto-retry/resume 429/503.
- [Auxiliary model] Đọc source trong tool cô lập để tiết kiệm context; ép đường dẫn canonical, phạm vi dòng, deadline HTTP và ngân sách gọi/lượt bằng code. Chế độ sửa: kiểm hash nguồn + syntax trước khi ghi, từ chối SSE bị cắt; kiểm chứng chức năng do agent chính làm.

## AI Hub server / restart / vận hành
- [Self-restart] Chỉ dùng ai-hub-web/restart.cjs: checkpoint ngoài repo (ghi atomic, fsync), worker tách rời, chỉ dừng server cũ và agent (không giết cả cây), chặn chat mới khi bàn giao, claim trước khi resume đúng 1 lần; không gửi lại prompt gốc mù quáng.
- [Restart verification] Worker đã lên lịch chưa phải restart thành công: giữ log exit/output và chờ HTTP của server mới; không tin PID-file/cache. restart-web.ps1 phải chấp nhận daemon opencode.exe con (nhiều phiên chung PID). Env phiên có thể kế thừa AI_HUB_RESTART_FROM_PORT cũ.
- [Deploy check] HTML tĩnh cập nhật ngay nhưng route Node vẫn cũ, và fallback SPA trả HTML 200 cho route chưa nạp: kiểm Content-Type JSON của API live sau khi đổi route.
- [Payload contract] Khi nối API giữa index.html và server.js, đối chiếu tên thuộc tính JSON (id/sessionId, name/newName) và shape (`/api/sessions` trả mảng trực tiếp).
- [Session history SQLite] Đọc trực tiếp sessions/messages trong sessions.db bằng node:sqlite readOnly nhanh ~9 lần so với spawn `goose session export`.
- [Workspace env] Cấu hình name-value theo workspaceKey: inject vào system prompt (che giá trị bí mật) và process.env/PATH của phiên, không làm bẩn môi trường toàn cục.
- [Runtime diagnostics] Ghi chẩn đoán có giới hạn (PID/RSS/heap/exit/crash); goose con dừng hay client SSE ngắt không chứng minh Node server sập.
- [Live terminal logs] Dừng poll khi tab ẩn, hủy request/timer khi đóng/chuyển phiên, coalesce, kiểm version file trước khi đọc tail có giới hạn; resolve `$env:TEMP` theo scratch của phiên, không chạy lại lệnh.
- [Embedded PTY] node-pty trên Windows: quoting `cmd /d /s /c` thô + ConPTY DLL; test output trước exit, reconnect không chạy lại, hủy lệnh. xterm: loại phần tử con khỏi font rule toàn cục; xterm 6 không có touch scroll, tự xử lý touch + quán tính gọi scrollLines().
- [Scratch isolation] Scratch theo workspace/phiên/lượt, dọn sau khi child close, không quét file chưa track của dự án. App chạy lâu không phụ thuộc scratch (JSP classes, jar, temp): để ở thư mục runtime đã gitignore.
- [Diff/SSE memory] Loại cache build (.angular/.nx) khỏi snapshot, đánh dấu snapshot bị cắt là incomplete và không suy diễn dòng thêm; chỉ gửi metadata diff, tải nội dung khi cần, giới hạn replay và hàng đợi client chậm.
- [Session diff] Diff riêng phiên = snapshot baseline đầu lượt + lọc tool lỗi (isError / "No match found"), gộp chuỗi sửa qua shell và bỏ file nháp tạo-rồi-xóa trong cùng phiên.
- [Test harness vm] Khi giả lập process.env trong test vm, scratch thật vẫn có thể ghi ra `<cwd>\test\...`: trỏ env vào scratch và kiểm `git status` sau khi chạy.
- [File preview] Tách /api/file-raw (HTTP Range 206 cho media/pdf) và /api/file-preview; DOCX dùng docx-preview (fallback Mammoth), chuyển PDF bất đồng bộ 1 luồng có cache sha256+mtime, timeout 30s; cuộn DOCX cần display:flex + min-height:0 suốt chuỗi flex.
- [Browser MCP] initialize/tools-list không cần Chrome, chỉ bật Chrome trong tools/call có hàng đợi. Broker bền cho autoConnect (tuần tự hóa, remap ID, không retry thao tác mơ hồ); tên MCP và pipe riêng cho từng profile; DevToolsActivePort tồn tại chưa chứng minh kết nối được.
- [Browser dev mode] Mặc định dùng Chrome riêng `--remote-debugging-port=9223` + profile cô lập (tránh hộp thoại cấp quyền lặp, crash khi mở F12); autoConnect Chrome cá nhân chỉ khi người dùng yêu cầu.
- [Browser overlays] evaluate_script cần hàm gọi được, args là phần tử DOM; escape newline/text người dùng; test phải compile hàm sinh ra. Overlay con trỏ AI chỉ theo mục tiêu tool, ẩn trước khi chụp, timer hữu hạn, chạy non-blocking (race 350ms).
- [Preview screenshots] Ảnh preview cho người dùng lưu `D:\ai-hub\ai-hub-data\previews\`, xem qua `/api/file-raw?path=...`; chụp màn hình Windows bật SetProcessDPIAware() và crop đúng khung (DPI/đa màn hình). Headless Chrome: dùng CDP thay `--screenshot` (dễ treo).
- [Remote daemon] Daemon điều khiển từ xa tách riêng (~15MB) khỏi Hub; trạng thái máy lấy từ helper sự kiện (sysmon: màn hình/khóa/idle) thay vì spawn PowerShell mỗi lần poll; PWA dừng poll khi ẩn. execSync đã chạy qua cmd.exe: bọc thêm `cmd /c` có nháy escape làm hỏng quoting.

## Frontend / Web UI
- [Multi-session] Chuyển giữa phiên đang chạy: lấy running từ activeSessions và gắn lại SSE, không gửi lại prompt. Hợp nhất /api/info và /api/sessions phải đối chiếu id/tempName/resolvedDbId để không nhân đôi phiên; không đưa tiêu đề hiển thị vào alias hàng đợi.
- [SSE recovery] Status fetch lỗi hay EventSource.CLOSED không có nghĩa xong lượt: retry với last event ID, coalesce visibility/online. session_turn_completed toàn cục phải đóng đúng stream (resolve ID tạm) kể cả khi isGenerating, và báo âm cho workspace nền không trùng.
- [F5 restore] Khôi phục lượt đang chạy: kèm replay snapshot + event cursor trong active-session detail, render trước khi gắn SSE rồi resume sau cursor để không trùng nội dung.
- [Session isolation] Tắt auto-reconnect toàn cục trước khi khôi phục URL; chuyển/tạo phiên phải hủy request lịch sử, xóa cache phân trang và guard async bằng view version để tin phiên cũ không lọt sang.
- [History paging] Trang 60 message thô chỉ ra ~2 lượt do gộp tool call: gom nhiều trang tới ~10 lượt; gắn câu hỏi đứng trước làm metadata biên mà không đổi cursor; modal toàn bộ chat tải đủ mọi trang. Lịch sử nặng: preview output, tải bản gốc khi mở thẻ.
- [Model per session] Đồng bộ model mỗi phiên từ activeSessions, localStorage và sessions.model_config_json; nhãn model lịch sử lấy metadata.inference.requestedModel, không dùng model đang chọn.
- [Drafts] Bản nháp phiên mới scope theo workspace (`__new__:<ws>`), lưu trước khi đổi currentWorkspace; khi gửi xóa mọi alias ID/tempName và không khôi phục nháp sau fetch bất đồng bộ.
- [Regenerate] Lấy prompt từ data-turn-question của câu trả lời được bấm trong chatFeed hiện tại, không dùng promptHistory chung; dùng promptOverride để giữ nguyên nháp.
- [Unread sync] Badge chưa đọc đồng bộ giữa thiết bị qua /api/sessions/mark-read + SSE; hoàn tất phiên đang xem và unread_sync khi reconnect phải ack lên server, không chỉ xóa localStorage.
- [Chat render safety] Escape token HTML thô trước khi chèn tóm tắt model/tool vào template (JSX/HTML lẻ có thể đóng wrapper accordion); nhúng đường dẫn Windows vào onclick phải escapeJs (`\f` thành form feed) hoặc đọc từ data-path.
- [Thinking blocks] Render thinking thẳng vào .ai-process-group (không kéo câu trả lời cuối vào nhóm); bỏ qua thẻ think trong code fence, cứu đoạn thinking bị cắt, flush stdout khi EOF; TTS chỉ đọc .markdown-body kết quả.
- [Progress indicator] .live-progress-container nằm dưới .ai-content-body, phản ánh đúng pha (suy luận/thực thi/xử lý kết quả/phản hồi), không báo xong khi lượt chưa kết thúc. Loading dots cần display:block + keyframes transform/opacity.
- [Quiet UI] Lỗi vận hành để trong details đã escape, thu gọn; loading dùng chung phải đếm tham chiếu và hủy callback preview cũ khi đóng/chuyển file. Nhận diện đường dẫn phải hỗ trợ dotfile (.env, subdir/.env).
- [Mobile input] Mobile: Enter xuống dòng (enterkeyhint=enter), chỉ gửi bằng nút; input font-size 16px chống iOS zoom; blur sau khi gửi; viewport interactive-widget=resizes-content; safe-area-inset cho header/dock; modal dạng full-screen sheet; touch target ≥32px.
- [Mobile touch] Long-press: hủy timer khi touchmove >8px, tắt callout/user-select, cờ chặn click 350ms. Tooltip kẹt sau chạm: ẩn bằng `(hover:none) and (pointer:coarse)` + kiểm pointerType touch. Clipboard trên HTTP thường: fallback textarea + execCommand('copy') trong gesture.
- [Responsive] Toast: left/right 12px, max-width 420px, top theo safe-area, z cao hơn modal. Nhãn ngắn cạnh JSON dài: shrink-0 whitespace-nowrap; container query cho pane chia đôi. Chrome headless khó giả lập pointer coarse: kèm điều kiện max-width trong media query.
- [Favicon / PWA] Chromium ghim trang cần đủ PNG 16/32/180/192/512 + favicon.ico + manifest, phục vụ đúng cả từ đường dẫn con SPA, và cập nhật link icon sau pushState/replaceState.
- [UI state restore] Khôi phục trạng thái thu gọn sidebar/disclosure ngay cạnh markup, trước khi khởi tạo app; bộ chọn model 2 cấp (hãng → popup model) gọn trên mobile, đồng bộ Escape/click-outside/quay lại.
- [Frontend / chống chớp UI] Danh sách/sidebar làm mới theo sự kiện SSE mà xóa sạch rồi dựng lại innerHTML sẽ gây chớp (hover/transition chạy lại, tooltip observer ghi lại thuộc tính): lưu HTML đã render theo từng nhóm, chỉ thay nhóm khác; chỉ ghi text/thuộc tính khi giá trị đổi; spinner nền hiện sau ~700ms; tránh transition: all cạnh backdrop-filter.
- [Prompt cache / system prompt] Nội dung đổi theo từng lượt (bài học chọn theo câu hỏi, giờ, đường dẫn tạm) không đặt vào system prompt vì làm mất prompt cache của cả hội thoại: giữ system prompt cố định theo workspace/model, đưa phần động vào khối ẩn đầu tin nhắn người dùng và lọc khỏi UI/lịch sử/tiêu đề.
- [Remote daemon / sysmon] Helper chạy lâu có thể ngừng nhận sự kiện GUID_CONSOLE_DISPLAY_STATE dù mới khởi động thì vẫn nhận, nên trạng thái kẹt ở 'on'. Cách sửa: định kỳ Unregister/RegisterPowerSettingNotification (Windows gửi ngay giá trị hiện tại). Kiểm chứng bằng cách tắt màn hình rồi đọc /api/status vài lần.
- [AI Hub model catalog] Danh sach model 9Router goc nay o ai-hub-web/public/model-catalog.js (dung chung server.js + index.html); nguoi dung sua model/URL/key trong Cai dat nha cung cap AI (llm-profiles.cjs, luu C:\Users\Admin\AppData\Local\ai-hub\llm-profiles.json), khong sua mang MODELS/AVAILABLE_MODELS ghi cung nua.
- [AI Hub model catalog] AI Hub LLM profiles: no hardcoded provider in code; first run seeds C:\Users\Admin\AppData\Local\ai-hub\llm-profiles.json from llm-presets.json (${VAR:-default} env, models 'model-catalog'). Edit presets there, never add fallback URLs/keys in server.js.
- [csdlqt-uat] UAT Oracle: IP_ADDRESS_CONFIG có thể trùng ID (không có PK) làm Hibernate findById ném 'Duplicate row ASSERT' -> save IP trả 500 error.other; kiểm tra log csdlht-id bằng sudo docker logs và sửa dữ liệu/PK trước khi sửa code.
- [ai-hub ui toast] AI Hub showToast() chi hien error/warning (thanh cong bi bo qua). Toast hien khi <dialog> showModal() dang mo phai chuyen #toastContainer vao trong dialog (ngoai dialog bi inert, nam duoi backdrop), dong dialog thi tra ve body; dung toast co nut thay confirm().
