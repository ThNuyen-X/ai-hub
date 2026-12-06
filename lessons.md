# Sổ Tay Quy Chuẩn Kỹ Thuật & Bài Học Thực Chiến (AI Hub Global Memory)

> File này lưu trữ các nguyên tắc tối ưu tài nguyên và bài học thực chiến xuyên suốt các phiên (sessions) và dự án (workspaces).
> **Quy tắc tự học**: Khi xử lý xong một lỗi hóc búa hoặc phát hiện tối ưu quan trọng mới, hãy bổ sung ngắn gọn (1-2 dòng) vào mục **Bài Học Thực Chiến** bên dưới.

## 1. Quy Chuẩn Vận Hành Cốt Lõi (Luôn Áp Dụng)
- **Tiết kiệm Token, RAM & Lượt gọi (Turns)**:
  - Không đọc toàn bộ file lớn (>500 dòng) nếu chỉ cần kiểm tra/sửa một vùng nhỏ; dùng lệnh lọc theo dòng hoặc tìm kiếm chính xác.
  - Gộp các thao tác đọc/kiểm tra nhẹ trong 1 lượt gọi để phản hồi nhanh nhất.
- **Chuẩn Tối Ưu Backend & Database**:
  - Tuyệt đối tránh gọi `execSync` / spawn tiến trình con lặp lại trên các API được gọi thường xuyên (polling/SSE).
  - Tránh lỗi **N+1 Query**: Khi danh sách đã có dữ liệu hoặc có thể tra cứu từ bộ nhớ (`Map`/`Set` active state), không query lại SQLite cho từng phần tử.
  - Khi đọc SQLite (`node:sqlite`), ưu tiên mở `{ readOnly: true }` và luôn đóng kết nối trong khối `finally { if (db) db.close(); }`.
  - Dùng bộ nhớ đệm có thời hạn (TTL cache 30s-60s) cho các thông tin hệ thống ít biến động (như Tailscale IP, cấu hình tĩnh).
- **Chuẩn Mượt Mà & Ổn Định Frontend / Realtime**:
  - **Coalescing / Chống gọi trùng**: Với các hàm tải dữ liệu nặng (như cây thư mục `loadWorkspaceTree`, danh sách phiên), nếu đang có Promise chạy thì dùng lại kết quả và gộp yêu cầu kế tiếp thay vì gọi chồng chéo.
  - **Quản lý vòng đời Stream (SSE / WebSocket)**: Khi chuyển phiên, dừng tác vụ hoặc đóng tab, luôn đóng kết nối cũ (`es.close()`), xóa `.streaming-cursor` trong phạm vi dòng tin nhắn đó, và cập nhật thẻ công cụ đang chạy về trạng thái kết thúc rõ ràng.
  - **Hiển thị Tiến trình Trực quan**: Thanh trạng thái hoạt động (`.live-progress-container`) phải luôn nằm **dưới cùng** của nội dung phản hồi (`.ai-content-body`) và phản ánh đúng giai đoạn (`Đang suy luận...`, `Đang thực thi: ...`, `Đang xử lý kết quả & tiếp tục...`, `Đang phản hồi...`), không báo `Đã xong tác vụ` khi lượt trả lời của Agent chưa kết thúc.

## 2. 

- **Windows file diffs:** Fast same-size writes can preserve mtime and ctime. Compare contents when finalizing, and test with a preserved mtime.

- **Oracle API regression:** Run the actual Spring Data repository over a read-only Oracle transaction: native SQL may parse but JDBC tuple aliases/types and Boolean ORDER BY predicates can still fail at runtime.
- **Mixed-node Java rollout:** After an SSH timeout, recheck image digest, in-container JAR hash and readiness before retrying; a legacy bind mount can override the image JAR.
- **Oracle menu pagination:** DISTINCT DTO projections cannot sort by unselected columns; remove DISTINCT only after verifying join keys are unique, and test filtered results and subsequent pages on Oracle.

- **Oracle migration:** Bind TIMESTAMP explicitly with python-oracledb; verify readback and stop if Oracle DATE truncates fractional seconds.
- **[AI Hub queue rollout]** Verify the live API content type after route changes: the HTML fallback can return HTTP 200 when the running backend has not loaded the route.
- **[Entity / Story Merge & Database Schema]**: Khi gop cac ban ghi lon (nhu gop truyen), luon doi chieu schema thuc te cua cac bang lien ket (reading_progress, reading_history, comments, crawler) de tranh goi sai ten cot va sai UNIQUE constraint trong UPSERT; luon re-map khoa ngoai cap con (chapter_id trong comments) truoc khi xoa ban ghi nguon de tranh kich hoat ON DELETE CASCADE lam mat binh luan cua ban doc.
- **[Story Chapter Matching & Deduplication]**: Khong dung do dai ky tu de xac dinh chuong trung lap (cac chuong truyen co do dai tuong tu nhau gay false-positive); crawler thuong lam lech so chuong do chuong thong bao (offset); phai trich xuat so chuong tu tieu de va so khop theo thu tu uu tien toan cuc (Multi-pass: Hash SHA-256 -> Title Number + Content Sample -> Clean Title -> Fallback DB Number); luon phan bo assignedNumber an toan chong vi pham UNIQUE constraint khi chuyen giao chuong moi sang truyen dich.
## Bài Học Thực Chiến (Lessons Learned)
- **[Windows / Sửa File]**: Nhiều file mã nguồn trên Windows dùng chuẩn xuống dòng `CRLF (\r\n)`. Nếu công cụ `edit` báo không khớp chuỗi dù nội dung đúng, hãy kiểm tra hoặc xử lý đồng nhất `CRLF` thay vì thử lại mù quáng.
- **[Windows / cmd.exe Inline Script]**: Trong `cmd.exe`, ký tự `\"` không thoát trạng thái dấu ngoặc kép của shell, khiến các toán tử `&` hoặc `&&` bên trong `node -e "..."` dễ bị cắt lệnh. Tránh dùng `\"` kết hợp `&`/`&&` trên cùng dòng `cmd.exe` (ưu tiên tách module `.cjs` hoặc dùng `\x22`).
- **[AI Hub / Đa Phiên & Chuyển Phiên]**: Khi chuyển qua lại giữa các phiên đang chạy (`activeSessions`), cần gắn cờ `running: true` từ bộ nhớ và kết nối lại SSE (`attachActiveSessionStream`) thay vì gửi lại prompt gây nhân đôi câu hỏi của người dùng.
- **[AI Hub / Lịch Sử Phiên]**: Đọc trực tiếp bảng `sessions` và `messages` từ `%APPDATA%\Block\goose\data\sessions\sessions.db` bằng `node:sqlite` nhanh hơn ~9 lần (30ms so với 280ms) và nhẹ hơn rất nhiều so với spawn `goose.exe session export`.
- **[AI Hub / API Shape]**: Endpoint `/api/sessions` trả về trực tiếp một mảng JSON (`Array.isArray(data)`), không phải `{ sessions: [...] }`. Khi kiểm tra trạng thái phiên trong `es.onerror`, phải hỗ trợ cả dạng mảng trực tiếp.
- **[AI Hub / Payload Contract]**: Khi nối API POST giữa `public/index.html` và `server.js` (như `/api/delete-session`, `/api/rename-session`), luôn đối chiếu khớp tên thuộc tính JSON (`id`/`sessionId`, `name`/`newName`) ở cả hai phía để tránh lỗi thiếu tham số ngầm.
- **[Browser Pin / Favicon & PWA]**: Trình duyệt nhân Chromium (Cốc Cốc, Chrome, Edge) khi ghim trang / tạo lối tắt / ghim Speed Dial không nhận nếu chỉ có mỗi SVG favicon hoặc khi `/favicon.ico` rơi vào fallback SPA trả về HTML. Luôn cung cấp đủ bộ PNG (`16`, `32`, `180`, `192`, `512`), `favicon.ico`, `manifest.json`, phục vụ đúng icon ngay cả khi gọi từ đường dẫn con SPA (`/workspace/session/favicon.ico`), và gọi lại cập nhật `<link rel="*icon*">` sau khi `history.replaceState`/`pushState` đổi URL.
- **[Mobile HTTP Clipboard]**: Khi truy cập qua IP nội bộ/Tailscale HTTP (`http://100.x.y.z:20130`), `window.isSecureContext` là `false` nên `navigator.clipboard` bị vô hiệu hóa trên trình duyệt điện thoại. Luôn dùng hàm bọc `writeTextToClipboard(text)` có fallback `<textarea readonly>` ẩn + `document.execCommand('copy')` chạy đồng bộ ngay trong gesture chạm.
- **[AI Hub / Model Theo Từng Phiên]**: Đồng bộ model của từng phiên từ cả 3 nguồn: tiến trình đang chạy (`activeSessions`), bộ nhớ phiên phía client (`localStorage` + `sessionModelsMap`), và cột `model_config_json` trong bảng `sessions` (`sessions.db`) để khi chuyển đổi qua lại giữa các phiên luôn khôi phục đúng model của phiên đó.
- **[Kiểm Chứng Trước Khi Hoàn Tất]**: Luôn chạy `node --check <file>` hoặc bộ test hồi quy (`test_*.cjs`) sau khi chỉnh sửa logic để đảm bảo không phát sinh lỗi cú pháp hay hỏng tính năng cũ.
- **[Systemd PrivateTmp / Dọn rác tạm]**: Service bật PrivateTmp=true có /tmp cô lập, service khác (web, cleanup timer) không dọn được; đặt TMPDIR của trình duyệt vào thư mục dùng chung (/srv/taleverse/data/browser-tmp), xóa trong close() và quét thư mục quá 2 giờ trong tác vụ Dọn dẹp hệ thống.
- **[Mobile Chat Input & Responsive UX]**: Trên điện thoại/thiết bị cảm ứng (`isMobileChatInput()` kiểm tra `< 768px`, `(pointer: coarse) and (hover: none)` hoặc mobile UA), phím `Enter` trên bàn phím ảo phải được giữ nguyên hành vi mặc định là xuống dòng (`enterkeyhint="enter"`, không gọi `e.preventDefault()` hay `sendMessage()`), chỉ gửi khi bấm nút **Gửi** (hoặc `Ctrl/Cmd+Enter` với bàn phím rời). Đồng thời đặt `font-size: 16px !important` cho mọi ô input/textarea trên mobile để ngăn iOS Safari tự động phóng to trang khi chạm vào, và gọi `blur()` sau khi gửi để đóng bàn phím ảo.
- **[React / TDZ Trong Render Callback]**: Không tham chiếu biến `const` được khai báo sau hook trong thân component (như `hrefOf: (c) => keyOf(c)` khi `const keyOf` nằm sau `useChapterPeek`). Khi state thay đổi làm hook chạy callback ngay lúc re-render, TDZ sẽ gây `ReferenceError` làm sập component sang `error.tsx`. Luôn đặt helper function ra ngoài component hoặc khai báo hoisted trước hook.
- **[Next.js / Cuộn DOM & Danh Sách Lớn]**: Khi cuộn tới phần tử sau khi đổi trang (`setPage`), bọc trong `requestAnimationFrame` + `setTimeout` 80ms chờ React mount DOM, gán ID duy nhất và kèm viền sáng (ring highlight) 2.5s để người dùng dễ định vị. Với danh sách hàng nghìn item không phân trang, áp dụng `content-visibility: auto` và `contain-intrinsic-size` để trình duyệt ảo hóa nhẹ DOM, giữ khung hình 60fps trên di động mà không cần thư viện ảo hóa nặng nề.
- **[Responsive Toast / Mobile UX]**: Để toast không tràn mép ngang hoặc che khuất notch trên di động: dùng `left: 12px; right: 12px; width: auto !important; max-width: 420px; margin: 0 auto;` kèm `top: max(12px, env(safe-area-inset-top))`; đặt `z-[100]` cao hơn modal dialog (`z-50`); hỗ trợ cử chỉ vuốt ngang gạt bỏ (Swipe-to-Dismiss) và dừng đếm ngược khi hover/chạm.
- **[Mobile Long-Press & Custom Context Menu]**: Khi bắt cử chỉ nhấn giữ lâu (touchstart/touchend timer 450ms) kết hợp menu chuột phải tùy biến (`contextmenu` + `e.preventDefault()`), phải hủy timer ngay nếu `touchmove` dịch chuyển >8px để không xung đột cuộn màn hình, tắt native text selection / callout bằng CSS (`-webkit-touch-callout: none; user-select: none;`), và dùng cờ `suppressNextSessionClick` (delay 350ms) để ngón tay buông ra không kích hoạt nhầm sự kiện click chọn phần tử.
- **[Audio Player vs Native Reader & Chapter 0]**: Tránh dựng các audio player/TTS riêng lẻ cho bài tóm tắt vì dễ gây lỗi đồng bộ mảng câu và nhảy cóc âm thanh. Tối ưu kiến trúc bằng cách lưu trữ bài tóm tắt thành "Chương 0" (`chapter_number = 0, section = 'main'`), tận dụng ngay trình đọc truyện `/truyen/[slug]/0` sẵn có với engine Cloud Neural TTS, bộ đệm preload 0ms và đồng bộ cuộn mượt mà.
- **[Mobile Touch & Tooltip Suppression]**: Trên màn hình cảm ứng, chạm tay kích hoạt chuỗi `touchstart -> focusin` mà không có con trỏ thực, dẫn tới lỗi tooltip bị kẹt (sticky hover) sau 100ms. Phải chặn ở cả tầng CSS (`@media (hover: none) and (pointer: coarse) { #hubTooltip { display: none !important; } }`) và tầng JS (kiểm tra `event.pointerType === 'touch'`, dập `focusin` không phải `:focus-visible`, và lắng nghe `touchstart` đóng sạch tooltip).
- **[AI Hub / Chống Nhân Đôi Phiên Đang Chạy]**: Khi tạo phiên mới, tiến trình `goose.exe` khởi chạy với tên tạm `--name session_<timestamp>` nhưng SQLite (`sessions.db`) lưu `id` thật dạng `YYYYMMDD_N` và `getSessionsList()` ghi đè `s.name` bằng tiêu đề câu hỏi đầu tiên. Để tránh nhân đôi phiên trên sidebar khi hợp nhất `/api/info` (`activeSessions`) và `/api/sessions`, phải giữ lại `tempName` + `resolvedDbId` ở cả hai API và đối chiếu chéo (`id`, `tempName`, `resolvedDbId`) trên Frontend.
- **[Windows Path / Inline onclick Escaping]**: Không bao giờ nhúng đường dẫn Windows vào chuỗi đơn trong `onclick="fn('${escapeHtml(path)}')"` mà chưa escape dấu `\` thành `\\` (`escapeJs(path)`). Nếu thiếu, trình thông dịch JS sẽ nuốt `\S`, `\D`, `\p` và biến `\f` (trong `\file\`) thành ký tự điều khiển Form Feed (`\x0c`), làm mất ổ đĩa tuyệt đối (`E:\...` -> `E:SSODocument\x0cile...`) và khiến `path.resolve(workspace, ...)` ghép nhầm vào thư mục workspace hiện tại. Luôn dùng `escapeJs(path)` kết hợp đọc trực tiếp từ thuộc tính DOM `data-path`.

- **[Spring Boot / Startup Tasks]**: Dùng mô hình `StartupTask` kết hợp bảng `app_startup_history` lưu trạng thái `SUCCESS`. Các lần khởi động sau bỏ qua ngay lập tức O(1) in-memory Set lookup (<2ms), đảm bảo idempotent và không ảnh hưởng hiệu năng.

- **[JSP / Jasper Compiler]**: Trong JSP scriptlet (`<% ... %>`), trình biên dịch Jasper của Tomcat mặc định source < 1.8. CẤM dùng Java 8 lambda expressions (`->`) hay `Map.computeIfAbsent()`; dùng Anonymous Class (`new Comparator()`) và khai báo `final` cho các biến ngoài scope để tránh `JasperException: Lambda expressions are allowed only at source level 1.8 or above`.
- **[Goose Auto-Compaction & Tin Nhắn Nội Bộ]**: Với các model custom qua 9Router (như `ag/gemini-3.8-flash-high`), `goose.exe` không nhận diện được tên model nên fallback về context limit mặc định 128K (tự động compact ở ~98K tokens). Phải đặt `GOOSE_CONTEXT_LIMIT=400000` khi spawn `goose.exe`, cấm lệnh `[System.IO.File]::ReadAllText(...) | Select-String` (trả về toàn bộ file nguyên khối vào stdout gây tràn context và lặp vòng đọc lại từ đầu), và gom các tin nhắn nội bộ (`metadata.userVisible === false` / `# Conversation Summary` / `Your context was compacted...`) thành thẻ tiêu đề 1 dòng có đóng/mở (`role: 'internal'`) thay vì hiển thị tràn văn bản hoặc bong bóng câu hỏi trùng lặp.
- **[Đồng Bộ Thống Kê Diff Của Tool `write` Với Git]**: Tool `write` của Goose ghi đè nguyên file và chỉ lưu `{ path, content }` (không lưu nội dung `before` trong `sessions.db`), nên diff tạm tính phía client từ lịch sử tool luôn ra `+tổng_số_dòng -0` và không được cộng dồn qua nhiều lần `write` trên cùng file. Cần đánh dấu `isFullWrite: true` và đồng bộ bất đồng bộ (coalesce/debounce) với `/api/file-diff` (`git diff HEAD`) để cập nhật thống kê `+/-` thực tế trên thanh `fileDiffBar` và `.local-path-badge` khớp hoàn toàn với Popup xem chi tiết.
- **[Windows Search Anti-Loop & New-Session Draft]**: PowerShell 5.1 `Select-String -Path "...\\**\\*"` không hỗ trợ glob `**` (luôn trả rỗng gây lặp dò tìm hàng chục lượt trên Gemini Flash) và máy không cài `rg`; luôn ưu tiên `git grep -n -I` + đọc gộp trọn hàm/file <400 dòng. Với bản nháp phiên mới trên Web UI, chuẩn hóa mọi khóa `new-<randomId>` về `__new__` (kèm cờ `sessionDraftHydrated` chống ghi đè rỗng khi F5) để giữ nguyên tin nhắn chưa gửi khi chuyển phiên rồi bấm Tạo phiên mới.
- **[Session-Scoped Diff & Failed Tool Filtering]**: Để hiển thị đúng thay đổi riêng của phiên (thay vì `git diff HEAD`), kết hợp snapshot baseline đầu lượt theo phiên (`session-file-diff.cjs` + `/api/session-file-diff`, khóa `finalizeTurnSnapshotSync` đồng bộ trong `child.on('close')`) với dựng lịch sử hội thoại phía client có lọc kết quả lỗi ẩn (`toolResult.value.isError` / `No match found for...`), gộp chuỗi sửa Python qua `shell` và hủy file nháp tạo-rồi-xóa trong cùng phiên.

- [API period audit] Verify loai_ky/ky fields from live responses: source parsers may discard supported months or quarters. Distinguish source periods from storage aggregation; inspect export transfers without sending processed ACK.

- [Quiet UI / Async loading] Keep operational errors in escaped, collapsed details; reference-count shared loading and invalidate stale preview callbacks when closing or switching files.

- [Windows power scheduler] Separate WakeToRun from power-off tasks; cache task discovery, serialize updates, and restore AC wake settings on rollback. Import ScheduledTasks before defining test mocks to prevent module auto-loading from replacing mocks.

- [Clipboard / PowerShell 5.1] CMD commands with cd /d and && must be wrapped as a single-quoted cmd.exe /d /s /c argument for PowerShell paste; double embedded apostrophes and validate by executing the clipboard text in powershell.exe.
 
- **[AI tóm tắt truyện dài / Background Queue & Cancellation]**: Thay vì để UI gọi lặp (dễ đứt khi tắt tab/mạng lag), chuyển sang hàng đợi chạy ngầm `story_summary_jobs` + `setImmediate` trong Node.js. Hỗ trợ hủy tức thì bằng `AbortController` (kết hợp `AbortSignal.any`) ngắt ngay fetch Gemini và nhả advisory lock `(41, storyId)`. Biên bản trung gian lưu trong `story_summary_chunks` nên hủy giữa chừng vẫn giữ được các chunk đã làm. 
- **[Web Audio / TTS di dong tat man hinh]**: Android Chrome/Coc Coc dong bang tao Audio moi khi tat man hinh; tai su dung 1 the Audio duy nhat, prefetch Blob va phat tiep ngay trong su kien ended dong bo, cap nhat MediaSession "TaleVerse" de khong bi he dieu hanh thu hoi.
- **[TTS di dong Android / Ping-Pong Dual Audio & Double-Tap]**: Android Chrome/Coc Coc chan cap phep play trong background neu the audio bi rong (readyState=0); dung kien truc Ping-Pong 2 the Audio luan phien (the A phat thi the B load truoc, khi A ended thi B play ngay 0ms) giu Audio Focus lien tuc khi tat man hinh; bat cu chi double-tap (<450ms) vao doan van ban de tranh nhay doan vo tinh khi vuot man hinh.
- **[TTS di dong Android / Direct Audio Stream]**: Khong dung Blob URL cho Audio tren Android Chrome/Coc Coc vi bi thu hoi RAM nen va mat user gesture khi await fetch; gan truc tiep URL HTTP vao the audio ngay trong onClick, dung the preload ngam nap truoc doan sau, va dat dns.setDefaultResultOrder('ipv4first') tren Node.js de tranh IPv6 ENETUNREACH.
- [TTS background verification] HTTP 200 and healthy VPS do not prove locked-screen playback. Record bounded media lifecycle diagnostics; cancel retries on explicit pause and invalidate stale navigation before testing on a physical Android device.
- [TTS stalled loads] Distinguish ended=true from mid-track pause; prefetch only one upcoming audio response with cancellation, and bound waiting/stalled recovery. Background timers and HTTP cache remain browser-dependent.
- **[Frontend / Chat Draft Isolation]**: Bản nháp câu chat chưa gửi (`draftInput`) của phiên mới (`newSession`) phải được scope theo Workspace (`__new__:${normPath(workspace)}`) thay vì dùng chung key `__new__` toàn cục; gọi `saveCurrentSessionDraft()` trước khi cập nhật `currentWorkspace` để tránh rò rỉ prompt gõ dở sang workspace khác.
- **[Frontend / Mobile UI & Safe Area]**: Đặt `interactive-widget=resizes-content` trong meta viewport để bàn phím ảo tự resize khung hình; áp dụng `safe-area-inset` cho header/dock/popover chống đè tai thỏ/home-bar; mở modal dạng full-screen sheet trên di động và đảm bảo touch target >= 36-40px.
- **[Importer / Regex & External Sources]**: Tiêu đề truyện convert tiếng Trung/Việt thường dùng dấu phẩy `,` hoặc `，` sau số chương (`Thứ nhất nói,`), số Hán-Việt (`thập`, `thập nhất`), và tiền tố bộ/cuốn trước chương (`Thứ 1 cuốn`, `Sơ phóng túng Chương 01:`). Luôn bao quát dấu phẩy vào `_SEP`, mở rộng số Hán-Việt và regex tiền tố; với luồng external_sources, ca `unresolved` phải chuyển `status = 'idle'` và thông báo cần duyệt thay vì ném exception làm fail job, đồng thời tự động cập nhật `external_sources` sang `completed` khi admin duyệt command.
- **[Importer / Title Similarity Matcher & Safe UI Default]**: Không dùng toán tử pg_trgm `%` mặc định (ngưỡng 0.3) vì dễ bắt nhầm từ khóa ngắn thành truyện liên quan; nâng ngưỡng `similarity` lên tối thiểu 0.8; giao diện duyệt nhập truyện (`/admin/nhap-truyen/[id]`) phải luôn mặc định chọn 'Coi là truyện mới (Tạo truyện riêng biệt)', không tự động gộp vào candidate đầu tiên.
- **[Frontend / Two-Level Model Hierarchy & Sub-popups]**: Tách bộ chọn model AI thành 2 cấp (Cấp 1: 3 tùy chọn nhà cung cấp chính ChatGPT / Claude / Gemini -> Cấp 2: Sub-popup modal hiển thị các model cụ thể của riêng hãng đó từ 9Router) giúp giao diện gọn gàng, chạm dễ dàng trên mobile, tránh tràn mép; hỗ trợ đồng bộ Escape, click-outside và nút quay lại đổi hãng mượt mà.
- **[Workspace Environment / Tool Path Context]**: Lưu cấu hình name-value (như JDK/Maven) theo workspaceKey; inject vào cả System Instruction (để AI chủ động cân nhắc dùng) và process.env/PATH (để lệnh shell thực thi tìm đúng binary) mà không làm ô nhiễm môi trường toàn cục.
- **[Export Excel / Null-Safe Fallback]**: Luon dong bo fallback giua Frontend va Backend khi hien thi va xuat bao cao; neu FE map null sang gia tri mac dinh (vd: userType null -> "Cong dan"), BE khi export Excel phai ap dung cung fallback de tranh cot trong file bi rong.
- **[Crawler / WordPress AJAX & Cloudflare Turnstile]**: Với web truyện WordPress có Cloudflare Turnstile ở trang đọc (.html), danh sách toàn bộ chương tải siêu tốc qua AJAX 'admin-ajax.php' (action=tw_ajax, type=pagination) không bị WAF chặn; khi đọc nội dung chương động cần Playwright BrowserSession chờ Turnstile và đợi Web Worker client giải mã xong text (hết trạng thái 'Đang tải chương').

- [Regenerate / Session isolation] Resolve retry prompts from the clicked response data-turn-question within the current chatFeed, never shared promptHistory; use promptOverride to preserve drafts and reject detached rows.
- **[Tab Count vs Search Criteria]**: Cac ham count theo tab (waitingTotal, activeTotal, inactiveTotal) phai nhan day du filter tim kiem (keyword, orgId, role,...) thay vi query tong toan bo bang, de tranh lech so voi so luong ban ghi phan trang.

- [Chat loading / Runtime diagnostics] Give loading dots explicit display:block and transform/opacity keyframes; use opacity-only reduced motion. Record bounded timestamped PID/RSS/heap/exit/crash diagnostics; a stopped Goose child or disconnected SSE client does not prove the Node server crashed.

- [F5 active-turn restore] Do not discard the partial SQLite assistant response without retaining a fallback. Include a replay snapshot plus its event cursor in active-session detail, restore before attaching SSE, and resume after that cursor to avoid duplicate content.

- [External crawler failure recovery] Parse author from the smallest metadata field, never a page ancestor; rollback aborted SQL transactions before writing last_error, report chapter download progress, and stop rather than import missing chapters.

- [Diff/SSE memory bounds] Exclude build caches (.angular/.nx), mark budget-limited snapshots incomplete, never infer additions from incomplete baselines. Send diff metadata only, fetch content on demand, retain only latest diff event, bound replay bytes and slow-client queues. Back up stores and clean only while server is stopped.
- Resource Excel import: validate required reference columns and active application/menu ownership in batches; persist menu_resource links in the same transaction and test the actual template headers.

- [Self-restart continuation] Use ai-hub-web/restart.cjs for authorized self-restarts: persist session IDs/model/workspace outside the repo, detach the worker, stop only the old server and agents (never its whole tree), then resume once with a checkpoint claim. Never blindly resend the original prompt or retry ambiguous recovery requests.

- [Restart hardening] Arm fresh checkpoints only after verified shutdown; serialize workers, block new chats during handoff, fsync atomic checkpoint writes, exclude observed completions, and claim before submit. Never promise exactly-once side effects or blindly retry ambiguous continuation.
- [TTS watchdog] Media readyState and playing events do not guarantee ongoing progress: monitor currentTime throughout wanted playback, recover missing ended events, and cancel monitoring on explicit pause/stop.
- [Background TTS routing] Never expire navigation ownership with a fixed timeout: background React/router commits can lag across chapters. Acknowledge actual story/chapter identity and preserve pending engine-requested routes until the reader catches up.
- [TTS prefetch] Fetch and HTMLAudioElement may not reuse the same HTTP cache entry. Retain one bounded prefetched audio Blob, consume it directly, and revoke object URLs on replacement/stop instead of assuming cache hits.
- **[Crawler / Pixiv]**: V?i Pixiv Novel, uu tin dng tr?c ti?p REST API JSON n?i b? (/ajax/novel/series/..., /content_titles, /ajax/novel/{id}) nh? v ?n d?nh thay v d?ng Chromium headless; khi d?ch van b?n ti?ng Nh?t/Trung di >3000 k t? qua LLM c?n chia chunk theo do?n van/cu d? trnh timeout v m?t m?ch truy?n.

- [Auxiliary model] Read source excerpts inside the isolated tool to save primary-model context; enforce canonical paths, bounded ranges, HTTP abort deadlines and a per-turn call budget, not prompt-only limits.

- [Auxiliary execution] Use bounded event-driven delegation; validate exact scoped edits and source hashes before writes, run syntax checks before applying, and leave functional verification to the primary agent. Live Gemini trivial-call latency measured ~66s: fewer round trips matter more than tiny file-read optimizations.

- [Provt session expiry] Background probes must not renew idle activity; intercept 440 before business callbacks, always settle coalesced probes on failure, and preserve a server-side expiry check before accepting new activity.

- [Auxiliary streaming] Reject interrupted/truncated SSE before applying edits; measure first content separately, throttle progress, and use scoped original-line replacements to avoid echoing source. Never assume a low-thinking alias reduces upstream queue latency.

- [Deployment] Static HTML can update while Node API routes remain old. Validate JSON content type, save model preferences immediately, and verify backend activation separately from UI availability.
`r- [Restart observability] A scheduled detached worker is not a successful restart: retain child exit/output logs and require replacement HTTP readiness. Control-panel status must verify the current listener and HTTP, never trust cached/PID-file Node processes.
- [Resumed extensions] Check saved session extension names before adding auxiliary_model again via CLI; use read-only SQLite with finally-close, and skip this lookup when auxiliary support is disabled.

- [Spring Data local runtime] Preserve -parameters/-g when compiling outside Maven; explicitly annotate named repository query arguments with @Param to avoid runtime binding failures in action-history calls.

- [9Router Gemini] Verify slow models sequentially with an adequate timeout; Flash low can differ greatly from the default variant. Flash Image quota is separate from Pro; retain image metadata when adding a chat-list entry.

- JDBC numeric columns may return Integer, Long, BigDecimal or BigInteger: convert through Number.longValue(), never cast Object directly to Long; cover INT/BIGINT in authentication regression checks.

- [Headless Chromium cgroup OOM]: Chan triet de GPU process (--disable-gpu), bat --disable-dev-shm-usage va --js-flags=--max-old-space-size=256 tren VPS headless 4GB de ngan Chromium cao truyen phinh vuot MemoryMax (1.2 GiB). Luon tai tao BrowserSession sach se dinh ky va trong khoi retry thay vi dung lai session da crash.

- [Audit schema] Run one-time config-tracked audit column migration before JPA initialization; snapshot classification per event, backfill only evidence-based legacy values and preserve UNKNOWN.
- [Pixiv & External Crawling]: Khi cào tiểu thuyết ngoại văn (Pixiv Trung/Nhật), phải kết hợp bộ lọc rác regex đa tầng (loại bỏ author notes/作话, disclaimer/OOC, link Weibo/Twitter/Afdian, bookmark/like bait, thẻ markup Pixiv như jumpuri, uploadedimage) và cơ chế dịch dự phòng 2 lớp: ưu tiên AI dịch văn học mượt mà qua Gemini/9Router; nếu thiếu key hoặc quota/rate-limit thì tự động fallback sang Google Translate endpoint để đảm bảo 100% nội dung luôn được dịch sang tiếng Việt sạch sẽ.
- [AI Thinking & Gateway Timeout]: Cac model Gemini/Antigravity co hau to thinking cao (-high nhu ag/gemini-3.8-flash-high) ton nhieu thoi gian suy luan (30-45s) truoc khi tra loi. Timeout kiem tra ket noi AI tren UI can dat toi thieu 60s (dong bo voi importer/translate). Nen uu tien dung bien the -medium hoac -low (nhu ag/gemini-4-argon-medium chi mat ~2.9s) de he thong phan hoi tuc thi va tranh loi timeout tren web.
- [Shared personal Chrome] Keep one authorized autoConnect MCP upstream behind a persistent local broker; serialize tool calls, remap IDs, bound queues and never retry ambiguous browser actions. Per-call serialization is not an atomic multi-step workflow.
- [Dedicated Chrome Dev Mode] Use dedicated Chrome instance with --remote-debugging-port=9223 and isolated profile as default browser tool: eliminates repeated authorization dialogs and F12 detach crashes, keeping personal autoConnect as explicit opt-in only.

- [SSE completion] Global session_turn_completed must close the matching active chat stream even while isGenerating is true; resolve temporary session IDs first and never close another session.

- [2026-11-04] 9Router 0.5.112 synthetic response.failed omitted sequence_number, masking upstream stream_disconnected with a decoder error. Patch terminal and timeout paths, test exported module + node --check, retain backup; recheck after upgrades.

- [2026-11-04] Completion sound must also handle global session_turn_completed for background workspaces; selected session keeps its stream chime to avoid duplicate sound, including temporary session aliases.
- Local JDBC backup: serialize numeric SQL literals separately from binary/text; exclude generated columns, reject unsupported schema objects, and keep new schedulers opt-in to avoid executing legacy policies.
- Native backup streaming: drain stderr without retaining secrets, use owner-only temporary defaults files, enforce timeout even while stdout is blocked, and publish compressed archives only after successful process exit.
- **[Watchdog stream]**: server.js gim st im l?ng c?a goose.exe (c?nh bo 3 pht, t? kill sau 10 pht n?u khng c tool dang ch?y; ch?nh b?ng AI_HUB_STALL_WARN_MS / AI_HUB_STALL_KILL_MS). Timer ph?i unref() d? test vm khng treo. 
- **[Phien ket thuc nhung UI van "dang chay"]**: goose.exe co the khong thoat sau su kien `complete` (con giu pipe/treo shutdown) nen `close` khong ban; server.js nay finalize qua `exit` + watchdog 8s sau `complete` (finalizeTurn idempotent).
- **[Gemini 3.8 latency 2026-11-04]**: Do qua 9Router cho ag/gemini-3.8-flash: prompt 24K token ~2.5-3s, 204K token ~7s (ch? +2.5s/100K), nhung request g?n nhu tr?ng v?n 4-9s d?n token d?u; m?i lu?t g?i t?n n?n ~5-10s do upstream. Dn b?y l GI?M S? LU?T G?I (g?p tool call, d?c tr?n file), khng ph?i gi?m context; gi? GOOSE_CONTEXT_LIMIT=400000. Ti kho?n antigravity bo 503 ph?i xu?ng cu?i uu tin. 
- Draft lifecycle: clear all session ID/tempName aliases on send; never restore draft aliases after an asynchronous history fetch, which can resurrect sent text or overwrite newer input.
- MariaDB dump: validate native flags against the installed client (connect-timeout is not supported here); new clients may require TLS by default, so use explicit opt-in skip-ssl only for approved non-TLS/VPN environments, never automatic fallback.

- [File preview multi-type] Tach rieng /api/file-raw (ho tro HTTP Range 206 cho video/audio/pdf) va /api/file-preview; client nhung SheetJS render Excel da sheet, Mammoth render Word .docx, native iframe cho PDF/HTML, player cho media, va Markdown typography.
- [Restart worker process race] Windows Stop-Process cleans up handles asynchronously; restart-web.ps1 must not do zero-wait Get-Process check immediately after killing agent, but wait up to 3s with retry loop to avoid cancelling recovery.
- [Restart worker handle & orchestration test] System.Diagnostics.Process::GetProcessById opens handle lazily; access .Handle eagerly during prevalidation to pin Win32 Process Object, compare StartTime with CIM CreationDate, and dispose in outer finally. Test orchestration directly via isolated dependency injection instead of separate rewritten snippets.

- [DOCX preview & PDF conversion] Use docx-preview with JSZip for paginated A4 white paper rendering isolated from AI Hub dark/warm theme; Mammoth graceful fallback. Separate legacy binary .doc from OpenXML .docx. Non-blocking async server PDF converter with single-concurrency lock, sha256 mtime coalescing cache, 30s timeout, temp-dir cleanup, and honest unsupported explanation if local LibreOffice is absent.
- DOCX preview scrolling requires display:flex on the document container and min-height:0 through the bounded modal flex chain; removing hidden alone does not activate flex layout.
- [Multi-device unread sync] Dong bo so badge chua doc giua cac thiet bi qua endpoint /api/sessions/mark-read va SSE event session_read + unread_sync; thiet bi nay xem thi thiet bi kia tu dong bien mat badge tuc thi.

- [Tailscale Mobile Remote] Tach Micro Daemon 20139 doc lap (~15MB RAM) khoi server 20130; Win32 SendMessage tat man hinh <10ms; countdown 30s co abort; PWA dung Visibility API tiet kiem 100% pin dien thoai.
- [Chrome Visual Feedback & Doraemon Meme] Kích hoạt visual overlay (con trỏ chuột lướt mượt, hiệu ứng sóng nước click, meme Doraemon chong chóng tre và bóng thoại hành động) qua browser-broker evaluate_script với timeout race 350ms non-blocking, bảo toàn tuyệt đối luồng thực thi CDP chính.
- [Doraemon Living Cursor] Tu dong lat nguoi theo huong chay dx, 2 chan chay sai buoc luan phien, soi kinh lup quang hoc lap lanh khi hover/inspect, va idle loop sinh dong (chop mat, ngoe nguay duoi, an banh ran Dorayaki, vay tay).
- [Doraemon Mascot Kinematics] Co dinh tuyet doi pivot point khop vai (30,58) va (66,58) chi dung rotate quanh vai (cam dung translate lam dut khop); dung goc quay am/duong chuan xac cho tung tay om banh hoac giu kinh lup truoc mat; ket hop rotateY(180deg) 3D turning va jump-bounce running.
- [Doraemon Motion V2026.12] Soi kinh lup quay nguoi 3/4 (rotateY -46deg, rotate 18deg, tay trai giu sau lung hip, tay phai vuon kinh lup beam cyan); an banh ran chuan 1 tay phai dua len mieng gam can mam mam (rotate 178deg -> 155deg) kem tay trai xoa bung tron tria (rotate -82deg -> -100deg).
- [Doraemon 3D Mascot] GLB 3D mesh (Three.js WebGL) bi gioi han boi static unrigged mesh (khong co co tay can banh/soi kinh lup) va vuong CSP/WebGL context limit tren web ngoai; giai phap toi uu nhat la 3D Volumetric CGI Shading (Spherical Radial Gradients + Specular Highlight + Metallic Bell + Ambient Occlusion) nhe <15KB, giu nguyen 100% kinematic dong hoc va hien thi 3D noi khoi tron tria tren moi trang web.
+- [Doraemon Authentic Meme Animation] Chuyển đổi toàn diện sang bộ meme động hoạt hình gốc tuyển chọn (WebP animation Base64 nhúng trực tiếp offline): chuyển động vẽ tay từng khung hình đạt 60fps mượt mà, đầy đủ biểu cảm nhai bánh măm măm, chạy lon ton guồng chân, lắc hông hula hoop, soi kính lúp nghiêng người, loại bỏ hoàn toàn con trỏ mũi tên giả lập.

- Atoma flow: scope every request by cameraId; zero-only probes cannot prove filtering. Use UTC query times and overwrite unique area/month snapshots to avoid offset encoding and repeat-count errors.

- CameraAI incidents: use vendor incidentId as durable identity, share a transactional paginated-ingestion checkpoint across indicator jobs, and project by event month/functionType; never turn invalid dates/API failures into current-time events or zero totals.

- Preserve IOC business schemas: keep vendor IDs, checkpoints, area breakdowns and owned target-row links in integration sidecar tables; migrations being allowed is not permission to extend indicator-table columns.
- [File Path Recognition & Dotfiles] Nhan dien duong dan tap tin (isLocalFilePath) phai ho tro ca dang dotfiles dung rieng (.env, .gitignore) hoac trong thu muc con (cas-overlay/.env); tren Windows Node.js path.extname('.env') tra ve rong nen phai xac dinh ca baseName.startsWith('.') de mo bang Notepad thay vi de cmd start loi.

- [Browser cursor] MCP evaluate_script requires a callable function; args resolve to DOM elements, not UID attributes. Escape nested script newlines and user text; regression tests must compile the generated function, not just inspect strings.

- [Browser overlays] AI cursor feedback must follow tool targets, never human mousemove. Hide overlays/ripples before captures, suppress them throughout screencasts, and use finite idle timers instead of permanent intervals. Reload pages to clear legacy anonymous listeners.
\n- [2026-11-05] Account reports: skip role/department GROUP_CONCAT joins for summary/top-user queries; use bounded AJAX timeout and always clear progress on failure/cancellation.
- [2026-11-05] Report diagnosis: browser timeout does not prove SQL cause; compare bounded date ranges, then inspect live indexes/EXPLAIN. Legacy action_history.USER_ID is MEDIUMTEXT: normalize derived join keys to the numeric users key.

- [Remote push] Send Vietnamese/emoji ntfy titles using JSON publish, not HTTP headers (ByteString); report provider acknowledgement separately from device delivery.
- [External Story Importer] Prompt dich tieu de phai rang buoc 1 dong duy nhat va co parser boc tach tieu de sach khi LLM tra ve nhieu phuong an/loi chao; khi re-import nguon ngoai bo (Pixiv/truyen khac) da co source_url/story_id trong DB, phai dong bo tieu de va lam sach chuong cu de tranh dung do unique constraint stories_source_url_key va conflict diff.
- [List Search Optimization] Khi tim kiem text o cac danh sach/kho truyen: tat trigram similarity doi voi tu khoa ngan (< 4 ky tu) de tranh over-matching voi cac tu tieng Viet pho bien; tang nguong word_similarity len > 0.55; phan tang CASE WHEN (chinh xac -> tien to -> chua chuoi con) de giu thu tu uu tien ngay ca khi sort theo ngay cap nhat; chi tim tren truong URL khi tu khoa thuc su chua http/domain/slash.
- [External Story Streaming Persistence & Schema Constraints] Bảng chapters không có updated_at và origin có ràng buộc CHECK ('crawl', 'import'); stories.title_source là 'ai_generated'. Lưu và commit trực tiếp từng chương khi tải/dịch xong (fetch_status='done') kết hợp tạo import_items ngay từ đầu giúp độc giả và admin đọc được ngay từng chương mà không phải chờ cả bộ truyện.
- [2026-11-05] Spring Boot + JSP/Legacy DAOs: khong duoc tat open-in-view (phai de true) vi cac DAO/controller dung EntityManager ngoai transaction va load lazy collection se gay 'No transactional EntityManager available' va 'LazyInitializationException'.
- [JavaMail SMTP Speed]: Set `mail.smtp.quitwait=false`, enable `java.net.preferIPv4Stack=true`, and reuse a singleton `JavaMailSenderImpl` / cached SMTP `Transport` to cut synchronous OTP email latency while preserving UI countdown validity.
- [SMTP & SQL Pagination Optimization]: Prefer port 465 implicit SSL and bounded batch/parallel delivery for multi-recipient mail; split count queries from heavy log joins and defer role/department enrichment to the current page slice.
- [Spring Boot 2.0 on JDK 21]: Keep CGLIB `--add-opens` (`java.base/java.lang,java.util,java.lang.reflect,java.text`) and JNDI/LDAP `--add-exports` in container runtime flags separately from `JAVA_OPTS`; smoke-test the built image before rollout.
- [Legacy JSP in Boot Executable JAR]: Run extracted classes/libs for JSP/JSTL/Tiles compatibility, preserve root `META-INF` (`persistence.xml`, `spring.factories`), and isolate management `ManagementContextConfiguration` outside main component scan.
- [Export & Streaming Safety]: Enforce server-side strict dates and bounded SQL `LIMIT` before materializing rows; use ordered JDBC cursors with `fetchSize`/query timeout and SXSSF compressed temp files, deleting temp files on failure or disconnect.
- [Distributed Lease Migration]: Never mix legacy `GET_LOCK` workers with row-lease workers; fence staging and publication by owner token under row lock and heartbeat via short connections.
- [Audit & Disk Log Switches]: Keep DB audit intact while sharing one validated writer/retention directory; route disk appenders lazily after env initialization and verify unchanged file sizes when file logging is disabled.
- [Service Assignment Lookup]: Query the same active service registry table used by the UI picker rather than legacy tables; batch `IN` lookups, preserve selection order, and tolerate missing IDs.
- [AI Translation & Systemd Limits]: Validate CJK/safety fallbacks per chunk instead of discarding whole multi-chunk translations; bind systemd maintenance units to a fixed non-root app user and inspect `/run/systemd/system.control/` runtime drop-ins when `MemoryMax` diverges.
- [Auth Success Handler Audit]: Treat missing `SavedRequest` as a valid default-redirect login rather than authentication failure; render configured regex service patterns as escaped text instead of URI host parsing.
- [Responsive Tool & Browser Cards]: Never give a short label `flex-shrink:1; overflow-wrap:anywhere` beside a long `truncate` JSON sibling (flex-basis crushes the label into a vertical column); keep action labels `shrink-0 whitespace-nowrap`, summarize Chrome args cleanly, and use `container-type: inline-size` (`@container`) so split-screen desktop panes adapt like mobile.

- [Heavy session history]: Page SQLite rows by stable message id; send tool-output previews with on-demand original retrieval, and hydrate collapsed card bodies only on expansion. Guard async history work by view version to avoid cross-session UI updates.
- [2026-11-07] Next/font Google CSS parser can fail on extensionless font URLs; vendor full licensed fonts via next/font/local, not overlapping subset sources with identical weight. Re-run build before typecheck to regenerate stale .next/types.

- [Chat Markdown] Escape raw HTML tokens before inserting model/tool summaries into UI templates; unmatched JSX/HTML can close accordion wrappers. Preserve custom code/link renderers and test collapsed DOM containment.
- [2026-11-07] Startup timing: repeat identical runtime/options before diagnosing a regression; record profiled starts separately. JFR thresholded socket samples are not total network wait, and classpath I/O samples do not prove antivirus causation.

- [Session routing] Disable global auto-reconnect before initial workspace/API loading: it can race URL restoration and replace the requested route with another running session. Reconnect only the explicitly selected session.

- [History model labels] Render assistant history from metadata.inference.requestedModel, never currentSelectedModel; keep differing models separate and show unknown when provenance is missing.
- [TTS Reader Chapter Navigation]: Continuous audio playback across chapters must switch audio session with switchChapter() without destroying HTMLAudioElement to preserve mobile autoplay permissions; provide scrollIntoView center focus.
- [Session history isolation] New-chat transitions must abort history requests, clear pagination/conversation caches, and version-guard async load-more continuations to prevent previous-session messages leaking into a new view.

- SSE recovery: never treat failed status fetch or EventSource.CLOSED as task completion; retry with last event ID, coalesce visibility/online checks, and clean up recovery listeners.
- [Pixiv AI Translation & TTS Segment Tracking]: Always include explicit translation instructions inside `contents` (not only `system_instruction`, which LLM gateways may drop), avoid generic story dialogue (`"tôi không thể"`) in AI refusal regexes, validate translated chunk length/line ratios, expand source `(省略...)` notes into narrative transitions, and track `curSegment = { start, end }` in TTS so word-sync mutations of `cur.idx` never cause `advanceNext()` to skip paragraphs.

- [Unread sync] Visible session completions and reconnect unread_sync must acknowledge mark-read on the server, not only clear localStorage; otherwise switching sessions restores stale unread badges.
- **[PostgreSQL Correlated Subqueries & InitPlan]**: Tránh dùng nhiều correlated subqueries lặp trên mỗi dòng hoặc `EXISTS (SELECT 1 FROM genres gn WHERE ... AND gn.name = ANY(s.genres))` (khiến PG quét bảng `genres` trên từng dòng `stories`); hãy gộp thành 1 `LEFT JOIN LATERAL` đi kèm covering partial index + `VACUUM ANALYZE` để đạt `Heap Fetches: 0`, và dùng toán tử giao mảng `s.genres && ARRAY(SELECT gn.name::text FROM genres ...)` để PG thực thi `InitPlan` chỉ 1 lần duy nhất cho toàn truy vấn.

- [Browser MCP] Keep initialize/tools-list browser-free; ensure Chrome only inside queued tools/call before visual feedback. Version the broker pipe when replacing persistent daemon behavior.

- [Sidebar persistence] Restore collapsed sidebar/disclosure state immediately beside its markup, before main-app initialization; keep tests compatible with multiple script blocks and nested details.

- [2026-11-09] Antigravity timeout: inspect live fetchAvailableModels quota per connection; active OAuth does not imply available model quota. Mixed account quotas do not prove pool exhaustion or explain timeout without selected-connection/retry evidence.

- [2026-11-09] Argon diagnosis: identical upstream requests succeeded on healthy accounts (5-7s), timed out on priority account (180s), and returned 429 QUOTA_EXHAUSTED on another. 9Router defaults to fill-first and quota cache skips only <=0; near-zero quota and silent upstream stalls can trap routing before healthy-account fallback.

- [2026-11-09] Argon restored without restart using authenticated 9Router provider PUT API to prioritize verified healthy connections; preserve original priorities in runtime backup. Validate both streaming text (200, 5-6s) and tool_calls (200, 5.6s); priority change is mitigation, not automatic timeout/failover repair.

- [K8s/KHO 504] Distinguish gateway 504 from upstream ConnectTimeoutException using manual request stack traces; kubectl logs --tail=-1 only returns retained current logs, not rotated lifetime logs. Record RBAC limits and compare Kubernetes ICT timestamps with Java UTC timestamps.

- [NLNB periods] bc_nlnb provides both YYYY-MM and YYYY-Qn. Persist by year+quarter+metric; prefer explicit quarterly reports over monthly aggregation to avoid double counting and never update a quarter using year-only lookup.
- [Chat Compaction Question Header]: Khi lịch sử chat có Conversation Summary, luôn trích xuất câu hỏi từ replay prompt hoặc User Intent để gán cho internal/subagent cards, hiển thị header "Đoạn chat của câu hỏi:" trên thẻ và tự động chèn user message ở trên nếu tin nhắn gốc bị phân trang cắt mất.
- Menu MFA: update GlobalWebBindingAdvice allowlists with new form fields; consume OTP atomically in Redis and send AJAX challenges to the menu landing URL, never replay POST.
- MariaDB menu MFA: UNION of menu.URL and permissions.API_PATH can fail with error 1271 on mixed collations even with zero result rows; select separate columns through LEFT JOIN and deduplicate routes in Java.
- SMTP: leave optional TLS env defaults blank and resolve by port in Java (465 implicit SSL, 587 required STARTTLS); use smtp Transport so mail.smtp TLS and certificate-validation properties apply consistently.

- [Paginated question context / scratch isolation] Tool-response rows can push the actual user question outside a 60-row page; attach the preceding visible question as boundary metadata without changing pagination cursors. Use owned workspace/session/turn scratch directories and clean only after child close; never sweep untracked project files.
- **[jsTree / Programmatic Select & Dropdown]**: Khi khởi tạo hoặc sync cây jsTree có pre-selection bằng code (tree.check_node / tree.uncheck_all), phải dùng cờ chặn (syncing = true/false) để bỏ qua listener check_node / uncheck_node, tránh việc event listener đóng dropdown hoặc ghi đè dữ liệu do nhầm tưởng người dùng thao tác.
- [Hibernate StaleStateException & CreationTimestamp]: Luon khai bao @CreationTimestamp/@UpdateTimestamp tren cac entity datetime(6) tranh Hibernate gui explicit NULL; voi cac bang co UK (ngay, ma_linh_vuc, loai_danh_gia), truy van JPA bat buoc loc dung loai_danh_gia va ngay IS NULL de tranh xung dot entity gay StaleStateException.
- [TTS / Mobile Audio Interruption]: Đặt navigator.audioSession.type="playback" (kích hoạt ducking tin nhắn/chuông) + theo dõi AudioContext.state === "interrupted" (phát hiện cuộc gọi thoại): tự động dừng ngay lập tức khi gọi điện và auto-resume sau tiếng chuông thông báo mà không làm gián đoạn câu chuyện.
- [TTS / Chapter Switch & Continuous Audio]: Khi chuyển chương, không gọi pause() trước khi dữ liệu chương mới sẵn sàng (tránh mất Active Audio Session gây NotAllowedError chặn autoplay); không gọi sync audio trong render phase gây race condition; nạp trước chương kế từ giữa chương để chuyển mượt 0ms.
- [TTS / Vietnamese Pronunciation Lexicon]: Microsoft Edge Neural TTS (vi-VN-HoaiMy/NamMinh) bi loi G2P voi tu van uy bo dau kieu cu tren u (nhu chuy, chuy thu bi doc tach thanh chu y, chu y thu). Chuan hoa sang dau thanh tren am chinh y (chuy, chuy thu) bang normalizeTtsPronunciation() truoc khi truyen vao TTS de phat am dung 1 am tiet lien mach ma van bao toan do dai chuoi va casing.

- Overview report: keep department names intact in form values; use CSS ellipsis and content-aware wrapping for filters/cards instead of canvas truncation and fixed widths.
- [DisplayTableTag & RowNum Pagination]: Trong custom DisplayTableTag, voi PaginatedList (backend da phan trang SQL), bien tableId_rowNum phai la rowIndex (1..pageSize tren trang hien tai) vi cac JSP da tinh STT bang ${pageIndex * pageSize + rowNum}; chi tinh globalRowNum cho source Collection (phan trang in-memory).

- ProVT restart after Java changes: stop the running JAR first on Windows to release its file lock, package with JDK 21, run explicit main-based checks, verify class bytes in BOOT-INF/classes, then start and check HTTP/logs; restart alone does not deploy target/classes.
- Hibernate native queries returning entities must expose physical @Column labels, not camelCase property aliases; PASSWORD_HISTORY alias mismatch broke password changes and marked the transaction rollback-only.

- Live terminal logs: pause polling in hidden tabs; cancel requests/timers on close or session switch; coalesce concurrent reads; use file version checks before reading a bounded tail and back off when unchanged.
- Live log path resolution: resolve literal Join-Path $env:TEMP names against the session scratch directory, never server TEMP; follow the latest existing stage log without executing shell expressions or rerunning commands.
- Spring Boot 3 management child-context configuration uses META-INF/spring/org.springframework.boot.actuate.autoconfigure.web.ManagementContextConfiguration.imports, not the legacy spring.factories entry; verify registration discovery, not only compilation.

- ProVT JSP local: executable JAR may compile JSP yet fail loading layout_jsp; normal target/classes + extracted BOOT-INF/lib classpath restores rendering. On this Windows host, avoid relocating Spring classes/resources under percent-containing scratch paths (persistence-unit scanning fails). Verify authenticated HTML, not just startup/302.

- ProVT regression: literal percent in java.io.tmpdir also breaks Jasper generated tag resolution (listHeading_tag/dateChooser_tag); subst alias to same scratch + -Djava.io.tmpdir fixes local runtime. Check AJAX and server exceptions: committed HTML can remain HTTP 200 despite JSP failures.

- MANDATORY regression after shared UI/JSP/security/runtime changes: never accept page HTTP 200 or startup as success. Open affected list screens in browser, wait for AJAX, verify rows or legitimate empty state, test search/filter/pagination, inspect XHR/fetch status AND response body, console and backend logs. Check shared tags/layout and related screens. Fix failures before reporting completion; explicitly list untested workflows.

- Long-lived local apps must not depend on session scratch for generated JSP classes, jars or runtime temp; cleanup causes repeated list AJAX failures later. Keep REQUIRED runtime under ignored target/local-runtime, disposable diagnosis in scratch. Retest after restart and later turns, not only immediately after warmup.

- Scratch paths: Node does not expand Windows environment placeholders automatically; expand configured roots, reject unresolved percent paths, and use an absolute launcher root to avoid Jasper failures and accidental workspace directories.
\n- [Menu MFA popup] Check server challenge before showing dialog to avoid flashing on unprotected menus; intercept homepage cards as well as sidebar/header and bump JSP script cache version, then verify with a real authenticated session.
- [MFA CSS] Global [aria-live=polite] uses position:fixed; scope position:static/inset:auto/z-index:auto for inline accessible dialog errors and verify actual bounding boxes.
- [MFA resend] Return Redis retryAfter and disable resend during cooldown instead of silently swallowing rejection; scope the existing spinner inside the dialog so background resetProgress cannot hide an active send.

- Oracle client copy: python-oracledb thin cannot fetch named TIMESTAMP(p) WITH TIME ZONE regions (DPY-3022); detect precision-bearing type names and transfer explicit TO_CHAR/TO_TIMESTAMP_TZ FF9 TZR, with per-table commit/count checkpoints for safe resume.
- [AI Hub UI] Render structured `thinking` blocks directly into `.ai-process-group` without calling `moveActiveTextToProcessGroup` (trailing thinking after `text` must never pull the final answer into the collapsed process group), and read TTS only from direct `.markdown-body` result blocks outside `.ai-process-group`.
- [AI Hub Stream & Think Recovery] Ignore `think` tags inside markdown code/fences, rescue unsigned trailing `thinking` continuations when upstream cuts off `text` mid-clause, flush trailing `stdout` buffer on EOF, and keep frontend `completeTimer` (9500ms) longer than `server.js` `GOOSE HANG` finalize (8000ms) so `finish` is never raced.

- Docker29/containerd2.4 canary: containerd config v4 uses full CRI plugin URIs, not legacy cri; validate generated TOML before service start, relocate both Docker and containerd stores, and mask auto-start until mount guards/config are ready.

- Redis image selection: verify official-image build commit and test the exact pinned image on real CPUs; no AVX2 does not by itself prove Redis 8 incompatibility, and startup/core tests do not cover every optional module path.

- Redis Cluster fault tests: always restart the stopped primary in finally, verify it rejoins, then restore one-primary-per-host placement; promotion alone can leave two primaries on one host. Disable PTY echo and canonical mode before sending long private JSON payloads.
- [Canary API routing] static gRPC targets can retain obsolete container IPs after recreation; use dns:/// service targets and verify from caller network namespace. URL-based HMAC must include the exact external tunnel origin; HTTP403 alone does not prove missing user grants.
- [Local bridge to host Redis] Docker bridge traffic to Redis on the same host reaches INPUT without remote-host masquerade; host-IP allowlists can drop it. Permit only the application bridge interface/subnet to TLS client ports, keep bus rules/mTLS/ACL intact, and verify every health check from both FE hosts.
- [2026-11-16] Removing gRPC domain code requires pruning proto, bean/stub factory wiring and shared DTOs together; clean-package first to eliminate stale generated classes, then inspect rebuilt JAR and run tests.

- ATTT evidence: verify deployed UI, effective transport and aggregate password schemes; local PBKDF2 code does not prove legacy accounts migrated, and ignored certificate errors do not prove trusted HTTPS.
- Menu MFA: return required=false before challenge permission checks when no account-enabled method applies; failed preflight must navigate through server enforcement, not display an empty OTP dialog.
- Profile application lists must filter user_service_access.STATUS=1, not only registered service status; removed links otherwise look active while account edit correctly hides them.
- VNeID authorization by IDENTITY_CARD must filter users.STATUS=1 for both service links and LDAP exemptions; revoked accounts retain the same PID and old active links, otherwise replacement accounts inherit revoked permissions.

- Map camera visibility: verify the registered micro-app name/entry (operation-map vs operations-map); VMS cameras without catalog types need matching sidebar and marker type registration.

- **[Angular @ui-vts/ng-vts Date/Month/Year Picker]**: `VtsPickerComponent.onInputChange` không emit giá trị vào `FormControl` khi gõ tay mà chưa bấm `Enter`, đồng thời `onClickOutside`/`updateInputValue` sẽ tự xóa chuỗi không hợp lệ nếu `controlContainer.pristine` là `true`; cần bật `[vtsKeepInvalidInput]="true"`, `markAsDirty()` ngay trên sự kiện `input` (capture phase), khôi phục raw text khi blur/click ngoài và đồng bộ/validate trực tiếp trước khi submit.
- **[Thymeleaf / SpringEL Boolean Or]**: Trong bi?u th?c `${a or b}` c?a Thymeleaf (SpringEL `OpOr`), n?u ton h?ng c th? `null` th b?t bu?c b?c Elvis `{(a ?: false) or (b ?: false)}` d? trnh l?i `SpelEvaluationException: EL1001E: cannot convert from null to boolean` lm tr?ng trang khi render.

- Atoma incidents: API may return Xarac instead of XaRac; normalize known functionType values case-insensitively before filtering, and compare raw API counts with ingested counts.

- [Windows PC file open]: Avoid cmd /c start with windowsVerbatimArguments for document paths; use encoded PowerShell Invoke-Item -LiteralPath and await launch errors before reporting success.

- [API authorization / gateway] Verify actual backend requestURI in denial logs before setting contextPath: gateway may strip /operation; wildcard roles cannot fix a mismatched path. Backup DB configuration and increment version for reload/rollback.

- [9Router catalog audit] Catalog membership and HTTP 200 do not prove availability: verify text plus streaming tool calls; retired Claude may return a deprecation message with 200. Preserve explicit Flash High IDs in auxiliary requests.

- [9Router unlisted aliases] Hydrogen low/medium/high can work even when absent from /v1/models. Probe previously supported IDs separately; a single timeout is inconclusive, not proof a model was removed.

- [Dashboard monetary units] Check card unit and SQL scaling before changing demo amounts: VND values labeled billion VND must be divided by 1e9 exactly once in SQL or UI, preserving raw database amounts.
- Notification forms: preserve required-key/status data attributes in DOMPurify ADD_ATTR; share backend rules with UI, validate server-side, and encode recipient display names as UTF-8 InternetAddress.
- JSP inline JavaScript: Jasper can consume backslash-dollar escaping and break regex literals. Use character classes [$] and [{] or external JS; test rendered output, not only raw JSP source.

- Angular select: getters used by ngFor must preserve option array/object identities; recreating options each change-detection cycle can cause repeated select rebuilds and UI lag. Scope custom-height arrow/clear alignment fixes to the affected screen.

- When unifying signing places with the country catalog, align FE options, BE validation/export joins, and deletion guards; preserve legacy references without silently remapping IDs.

- Signing places remain an editable type-58 catalog with Other; country synchronization must add missing entries without replacing catalog IDs or overwriting custom places.

- Project direct activities need their own program FK/collection and additive migration, not synthetic components; keep annual-plan end-date rules isolated when enforcing project TKCT.
- Catalog repair: inspect references by catalog type, back up before Oracle DML, split itineraries only in multi-value relations, preserve ambiguous singular values; use named binds for repeated Oracle placeholders.
- [Project attachments] Distinguish omitted attachment fields (preserve legacy clients) from an explicit empty list (soft-deactivate all files); cover both cases with regression tests.
- [Responsive form gutters] When Bootstrap row labels stack below their col-* breakpoint, retain the same 15px gutter as input wrappers; only left-align below the effective breakpoint and preserve smaller explicit grid classes. Verify text edges via getBoundingClientRect plus computed padding.

- [MySQL recovery] Persist protected dump/row manifests before model recovery; verify empty-string Jedis AUTH against nopass Redis and hold Redis cutover on failure; never repeat a completed import blindly.
- UC25: Verify gateway Path routing with authenticated live calls when adding controller prefixes; category tests do not detect missing gateway routes.

- [TKCT access control] Never grant internal-data visibility from client isSuperAdmin flags; resolve roles from authenticated server context and regression-test forged flags.

- [Oracle sponsor migration] CATEGORY label column is CATEGORY_NAME; normalize mixed VARCHAR2/NVARCHAR2 backfill expressions with TO_NCHAR to avoid ORA-12704, retaining legacy IDs for rolling compatibility.
- **[PostgreSQL Worker Least-Privilege & Savepoint]**: Mọi câu lệnh UPDATE phụ/tùy chọn trên worker (như cập nhật `storage_profiles.used_bytes`) có thể bị từ chối quyền (`InsufficientPrivilege`) bắt buộc phải bọc trong `with conn.transaction():` (SAVEPOINT) để không làm abort toàn bộ transaction PostgreSQL đang chạy (`InFailedSqlTransaction`).
- **[PostgreSQL Prepared Statement & IndeterminateDatatype]**: Trong `psycopg` `executemany` (pipeline mode), tuyệt đối không viết `%s IS NOT NULL` trần không cast kiểu (PostgreSQL sẽ báo `IndeterminateDatatype: could not determine data type of parameter`); luôn ép kiểu rõ ràng như `COALESCE(%s::text, col)`, và gọi `conn.rollback()` ở đầu khối `except` trước khi ghi trạng thái lỗi vào DB.

- Background AI: return 202 plus owner-scoped job ID before invoking AI; use atomic TTL leases, sequential polling cleanup, stale-job timeout and explicit result application to avoid overwriting manual edits.

- AI background jobs need an owner-scoped latest-job pointer and reload recovery; reserve daily usage before provider fetch, never count polling as AI calls.

- A short AI connectivity test does not validate long structured generation: align provider timeout/job lease/poll deadline, reject truncated or empty output, and preserve safe error diagnostics.

- NUMERIC(8,2) chapter numbers cannot use +1000000 temporary offsets; allocate unused in-range values and batch two-phase updates, validating shift collisions before writing.

- [TaleVerse importer] Chuỗi mã match_reason phải khớp giới hạn VARCHAR(20); thêm regression test kiểm tra các reason hằng trước khi worker ghi DB.

- [AI Hub / 9Router Rate-Limit Resilience] Tránh bắn liên tiếp nhiều tool call nhỏ cách nhau < 1s trên nhánh Kiro (`429 reset after 1s`); dùng proxy `/v1/*` điều tiết nhịp (anti-burst pacing) kết hợp auto-retry HTTP và auto-resume tiến trình `goose` khi gặp lỗi `429/503` tạm thời.
- **[User Preview Screenshots]**: Khi chụp ảnh màn hình/UI gửi người dùng xem, lưu vào `D:\ai-hub\ai-hub-data\previews\` (không để rác trong thư mục dự án), hiển thị qua `/api/file-raw?path=...` để xem được trên cả điện thoại, và luôn bật `SetProcessDPIAware()` rồi chụp toàn màn hình (`Screen.FromPoint`) hoặc crop đúng trọn khung cửa sổ (tránh cắt lệch do DPI/đa màn hình).
- **[Windows Scratch Cleanup]**: Khi `fs.rm(dir, { recursive: true })` gặp file bị khóa trên Windows, `.ai-hub-owned` thường bị xóa trước khiến các lần retry sau bỏ qua thư mục UUID còn dở; cần xóa các file con trước rồi mới xóa `.ai-hub-owned`, kết hợp quét dọn (`sweepStaleScratch`) các thư mục UUID cũ khi khởi động server.
- **[Node script sửa file hàng loạt trên Windows]**: Khi tìm-thay chuỗi nhiều dòng, chuẩn hóa `\n` theo EOL thực của file (CRLF) trước `includes/replace`, nếu không bước sửa sẽ "not found" và script dừng giữa chừng, để lại thay đổi dở dang.
- **[Kiro 0-Param Tool Call Drop (`kr/*`)]**: Khi gửi tool schema có `parameters.properties: {}` (như `chrome_devtools__list_pages`, `apps__list_apps`) lên `kr/*` qua 9Router, Kiro cắt stream ngay trước `tool_call` (trả về thinking-only, text-only hoặc stream rỗng 0 bytes); xử lý bằng cách tự chèn `reason: { type: "string" }` (`required: ["reason"]`) trong `normalizeEmptyParamToolsForKiro` tại proxy `/v1/*` (`ai-hub-web/transient-retry.cjs`).
- **[Phân trang lịch sử chat]** Mỗi lần cuộn lên chỉ nạp 60 message thô, mà các tool call gộp lại nên chỉ ra ~2 lượt hiển thị, trông như "chỉ load được 1 đoạn". Fix: gom nhiều trang (limit 100) tới khi đủ ~10 lượt; modal "Toàn bộ cuộc trò chuyện" phải tải đủ mọi trang rồi mới render. Không dùng cmd echo để ghi tiếng Việt vào file (mất dấu), dùng Node/UTF-8.

- Job/source visibility: enforce group/adult labels before a story exists, then linked-story access; apply identical SQL scope to lists, counts, badges, logs and direct-ID actions.

- Select2: decorate only .select2-dropdown, not the zero-size positioning wrapper; geometry tests must assert nonzero width and keyboard tests must focus the tested control.
- **[Typography & Web Fonts Tiếng Việt]**: Tuyệt đối không tách font tiếng Việt thành 3 file `unicode-range` (`latin`, `latin-ext`, `vietnamese`) và không bật `cv11` (single-story `ɑ`) của Inter hay dùng Plus Jakarta Sans cho tiêu đề tiếng Việt; việc tách file làm đứt gãy bảng Kerning (`GPOS`) giữa chữ không dấu và chữ có dấu trong cùng một từ. Luôn đóng gói 1 file `.woff2` nguyên khối duy nhất chứa trọn bộ `ASCII + Latin-1 + Vietnamese` kèm bảng `GPOS` và nạp qua `next/font/local`.
- Long-lived local Java services must override TEMP/TMP/TMPDIR and java.io.tmpdir to a persistent per-module runtime directory; AI-session scratch cleanup otherwise deletes Tomcat compiled JSP classes and causes ClassNotFoundException.

- [MariaDB live migration] Use a matching server version for newer collations; validate target counts against a single-transaction dump, not a changing live source. mariadb-dump does not accept the client connect-timeout option.

- [MariaDB lower_case_table_names] Chuyen 0 -> 1 bang dump/import vao datadir khoi tao voi gia tri 1; chan TCP khi snapshot (root co the vuot read_only), giu datadir cu va doi chieu COUNT/checksum/auth truoc khi mo lai ket noi.

- jsTree 3.3 uses triggerHandler, so document-delegated lifecycle listeners do not run; decorate instances at creation and sync direct redraw/selection paths, preserving separate checked/selected contracts.

- Dirty-form navigation: register unsaved-change capture guards before MFA preflight; stopImmediatePropagation plus async location.assign otherwise skips the system confirm modal and falls through to native beforeunload.

- Global Select2 enhancement must exclude .ui-datepicker month/year selectors before initialization; converting transient calendar selects overlays the day grid on first open.
- Clear buttons in flex picker action rows must override both generic absolute button positioning and SVG centering; verify button containment and SVG center with live DOM rectangles.
- Self-profile access: bypass menu authorization only after authentication, for exact GET /sys-users-info/{authenticatedId}; keep other-user reads and all writes on normal authorization. Test method/path/ID negatives; persist UAT class hotfix mounts in Compose and remove them when deploying the rebuilt image.

- [Model verification] Router /v1/models is discovery only: validate SSE tool arguments and tool-result round-trip; HTTP 200 may contain retirement text or empty image output. Retry 429 serially; a short [1m] probe does not verify full context capacity.

- [Embedded PTY / Windows] Use raw cmd /d /s /c quoting and ConPTY DLL for node-pty; test live output before exit, reconnect without rerun, cancellation and per-session capabilities.
- [xterm rendering] Exclude xterm descendants from global font rules so rendered glyphs inherit the same monospace font used to measure terminal cells.
- [Goose vision catalog] Goose name_builder only strips -(low|medium|high|xhigh) for o* and gpt-5/6; sync variant aliases (gemini-*-low/medium/high/xhigh, claude-*-low/medium/high, [1m], thinking/agentic) into %APPDATA%/Block/goose/data/model_catalog/models_dev_api.json with image modality so read_image is not omitted.
- [Session queue aliases] Never pass human-readable display titles (s.name / detail.name) into getSessionQueueAliases; multiple sessions sharing the same opening title will steal each other's queue during GET /api/sessions polling.
- **[Tale-Verse CI]** Khi đổi hành vi nghiệp vụ (vd importer tự tạo truyện thay vì unresolved) phải sửa đồng bộ test Python + Node smoke; test ghi SQL thô vào bảng có TTL cache phải gọi hàm invalidate cache; repo private thì đọc CI qua `git credential fill` + GitHub API (không in token).

- **[Dashboard responsive]** Angular 14 may leave selectors inside @container unscoped: namespace them and measure the rendered grid. Remove inherited aspect-ratio from nested ApexCharts hosts with explicit height; test SVG bounds with sidebar open and real data.
- [9Router quota routing] Verify package and bundle hashes, test the real quota reader and credential selector without generation, then restart only the gateway with the original bundle ready for rollback.

- **[xterm.js v6 mobile touch scroll]** `@xterm/xterm@6.0.0` `SmoothScrollableElement` chỉ lắng nghe `wheel` và không gắn `Gesture.addTarget()` cho `touchmove`; cần tự xử lý `touchstart`/`touchmove`/`touchend` (kèm quán tính + `touch-action: none`) gọi `term.scrollLines()` và tạm tắt auto-scroll khi người dùng vuốt lên.
- **[JMeter result safety]** Load save-service properties at startup (`-q`); changing them in a setup thread can be too late and leak ticket-bearing URLs to JTL.

- Oracle overlay on Kubernetes: preserve the live base Spring profile (e.g. dev,oracle) to keep required non-database config; validate readinessState,db over HTTP instead of relying on an open TCP port.
- **[JMeter sessions]** Remove entries from CookieManager individually when resetting a live thread; clear() also resets config and can prevent later Set-Cookie handling.
- Oracle native SQL: parse SQL against the target schema with positional bind placeholders before deployment; this catches MariaDB-only syntax without executing DML.
- **[JMeter transaction timing]** Keep pacing and cleanup as sibling actions outside the Transaction Controller; verify a skipped dependent step still leaves the transaction failed through its prerequisite assertion.

- When removing an unused Spring integration, rebuild shared Maven SNAPSHOTs and inspect BOOT-INF/lib to catch leftover transitive clients and stale local artifacts.

- Security hardening: preserve real SVG sprite IDs in regression tests; for versioned SQL restores, test values emitted by the backup writer against JDBC parameter binding.

- **Dependency remediation:** Align gRPC, protoc and protobuf versions; use StatusProto trailers rather than a transitive Lite utility, and rescan the packaged images without filtering unfixed CVEs.

- **Spring Boot 4 migration:** A successful package is not a startup test: align Netty and Tomcat with the Boot BOM and verify Jackson 2 bean compatibility in an isolated runtime.

- **Gateway on Boot 4:** Keep the Reactor Netty starter for Gateway client auto-configuration; exclude only the Netty reactive server auto-configuration to retain Tomcat.

- **Spring Boot 4 runtime:** A Gson JAR alone no longer supplies the injectable Gson bean; include the Boot-managed spring-boot-gson module and verify startup with the deployment profile.

- **Spring Cloud Gateway:** Pass the new exchange returned by mutate().request(...).build() downstream; discarding it can drop identity headers and leave permission menus empty.

- **Oracle list endpoints:** Smoke-test authenticated HTTP with real frontend pagination and sort, including secondary count queries; JPQL requires entity properties (createdDate), and Oracle native CONCAT accepts only two arguments.

- Production ID hotfix: compare the actual running JAR on every node, including bind mounts; verify its hash and health after each restart before continuing.
- Boot 4 VBPL: parse raw HTTP bytes with Jackson 2 when downstream APIs use its tree types; check Surefire counts because testFailureIgnore can mask regressions.
- Hibernate 7 + Oracle ojdbc8: set `hibernate.type.preferred_boolean_jdbc_type=INTEGER` via `SPRING_APPLICATION_JSON` (not underscore env vars, which Spring converts to dots, and not `NUMERIC`, which breaks `BooleanJavaType.unwrap` to `BigDecimal`).
- **goose CLI args (2026-12-04):** Truyen `--text=${prompt}` / `--system=${...}` thay vi tach 2 arg; prompt bat dau bang "- " bi clap hieu la flag -> "unexpected argument '- '" exit 2, de bi nham la loi 429/provider.

- [2026-12-04] 9Router cc/claude: prompt cache hoạt động trên VPS (usageHistory.tokens có cached_tokens) nhưng usage trả về client không kèm cached_tokens, nên goose ghi cache 0% và ước tính chi phí quá cao; promptTokens của 9Router đã gồm phần cache read. Đối chiếu usageHistory trên VPS trước khi kết luận về input/cache.
- **JMeter multipart KPI:** Keep upload in its own transaction; assert HTTP and application success, capture result.path, and gate persistence on upload success. A backend MinIO connect timeout after valid multipart is not a JMeter error.
- **Kiro handoff summary:** Model hardcode `kr/claude-sonnet-5.5` khong co trong /v1/models cua 9Router (luon 429- nen nut "Tom tat va chuyen phien" luon loi; dung model co that + fallback va tra `detail` loi ve UI.


- **Webpack 4 on Windows:** A listening dev-server may still return 404 if NoEmitOnErrors suppresses index.html; verify locked copied assets and request SPA routes with Accept: text/html.

- **UC14:** Distinguish proxy failure from an empty candidate response; verify periods with calculateIfMissing=false to avoid triggering fee generation during diagnostics.
- **ai-remote model 401 api.openai.com (2026-12-05):** execSync already runs via cmd.exe; wrapping the call in cmd.exe /c with backslash-escaped quotes breaks quoting, so start-web.bat env never loads and goose falls back to api.openai.com. Use plain call quoted-bat --export-env and set.
- **Redis Sentinel bind-mount 1 file:** sentinel.conf mount dạng file lẻ -> Sentinel không lưu được config (Resource busy), SENTINEL SET báo ERR nhưng vẫn áp dụng trong RAM; phải ghi đè giữ inode (cat tmp > file, không sed -i) và cập nhật luôn dòng monitor về master hiện tại. down-after 5s quá nhạy khi đĩa VM chậm -> failover oan, dùng 15s.
- **VNTA file-service (Spring Boot 2.5/JDK 21):** Run with Lombok 1.18.30 or newer; if Hikari binds auto-commit after the pool is sealed, a local config without the Hikari overrides can unblock startup. Verify the download route returns HTTP rather than a connection error.
- **VNTA dispatch diagnostics:** Auth login replaces the per-account JTI; verify a fresh token matches the DB and call preview immediately, then use its sendEnabled field to distinguish authentication from the running service config.
- **VNTA email worker:** For a local E2E test on shared RabbitMQ, set a dedicated queue with the JVM property `-Dnotify.email.queue=...`, verify one consumer passively, and confirm a fresh dispatch reaches SENT in the DB before changing or retrying older PENDING records.
- UC14: use NOT EXISTS for active batch membership; soft-deleted memberships can duplicate fee rows in LEFT JOIN results. Test draft removals and edits as one transaction, including rollback.
- **Windows wildcard listener shadowing:** A dev server on 127.0.0.1:20130 can shadow Hub on 0.0.0.0:20130. Use isolated loopback 127.0.0.2 for Hub internal LLM/terminal/recovery calls when bound to wildcard; never stop a foreign workspace process.
- **Oracle data sync:** Bind Python datetime values as DB_TYPE_TIMESTAMP for TIMESTAMP columns; default DATE binds can truncate fractional seconds. Compare rows before commit.
- **UAT Spring Boot:** Verify readiness and Oracle DB health separately from Redis; Docker Compose overrides must preserve matching JWT and encryption keys when moving them from packaged YAML to environment variables.

- **Redis UAT:** TCP success can come from endpoint security TPROXY, not Redis. Compare RESP PING from both hosts and check TPROXY counters/listeners before changing Spring config or restarting services.

- CAS WAR overlays: Maven WAR packagingExcludes filters merged JARs, but Spring Boot repackage needs a separate exclusion for the original overlay WAR; verify the final archive and Trivy PkgPath.

- Browser-session UAT: CORS preflight 200 does not validate the separate gateway origin allowlist. Verify the exact FE origin gives 401 without a session, and an untrusted origin still gives 403.
- **Late-fee accrual:** Preserve accrued fees on principal settlement; use per-charge allocations, start after the due date, and distinguish missing calculations from zero.
- UC41/UC45: A partial late-fee collection must not freeze accrual on unpaid principal; serialize balance validation and test persistence, commit/rollback, and races on isolated MySQL.
- VNTA dunning: Do not use demo balances as historical proof when payment/allocation timestamps and matching ledger entries are missing; post through UC18 on isolated MySQL and verify allocation and ledger precede the draft.

- QT05 dunning: verify committed payment allocation and UC40 ledger timestamps before creating the draft; freeze the exact eligible charge lines used for the total and reuse them when recomposing.
- E-receipts: keep uncertain provider results non-retryable, checkpoint confirmed metadata before local finalization, and recover artifacts without resubmitting issuance.
