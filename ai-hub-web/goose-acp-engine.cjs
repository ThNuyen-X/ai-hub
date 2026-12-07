"use strict";

const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { spawn } = require("node:child_process");
const net = require("node:net");

const ENGINE_ID = "goose-acp";

function findFreePort(preferredPort = 3289) {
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

function normalizeToolCallUpdate(update) {
  const id = String(update.toolCallId || update.id || ("tool_" + Date.now()));
  const name = String(update.title || update.name || update.kind || "tool");
  const args = (update.rawInput && typeof update.rawInput === "object")
    ? update.rawInput
    : (update.arguments && typeof update.arguments === "object" ? update.arguments : {});
  return { id, name, args };
}

function extractToolOutputText(update) {
  if (typeof update.rawOutput === "string") return update.rawOutput;
  if (update.rawOutput && typeof update.rawOutput === "object") {
    try { return JSON.stringify(update.rawOutput); } catch {}
  }
  if (Array.isArray(update.content)) {
    return update.content.map(c => {
      if (!c) return "";
      if (typeof c === "string") return c;
      if (c.content && typeof c.content.text === "string") return c.content.text;
      if (typeof c.text === "string") return c.text;
      try { return JSON.stringify(c); } catch { return ""; }
    }).filter(Boolean).join("\n");
  }
  return "";
}

function mapAcpUpdateToGooseLines(update, seenToolCalls) {
  if (!update || typeof update !== "object") return [];
  const kind = update.sessionUpdate;
  const lines = [];

  if (kind === "agent_message_chunk") {
    const text = update.content?.text || (typeof update.content === "string" ? update.content : "");
    if (text) {
      lines.push(JSON.stringify({
        type: "message",
        message: { role: "assistant", content: [{ type: "text", text }] }
      }));
    }
  } else if (kind === "agent_thought_chunk") {
    const thinking = update.content?.text || (typeof update.content === "string" ? update.content : "");
    if (thinking) {
      lines.push(JSON.stringify({
        type: "message",
        message: { role: "assistant", content: [{ type: "thinking", thinking }] }
      }));
    }
  } else if (kind === "tool_call") {
    const { id, name, args } = normalizeToolCallUpdate(update);
    if (!seenToolCalls.has(id)) {
      seenToolCalls.add(id);
      lines.push(JSON.stringify({
        type: "message",
        message: {
          role: "assistant",
          content: [{
            type: "toolRequest",
            id,
            toolCall: { status: "success", value: { name, arguments: args } }
          }]
        }
      }));
    }
  } else if (kind === "tool_call_update") {
    const { id, name, args } = normalizeToolCallUpdate(update);
    if (!seenToolCalls.has(id)) {
      seenToolCalls.add(id);
      lines.push(JSON.stringify({
        type: "message",
        message: {
          role: "assistant",
          content: [{
            type: "toolRequest",
            id,
            toolCall: { status: "success", value: { name, arguments: args } }
          }]
        }
      }));
    }
    const st = String(update.status || "").toLowerCase();
    if (st === "completed" || st === "failed" || st === "error" || st === "cancelled") {
      const outText = extractToolOutputText(update);
      const isErr = st === "failed" || st === "error" || st === "cancelled";
      lines.push(JSON.stringify({
        type: "message",
        message: {
          role: "user",
          content: [{
            type: "toolResponse",
            id,
            toolResult: {
              status: isErr ? "error" : "success",
              value: { content: [{ type: "text", text: outText }] },
              ...(isErr ? { error: outText || `Tool ${st}` } : {})
            }
          }]
        }
      }));
    }
  }
  return lines;
}

function createGooseAcpEngine({
  goosePath = "goose",
  getBaseEnv = () => process.env,
  preferredPort = Number(process.env.AI_HUB_GOOSE_ACP_PORT || 3289),
  spawnImpl = spawn
} = {}) {
  let daemonProc = null;
  let daemonPort = null;
  let ws = null;
  let startPromise = null;
  let nextRpcId = 1;
  const pendingRpc = new Map();
  const activeTurns = new Map(); // acpSessionId -> turnState

  function rejectAllPending(err) {
    for (const [, p] of pendingRpc) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    pendingRpc.clear();
  }

  function closeAllTurns(errMsg) {
    for (const [, turn] of activeTurns) {
      if (turn.finished) continue;
      turn.finished = true;
      if (errMsg) turn.stderr.write(errMsg + "\n");
      turn.stdout.end();
      turn.stderr.end();
      turn.handle.emit("close", 1);
    }
    activeTurns.clear();
  }

  function sendRpc(method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        return reject(new Error("Goose ACP WebSocket is not connected"));
      }
      const id = nextRpcId++;
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            pendingRpc.delete(id);
            reject(new Error(`Goose ACP RPC timeout (${method})`));
          }, timeoutMs)
        : null;
      if (timer && typeof timer.unref === "function") timer.unref();
      pendingRpc.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      } catch (err) {
        if (timer) clearTimeout(timer);
        pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  function sendNotification(method, params) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
    } catch {}
  }

  function handleWsMessage(rawData) {
    let msg;
    try { msg = JSON.parse(String(rawData)); } catch { return; }

    if (msg.id !== undefined && msg.id !== null && pendingRpc.has(msg.id)) {
      const entry = pendingRpc.get(msg.id);
      pendingRpc.delete(msg.id);
      if (entry.timer) clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.method === "session/update" && msg.params) {
      const sid = msg.params.sessionId;
      const turn = activeTurns.get(sid);
      if (!turn || turn.finished) return;
      const lines = mapAcpUpdateToGooseLines(msg.params.update, turn.seenToolCalls);
      for (const line of lines) {
        turn.stdout.write(line + "\n");
      }
    }
  }

  async function waitForDaemonReady(port, timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/status`);
        if (res.ok) return true;
      } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`goose serve did not become ready on port ${port}`);
  }

  async function connectWebSocket(port) {
    const sock = new WebSocket(`ws://127.0.0.1:${port}/acp`);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("WebSocket connect timeout")), 8000);
      sock.addEventListener("open", () => { clearTimeout(t); resolve(); }, { once: true });
      sock.addEventListener("error", (e) => { clearTimeout(t); reject(new Error(e?.message || "WebSocket error")); }, { once: true });
    });
    ws = sock;
    sock.addEventListener("message", ev => handleWsMessage(ev.data));
    sock.addEventListener("close", () => {
      if (ws === sock) ws = null;
      rejectAllPending(new Error("Goose ACP WebSocket closed"));
      closeAllTurns("Goose ACP connection closed unexpectedly");
    });
    await sendRpc("initialize", { protocolVersion: 1, clientCapabilities: {} }, 10000);
  }

  async function ensureConnected(turnEnv) {
    if (ws && ws.readyState === WebSocket.OPEN && daemonProc && !daemonProc.killed) {
      return;
    }
    if (startPromise) return startPromise;
    startPromise = (async () => {
      try {
        if (!daemonProc || daemonProc.killed || daemonProc.exitCode !== null) {
          daemonPort = await findFreePort(preferredPort);
          const env = { ...getBaseEnv(), ...(turnEnv || {}) };
          daemonProc = spawnImpl(
            goosePath,
            ["serve", "--host", "127.0.0.1", "--port", String(daemonPort), "--dangerously-unauthenticated"],
            { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
          );
          daemonProc.on("exit", () => {
            daemonProc = null;
            daemonPort = null;
            if (ws) { try { ws.close(); } catch {} ws = null; }
            rejectAllPending(new Error("goose serve exited"));
            closeAllTurns("goose serve daemon exited");
          });
          await waitForDaemonReady(daemonPort);
        }
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          await connectWebSocket(daemonPort);
        }
      } finally {
        startPromise = null;
      }
    })();
    return startPromise;
  }

  function shutdown() {
    closeAllTurns();
    rejectAllPending(new Error("Goose ACP engine shutting down"));
    if (ws) { try { ws.close(); } catch {} ws = null; }
    if (daemonProc && !daemonProc.killed) {
      try { daemonProc.kill(); } catch {}
      daemonProc = null;
    }
  }

  process.once("exit", shutdown);

  function startTurn({ cwd, env, sessionId, model, prompt, resume, systemInstruction = "", scratchSessionDir = "", mcpServers = [] } = {}) {
    const handle = new EventEmitter();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    handle.engine = ENGINE_ID;
    handle.pid = daemonProc?.pid || 0;
    handle.stdout = stdout;
    handle.stderr = stderr;

    const turn = {
      handle,
      stdout,
      stderr,
      acpSessionId: null,
      finished: false,
      cancelled: false,
      seenToolCalls: new Set()
    };

    const finish = (code = 0) => {
      if (turn.finished) return;
      turn.finished = true;
      if (turn.acpSessionId && activeTurns.get(turn.acpSessionId) === turn) {
        activeTurns.delete(turn.acpSessionId);
      }
      stdout.end();
      stderr.end();
      handle.emit("close", code);
    };

    const cancelTurn = () => {
      if (turn.finished || turn.cancelled) return;
      turn.cancelled = true;
      if (turn.acpSessionId) {
        sendNotification("session/cancel", { sessionId: turn.acpSessionId });
      }
      finish(1);
    };

    handle.stopTurn = cancelTurn;
    handle.kill = cancelTurn;

    (async () => {
      try {
        await ensureConnected(env);
        handle.pid = daemonProc?.pid || 0;
        if (turn.cancelled) return;

        let acpSid = null;
        if (resume && sessionId) {
          try {
            await sendRpc("session/load", { sessionId, cwd, mcpServers }, 20000);
            acpSid = sessionId;
          } catch {
            // Fall back to creating a new session if sessionId is not yet in DB.
          }
        }
        if (!acpSid) {
          const created = await sendRpc("session/new", { cwd, mcpServers }, 20000);
          acpSid = created?.sessionId;
        }
        if (!acpSid) throw new Error("Goose ACP did not return a sessionId");
        turn.acpSessionId = acpSid;
        handle.resolvedSessionId = acpSid;
        activeTurns.set(acpSid, turn);
        if (!turn.cancelled) {
          stdout.write(JSON.stringify({
            type: "session_ready",
            session_id: acpSid
          }) + "\n");
        }

        if (model) {
          await sendRpc("session/set_config_option", {
            sessionId: acpSid,
            configId: "model",
            value: model
          }, 10000).catch(() => {});
        }
        if (turn.cancelled) return;

        const promptBlocks = [];
        if (!resume && systemInstruction) {
          const scratchNote = scratchSessionDir ? `\n[SESSION SCRATCH DIRECTORY]: ${scratchSessionDir}` : "";
          promptBlocks.push({ type: "text", text: `<ai-hub-instructions>\n${systemInstruction}${scratchNote}\n</ai-hub-instructions>` });
        }
        promptBlocks.push({ type: "text", text: String(prompt || "") });
        // No hard RPC timeout on session/prompt: server.js stall watchdog owns idle detection.
        const result = await sendRpc("session/prompt", {
          sessionId: acpSid,
          prompt: promptBlocks
        }, 0);

        if (!turn.finished) {
          const totalTokens = result?.usage?.totalTokens ?? null;
          stdout.write(JSON.stringify({
            type: "complete",
            total_tokens: totalTokens,
            session_id: acpSid
          }) + "\n");
          finish(0);
        }
      } catch (err) {
        if (!turn.finished && !turn.cancelled) {
          stderr.write(String(err?.message || err) + "\n");
          finish(1);
        }
      }
    })();

    return handle;
  }

  return {
    id: ENGINE_ID,
    label: "Goose ACP (Client-Server)",
    mode: "client-server",
    isAvailable() {
      return Boolean(goosePath) && typeof WebSocket === "function";
    },
    startTurn,
    stopTurn(handle) {
      if (handle && typeof handle.stopTurn === "function") handle.stopTurn();
    },
    shutdown,
    _getStatus: () => ({
      running: Boolean(daemonProc && !daemonProc.killed),
      port: daemonPort,
      connected: Boolean(ws && ws.readyState === WebSocket.OPEN),
      activeTurns: activeTurns.size
    })
  };
}

module.exports = {
  ENGINE_ID,
  mapAcpUpdateToGooseLines,
  createGooseAcpEngine
};
