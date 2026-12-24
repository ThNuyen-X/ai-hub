#!/usr/bin/env node
"use strict";
// CLI ghi/tìm bài học, dùng thay cho việc đọc-sửa nguyên file lessons.md.
//   node lesson.cjs find "<từ khóa>" [--workspace <dir>] [--limit 8]
//   node lesson.cjs add  "<bài học 1-2 câu>" [--tag "Chủ đề"] [--workspace <dir> | --shared] [--replace <dòng>] [--force]
//   node lesson.cjs stats [--workspace <dir>]
//   node lesson.cjs audit [--workspace <dir>] [--prompts 300]  (chấm bài học bằng câu hỏi thật trong lịch sử phiên)
// Mặc định: workspace là AI Hub -> lessons.md chung; workspace khác -> file riêng ngoài Git.
const path = require("node:path");
const store = require("./lessons-store.cjs");
const { workspaceLessonsFile, fileSize, WORKSPACE_LESSONS_SOFT_LIMIT } = require("./workspace-lessons.cjs");

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--shared" || a === "--force" || a === "--json") out[a.slice(2)] = true;
    else if (a.startsWith("--")) out[a.slice(2)] = argv[++i];
    else out._.push(a);
  }
  return out;
}

function isHubWorkspace(cwd) {
  const c = path.resolve(cwd).toLowerCase();
  const hub = path.resolve(__dirname, "..").toLowerCase();
  return c === hub || c.startsWith(hub + path.sep);
}

function targets(args) {
  const ws = path.resolve(args.workspace || process.env.AI_HUB_AUX_CWD || process.cwd());
  const shared = store.SHARED_LESSONS_FILE;
  const own = isHubWorkspace(ws) ? "" : workspaceLessonsFile(ws);
  return { ws, shared, own, write: args.shared || !own ? shared : own };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const [cmd, ...rest] = args._;
  const text = rest.join(" ").trim();
  const t = targets(args);

  if (cmd === "find") {
    if (!text) return fail("Thiếu từ khóa.");
    const hits = store.selectRelevantLessons([t.own, t.shared], text, { limit: Number(args.limit) || 8, maxChars: 6000, minScore: 1 });
    if (args.json) return console.log(JSON.stringify(hits, null, 1));
    if (!hits.length) return console.log("(không có bài học liên quan)");
    for (const h of hits) console.log(`${path.basename(h.file)}:${h.line}  ${h.text}`);
    return;
  }

  if (cmd === "add") {
    if (!text) return fail("Thiếu nội dung bài học.");
    const shared = t.write === t.shared;
    const r = store.addLesson(t.write, text, { tag: args.tag, replaceLine: Number(args.replace) || 0, force: !!args.force, shared });
    if (r.duplicate) {
      console.log("Đã có mục gần giống, KHÔNG thêm. Sửa/gộp mục cũ bằng --replace <dòng> (hoặc --force nếu thật sự khác):");
      for (const d of r.duplicate) console.log(`  ${path.basename(t.write)}:${d.line} (giống ${Math.round(d.sim * 100)}%) ${d.text.slice(0, 200)}`);
      process.exitCode = 3;
      return;
    }
    if (!r.ok) return fail(r.errors.join("\n"));
    console.log(`${r.replaced ? "Đã thay dòng " + r.replaced : "Đã thêm"} vào ${t.write}`);
    if (!shared && r.size > WORKSPACE_LESSONS_SOFT_LIMIT) console.log(`Lưu ý: file đã ${Math.round(r.size / 1024)}KB > ${Math.round(WORKSPACE_LESSONS_SOFT_LIMIT / 1024)}KB, hãy gộp/xóa mục cũ.`);
    return;
  }

  if (cmd === "stats") {
    for (const f of [t.shared, t.own].filter(Boolean)) {
      console.log(`${f}: ${store.loadLessons(f).length} mục, ${Math.round(fileSize(f) / 1024)}KB`);
    }
    return;
  }

  if (cmd === "audit") return audit(t, Number(args.prompts) || 300);

  console.log("Dùng: node lesson.cjs find \"<từ khóa>\" | add \"<bài học>\" [--tag X] [--shared] [--replace N] [--force] | stats  [--workspace <dir>]");
  if (cmd) process.exitCode = 2;
}

function fail(msg) { console.error(msg); process.exitCode = 1; }

// Replays recent real user prompts of this workspace (goose sessions.db, read-only) through the selector:
// lessons that never match are dead weight or badly tagged; lessons matching a large share of prompts are too generic.
function recentPrompts(ws, limit) {
  const { DatabaseSync } = require("node:sqlite");
  const dbPath = path.join(process.env.APPDATA || "", "Block", "goose", "data", "sessions", "sessions.db");
  let db;
  const out = [];
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare("SELECT m.content_json AS c, s.working_dir AS wd FROM messages m JOIN sessions s ON s.id = m.session_id WHERE m.role = 'user' ORDER BY m.id DESC LIMIT ?").all(limit * 8);
    const seen = new Set();
    const norm = (p) => path.resolve(p || ".").toLowerCase();
    for (const r of rows) {
      if (norm(r.wd) !== norm(ws) && !(isHubWorkspace(ws) && isHubWorkspace(r.wd || "."))) continue;
      let txt = "";
      try { for (const p of JSON.parse(r.c)) if (p && p.type === "text") txt += p.text + " "; } catch {}
      txt = txt.replace(/<(turn-context|ai-hub-instructions|cross-engine-handoff|ai-hub-lessons|ai-hub-project-map|ai-hub-verify|ai-hub-scratch)\b[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/\s+/g, " ").trim();
      if (txt.length < 8 || /^(#\s*Conversation Summary|Your context was|Continue the interrupted)/i.test(txt)) continue;
      const k = txt.slice(0, 80);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(txt);
      if (out.length >= limit) break;
    }
  } catch (err) {
    fail("Không đọc được lịch sử phiên: " + err.message);
  } finally { if (db) db.close(); }
  return out;
}

function audit(t, limit) {
  const prompts = recentPrompts(t.ws, limit);
  if (!prompts.length) return console.log("(không có câu hỏi nào của workspace này trong lịch sử)");
  const files = [t.own, t.shared].filter(Boolean);
  const hits = new Map();
  let injected = 0, empty = 0;
  for (const q of prompts) {
    const picked = store.selectRelevantLessons(files, q);
    if (!picked.length) empty++;
    injected += picked.length;
    for (const p of picked) {
      const k = p.file + ":" + p.line;
      const h = hits.get(k) || { n: 0, sample: q };
      h.n++;
      hits.set(k, h);
    }
  }
  console.log(`Workspace: ${t.ws}\nCâu hỏi thật: ${prompts.length} | bài học nạp: ${injected} (TB ${(injected / prompts.length).toFixed(2)}/câu) | không nạp: ${empty}`);
  for (const f of files) {
    const entries = store.loadLessons(f);
    const dead = entries.filter(e => !hits.has(f + ":" + e.line));
    const generic = entries.filter(e => (hits.get(f + ":" + e.line)?.n || 0) / prompts.length > 0.15);
    console.log(`\n## ${path.basename(f)}: ${entries.length} mục, ${entries.length - dead.length} từng được chọn`);
    if (generic.length) {
      console.log("Quá chung chung (khớp >15% câu hỏi; nên thu hẹp tag/nội dung):");
      for (const e of generic) console.log(`  dòng ${e.line} (${hits.get(f + ":" + e.line).n} lần, vd: "${hits.get(f + ":" + e.line).sample.slice(0, 60)}") ${e.text.slice(0, 90)}`);
    }
    if (dead.length && !args_quiet) {
      console.log("Chưa từng khớp (kiểm tra lại tag/từ khóa, hoặc gộp/xóa nếu đã lỗi thời):");
      for (const e of dead) console.log(`  dòng ${e.line} ${e.text.slice(0, 110)}`);
    }
  }
}
const args_quiet = process.argv.includes("--quiet");

main();
