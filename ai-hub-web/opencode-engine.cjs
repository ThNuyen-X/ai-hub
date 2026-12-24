"use strict";

const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");

// A synchronous OpenCode turn can run for hours; fetch's headers timeout is 300s.
// Keep cancellation, but leave the turn's lifetime to the Hub watchdog.
function requestTurn(url, { body, signal } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      timeout: 0
    }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { text += chunk; });
      res.on("error", reject);
      res.on("end", () => resolve({
        ok: res.statusCode >= 200 && res.statusCode < 300,
        status: res.statusCode,
        text: async () => text,
        json: async () => JSON.parse(text)
      }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

const { isOpencodeSessionId } = require("./opencode-store.cjs");

const ENGINE_ID = "opencode-server";

function resolveOpencodeBinary(customPath) {
  if (customPath && fs.existsSync(customPath)) return customPath;
  if (process.env.OPENCODE_PATH && fs.existsSync(process.env.OPENCODE_PATH)) {
    return process.env.OPENCODE_PATH;
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || "";
    const candidates = [
      path.join(appData, "npm", "node_modules", "opencode-ai", "bin", "opencode.exe"),
      path.join(appData, "npm", "node_modules", "opencode-ai", "node_modules", "opencode-windows-x64", "bin", "opencode.exe"),
      path.join(appData, "npm", "opencode.cmd")
    ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return c;
    }
    return null;
  }
  return "opencode";
}

function findFreePort(preferredPort = 4096) {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.once("error", reject);
      fallback.listen(0, "127.0.0.1", () => {
        const addr = fallback.address();
        fallback.close(() => resolve(addr.port));
      });
    });
    srv.listen(preferredPort, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function buildOpencodeConfig({ baseURL, apiKey, models = [], enableLsp = false, mcp = null, providerName = "AI Hub 9Router" } = {}) {
  const modelMap = {};
  for (const m of models) {
    const id = String((m && typeof m === "object" ? m.id : m) || "").trim();
    if (!id) continue;
    const entry = { name: String((m && typeof m === "object" && m.name) || id) };
    const context = Number(m && m.contextLimit) || 0;
    const output = Number(m && m.maxOutput) || 0;
    if (context > 0 || output > 0) entry.limit = { context: context || 128000, output: output || 8192 };
    modelMap[id] = entry;
  }
  const cfg = {
    "$schema": "https://opencode.ai/config.json",
    "lsp": enableLsp ? {} : false,
    // Hub diagnostics live outside the workspace; other external paths still ask.
    "permission": {
      "external_directory": {
        "*": "ask",
        [path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || ".", "ai-hub", "logs", "*").replace(/\\/g, "/")]: "allow"
      }
    },
    "provider": {
      "aihub": {
        "npm": "@ai-sdk/openai-compatible",
        "name": String(providerName || "AI Hub"),
        "options": {
          "baseURL": String(baseURL || "http://127.0.0.1:20128/v1").replace(/\/$/, ""),
          "apiKey": String(apiKey || "dummy")
        },
        "models": modelMap
      }
    }
  };
  if (mcp && typeof mcp === "object" && Object.keys(mcp).length > 0) {
    cfg.mcp = mcp;
  }
  return cfg;
}

function mapOpencodeEventToGooseLines(ev, state) {
  if (!ev || typeof ev !== "object") return [];
  const type = ev.type;
  const props = ev.properties || {};
  const lines = [];

  if (type === "message.part.updated" && props.part) {
    const part = props.part;
    if (part.id && part.type) {
      state.partTypes.set(part.id, part.type);
    }
    if (part.type === "tool") {
      const callId = String(part.callID || part.id || ("tool_" + Date.now()));
      const toolName = String(part.tool || "tool");
      const st = part.state || {};
      const status = String(st.status || "").toLowerCase();
      if (!state.seenToolRequests.has(callId) && (status === "pending" || status === "running" || status === "completed" || status === "error")) {
        state.seenToolRequests.add(callId);
        lines.push(JSON.stringify({
          type: "message",
          message: {
            role: "assistant",
            content: [{
              type: "toolRequest",
              id: callId,
              toolCall: {
                status: "success",
                value: {
                  name: toolName,
                  arguments: (st.input && typeof st.input === "object") ? st.input : {}
                }
              }
            }]
          }
        }));
      }
      if (!state.seenToolResponses.has(callId) && (status === "completed" || status === "error")) {
        state.seenToolResponses.add(callId);
        const isErr = status === "error";
        const text = isErr
          ? String(st.error || "Tool error")
          : (typeof st.output === "string" ? st.output : JSON.stringify(st.output ?? ""));
        lines.push(JSON.stringify({
          type: "message",
          message: {
            role: "user",
            content: [{
              type: "toolResponse",
              id: callId,
              toolResult: {
                status: isErr ? "error" : "success",
                value: { content: [{ type: "text", text }] },
                ...(isErr ? { error: text } : {})
              }
            }]
          }
        }));
      }
    }
    return lines;
  }

  if (type === "message.part.delta" && props.delta) {
    const partType = state.partTypes.get(props.partID) || props.field || "text";
    if (partType === "reasoning" || props.field === "reasoning") {
      lines.push(JSON.stringify({
        type: "message",
        message: { role: "assistant", content: [{ type: "thinking", thinking: String(props.delta) }] }
      }));
    } else if (partType === "text" || props.field === "text") {
      lines.push(JSON.stringify({
        type: "message",
        message: { role: "assistant", content: [{ type: "text", text: String(props.delta) }] }
      }));
    }
    return lines;
  }

  return lines;
}

function createOpencodeEngine({
  binaryPath,
  getModels = () => [],
  getLlmConfig = () => ({ baseURL: "http://127.0.0.1:20128/v1", apiKey: "dummy" }),
  getMcpConfig = () => null,
  preferredPort = Number(process.env.AI_HUB_OPENCODE_PORT || 4096),
  enableLsp = process.env.AI_HUB_OPENCODE_LSP === "1",
  spawnImpl = spawn
} = {}) {
  const resolvedBin = resolveOpencodeBinary(binaryPath);
  let daemonProc = null;
  let daemonPort = null;
  let startPromise = null;
  let daemonConfigKey = "";
  let activeTurns = 0;
  const sessionIdMap = new Map(); // aiHubSessionId -> opencodeSessionId
  const browserMcpNames = new Set(["chrome_devtools", "chrome_devtools_personal", "chrome_devtools_sso", "auxiliary_model"]);
  const connectedOptInMcp = new Map(); // "dir|name" -> refCount

  async function waitForHealth(port, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/global/health`);
        if (res.ok) return true;
      } catch {}
      await new Promise(r => setTimeout(r, 250));
    }
    throw new Error(`opencode serve did not become ready on port ${port}`);
  }

  function currentConfigKey(turnEnv) {
    const llmCfg = getLlmConfig(turnEnv) || {};
    const models = (getModels() || []).map(m => (m && typeof m === "object" ? [m.id, m.name, m.contextLimit, m.maxOutput].join("|") : String(m)));
    return JSON.stringify([llmCfg.baseURL, llmCfg.apiKey, llmCfg.providerName, models]);
  }

  async function ensureDaemon(extraModel, turnEnv) {
    if (daemonProc && !daemonProc.killed && daemonProc.exitCode === null && daemonPort) {
      // Endpoint/model catalog changed (LLM profile switch): restart only when no turn is using the daemon.
      if (activeTurns <= 1 && daemonConfigKey && daemonConfigKey !== currentConfigKey(turnEnv)) {
        shutdown();
      } else {
        return daemonPort;
      }
    }
    if (startPromise) return startPromise;
    startPromise = (async () => {
      try {
        if (!resolvedBin) throw new Error("opencode binary not found");
        daemonPort = await findFreePort(preferredPort);
        const llmCfg = getLlmConfig(turnEnv) || {};
        daemonConfigKey = currentConfigKey(turnEnv);
        const baseModels = getModels() || [];
        const known = new Set(baseModels.map(m => (m && typeof m === "object" ? m.id : m)));
        const models = extraModel && !known.has(extraModel) ? [...baseModels, extraModel] : baseModels;
        const cfg = buildOpencodeConfig({
          baseURL: turnEnv?.OPENAI_BASE_URL || llmCfg.baseURL,
          apiKey: turnEnv?.OPENAI_API_KEY || llmCfg.apiKey,
          providerName: llmCfg.providerName,
          models,
          enableLsp,
          mcp: getMcpConfig(turnEnv)
        });
        const useShell = process.platform === "win32" && /\.cmd$/i.test(resolvedBin);
        const daemonEnv = {
          ...process.env,
          OPENCODE_CONFIG_CONTENT: JSON.stringify(cfg)
        };
        // Prevent AI Hub's listening port/host from leaking into child shells or dev servers.
        delete daemonEnv.PORT;
        delete daemonEnv.AI_HUB_HOST;
        daemonProc = spawnImpl(
          resolvedBin,
          ["serve", "--hostname", "127.0.0.1", "--port", String(daemonPort)],
          {
            env: daemonEnv,
            windowsHide: true,
            shell: useShell,
            stdio: ["ignore", "pipe", "pipe"]
          }
        );
        // Drain pipes so a verbose daemon cannot block on a full output buffer.
        daemonProc.stdout?.resume();
        daemonProc.stderr?.resume();
        daemonProc.on("exit", () => {
          daemonProc = null;
          daemonPort = null;
        });
        await waitForHealth(daemonPort);
        return daemonPort;
      } finally {
        startPromise = null;
      }
    })();
    return startPromise;
  }

  function shutdown() {
    if (daemonProc && !daemonProc.killed) {
      try { daemonProc.kill(); } catch {}
      daemonProc = null;
      daemonPort = null;
    }
  }

  process.once("exit", shutdown);

  function startTurn({ cwd, env, sessionId, model, prompt, resume, systemInstruction, title, scratchSessionDir = "", mcpServers = [] } = {}) {
    const handle = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    handle.engine = ENGINE_ID;
    handle.pid = daemonProc?.pid || 0;
    handle.stdout = stdout;
    handle.stderr = stderr;

    let finished = false;
    let cancelled = false;
    let ocSessionId = null;
    let activePort = null;
    const sseAbort = new AbortController();
    const msgAbort = new AbortController();

    activeTurns++;
    const acquiredMcp = [];
    const releaseOptInMcp = () => {
      if (!activePort || acquiredMcp.length === 0) return;
      const dirQ = cwd ? `?directory=${encodeURIComponent(cwd)}` : "";
      const base = `http://127.0.0.1:${activePort}`;
      while (acquiredMcp.length > 0) {
        const name = acquiredMcp.pop();
        const key = `${cwd || ""}|${name}`;
        const next = Math.max(0, (connectedOptInMcp.get(key) || 1) - 1);
        if (next === 0) {
          connectedOptInMcp.delete(key);
          if (process.env.AI_HUB_OPENCODE_BROWSER !== "1") {
            fetch(`${base}/mcp/${encodeURIComponent(name)}/disconnect${dirQ}`, { method: "POST" }).catch(() => {});
          }
        } else {
          connectedOptInMcp.set(key, next);
        }
      }
    };

    const finish = (code = 0) => {
      if (finished) return;
      finished = true;
      activeTurns = Math.max(0, activeTurns - 1);
      releaseOptInMcp();
      try { sseAbort.abort(); } catch {}
      try { msgAbort.abort(); } catch {}
      stdout.end();
      stderr.end();
      handle.emit("close", code);
    };

    const cancelTurn = () => {
      if (finished || cancelled) return;
      cancelled = true;
      try { msgAbort.abort(); } catch {}
      if (ocSessionId && activePort) {
        const dirQ = cwd ? `?directory=${encodeURIComponent(cwd)}` : "";
        fetch(`http://127.0.0.1:${activePort}/session/${ocSessionId}/abort${dirQ}`, { method: "POST" }).catch(() => {});
      }
      finish(1);
    };

    handle.stopTurn = cancelTurn;
    handle.kill = cancelTurn;

    (async () => {
      try {
        activePort = await ensureDaemon(model, env);
        handle.pid = daemonProc?.pid || 0;
        if (cancelled) return;

        const dirQ = cwd ? `?directory=${encodeURIComponent(cwd)}` : "";
        const base = `http://127.0.0.1:${activePort}`;

        // Sync dynamic MCPs (hub_terminal & auxiliary_model with per-session env, plus opt-in browser MCPs).
        const serverList = Array.isArray(mcpServers) ? mcpServers : [];
        for (const srv of serverList) {
          if (!srv || !srv.name) continue;
          const mcpName = srv.name;
          const envObj = {};
          if (Array.isArray(srv.env)) {
            for (const kv of srv.env) { if (kv && kv.name) envObj[kv.name] = String(kv.value || ""); }
          }
          if (mcpName === "hub_terminal" || mcpName === "auxiliary_model") {
            await fetch(`${base}/mcp${dirQ}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                name: mcpName,
                config: {
                  type: "local",
                  command: [srv.command, ...(srv.args || [])],
                  ...(Object.keys(envObj).length > 0 ? { environment: envObj } : {}),
                  enabled: true
                }
              })
            }).catch(() => {});
          }
          if (browserMcpNames.has(mcpName)) {
            const key = `${cwd || ""}|${mcpName}`;
            const prev = connectedOptInMcp.get(key) || 0;
            connectedOptInMcp.set(key, prev + 1);
            acquiredMcp.push(mcpName);
            if (prev === 0 && mcpName !== "auxiliary_model") {
              await fetch(`${base}/mcp/${encodeURIComponent(mcpName)}/connect${dirQ}`, { method: "POST" }).catch(() => {});
            }
          }
        }

        // Reuse persistent OpenCode session ID directly on resume (survives restarts & page reloads).
        if (resume && isOpencodeSessionId(sessionId)) {
          ocSessionId = sessionId;
        } else if (resume && sessionId && sessionIdMap.has(sessionId)) {
          ocSessionId = sessionIdMap.get(sessionId);
        }
        if (!ocSessionId) {
          const sRes = await fetch(`${base}/session${dirQ}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: String(title || sessionId || "OpenCode Session").slice(0, 120) })
          });
          if (!sRes.ok) throw new Error(`OpenCode create session failed (${sRes.status}): ${await sRes.text()}`);
          const sJson = await sRes.json();
          ocSessionId = sJson?.id;
          if (!ocSessionId) throw new Error("OpenCode did not return session id");
          if (sessionId) sessionIdMap.set(sessionId, ocSessionId);
        }
        handle.resolvedSessionId = ocSessionId;
        if (cancelled) return;
        stdout.write(JSON.stringify({
          type: "session_ready",
          session_id: ocSessionId
        }) + "\n");

        const state = {
          partTypes: new Map(),
          seenToolRequests: new Set(),
          seenToolResponses: new Set()
        };

        // Open per-turn SSE listener filtered to ocSessionId.
        const sseReady = new Promise(resolve => {
          const timer = setTimeout(resolve, 600);
          fetch(`${base}/event${dirQ}`, {
            headers: { Accept: "text/event-stream" },
            signal: sseAbort.signal
          }).then(async res => {
            clearTimeout(timer);
            resolve();
            if (!res.ok || !res.body) return;
            const reader = res.body.getReader();
            const dec = new TextDecoder();
            let buf = "";
            while (!finished) {
              const { done, value } = await reader.read();
              if (done) break;
              buf += dec.decode(value, { stream: true });
              const lines = buf.split(/\r?\n/);
              buf = lines.pop() || "";
              for (const line of lines) {
                if (!line.startsWith("data:")) continue;
                const raw = line.slice(5).trim();
                if (!raw) continue;
                try {
                  const ev = JSON.parse(raw);
                  const evSid = ev?.properties?.sessionID || ev?.properties?.part?.sessionID || ev?.properties?.info?.sessionID;
                  if (evSid && evSid !== ocSessionId) continue;
                  if (evSid === ocSessionId && ev.type === "permission.asked") {
                    stderr.write(`OpenCode requires permission: ${ev.properties.permission} ${JSON.stringify(ev.properties.patterns || [])}. Turn stopped; approve the path in OpenCode configuration before resuming.\n`);
                    cancelTurn();
                    return;
                  }
                  const mapped = mapOpencodeEventToGooseLines(ev, state);
                  for (const outLine of mapped) stdout.write(outLine + "\n");
                } catch {}
              }
            }
          }).catch(() => {
            clearTimeout(timer);
            resolve();
          });
        });

        // A previous transport failure may have left this session waiting for approval.
        const permissionsRes = await fetch(`${base}/permission${dirQ}`, { signal: msgAbort.signal });
        if (!permissionsRes.ok) throw new Error(`OpenCode permission lookup failed (${permissionsRes.status})`);
        const permissions = await permissionsRes.json();
        const pendingPermission = permissions.find(item => item.sessionID === ocSessionId);
        if (pendingPermission) {
          throw new Error(`OpenCode requires permission: ${pendingPermission.permission} ${JSON.stringify(pendingPermission.patterns || [])}. Approve the path in OpenCode configuration before resuming.`);
        }

        await sseReady;
        if (cancelled) return;

        const msgPayload = {
          model: { providerID: "aihub", modelID: String(model || "ag/gemini-4-neon-medium") },
          parts: [{ type: "text", text: String(prompt || "") }]
        };
        if (systemInstruction && typeof systemInstruction === "string") {
          const scratchNote = scratchSessionDir
            ? `\n\n[SESSION SCRATCH DIRECTORY]: ${scratchSessionDir} (use this persistent session scratch folder for temporary scripts/files instead of the project workspace).`
            : "";
          msgPayload.system = systemInstruction + scratchNote;
        }
        const mRes = await requestTurn(`${base}/session/${ocSessionId}/message${dirQ}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: msgAbort.signal,
          body: JSON.stringify(msgPayload)
        });
        if (!mRes.ok) {
          throw new Error(`OpenCode message failed (${mRes.status}): ${await mRes.text()}`);
        }
        const mJson = await mRes.json();
        if (mJson?.info?.error) {
          throw new Error(`OpenCode response error: ${JSON.stringify(mJson.info.error)}`);
        }
        const totalTokens = mJson?.info?.tokens?.total ?? null;
        if (!finished) {
          stdout.write(JSON.stringify({
            type: "complete",
            total_tokens: totalTokens,
            session_id: ocSessionId
          }) + "\n");
          finish(0);
        }
      } catch (err) {
        if (!finished && !cancelled) {
          stderr.write(String(err?.message || err) + (err?.cause?.code ? ` (${err.cause.code})` : "") + "\n");
          cancelTurn();
        }
      }
    })();

    return handle;
  }

  return {
    id: ENGINE_ID,
    label: "OpenCode (Client-Server)",
    mode: "client-server",
    isAvailable() {
      return Boolean(resolvedBin);
    },
    startTurn,
    stopTurn(handle) {
      if (handle && typeof handle.stopTurn === "function") handle.stopTurn();
    },
    shutdown,
    _getStatus: () => ({
      running: Boolean(daemonProc && !daemonProc.killed),
      port: daemonPort,
      enableLsp,
      mappedSessions: sessionIdMap.size
    })
  };
}

module.exports = {
  ENGINE_ID,
  requestTurn,
  resolveOpencodeBinary,
  buildOpencodeConfig,
  mapOpencodeEventToGooseLines,
  createOpencodeEngine
};
