"use strict";
// Lessons store: parse lessons markdown files into entries, pick the few entries relevant to the
// current prompt (instead of injecting a fixed excerpt), and add new entries with dedupe/secret checks.
const fs = require("node:fs");
const path = require("node:path");

const SHARED_LESSONS_FILE = path.resolve(__dirname, "..", "lessons.md");
const MAX_ENTRY_CHARS = 420;
const DEFAULT_SELECT = { limit: 4, maxChars: 1800, minScore: 2.6 };
const RELATIVE_FLOOR = 0.45;
const OWN_BOOST = 1.1;
const SAME_SIGNATURE_MAX = 1;
const DUPLICATE_THRESHOLD = 0.55;

// Accent-insensitive folding so "phiên", "phien" and "PHIÊN" match each other.
function fold(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D")
    .toLowerCase();
}

const STOPWORDS = new Set((
  "the and for with not are but can use when from into this that then than must never only also each " +
  "always before after while without via per its has have was were will should does did any all one two " +
  "khi cua cho cac nhung mot nay neu thi lai duoc dung khong phai trong theo bang hoac van con roi sau truoc " +
  "luon cung tren duoi ngoai giua nhu voi tai den tu vao ra lam co the hay can nen chi moi rat qua rieng " +
  "file code test tool ban toi minh xem sua giup xu ly lenh cai nao gi day sao"
).split(/\s+/));

function tokenize(text) {
  const out = [];
  for (const raw of fold(text).split(/[^a-z0-9_.+#-]+/)) {
    const t = raw.replace(/^[.+#-]+|[.+#-]+$/g, "");
    if (t.length < 3 || t.length > 40 || STOPWORDS.has(t) || /^\d+$/.test(t)) continue;
    out.push(t);
    // split compound identifiers (session-file-diff, test_mobile.cjs) into parts as well
    if (/[._-]/.test(t)) for (const p of t.split(/[._-]+/)) if (p.length >= 3 && !STOPWORDS.has(p)) out.push(p);
  }
  return out;
}

// Matching model (tuned on real prompts):
// - Vietnamese is written in syllables, so one syllable ("lỗi", "nhập", "anh", "vai") is weak evidence; adjacent
//   syllable pairs ("đăng nhập", "giá trị") are phrases; technical words (deploy, sidebar, 9router) are strong.
// - When the query has diacritics, words are compared with diacritics ("vai" ≠ "vài", "che đó" ≠ "chế độ");
//   a query typed without accents falls back to accent-folded comparison.
// - Words that appear in almost every AI Hub request (hub, web, workspace, server, check...) are weak too.
const VI_SYLLABLE_RE = /^(?:ngh|ng|nh|ch|gh|gi|kh|ph|qu|th|tr|[bcdghklmnpqrstvx])?(?:[aeiouy]{1,3})(?:ch|ng|nh|[cmnpt])?$/;
const GENERIC_WORDS = new Set((
  "hub ai-hub ai-hub-data ai-hub-web web app workspace workspaces server check verify user users dev env http https " +
  "exe data api apis error errors state completed input output commit push pull update fix bug run code page " +
  "session sessions request response json html node log logs test tests file files folder path task tasks " +
  "continue latest review actual repeat done new old one"
).split(/\s+/));
// Particles/pronouns that never form a meaningful phrase (accented form, so "đăng" in "đăng nhập" is kept).
const BIGRAM_SKIP = new Set(("bạn tôi mình cái này kia lại rồi nhé nha giúp xem sao cho với của thì là và đi để đó " +
  "à ơ mà khi bị được đang đã sẽ cứ chứ gì đâu nào nhỉ hả vẫn còn cũng thế vậy nó").split(/\s+/));
const BIGRAM_SKIP_FOLDED = new Set([...BIGRAM_SKIP].map(w => fold(w)).filter(w => w !== "dang"));

function hasDiacritics(text) {
  return fold(text) !== String(text || "").toLowerCase();
}

function isWeakToken(t) {
  return VI_SYLLABLE_RE.test(t) || GENERIC_WORDS.has(t);
}

// Strip attachments, paths and URLs from the query: they add noise words (ai-hub-data, uploads, png...).
function cleanLessonQuery(text) {
  return String(text || "")
    .replace(/\[Đính kèm[^\]]*\]:?[^\n]*/gi, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/"?[A-Za-z]:\\[^\s"]*"?/g, " ")
    .replace(/(?:^|\s)\/[\w.-]+(?:\/[\w.-]+)+/g, " ")
    .slice(0, 1500);
}

function analyze(text) {
  const tokens = new Set(), exact = new Set(), weak = new Set(), bigrams = new Set(), foldedBigrams = new Set();
  let prev = null;
  for (const rawWord of String(text || "").toLowerCase().normalize("NFC").split(/[^\p{L}\p{N}_.+#-]+/u)) {
    const word = rawWord.replace(/^[.+#-]+|[.+#-]+$/g, "");
    const f = fold(word);
    if (!f) { prev = null; continue; }
    const isSyllable = /^[a-z]+$/.test(f) && VI_SYLLABLE_RE.test(f);
    const joinable = isSyllable && !BIGRAM_SKIP.has(word) && (f !== word || !BIGRAM_SKIP_FOLDED.has(f));
    if (prev && joinable) {
      bigrams.add(prev.word + "_" + word);
      foldedBigrams.add(prev.f + "_" + f);
    }
    prev = joinable ? { word, f } : null;
    for (const t of tokenize(f)) {
      tokens.add(t);
      if (isWeakToken(t)) weak.add(t);
    }
    // exact (accent-preserving) form: the whole word for syllables, folded tokens for technical words
    if (isSyllable) { if (word.length >= 2) exact.add(word); }
    else for (const t of tokenize(f)) exact.add(t);
  }
  return { tokens, exact, weak, bigrams, foldedBigrams, accented: hasDiacritics(text) };
}

const ENTRY_RE = /^\s*[-*]\s+(.*\S)\s*$/;

function parseLessons(content) {
  const entries = [];
  const lines = String(content || "").split(/\r?\n/);
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = ENTRY_RE.exec(line);
    if (m && !/^\s{2,}/.test(line)) {
      cur = { line: i + 1, text: m[1] };
      entries.push(cur);
    } else if (cur && /^\s{2,}\S/.test(line)) {
      cur.text += " " + line.trim().replace(/^[-*]\s+/, "");
    } else {
      cur = null;
    }
  }
  for (const e of entries) {
    const tag = /^\*{0,2}\[([^\]]{1,80})\]/.exec(e.text) || /^\*\*([^*]{1,80})\*\*/.exec(e.text);
    e.tag = tag ? tag[1] : "";
    e.tokens = tokenize(e.text);
    const ea = analyze(e.text);
    const prose = analyze(e.text.replace(/`[^`]*`/g, " "));
    const ta = analyze(e.tag);
    e.tokenSet = new Set(e.tokens);
    e.exact = ea.exact;
    e.bigrams = prose.bigrams;
    e.foldedBigrams = prose.foldedBigrams;
    e.tagTokens = ta.tokens;
    e.tagExact = ta.exact;
  }
  return entries;
}

const _cache = new Map();
function loadLessons(filePath) {
  try {
    const st = fs.statSync(filePath);
    const hit = _cache.get(filePath);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.entries;
    const entries = parseLessons(fs.readFileSync(filePath, "utf8"));
    _cache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, entries });
    return entries;
  } catch {
    return [];
  }
}

const WEAK_WEIGHT = 0.35;
const BIGRAM_WEIGHT = 1.4;

function scoreEntries(entries, query) {
  const qa = analyze(cleanLessonQuery(query));
  if (!qa.tokens.size || !entries.length) return [];
  // Accented query: compare exact words/bigrams; unaccented query: compare folded forms.
  const qTerms = qa.accented ? qa.exact : qa.tokens;
  const termsOf = (e) => (qa.accented ? e.exact : e.tokenSet);
  const bigramsOf = (e) => (qa.accented ? e.bigrams : e.foldedBigrams) || [];
  const queryBigrams = qa.accented ? qa.bigrams : qa.foldedBigrams;
  const df = new Map();
  for (const e of entries) {
    for (const t of termsOf(e)) df.set(t, (df.get(t) || 0) + 1);
    for (const b of bigramsOf(e)) df.set("~" + b, (df.get("~" + b) || 0) + 1);
  }
  const n = entries.length;
  const scored = [];
  for (const e of entries) {
    const tagTerms = qa.accented ? e.tagExact : e.tagTokens;
    let score = 0, strong = 0, phrases = 0, topicHit = false;
    const matched = [], strongTerms = [];
    for (const t of termsOf(e)) {
      if (!qTerms.has(t)) continue;
      // A word present in a large share of this notebook ("sso" in the SSO notebook) says nothing about the topic.
      const isWeak = isWeakToken(fold(t)) || (n >= 10 && (df.get(t) || 0) / n > 0.25);
      const inTag = tagTerms.has(t);
      score += Math.log(1 + n / (df.get(t) || 1)) * (inTag ? 1.6 : 1) * (isWeak ? WEAK_WEIGHT : 1);
      // The entry's topic word ("chớp" in "[chống chớp UI]") confirms relevance even if it is a syllable.
      if (inTag && (!isWeak || (fold(t).length >= 3 && !GENERIC_WORDS.has(fold(t))))) topicHit = true;
      if (!isWeak) { strong++; strongTerms.push(t); }
      matched.push(isWeak ? t : t.toUpperCase());
    }
    for (const b of bigramsOf(e)) {
      if (!queryBigrams.has(b)) continue;
      score += Math.log(1 + n / (df.get("~" + b) || 1)) * BIGRAM_WEIGHT;
      phrases++;
      if (tagTerms.has(b.split("_")[0]) && tagTerms.has(b.split("_")[1])) topicHit = true;
      matched.push(b);
    }
    // Evidence needed: a technical word, or two Vietnamese phrases ("giá trị" alone is too generic).
    if (!(strong >= 1 || phrases >= 2)) continue;
    scored.push({
      entry: e, matched, topicHit,
      evidence: strong + phrases,
      signature: strongTerms.sort().join("+") + (phrases ? "|p" + phrases : ""),
      score: score / Math.pow(Math.max(8, e.tokens.length) / 8, 0.3)
    });
  }
  return scored.sort((x, y) => y.score - x.score);
}

function compact(text, max = MAX_ENTRY_CHARS) {
  const t = String(text).replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

// Pick the most relevant lessons for the query within a strict char budget.
function selectRelevantLessons(filePaths, query, opts = {}) {
  const { limit, maxChars, minScore } = { ...DEFAULT_SELECT, ...opts };
  const pool = [];
  for (const fp of [].concat(filePaths).filter(Boolean)) {
    // The workspace's own notebook outranks shared lessons for the same overlap.
    const own = path.resolve(fp) !== path.resolve(SHARED_LESSONS_FILE);
    for (const s of scoreEntries(loadLessons(fp), query)) pool.push({ ...s, own, score: own ? s.score * OWN_BOOST : s.score, file: fp });
  }
  pool.sort((x, y) => y.score - x.score);
  // Drop the long tail: entries far weaker than the best match are usually coincidental word overlap.
  const floor = pool.length ? Math.max(minScore, pool[0].score * RELATIVE_FLOOR) : minScore;
  const picked = [];
  const perSignature = new Map();
  let used = 0;
  for (const s of pool) {
    if (picked.length >= limit) break;
    if (s.score < floor) continue;
    // One matched word is enough only when it is the entry's topic ([tag]).
    if (s.evidence < 2 && !s.topicHit) continue;
    // Many entries sharing just the same word (e.g. five "[9Router ...]" notes for "9router"): keep the best 2.
    if (s.evidence < 2) {
      const k = (perSignature.get(s.signature) || 0) + 1;
      perSignature.set(s.signature, k);
      if (k > SAME_SIGNATURE_MAX) continue;
    }
    const text = compact(s.entry.text);
    if (used + text.length > maxChars) continue;
    picked.push({ text, file: s.file, line: s.entry.line, score: Math.round(s.score * 100) / 100, matched: s.matched });
    used += text.length;
  }
  return picked;
}

function similarity(a, b) {
  const A = new Set(tokenize(a)), B = new Set(tokenize(b));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / Math.min(A.size, B.size);
}

function findSimilar(filePath, text, threshold = DUPLICATE_THRESHOLD) {
  return loadLessons(filePath)
    .map(e => ({ line: e.line, text: e.text, sim: similarity(text, e.text) }))
    .filter(x => x.sim >= threshold)
    .sort((a, b) => b.sim - a.sim);
}

const SECRET_VALUE_RE = /(eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bsk-[\w-]{16,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abpr]-[\w-]{10,}|\bAKIA[0-9A-Z]{16}\b|(?:password|passwd|pwd|token|secret|api[_-]?key)\s*[:=]\s*\S{6,})/i;
const PRIVATE_IP_RE = /\b(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7]))(?:\.\d{1,3}){2,3}\b/;

// Vietnamese text written through a non-UTF-8 console turns accented letters into "?" (gi?m, kh?i).
function looksMojibake(t) {
  if (/\uFFFD/.test(t)) return true;
  const plain = t.replace(/`[^`]*`/g, " ").replace(/https?:\S+/g, " ").replace(/[\w./-]+\?[\w=&%-]+=/g, " ");
  return (plain.match(/\p{L}\?\p{L}/gu) || []).length >= 2;
}

function validateLesson(text, { shared = false } = {}) {
  const errors = [];
  const t = String(text || "").trim();
  if (t.length < 20) errors.push("Bài học quá ngắn (<20 ký tự).");
  if (t.length > MAX_ENTRY_CHARS) errors.push(`Bài học quá dài (${t.length} > ${MAX_ENTRY_CHARS} ký tự); viết 1-2 câu.`);
  if (/[\r\n]/.test(t)) errors.push("Bài học phải nằm trên 1 dòng.");
  if (SECRET_VALUE_RE.test(t)) errors.push("Có vẻ chứa bí mật (token/mật khẩu/khóa).");
  if (looksMojibake(t)) errors.push("Có ký tự lỗi mã hóa (mojibake); ghi bằng UTF-8.");
  if (shared && PRIVATE_IP_RE.test(t)) errors.push("lessons.md chung là repo công khai: không ghi IP nội bộ; ghi vào file bài học của workspace.");
  return errors;
}

function formatEntry(text, tag) {
  let t = String(text).trim().replace(/^[-*]\s+/, "");
  if (tag && !/^\*{0,2}\[/.test(t)) t = `[${String(tag).trim()}] ${t}`;
  return "- " + t;
}

// Append (or replace a line) atomically, preserving the file's EOL style.
function addLesson(filePath, text, { tag = "", replaceLine = 0, force = false, shared = false } = {}) {
  const line = formatEntry(text, tag);
  const errors = validateLesson(line.slice(2), { shared });
  if (errors.length) return { ok: false, errors };
  const similar = findSimilar(filePath, line);
  if (similar.length && !force && !replaceLine) return { ok: false, duplicate: similar.slice(0, 3) };

  let content = "";
  try { content = fs.readFileSync(filePath, "utf8"); } catch {}
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content ? content.split(/\r?\n/) : [];
  if (replaceLine) {
    const idx = replaceLine - 1;
    if (!ENTRY_RE.test(lines[idx] || "")) return { ok: false, errors: [`Dòng ${replaceLine} không phải mục bài học.`] };
    lines[idx] = line;
  } else {
    while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
    if (!lines.length) lines.push("# Bài học riêng của workspace", "");
    lines.push(line);
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, lines.join(eol) + eol, "utf8");
  fs.renameSync(tmp, filePath);
  _cache.delete(filePath);
  return { ok: true, line, replaced: replaceLine || 0, size: fs.statSync(filePath).size };
}

module.exports = {
  SHARED_LESSONS_FILE,
  MAX_ENTRY_CHARS,
  fold,
  tokenize,
  analyze,
  cleanLessonQuery,
  parseLessons,
  loadLessons,
  selectRelevantLessons,
  findSimilar,
  similarity,
  validateLesson,
  looksMojibake,
  addLesson
};
