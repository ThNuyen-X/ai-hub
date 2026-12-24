"use strict";
// Post-turn self verification: after a turn that edited files, run cheap, side-effect-free syntax checks
// (node --check for JS, JSON.parse for JSON) on exactly those files. Failures are shown to the user and handed to the
// agent at the start of its NEXT turn (hidden <ai-hub-verify> block), so "done" with a broken file gets caught.
// Purely additive: nothing is blocked or rewritten. Disable with AI_HUB_POST_TURN_CHECK=0.
const fsp = require("node:fs/promises");
const path = require("node:path");
const { execFile } = require("node:child_process");

const JS_EXT = new Set([".js", ".cjs", ".mjs"]);
const MAX_FILES = 12;
const pending = new Map(); // sessionKey -> { text, at }
const PENDING_TTL_MS = 6 * 60 * 60 * 1000;

function enabled(env = process.env) {
  return String(env.AI_HUB_POST_TURN_CHECK ?? "1") !== "0";
}

function nodeCheck(file) {
  return new Promise(resolve => {
    execFile(process.execPath, ["--check", file], { timeout: 15000, windowsHide: true, encoding: "utf8" },
      (err, _out, stderr) => {
        if (!err) return resolve("");
        // stderr: "<file>:<line>\n<code>\n   ^\n\nSyntaxError: msg\n    at ..." -> keep "line N: SyntaxError: msg | <code>"
        const lines = String(stderr || err.message).split(/\r?\n/);
        const loc = (lines[0].match(/:(\d+)\s*$/) || [])[1];
        const msg = lines.find(l => /^\w*Error\b/.test(l.trim())) || lines.find(Boolean) || "syntax error";
        resolve(((loc ? "line " + loc + ": " : "") + msg.trim() + (lines[1] && loc ? " | " + lines[1].trim().slice(0, 160) : "")).slice(0, 400));
      });
  });
}

async function jsonCheck(file) {
  try {
    const text = await fsp.readFile(file, "utf8");
    if (text.length > 5 * 1024 * 1024) return "";
    JSON.parse(text.replace(/^\uFEFF/, ""));
    return "";
  } catch (e) {
    return e.code === "ENOENT" ? "" : String(e.message).slice(0, 300);
  }
}

// files: [{ path, status }] as produced by session-file-diff. Returns [{ path, error }].
async function checkFiles(files) {
  const targets = (Array.isArray(files) ? files : [])
    .filter(f => f && f.path && f.status !== "deleted")
    .map(f => f.path)
    .filter(p => JS_EXT.has(path.extname(p).toLowerCase()) || (path.extname(p).toLowerCase() === ".json" && !/(^|[\\/])(tsconfig|jsconfig|\.eslintrc)[^\\/]*\.json$/i.test(p)))
    .filter(p => !/[\\/](node_modules|dist|build)[\\/]/i.test(p))
    .slice(0, MAX_FILES);
  const results = await Promise.all(targets.map(async p => {
    try { await fsp.access(p); } catch { return null; }
    const error = path.extname(p).toLowerCase() === ".json" ? await jsonCheck(p) : await nodeCheck(p);
    if (!error) return null;
    // The file vanished mid-check (turn scratch dir cleaned right after the turn): not a syntax error.
    try { await fsp.access(p); } catch { return null; }
    if (/Cannot find module/i.test(error) && error.includes(p)) return null;
    return { path: p, error };
  }));
  return { checked: targets.length, failures: results.filter(Boolean) };
}

function remember(sessionKeys, failures) {
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.at > PENDING_TTL_MS) pending.delete(k);
  const keys = (Array.isArray(sessionKeys) ? sessionKeys : [sessionKeys]).filter(Boolean);
  const entry = { failures, at: now }; // shared by all aliases so one take clears them all
  for (const k of keys) {
    if (failures.length) pending.set(k, entry);
    else pending.delete(k);
  }
}

// One-shot: returns the hidden block for the next turn and clears it.
function takeVerifyBlock(sessionKeys) {
  const keys = (Array.isArray(sessionKeys) ? sessionKeys : [sessionKeys]).filter(Boolean);
  let hit = null;
  for (const k of keys) {
    const v = pending.get(k);
    if (v && !hit) hit = v;
    pending.delete(k);
  }
  if (!hit) return "";
  for (const [k, v] of pending) if (v === hit) pending.delete(k);
  return "<ai-hub-verify>\nAI Hub tự kiểm tra cú pháp sau lượt trước và phát hiện lỗi (chưa sửa). Ưu tiên khắc phục nếu liên quan, rồi kiểm chứng lại:\n" +
    hit.failures.map(f => `- ${f.path}: ${f.error.replace(/\s*\n\s*/g, " | ")}`).join("\n") + "\n</ai-hub-verify>\n\n";
}

module.exports = { enabled, checkFiles, remember, takeVerifyBlock, _pending: pending };
