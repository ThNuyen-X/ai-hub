const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { LESSONS_FILE, buildSystemInstruction } = require("./system-instruction.cjs");

assert.ok(fs.existsSync(LESSONS_FILE), "Shared lessons.md should exist");

const promptForAiHub = buildSystemInstruction(path.resolve(__dirname, ".."));
assert.ok(promptForAiHub.includes("QUY CHUẨN MƯỢT MÀ, ỔN ĐỊNH & TỐI ƯU TÀI NGUYÊN"));
assert.ok(promptForAiHub.includes("[WORKSPACE HINTS (.goosehints)]"));
assert.ok(!promptForAiHub.includes("[BÀI HỌC LIÊN QUAN]"), "no query -> no lesson entries injected");
const promptWithQuery = buildSystemInstruction(path.resolve(__dirname, ".."), "", { query: "goose CLI --text prompt bắt đầu bằng gạch đầu dòng bị lỗi clap exit 2" });
assert.ok(promptWithQuery.includes("[BÀI HỌC LIÊN QUAN]"), "matching lessons are injected for the request");
assert.ok(promptWithQuery.includes("[goose CLI args]"), "most relevant shared lesson is selected");
assert.ok(promptWithQuery.length - promptForAiHub.length < 2600, "lesson injection stays within budget");
assert.ok(promptForAiHub.includes("lesson.cjs") && promptForAiHub.includes("[BÀI HỌC]"), "lesson CLI routing is present");
assert.ok(promptForAiHub.includes("AI Hub Workspace Architecture"));

const serverSrc = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
assert.ok(serverSrc.includes('require("./system-instruction.cjs")'));
assert.ok(serverSrc.includes("buildSystemInstruction(cwd, model) + scratchPolicyInstruction()"), "system prompt is static per workspace/model (prompt cache)");
assert.ok(serverSrc.includes("buildTurnLessonsBlock(cwd, prompt, { sessionKey: sessionId }) + prompt"), "lessons travel with the user turn");
{
  const { buildTurnLessonsBlock } = require("./system-instruction.cjs");
  const q = "goose CLI --text prompt bắt đầu bằng gạch đầu dòng bị lỗi clap exit 2";
  const a = buildSystemInstruction(path.resolve(__dirname, ".."), "m");
  const b = buildSystemInstruction(path.resolve(__dirname, ".."), "m");
  assert.equal(a, b, "system prompt is byte-identical across turns");
  const first = buildTurnLessonsBlock(path.resolve(__dirname, ".."), q, { sessionKey: "test-session" });
  assert.ok(first.startsWith("<ai-hub-lessons>") && first.includes("[goose CLI args]"));
  assert.equal(buildTurnLessonsBlock(path.resolve(__dirname, ".."), q, { sessionKey: "test-session" }), "", "same lessons are not repeated in one conversation");
  assert.ok(buildTurnLessonsBlock(path.resolve(__dirname, ".."), q, { sessionKey: "other-session" }).includes("[goose CLI args]"));
  assert.equal(buildTurnLessonsBlock(path.resolve(__dirname, ".."), "chào bạn"), "");
  const { stripHiddenPromptBlocks } = require("./engine-handoff.cjs");
  assert.equal(stripHiddenPromptBlocks(first + "câu hỏi"), "câu hỏi");
  assert.equal(require("./session-title.cjs").sessionTitle(first + "Sửa lỗi sidebar"), "Sửa lỗi sidebar");
}

const batSrc = fs.readFileSync(path.resolve(__dirname, "..", "run-ai.bat"), "utf8");
assert.ok(batSrc.includes("lessons.md"));
assert.ok(batSrc.includes(".goosehints"));

const ps1Src = fs.readFileSync(path.resolve(__dirname, "..", "run-ai.ps1"), "utf8");
assert.ok(ps1Src.includes("lessons.md"));
assert.ok(ps1Src.includes(".goosehints"));
assert.ok(promptForAiHub.includes("Select-String -Path"));
assert.ok(promptForAiHub.includes("git grep -n -I"));
assert.ok(promptForAiHub.includes("KHÔNG cài `rg`"));
assert.ok(promptForAiHub.includes("3-6 lượt gọi tool"));
assert.ok(promptForAiHub.includes("trích xuất và ghép trực tiếp trên đĩa"));
assert.ok(serverSrc.includes('GOOSE_CONTEXT_LIMIT: process.env.GOOSE_CONTEXT_LIMIT || "400000"'));
assert.ok(batSrc.includes("GOOSE_CONTEXT_LIMIT=400000"));
assert.ok(ps1Src.includes('$env:GOOSE_CONTEXT_LIMIT = "400000"'));

for (const cwd of [path.resolve(__dirname, ".."), path.resolve(__dirname, "..", "other-workspace"), ""]) {
  const prompt = buildSystemInstruction(cwd);
  assert.ok(prompt.includes("[COPYABLE CONTENT POLICY]"));
  assert.ok(prompt.includes("ENTIRE ready-to-use draft in a single fenced code block labeled text"));
  assert.ok(prompt.includes("Do not use a blockquote"));
  assert.ok(prompt.includes("Do not nest code fences"));
  assert.ok(prompt.includes("Do not wrap ordinary conversational replies"));
  assert.ok(prompt.includes("[WORKSPACE TERMINAL POLICY]"));
  assert.ok(prompt.includes("one Windows Terminal window per workspace"));
  assert.ok(prompt.includes("workspace-terminal.cjs"));
  assert.ok(prompt.includes("wt.exe -w <workspace-window-name> new-tab"));
  assert.ok(prompt.includes("NEVER wrap service commands in cmd /k"));
  assert.ok(prompt.includes("& exit 0"));
  assert.ok(prompt.includes("do NOT silently redirect stdout/stderr into `.log` files"));
  assert.ok(prompt.includes("cleanup --workspace"));
  assert.ok(prompt.includes("normalized absolute workspace root"));
  assert.ok(prompt.includes("Never use -w 0"));
  assert.ok(prompt.includes("Do not change global Windows Terminal settings"));
  assert.ok(prompt.includes("If wt.exe is unavailable"));
}

const { workspaceLessonsFile } = require("./workspace-lessons.cjs");
const otherWs = path.resolve(__dirname, "..", "..", "other-workspace");
const otherPrompt = buildSystemInstruction(otherWs);
assert.ok(otherPrompt.includes("[BÀI HỌC]"), "lesson routing must be injected");
assert.ok(otherPrompt.includes(workspaceLessonsFile(otherWs)), "non-hub workspace gets its private lessons file");
assert.ok(workspaceLessonsFile(otherWs).includes("ai-hub-data"), "workspace lessons stay in gitignored ai-hub-data");
assert.ok(!promptForAiHub.includes(path.join("ai-hub-data", "workspace-lessons")), "AI Hub workspace writes to shared lessons only");
console.log("System instruction & memory checks passed (including web-wide workspace terminal policy)");
