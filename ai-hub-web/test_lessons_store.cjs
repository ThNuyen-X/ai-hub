const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const store = require("./lessons-store.cjs");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lessons-test-"));
try {
  const file = path.join(dir, "ws.md");
  fs.writeFileSync(file, "# Test\r\n\r\n- [Docker image transfer] Không stream image qua SSH gateway; dùng HTTP tạm trong LAN và kiểm SHA-256 trước docker load.\r\n- [Vue Router] Khởi tạo filter theo route ở lần mount đầu và khi route được tái sử dụng.\r\n");

  // Relevance selection is accent-insensitive and respects the budget.
  const hits = store.selectRelevantLessons([file], "chuyen docker image giua cac node qua ssh gateway cham");
  assert.equal(hits.length, 1);
  assert.ok(hits[0].text.startsWith("[Docker image transfer]"));
  assert.deepEqual(store.selectRelevantLessons([file], "chào bạn"), []);
  assert.deepEqual(store.selectRelevantLessons([file], ""), []);

  // Generic Vietnamese syllables must not pull unrelated lessons (che đó ≠ chế độ, lỗi/nhập/lên alone ≠ relevant).
  const vi = path.join(dir, "vi.md");
  fs.writeFileSync(vi, [
    "# Vi",
    "",
    "- [Auxiliary model] Đọc source trong tool cô lập; ép chế độ chỉ đọc và ngân sách gọi mỗi lượt.",
    "- [Regenerate] Lấy prompt từ câu trả lời được bấm; lỗi nhập liệu thì giữ nguyên ô nhập.",
    "- [Unread sync] Badge chưa đọc đồng bộ qua SSE; khi lên server mới phải ack lại.",
    "- [Workspace env] Che giá trị biến bí mật trong system prompt, chỉ đưa giá trị thật qua biến môi trường.",
    "- [SSO login redirect] CAS redirect sang trang đăng nhập khi token hết hạn: gọi API JSON thay vì endpoint cũ.",
    ""
  ].join("\n"));
  const pick = (q) => store.selectRelevantLessons([vi], q).map(p => p.text.slice(1, p.text.indexOf("]")));
  assert.deepEqual(pick("thêm icon con mắt để ẩn hiện cái bị che đó"), []);
  assert.deepEqual(pick("deploy lại bản mới lên server"), []);
  assert.deepEqual(pick("che giá trị biến bí mật trong system prompt"), ["Workspace env"]);
  assert.deepEqual(pick("che gia tri bien bi mat trong system prompt"), ["Workspace env"]);
  assert.deepEqual(pick("đăng nhập SSO bị lỗi redirect"), ["SSO login redirect"]);

  // Duplicates are rejected unless replacing or forcing.
  const dup = store.addLesson(file, "Không stream docker image qua SSH gateway; dùng HTTP trong LAN, kiểm SHA-256 trước docker load.", { tag: "Docker" });
  assert.ok(dup.duplicate && dup.duplicate[0].line === 3);
  const repl = store.addLesson(file, "Copy image qua HTTP tạm trong LAN thay vì SSH gateway; kiểm SHA-256 trước docker load.", { tag: "Docker image transfer", replaceLine: 3 });
  assert.ok(repl.ok && repl.replaced === 3);

  // Secrets, private IPs (shared store), mojibake and multi-line text are blocked.
  assert.ok(store.addLesson(file, "Đăng nhập dashboard bằng token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk", {}).errors);
  assert.ok(store.validateLesson("Gọi thẳng 10.10.10.12 để kiểm tra dịch vụ nội bộ của dự án", { shared: true }).length);
  assert.equal(store.validateLesson("Dùng loopback 127.0.0.2 cho gọi nội bộ của Hub khi bind wildcard", { shared: true }).length, 0);
  assert.ok(store.looksMojibake("server.js gi?m st im l?ng c?a goose.exe"));
  assert.ok(!store.looksMojibake("Xem ảnh qua /api/file-raw?path=... và `a?b` không phải lỗi"));
  assert.ok(store.validateLesson("dòng một đủ dài để qua kiểm tra\ndòng hai").length);

  // New entries keep CRLF and get a tag.
  const added = store.addLesson(file, "Gán token vào config.headers của request hiện tại, không gán axios.defaults sau khi merge.", { tag: "Axios" });
  assert.ok(added.ok);
  const content = fs.readFileSync(file, "utf8");
  assert.ok(content.includes("\r\n- [Axios] Gán token"));
  assert.ok(!/[^\r]\n/.test(content), "EOL style preserved");
  assert.equal(store.loadLessons(file).length, 3);

  // Real stores stay valid: no secrets/mojibake, shared store without private IPs.
  const shared = store.loadLessons(store.SHARED_LESSONS_FILE);
  assert.ok(shared.length > 20);
  for (const e of shared) assert.deepEqual(store.validateLesson(e.text, { shared: true }), [], "lessons.md line " + e.line);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log("PASS: lessons store relevance, dedupe, secret/IP/mojibake guards, EOL preservation");
