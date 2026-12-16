'use strict';
// Saved LLM endpoint profiles (OpenAI-compatible). Lets the Hub switch from 9Router to another
// gateway without editing env vars. Each profile owns its model catalog (display name, group, icon,
// context/output limits, default + summary models).
// Nothing is hard-coded here: on first run llm-profiles.json is seeded from llm-presets.json
// (${VAR:-default} placeholders read env vars, models "model-catalog" = public/model-catalog.js).
// After that every profile, including the seeded 9Router one, is ordinary data the user can edit,
// delete or restore from its preset. Stored outside Git because it contains API keys.
const fs = require('node:fs');
const path = require('node:path');
const catalog = require('./public/model-catalog.js');

const MAX_PROFILES = 50;
const MAX_MODELS = 300;
const MAX_SUMMARY_MODELS = 5;
const BUILTIN_GROUPS = new Map(catalog.providers.map(p => [p.id, p.name]));
const defaultFile = path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || '.', 'ai-hub', 'llm-profiles.json');
const defaultPresetsFile = path.join(__dirname, 'llm-presets.json');

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

// Model IDs/labels are rendered inside HTML templates in the model picker: restrict characters.
const SAFE_ID = /^[A-Za-z0-9._:@+\/\[\]-]{1,200}$/;
function cleanLabel(value, max) {
  return cleanText(typeof value === 'string' ? value.replace(/[<>"'`\\]/g, '') : value, max);
}

function cleanInt(value, min, max) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= min ? Math.min(n, max) : 0;
}

function normalizeBaseUrl(value) {
  const raw = cleanText(value, 500);
  if (!raw) throw new Error('Base URL không được để trống');
  let url;
  try { url = new URL(raw); } catch { throw new Error('Base URL không hợp lệ'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Base URL phải là http:// hoặc https://');
  if (url.username || url.password) throw new Error('Không nhúng tài khoản vào Base URL; hãy dùng ô API key');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

// "openai/gpt-4o" -> "openai"; "gpt-4o" -> "".
function guessGroup(id) {
  const i = id.indexOf('/');
  return i > 0 ? id.slice(0, i) : '';
}

// Accepts strings ("id"), objects ({ id, name, group, iconType, provider, tag, contextLimit, maxOutput })
// or newline/comma text.
function cleanModels(list, max = MAX_MODELS) {
  const src = Array.isArray(list) ? list : String(list || '').split(/[\r\n,]+/);
  const out = [];
  const seen = new Set();
  for (const item of src) {
    const obj = typeof item === 'string' ? { id: item } : (item && typeof item === 'object' ? item : {});
    const id = cleanText(obj.id, 200);
    if (!id || !SAFE_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const iconType = cleanText(obj.iconType, 20);
    const model = {
      id,
      name: cleanLabel(obj.name, 120) || id,
      group: cleanLabel(obj.group, 60),
      contextLimit: cleanInt(obj.contextLimit, 1000, 10000000),
      maxOutput: cleanInt(obj.maxOutput, 1, 1000000)
    };
    if (catalog.ICON_TYPES.includes(iconType)) model.iconType = iconType;
    const provider = cleanLabel(obj.provider, 60);
    if (provider) model.provider = provider;
    const tag = cleanLabel(obj.tag, 200);
    if (tag) model.tag = tag;
    // hidden: kept in the profile but not shown in the model picker.
    if (obj.hidden === true || obj.visible === false) model.hidden = true;
    out.push(model);
    if (out.length >= max) break;
  }
  return out;
}

function cleanProfileModelRefs(value, models, max) {
  const ids = new Set(models.map(m => m.id));
  const list = Array.isArray(value) ? value : [value];
  return [...new Set(list.map(v => cleanText(v, 200)).filter(id => ids.has(id)))].slice(0, max);
}

function makeId() {
  return 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function parseTarget(profile) {
  const url = new URL(profile.baseUrl);
  const https = url.protocol === 'https:';
  return {
    protocol: url.protocol,
    hostname: url.hostname.replace(/^\[|\]$/g, ''),
    port: Number(url.port || (https ? 443 : 80)),
    defaultPort: !url.port,
    basePath: url.pathname.replace(/\/+$/, ''),
    baseUrl: profile.baseUrl,
    apiKey: profile.apiKey || ''
  };
}

function maskKey(key) {
  if (!key) return '';
  return key.length <= 8 ? '••••' : '••••' + key.slice(-4);
}

// Shared 9Router catalog (public/model-catalog.js), used by presets with models: "model-catalog".
const CATALOG_MODELS = cleanModels(catalog.models);

function sanitizeProfile(p, existing) {
  const models = cleanModels(p.models);
  const shown = models.filter(m => !m.hidden);
  return {
    id: existing ? existing.id : (cleanText(p.id, 80) || makeId()),
    name: cleanLabel(p.name, 80) || 'Không tên',
    baseUrl: normalizeBaseUrl(p.baseUrl),
    apiKey: cleanText(p.apiKey, 1000),
    models,
    defaultModel: cleanProfileModelRefs(p.defaultModel, shown, 1)[0] || shown[0]?.id || '',
    summaryModels: cleanProfileModelRefs(p.summaryModels, models, MAX_SUMMARY_MODELS)
  };
}

// "${NAME}" / "${NAME:-fallback}" -> env value.
function expandEnv(value, env) {
  return typeof value === 'string'
    ? value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_, name, def) => env[name] || def || '')
    : value;
}

function readPresets(presetsFile, env) {
  try {
    const raw = JSON.parse(fs.readFileSync(presetsFile, 'utf8'));
    const out = [];
    for (const p of Array.isArray(raw.profiles) ? raw.profiles : []) {
      try {
        const profile = sanitizeProfile({
          ...p,
          baseUrl: expandEnv(p.baseUrl, env),
          apiKey: expandEnv(p.apiKey, env),
          models: p.models === 'model-catalog' ? CATALOG_MODELS : p.models
        });
        if (cleanText(p.id, 80) && !out.some(x => x.id === profile.id)) out.push(profile);
      } catch { /* skip invalid preset */ }
    }
    const active = cleanText(raw.active, 80);
    return { active: out.some(p => p.id === active) ? active : (out[0]?.id || ''), profiles: out.slice(0, MAX_PROFILES) };
  } catch {
    return { active: '', profiles: [] };
  }
}

function createLlmProfiles({ filename = defaultFile, presetsFile = defaultPresetsFile, env = process.env } = {}) {
  let state = null;
  let presetCache = null;
  const presets = () => (presetCache ||= readPresets(presetsFile, env));
  const clone = p => JSON.parse(JSON.stringify(p));

  function load() {
    if (state) return;
    state = { activeId: '', profiles: [] };
    let fromFile = false;
    try {
      if (fs.statSync(filename).size <= 4 * 1024 * 1024) {
        const saved = JSON.parse(fs.readFileSync(filename, 'utf8'));
        for (const p of Array.isArray(saved.profiles) ? saved.profiles : []) {
          try { state.profiles.push(sanitizeProfile(p)); } catch { /* skip damaged entry */ }
        }
        state.profiles = state.profiles.slice(0, MAX_PROFILES);
        state.activeId = cleanText(saved.activeId, 80);
        fromFile = state.profiles.length > 0;
      }
    } catch { /* first use */ }
    if (!fromFile) {
      // First run (or unreadable file): seed from llm-presets.json and persist.
      const seed = presets();
      state.profiles = seed.profiles.map(clone);
      state.activeId = seed.active;
      if (state.profiles.length) { try { save(); } catch { /* read-only disk: keep in memory */ } }
    }
    if (!state.profiles.some(p => p.id === state.activeId)) state.activeId = state.profiles[0]?.id || '';
  }

  function save() {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    const temp = filename + '.tmp';
    fs.writeFileSync(temp, JSON.stringify({ activeId: state.activeId, profiles: state.profiles }, null, 2), { mode: 0o600 });
    fs.renameSync(temp, filename);
  }

  function find(id) { load(); return state.profiles.find(p => p.id === id) || null; }
  function findPreset(id) { return presets().profiles.find(p => p.id === id) || null; }
  // null when no profile exists at all (every profile deleted is prevented; damaged file + no presets).
  function getActive() { load(); return find(state.activeId); }

  function publicView(p) {
    return {
      id: p.id, name: p.name, baseUrl: p.baseUrl, hasKey: !!p.apiKey, keyPreview: maskKey(p.apiKey),
      models: p.models.map(m => ({ ...m })), defaultModel: p.defaultModel, summaryModels: [...p.summaryModels],
      preset: !!findPreset(p.id)
    };
  }
  function presetView(p) {
    return { id: p.id, name: p.name, baseUrl: p.baseUrl, hasKey: !!p.apiKey, models: p.models.map(m => ({ ...m })), defaultModel: p.defaultModel, summaryModels: [...p.summaryModels] };
  }

  return {
    getActive,
    getTarget() { const p = getActive(); return p ? parseTarget(p) : null; },
    list() {
      load();
      return { activeId: state.activeId, profiles: state.profiles.map(publicView), presets: presets().profiles.map(presetView) };
    },
    upsert(input) {
      load();
      if (!input || typeof input !== 'object') throw new Error('Dữ liệu cấu hình không hợp lệ');
      const id = cleanText(input.id, 80);
      const existing = id ? state.profiles.find(p => p.id === id) : null;
      if (id && !existing) throw new Error('Không tìm thấy cấu hình');
      if (!existing && state.profiles.length >= MAX_PROFILES) throw new Error(`Tối đa ${MAX_PROFILES} cấu hình`);
      if (!cleanLabel(input.name, 80)) throw new Error('Tên cấu hình không được để trống');
      // New profile created from a preset may reuse the preset's key (e.g. ${NINE_ROUTER_KEY}).
      const presetKey = !existing && input.presetId ? (findPreset(cleanText(input.presetId, 80))?.apiKey || '') : '';
      const next = sanitizeProfile({
        ...input,
        // Empty key on edit keeps the stored key (the browser never receives it); clearKey removes it.
        apiKey: input.clearKey === true ? '' : (cleanText(input.apiKey, 1000) || existing?.apiKey || presetKey)
      }, existing);
      if (existing && existing.id === state.activeId && !next.models.some(m => !m.hidden)) {
        throw new Error('Cấu hình đang dùng phải có ít nhất 1 model được hiện');
      }
      if (existing) Object.assign(existing, next); else state.profiles.push(next);
      save();
      return publicView(next);
    },
    // Restore a seeded profile from llm-presets.json (URL/key/models). Returns true when it is active.
    reset(id) {
      load();
      const preset = findPreset(id);
      const existing = find(id);
      if (!preset || !existing) throw new Error('Cấu hình này không có bản mẫu để khôi phục');
      Object.assign(existing, clone(preset));
      save();
      return state.activeId === id;
    },
    remove(id) {
      load();
      if (!find(id)) throw new Error('Không tìm thấy cấu hình');
      if (state.profiles.length <= 1) throw new Error('Phải giữ lại ít nhất 1 cấu hình');
      const next = state.profiles.filter(p => p.id !== id);
      if (state.activeId === id) {
        const fallback = next.find(p => p.models.some(m => !m.hidden));
        if (!fallback) throw new Error('Không còn cấu hình nào có model để chuyển sang; hãy thêm model trước khi xoá');
        state.activeId = fallback.id;
      }
      state.profiles = next;
      save();
    },
    activate(id) {
      const p = find(id);
      if (!p) throw new Error('Không tìm thấy cấu hình');
      if (!p.models.some(m => !m.hidden)) throw new Error(`"${p.name}" chưa có model nào. Bấm Sửa → "Tải danh sách model từ /models" rồi Lưu trước khi dùng.`);
      if (state.activeId === id) return false;
      state.activeId = id;
      save();
      return true;
    },
    // Resolve a profile for a connection test: saved profile, or a draft that may reuse a saved/preset key.
    resolveForTest(input) {
      const saved = input?.id ? find(cleanText(input.id, 80)) : null;
      const presetKey = input?.presetId ? (findPreset(cleanText(input.presetId, 80))?.apiKey || '') : '';
      if (input && input.baseUrl) {
        return { baseUrl: normalizeBaseUrl(input.baseUrl), apiKey: cleanText(input.apiKey, 1000) || saved?.apiKey || presetKey };
      }
      if (!saved) throw new Error('Không tìm thấy cấu hình');
      return { baseUrl: saved.baseUrl, apiKey: cleanText(input?.apiKey, 1000) || saved.apiKey };
    }
  };
}

// Group key used by the model picker. Catalog groups (chatgpt/claude/gemini/kiro) keep their id so
// they reuse the original tabs, icons and sub-families; any other label becomes its own tab.
function groupKey(label) {
  const lower = String(label || '').trim().toLowerCase();
  if (BUILTIN_GROUPS.has(lower)) return lower;
  const slug = lower.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return 'custom-' + (slug || 'default');
}

// Base (non level-variant) models of a profile shaped for the model picker; hidden models are skipped.
function profileModels(profile) {
  const list = profile && Array.isArray(profile.models) ? profile.models.filter(m => !m.hidden) : [];
  const fallbackName = profile?.name || 'AI';
  return list.map(m => {
    const group = groupKey(m.group || fallbackName);
    const groupLabel = BUILTIN_GROUPS.get(group) || m.group || fallbackName;
    const limits = [m.contextLimit ? `Context ${m.contextLimit.toLocaleString('en-US')}` : '', m.maxOutput ? `Output ${m.maxOutput.toLocaleString('en-US')}` : ''].filter(Boolean).join(' · ');
    return {
      id: m.id, name: m.name || m.id, full: m.id,
      group, groupLabel,
      provider: m.provider || fallbackName,
      tag: m.tag || limits || ('Cấu hình: ' + fallbackName),
      iconType: m.iconType || 'openai',
      ...(m.contextLimit ? { contextLimit: m.contextLimit } : {}),
      ...(m.maxOutput ? { maxOutput: m.maxOutput } : {})
    };
  });
}

function findProfileModel(profile, modelId) {
  return (profile && Array.isArray(profile.models) ? profile.models : []).find(m => m.id === modelId) || null;
}

function joinUpstreamPath(basePath, reqUrl) {
  const url = String(reqUrl || '/');
  const rest = url === '/v1' ? '' : url.startsWith('/v1/') || url.startsWith('/v1?') ? url.slice(3) : url;
  return (String(basePath || '').replace(/\/+$/, '') + rest) || '/';
}

// GET {baseUrl}/models. Reads common metadata (OpenRouter/LiteLLM/OpenAI style) when present.
async function fetchProfileModels(profile, fetcher = fetch, timeoutMs = 10000) {
  const res = await fetcher(profile.baseUrl.replace(/\/+$/, '') + '/models', {
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    headers: profile.apiKey ? { Authorization: `Bearer ${profile.apiKey}` } : {}
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('Phản hồi /models không phải JSON'); }
  const list = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
  return cleanModels(list.map(m => {
    if (typeof m === 'string') return { id: m, group: guessGroup(m) };
    const id = m?.id || m?.name;
    if (typeof id !== 'string') return null;
    return {
      id,
      name: typeof m.name === 'string' && m.name !== id ? m.name : id,
      group: m.owned_by && m.owned_by !== 'system' && m.owned_by !== 'openai-internal' ? String(m.owned_by) : guessGroup(id),
      contextLimit: m.context_length || m.context_window || m.max_input_tokens || m.top_provider?.context_length,
      maxOutput: m.max_output_tokens || m.max_completion_tokens || m.top_provider?.max_completion_tokens
    };
  }).filter(Boolean), 3000);
}

module.exports = {
  createLlmProfiles, profileModels, findProfileModel, joinUpstreamPath,
  fetchProfileModels, normalizeBaseUrl, cleanModels, groupKey, expandEnv, CATALOG_MODELS
};
