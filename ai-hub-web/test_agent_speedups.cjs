// Regression tests for the quality-neutral speedups: turn metrics, project map, batched code tools, post-turn check.
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { aggregateSteps, formatTurnMetrics } = require("./turn-metrics.cjs");
const projectMap = require("./project-map.cjs");
const codeTools = require("./hub-code-tools.cjs");
const ptc = require("./post-turn-check.cjs");

(async () => {
  // turn metrics from goose usage metadata
  const m = aggregateSteps([
    { content_json: JSON.stringify([{ type: "toolRequest" }, { type: "text" }]), metadata_json: JSON.stringify({ usage: { inputTokens: 1000, outputTokens: 50, elapsedMs: 2000, timeToFirstTokenMs: 900 }, inference: { requestedModel: "m1" } }) },
    { content_json: "[]", metadata_json: JSON.stringify({ usage: { inputTokens: 3000, outputTokens: 70, elapsedMs: 1000 } }) },
    { content_json: "bad", metadata_json: null }
  ]);
  assert.equal(m.steps, 2); assert.equal(m.toolCalls, 1); assert.equal(m.inputTokens, 4000); assert.equal(m.maxInputTokens, 3000); assert.equal(m.model, "m1");
  assert.match(formatTurnMetrics({ ...m, wallMs: 5000 }), /2 bước · 1 tool · ctx 3\.0k/);
  assert.equal(formatTurnMetrics(null), "");

  // project map on a temp non-git workspace
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "pm-"));
  fs.mkdirSync(path.join(ws, "src")); fs.mkdirSync(path.join(ws, "assets"));
  fs.writeFileSync(path.join(ws, "src", "app.js"), "a\nb\nc\n");
  fs.writeFileSync(path.join(ws, "assets", "huge.min.js"), "x".repeat(5000));
  fs.writeFileSync(path.join(ws, "package.json"), JSON.stringify({ scripts: { test: "node t.js" } }));
  const built = await projectMap.buildProjectMap(ws);
  assert.match(built.map, /src\/app\.js \(3 dòng\)/);
  assert.ok(!built.map.includes("huge.min.js"), "vendored/minified files are excluded");
  assert.match(built.map, /test: node t\.js/);
  assert.ok(built.map.length <= 4600);
  await projectMap.warm(ws);
  assert.match(projectMap.buildProjectMapBlock(ws), /^<ai-hub-project-map>\n[\s\S]+<\/ai-hub-project-map>\n\n$/);

  // batched code tools
  const env = { AI_HUB_WORKSPACE: ws };
  const read = codeTools.readMany({ files: [{ path: "src/app.js", start_line: 2 }, { path: "missing.txt" }] }, env);
  assert.match(read, /lines 2-3 of 3\)/); assert.match(read, /2: b/); assert.match(read, /missing\.txt — ERROR/);
  fs.writeFileSync(path.join(ws, "big.txt"), Array.from({ length: 20000 }, (_, i) => "line " + i).join("\n"));
  assert.match(codeTools.readMany({ files: [{ path: "big.txt" }] }, env), /TRUNCATED: continue with start_line=\d+/);
  const found = await codeTools.searchContext({ pattern: "^b$", context: 1 }, env);
  assert.match(found, /app\.js:2:b/);
  assert.match(await codeTools.searchContext({ pattern: "nomatch_zz" }, env), /No matches/);
  assert.deepEqual(codeTools.TOOL_DEFS.map(t => t.name), ["read_many", "search_context"]);

  // post-turn syntax check: reports, never blocks, one-shot across aliases
  fs.writeFileSync(path.join(ws, "bad.cjs"), "const = 1;\n");
  fs.writeFileSync(path.join(ws, "bad.json"), "{oops}");
  const res = await ptc.checkFiles([
    { path: path.join(ws, "src", "app.js"), status: "modified" },
    { path: path.join(ws, "bad.cjs"), status: "added" },
    { path: path.join(ws, "bad.json"), status: "modified" },
    { path: path.join(ws, "gone.js"), status: "deleted" }
  ]);
  assert.equal(res.checked, 3);
  assert.deepEqual(res.failures.map(f => path.basename(f.path)).sort(), ["bad.cjs", "bad.json"]);
  assert.match(res.failures.find(f => f.path.endsWith("bad.cjs")).error, /^line 1: SyntaxError/);
  // A file deleted while being checked (turn scratch cleaned at turn end) is not a syntax error.
  const vanished = path.join(ws, "vanish.cjs");
  fs.writeFileSync(vanished, "const = 1;\n");
  const racing = ptc.checkFiles([{ path: vanished, status: "added" }]);
  fs.rmSync(vanished);
  assert.deepEqual((await racing).failures, []);
  ptc.remember(["sid", "tmp"], res.failures);
  assert.match(ptc.takeVerifyBlock(["tmp"]), /^<ai-hub-verify>[\s\S]*bad\.cjs/);
  assert.equal(ptc.takeVerifyBlock(["sid"]), "", "verify block is delivered once");

  // hidden blocks are stripped everywhere the user prompt is displayed/compared
  const { stripHiddenPromptBlocks } = require("./engine-handoff.cjs");
  if (typeof stripHiddenPromptBlocks === "function") {
    assert.equal(stripHiddenPromptBlocks("<ai-hub-verify>\nx\n</ai-hub-verify>\n\n<ai-hub-project-map>\ny\n</ai-hub-project-map>\n\nHello").trim(), "Hello");
  }
  for (const f of ["server.js", "session-title.cjs", "session-history.cjs", "system-instruction.cjs", "lesson.cjs", "public/index.html"]) {
    const src = fs.readFileSync(path.join(__dirname, f), "utf8");
    assert.ok(src.includes("ai-hub-project-map|ai-hub-verify"), f + " strips new hidden blocks");
  }
  const server = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
  assert.ok(!/execSync\(`"\$\{GOOSE_PATH\}" session list`/.test(server), "no blocking goose session list in API path");
  assert.ok(!/execSync\("tailscale/.test(server), "no blocking tailscale call in API path");

  fs.rmSync(ws, { recursive: true, force: true });
  console.log("test_agent_speedups OK");
})().catch(e => { console.error(e); process.exit(1); });
