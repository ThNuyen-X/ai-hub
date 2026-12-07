"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function resolveOpencodeDbPath(env = process.env) {
  if (env.OPENCODE_DB_PATH) return env.OPENCODE_DB_PATH;
  const home = env.USERPROFILE || env.HOME || "";
  return path.join(home, ".local", "share", "opencode", "opencode.db");
}

function isOpencodeSessionId(id) {
  return /^ses_[A-Za-z0-9_-]+$/.test(String(id || "").trim());
}

function toIsoTimestamp(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString().replace("T", " ").slice(0, 19);
  return new Date(n).toISOString().replace("T", " ").slice(0, 19);
}

function extractModelFromJson(raw) {
  if (!raw) return "";
  try {
    const obj = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (obj && typeof obj === "object") {
      return String(obj.id || obj.modelID || obj.model?.modelID || "").trim();
    }
  } catch {}
  return "";
}

function listOpencodeSessions({ dbPath = resolveOpencodeDbPath(), cleanWorkspacePath = (p => p) } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) return [];
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare(`
      SELECT id, directory, title, model, tokens_input, tokens_output, time_created, time_updated
      FROM session
      WHERE time_archived IS NULL AND parent_id IS NULL
      ORDER BY time_updated DESC
    `).all();
    return rows.map(r => {
      const model = extractModelFromJson(r.model);
      const totalTokens = (Number(r.tokens_input) || 0) + (Number(r.tokens_output) || 0);
      const createdAt = toIsoTimestamp(r.time_created);
      const updatedAt = toIsoTimestamp(r.time_updated);
      return {
        id: r.id,
        name: (r.title && String(r.title).trim()) || "OpenCode Session",
        cwd: cleanWorkspacePath(r.directory || ""),
        created_at: createdAt,
        updated_at: updatedAt,
        date: updatedAt,
        engine: "opencode-server",
        ...(model ? { model } : {}),
        ...(totalTokens > 0 ? { totalTokens } : {})
      };
    });
  } catch {
    return [];
  } finally {
    if (db) try { db.close(); } catch {}
  }
}

function findOpencodeSession(sessionId, { dbPath = resolveOpencodeDbPath() } = {}) {
  if (!isOpencodeSessionId(sessionId) || !dbPath || !fs.existsSync(dbPath)) return null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare("SELECT id, title FROM session WHERE id = ? LIMIT 1").get(sessionId);
    if (!row) return null;
    return {
      id: row.id,
      name: (row.title && String(row.title).trim()) || "OpenCode Session"
    };
  } catch {
    return null;
  } finally {
    if (db) try { db.close(); } catch {}
  }
}

function getOpencodeSessionDetail(sessionId, historyOptions = null, { dbPath = resolveOpencodeDbPath() } = {}) {
  if (!isOpencodeSessionId(sessionId) || !dbPath || !fs.existsSync(dbPath)) return null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const row = db.prepare(`
      SELECT id, directory, title, model, time_created, time_updated
      FROM session WHERE id = ? LIMIT 1
    `).get(sessionId);
    if (!row) return null;

    const msgRows = db.prepare(`
      SELECT id, time_created, data
      FROM message WHERE session_id = ?
      ORDER BY time_created ASC, id ASC
    `).all(sessionId);

    const partRows = db.prepare(`
      SELECT id, message_id, time_created, data
      FROM part WHERE session_id = ?
      ORDER BY time_created ASC, id ASC
    `).all(sessionId);

    const partsByMsg = new Map();
    for (const pr of partRows) {
      if (!partsByMsg.has(pr.message_id)) partsByMsg.set(pr.message_id, []);
      try {
        partsByMsg.get(pr.message_id).push(JSON.parse(pr.data || "{}"));
      } catch {}
    }

    const conversation = [];
    for (const mr of msgRows) {
      let meta = {};
      try { meta = JSON.parse(mr.data || "{}"); } catch {}
      const role = meta.role === "assistant" ? "assistant" : "user";
      const createdSec = Math.floor((Number(mr.time_created) || Date.now()) / 1000);
      const parts = partsByMsg.get(mr.id) || [];
      const content = [];
      const toolResponses = [];

      for (const part of parts) {
        if (!part || typeof part !== "object") continue;
        if (part.type === "text" && part.text) {
          content.push({ type: "text", text: String(part.text) });
        } else if (part.type === "reasoning" && part.text) {
          content.push({ type: "thinking", thinking: String(part.text) });
        } else if (part.type === "tool") {
          const callId = String(part.callID || part.id || ("tool_" + createdSec));
          const st = part.state || {};
          content.push({
            type: "toolRequest",
            id: callId,
            toolCall: {
              status: "success",
              value: {
                name: String(part.tool || "tool"),
                arguments: (st.input && typeof st.input === "object") ? st.input : {}
              }
            }
          });
          const status = String(st.status || "").toLowerCase();
          if (status === "completed" || status === "error") {
            const isErr = status === "error";
            const outText = isErr
              ? String(st.error || "Tool error")
              : (typeof st.output === "string" ? st.output : JSON.stringify(st.output ?? ""));
            toolResponses.push({
              type: "toolResponse",
              id: callId,
              toolResult: {
                status: isErr ? "error" : "success",
                value: { content: [{ type: "text", text: outText }] },
                ...(isErr ? { error: outText } : {})
              }
            });
          }
        }
      }

      const msgModel = String(meta.modelID || meta.model?.modelID || "").trim();
      if (content.length > 0) {
        conversation.push({
          id: mr.id,
          role,
          created: createdSec,
          content,
          ...(msgModel ? { metadata: { model: msgModel } } : {})
        });
      }
      if (toolResponses.length > 0) {
        conversation.push({
          id: mr.id + "_tool_res",
          role: "user",
          created: createdSec,
          content: toolResponses
        });
      }
    }

    let sliced = conversation;
    let historyMeta;
    if (historyOptions && historyOptions.limit) {
      const limit = Math.max(1, Math.min(500, parseInt(historyOptions.limit, 10) || 80));
      let endIdx = conversation.length;
      if (historyOptions.before) {
        const beforeIdx = conversation.findIndex(m => m.id === historyOptions.before);
        if (beforeIdx !== -1) endIdx = beforeIdx;
      }
      const startIdx = Math.max(0, endIdx - limit);
      sliced = conversation.slice(startIdx, endIdx);
      historyMeta = {
        totalCount: conversation.length,
        returnedCount: sliced.length,
        hasMore: startIdx > 0,
        before: sliced.length > 0 ? sliced[0].id : null
      };
    }

    const model = extractModelFromJson(row.model);
    return {
      id: row.id,
      name: (row.title && String(row.title).trim()) || "OpenCode Session",
      working_dir: row.directory || "",
      user_set_name: true,
      session_type: "user",
      engine: "opencode-server",
      created_at: toIsoTimestamp(row.time_created),
      updated_at: toIsoTimestamp(row.time_updated),
      ...(model ? { model } : {}),
      conversation: sliced,
      ...(historyMeta ? { historyPage: historyMeta } : {})
    };
  } catch {
    return null;
  } finally {
    if (db) try { db.close(); } catch {}
  }
}

function deleteOpencodeSession(sessionId, { dbPath = resolveOpencodeDbPath() } = {}) {
  if (!isOpencodeSessionId(sessionId)) return { ok: false, error: "Invalid OpenCode session ID" };
  if (!dbPath || !fs.existsSync(dbPath)) return { ok: true, deleted: false };
  let db;
  try {
    db = new DatabaseSync(dbPath);
    db.prepare("DELETE FROM part WHERE session_id = ?").run(sessionId);
    db.prepare("DELETE FROM message WHERE session_id = ?").run(sessionId);
    const res = db.prepare("DELETE FROM session WHERE id = ?").run(sessionId);
    return { ok: true, deleted: (res?.changes || 0) > 0 };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (db) try { db.close(); } catch {}
  }
}

function renameOpencodeSession(sessionId, newName, { dbPath = resolveOpencodeDbPath() } = {}) {
  if (!isOpencodeSessionId(sessionId)) return { ok: false, error: "Invalid OpenCode session ID" };
  if (!dbPath || !fs.existsSync(dbPath)) return { ok: false, error: "OpenCode DB not found" };
  let db;
  try {
    db = new DatabaseSync(dbPath);
    const res = db.prepare("UPDATE session SET title = ?, time_updated = ? WHERE id = ?")
      .run(String(newName).trim(), Date.now(), sessionId);
    return { ok: (res?.changes || 0) > 0 };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (db) try { db.close(); } catch {}
  }
}

module.exports = {
  resolveOpencodeDbPath,
  isOpencodeSessionId,
  listOpencodeSessions,
  findOpencodeSession,
  getOpencodeSessionDetail,
  deleteOpencodeSession,
  renameOpencodeSession
};
