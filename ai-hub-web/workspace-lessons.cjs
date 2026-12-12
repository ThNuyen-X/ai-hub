const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { workspaceKey } = require("./workspace-path.cjs");

// Per-workspace lessons live outside every repo (ai-hub-data is gitignored) so project-specific
// infrastructure notes never leak into the public AI Hub repo or bloat the shared lessons.md.
const WORKSPACE_LESSONS_DIR = path.resolve(__dirname, "..", "ai-hub-data", "workspace-lessons");
const WORKSPACE_LESSONS_SOFT_LIMIT = 12000;

function workspaceLessonsFile(cwd) {
  if (!cwd) return "";
  const key = workspaceKey(cwd);
  if (!key) return "";
  const base = key.split(/[\\/]/).filter(Boolean).pop() || "root";
  const slug = base.replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "workspace";
  const hash = createHash("sha256").update(key).digest("hex").slice(0, 8);
  return path.join(WORKSPACE_LESSONS_DIR, `${slug}-${hash}.md`);
}

function fileSize(filePath) {
  try { return fs.statSync(filePath).size; } catch { return 0; }
}

module.exports = {
  WORKSPACE_LESSONS_DIR,
  WORKSPACE_LESSONS_SOFT_LIMIT,
  workspaceLessonsFile,
  fileSize
};
