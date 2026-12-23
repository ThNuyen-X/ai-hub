"use strict";
// Batched read/search tools exposed through the hub_terminal MCP. They replace the common
// "grep -> read -> grep again" loop (3-6 LLM round trips) with one call, without hiding anything:
// output is bounded but always reports what was cut and how to read the rest.
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");

const READ_TOTAL_LIMIT = 120 * 1024;
const READ_FILE_LIMIT = 60 * 1024;
const SEARCH_LIMIT = 40 * 1024;

const TOOL_DEFS = [
  {
    name: "read_many",
    description: "Read several text files (or line ranges) in ONE call instead of many separate reads. Returns numbered lines. Use for files you already know you need; large files are bounded and the response says how to read the rest.",
    inputSchema: {
      type: "object",
      properties: {
        files: {
          type: "array", minItems: 1, maxItems: 20,
          items: {
            type: "object",
            properties: {
              path: { type: "string", description: "Absolute path or relative to the workspace" },
              start_line: { type: "integer", minimum: 1 },
              end_line: { type: "integer", minimum: 1 }
            },
            required: ["path"], additionalProperties: false
          }
        }
      },
      required: ["files"], additionalProperties: false
    }
  },
  {
    name: "search_context",
    description: "Search code (git grep, works outside git too) and return each match WITH surrounding lines in one call, so you can usually edit without a separate read. Prefer this over shell grep + reading files.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Extended regex (POSIX ERE)" },
        paths: { type: "array", items: { type: "string" }, maxItems: 20, description: "Files/dirs/globs to limit the search (relative to workspace)" },
        context: { type: "integer", minimum: 0, maximum: 30, default: 6 },
        ignore_case: { type: "boolean", default: false },
        max_matches: { type: "integer", minimum: 1, maximum: 200, default: 40 }
      },
      required: ["pattern"], additionalProperties: false
    }
  }
];

function workspaceRoot(env = process.env) {
  return path.resolve(env.AI_HUB_WORKSPACE || process.cwd());
}

function resolvePath(p, root) {
  const s = String(p || "").trim().replace(/^["']|["']$/g, "");
  return path.isAbsolute(s) ? path.normalize(s) : path.resolve(root, s);
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function readMany(args, env = process.env) {
  const root = workspaceRoot(env);
  const files = Array.isArray(args?.files) ? args.files.slice(0, 20) : [];
  if (!files.length) throw new Error("files is required");
  let budget = READ_TOTAL_LIMIT;
  const out = [];
  for (const spec of files) {
    const abs = resolvePath(spec.path, root);
    let header = "=== " + abs;
    try {
      const st = fs.statSync(abs);
      if (st.isDirectory()) { out.push(header + " (directory)\n" + fs.readdirSync(abs).slice(0, 200).join("\n")); continue; }
      if (st.size > 20 * 1024 * 1024) { out.push(header + ` (${Math.round(st.size / 1048576)} MB — too large, use start_line/end_line on a smaller file or shell tools)`); continue; }
      const buf = fs.readFileSync(abs);
      if (looksBinary(buf)) { out.push(header + ` (binary, ${st.size} bytes)`); continue; }
      const lines = buf.toString("utf8").split(/\r?\n/);
      if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop(); // trailing newline is not an extra line
      const start = Math.max(1, Number(spec.start_line) || 1);
      const end = Math.min(lines.length, Number(spec.end_line) || lines.length);
      const width = String(end).length;
      const limit = Math.min(READ_FILE_LIMIT, budget);
      let body = "";
      let last = start - 1;
      for (let i = start; i <= end; i++) {
        const line = String(i).padStart(width) + ": " + lines[i - 1] + "\n";
        if (body.length + line.length > limit) break;
        body += line;
        last = i;
      }
      header += ` (lines ${start}-${last} of ${lines.length})`;
      if (last < end) header += ` — TRUNCATED: continue with start_line=${last + 1}`;
      budget -= body.length;
      out.push(header + "\n" + body);
    } catch (e) {
      out.push(header + " — ERROR: " + e.message);
    }
    if (budget <= 0) { out.push("[read budget exhausted — request remaining files in another call]"); break; }
  }
  return out.join("\n");
}

function run(cmd, argv, cwd) {
  return new Promise(resolve => {
    execFile(cmd, argv, { cwd, timeout: 20000, windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: "utf8" },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === "number" ? err.code : -1) : 0, stdout: String(stdout || ""), stderr: String(stderr || err?.message || "") }));
  });
}

async function searchContext(args, env = process.env) {
  const root = workspaceRoot(env);
  const pattern = String(args?.pattern || "");
  if (!pattern) throw new Error("pattern is required");
  const ctx = Math.max(0, Math.min(30, Number.isFinite(Number(args?.context)) ? Number(args.context) : 6));
  const maxMatches = Math.max(1, Math.min(200, Number(args?.max_matches) || 40));
  const paths = (Array.isArray(args?.paths) ? args.paths : []).map(String).filter(Boolean).slice(0, 20);
  // A workspace nested in an ignored folder of an outer repo would see nothing via the index: search it as plain files.
  const inGit = (await run("git", ["rev-parse", "--is-inside-work-tree"], root)).code === 0
    && (await run("git", ["check-ignore", "-q", "."], root)).code !== 0;
  const argv = ["grep", "-n", "-I", "-E", "--full-name", "-C", String(ctx), "--max-count", String(maxMatches)];
  if (args?.ignore_case) argv.push("-i");
  // New (untracked) files matter as much as committed ones; ignored files stay excluded.
  argv.push(inGit ? "--untracked" : "--no-index");
  argv.push("-e", pattern, "--", ...paths);
  const r = await run("git", argv, root);
  if (r.code === 1) return `No matches for /${pattern}/ in ${root}${paths.length ? " (" + paths.join(", ") + ")" : ""}.`;
  if (r.code !== 0) throw new Error((r.stderr || "git grep failed").slice(0, 2000));
  let text = r.stdout;
  const matchCount = (text.match(/^[^\n]*?:\d+:/gm) || []).length;
  let note = `${matchCount} matching line(s) in ${root}, ±${ctx} lines context (max ${maxMatches} per file).`;
  if (text.length > SEARCH_LIMIT) {
    text = text.slice(0, SEARCH_LIMIT);
    text = text.slice(0, text.lastIndexOf("\n") + 1);
    note += " OUTPUT TRUNCATED — narrow `paths`/`pattern` or lower `context` to see the rest.";
  }
  return note + "\n" + text;
}

async function callCodeTool(name, args, env = process.env) {
  if (name === "read_many") return readMany(args, env);
  if (name === "search_context") return searchContext(args, env);
  throw new Error("Unknown tool: " + name);
}

function codeToolsEnabled(env = process.env) {
  return String(env.AI_HUB_CODE_TOOLS ?? "1") !== "0";
}

module.exports = { TOOL_DEFS, callCodeTool, readMany, searchContext, codeToolsEnabled };
