#!/usr/bin/env node
// Per-turn performance metrics read from goose's own per-step usage metadata (sessions.db, read-only).
// Used for the post-turn summary line and for before/after baselines:  node turn-metrics.cjs report [--days 7]
"use strict";
const path = require("node:path");

const DEFAULT_DB = path.join(process.env.APPDATA || "", "Block", "goose", "data", "sessions", "sessions.db");

function openDb(dbPath) {
  const { DatabaseSync } = require("node:sqlite");
  return new DatabaseSync(dbPath, { readOnly: true });
}

function safeJson(text) {
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

function countToolRequests(contentJson) {
  const content = safeJson(contentJson);
  if (!Array.isArray(content)) return 0;
  return content.filter(c => c && c.type === "toolRequest").length;
}

// rows: [{ content_json, metadata_json }] of assistant messages for one turn.
function aggregateSteps(rows) {
  const m = { steps: 0, toolCalls: 0, inputTokens: 0, outputTokens: 0, maxInputTokens: 0, llmMs: 0, ttftMs: 0, maxTtftMs: 0, cost: 0, model: "" };
  for (const row of rows) {
    const meta = safeJson(row.metadata_json) || {};
    const u = meta.usage;
    m.toolCalls += countToolRequests(row.content_json);
    if (!u) continue;
    m.steps++;
    const inp = Number(u.inputTokens) || 0;
    m.inputTokens += inp;
    m.outputTokens += Number(u.outputTokens) || 0;
    m.maxInputTokens = Math.max(m.maxInputTokens, inp);
    m.llmMs += Number(u.elapsedMs) || 0;
    const ttft = Number(u.timeToFirstTokenMs) || 0;
    m.ttftMs += ttft;
    m.maxTtftMs = Math.max(m.maxTtftMs, ttft);
    m.cost += Number(u.cost) || 0;
    if (!m.model && meta.inference?.requestedModel) m.model = meta.inference.requestedModel;
  }
  m.cost = Math.round(m.cost * 10000) / 10000;
  return m;
}

// Metrics for the assistant steps of one session written since turnStartMs (epoch ms).
function collectTurnMetrics(sessionId, turnStartMs, { dbPath = DEFAULT_DB, wallMs = 0 } = {}) {
  if (!sessionId) return null;
  let db;
  try {
    db = openDb(dbPath);
    const since = Math.floor((Number(turnStartMs) || 0) / 1000) - 1;
    const rows = db.prepare("SELECT content_json, metadata_json FROM messages WHERE session_id = ? AND role = 'assistant' AND created_timestamp >= ? ORDER BY id").all(sessionId, since);
    const ctx = db.prepare("SELECT total_tokens FROM sessions WHERE id = ?").get(sessionId);
    const m = aggregateSteps(rows);
    if (!m.steps) return null;
    m.contextTokens = Number(ctx?.total_tokens) || m.maxInputTokens;
    m.wallMs = Math.max(0, Number(wallMs) || 0);
    m.toolMs = m.wallMs ? Math.max(0, m.wallMs - m.llmMs) : 0;
    return m;
  } catch {
    return null;
  } finally {
    if (db) db.close();
  }
}

function fmtTok(n) {
  n = Number(n) || 0;
  return n >= 1000 ? (n / 1000).toFixed(n >= 100000 ? 0 : 1) + "k" : String(n);
}
function fmtMs(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  return s >= 60 ? Math.floor(s / 60) + "m" + String(s % 60).padStart(2, "0") + "s" : s + "s";
}
function formatTurnMetrics(m) {
  if (!m) return "";
  const parts = [m.steps + " bước", m.toolCalls + " tool", "ctx " + fmtTok(m.maxInputTokens), "in " + fmtTok(m.inputTokens), "out " + fmtTok(m.outputTokens), "LLM " + fmtMs(m.llmMs)];
  if (m.wallMs) parts.push("tổng " + fmtMs(m.wallMs));
  return parts.join(" · ");
}

// Baseline report across recent top-level sessions (quality-neutral: read-only).
function report({ days = 7, dbPath = DEFAULT_DB } = {}) {
  let db;
  try {
    db = openDb(dbPath);
    const since = Math.floor(Date.now() / 1000) - days * 86400;
    const rows = db.prepare(`SELECT m.metadata_json FROM messages m JOIN sessions s ON s.id = m.session_id
      WHERE m.role = 'assistant' AND m.created_timestamp >= ? AND s.session_type != 'sub_agent'`).all(since);
    const inputs = [], ttfts = [], elapsed = [];
    let cost = 0, out = 0;
    for (const r of rows) {
      const u = safeJson(r.metadata_json)?.usage;
      if (!u) continue;
      inputs.push(Number(u.inputTokens) || 0);
      ttfts.push(Number(u.timeToFirstTokenMs) || 0);
      elapsed.push(Number(u.elapsedMs) || 0);
      out += Number(u.outputTokens) || 0;
      cost += Number(u.cost) || 0;
    }
    const q = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
    const sum = arr => arr.reduce((a, b) => a + b, 0);
    const cache = db.prepare(`SELECT sum(accumulated_input_tokens) inp, sum(accumulated_cache_read_tokens) cr FROM sessions WHERE updated_at >= datetime(?, 'unixepoch')`).get(since);
    return {
      days, steps: inputs.length,
      inputTokens: { p50: q(inputs, 0.5), p90: q(inputs, 0.9), max: q(inputs, 1), total: sum(inputs) },
      ttftSec: { p50: q(ttfts, 0.5) / 1000, p90: q(ttfts, 0.9) / 1000, p99: q(ttfts, 0.99) / 1000 },
      stepSec: { p50: q(elapsed, 0.5) / 1000, p90: q(elapsed, 0.9) / 1000, totalHours: Math.round(sum(elapsed) / 36e5 * 10) / 10 },
      outputTokens: out,
      cacheReadRatio: cache?.inp ? Math.round((Number(cache.cr) || 0) / cache.inp * 1000) / 10 : 0,
      estimatedCost: Math.round(cost * 100) / 100
    };
  } finally {
    if (db) db.close();
  }
}

if (require.main === module) {
  const i = process.argv.indexOf("--days");
  const days = i > 0 ? Number(process.argv[i + 1]) || 7 : 7;
  if (process.argv[2] === "report") console.log(JSON.stringify(report({ days }), null, 2));
  else console.log("Usage: node turn-metrics.cjs report [--days 7]");
}

module.exports = { aggregateSteps, collectTurnMetrics, formatTurnMetrics, report };
