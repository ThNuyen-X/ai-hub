"use strict";
const assert = require("node:assert/strict");
const http = require("node:http");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { requestTurn, createOpencodeEngine, buildOpencodeConfig } = require("./opencode-engine.cjs");

(async () => {
  const originalRequest = http.request;
  const originalFetch = global.fetch;
  let requestOptions;
  http.request = (url, options, callback) => {
    requestOptions = options;
    return originalRequest(url, options, callback);
  };
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => setTimeout(() => res.end('{"info":{"tokens":{"total":42}}}'), 30));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/message`;
    const response = await requestTurn(url, { body: "{}" });
    assert.equal(response.ok, true);
    assert.equal((await response.json()).info.tokens.total, 42);
    assert.equal(requestOptions.timeout, 0, "Long turns must not inherit fetch's 300s headers timeout");
    const controller = new AbortController();
    const pending = requestTurn(url, { body: "{}", signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
  } finally {
    http.request = originalRequest;
    await new Promise(resolve => server.close(resolve));
  }

  const permission = buildOpencodeConfig().permission.external_directory;
  assert.equal(permission["*"], "ask", "Do not globally bypass permission checks");
  assert.ok(Object.entries(permission).some(([key, value]) => key.endsWith("/ai-hub/logs/*") && value === "allow"));

  let engine;
  let aborts = 0;
  try {
    global.fetch = async (url, options = {}) => {
      if (url.includes("/global/health")) return { ok: true };
      if (url.includes("/permission")) return { ok: true, json: async () => [] };
      if (url.includes("/abort")) { aborts++; return { ok: true }; }
      if (url.includes("/event")) {
        const encoder = new TextEncoder();
        return { ok: true, body: new ReadableStream({
          start(stream) {
            // Unrelated sessions must never cancel this turn.
            stream.enqueue(encoder.encode('data: {"type":"permission.asked","properties":{"sessionID":"ses_other","permission":"read"}}\n\n'));
            setTimeout(() => stream.enqueue(encoder.encode('data: {"type":"permission.asked","properties":{"sessionID":"ses_test","permission":"external_directory","patterns":["C:/private/*"]}}\n\n')), 20);
          }
        }) };
      }
      throw new Error(`Unexpected fetch: ${url} ${options.method}`);
    };
    const daemon = new EventEmitter();
    Object.assign(daemon, { pid: 1234, exitCode: null, killed: false, stdout: new PassThrough(), stderr: new PassThrough(), kill() { this.killed = true; } });
    engine = createOpencodeEngine({ binaryPath: __filename, preferredPort: 0, spawnImpl: () => daemon });
    const turn = engine.startTurn({ sessionId: "ses_test", resume: true });
    let errors = "";
    turn.stdout.resume();
    turn.stderr.on("data", chunk => { errors += chunk; });
    // The permission event must interrupt an in-flight message request without fetching it.
    http.request = () => {
      const request = new EventEmitter();
      request.end = () => {};
      return request;
    };
    const code = await Promise.race([
      new Promise(resolve => turn.once("close", resolve)),
      new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error("Turn did not close")), 2000); timer.unref(); })
    ]);
    assert.equal(code, 1);
    assert.match(errors, /requires permission: external_directory/);
    assert.equal(aborts, 1, "Stop the orphaned daemon turn as well as the Hub handle");
  } finally {
    engine?.shutdown();
    global.fetch = originalFetch;
    http.request = originalRequest;
  }
  console.log("OpenCode transport and permission regression tests passed");
})().catch(error => { console.error(error); process.exitCode = 1; });
