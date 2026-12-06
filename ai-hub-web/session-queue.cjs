const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const MAX_SESSION_QUEUE = 5;

function createSessionQueue({ persistPath = null, maxQueue = MAX_SESSION_QUEUE } = {}) {
  const queues = new Map();
  const aliasToCanonical = new Map();

  function loadFromDisk() {
    if (!persistPath) return;
    try {
      if (!fs.existsSync(persistPath)) return;
      const raw = JSON.parse(fs.readFileSync(persistPath, "utf8") || "{}");
      if (raw && typeof raw.queues === "object" && raw.queues) {
        for (const [key, list] of Object.entries(raw.queues)) {
          if (key && Array.isArray(list) && list.length > 0) {
            const cleaned = list.slice(0, maxQueue).map(it => (it && typeof it === "object")
              ? { ...it, editing: false, editingBy: null, editingAt: null }
              : it);
            queues.set(key, cleaned);
            aliasToCanonical.set(key, key);
          }
        }
      }
    } catch {}
  }

  function saveToDisk() {
    if (!persistPath) return;
    try {
      fs.mkdirSync(path.dirname(persistPath), { recursive: true });
      const obj = {};
      for (const [key, list] of queues.entries()) {
        if (Array.isArray(list) && list.length > 0) {
          obj[key] = list;
        }
      }
      fs.writeFileSync(persistPath, JSON.stringify({ queues: obj, updatedAt: Date.now() }, null, 2), "utf8");
    } catch {}
  }

  loadFromDisk();

  function normalizeAliases(aliases, canonicalId) {
    const all = [];
    if (canonicalId && typeof canonicalId === "string") all.push(canonicalId.trim());
    if (Array.isArray(aliases)) {
      for (const a of aliases) {
        if (a && typeof a === "string" && a.trim() && !all.includes(a.trim())) {
          all.push(a.trim());
        }
      }
    } else if (aliases && typeof aliases === "string" && aliases.trim() && !all.includes(aliases.trim())) {
      all.push(aliases.trim());
    }
    return all;
  }

  function consolidate(aliases, preferredCanonical = null) {
    const ids = normalizeAliases(aliases, preferredCanonical);
    if (ids.length === 0) return { key: "", list: [] };
    let targetKey = (preferredCanonical && typeof preferredCanonical === "string" && preferredCanonical.trim())
      ? preferredCanonical.trim()
      : "";
    if (!targetKey) {
      for (const id of ids) {
        if (queues.has(id)) { targetKey = id; break; }
        const mapped = aliasToCanonical.get(id);
        if (mapped && queues.has(mapped)) { targetKey = mapped; break; }
      }
    }
    if (!targetKey) targetKey = ids[0];

    const merged = [];
    const seenIds = new Set();
    let mutated = false;
    const candidateKeys = new Set([targetKey]);
    for (const id of ids) {
      candidateKeys.add(id);
      const mapped = aliasToCanonical.get(id);
      if (mapped) candidateKeys.add(mapped);
    }

    for (const k of candidateKeys) {
      const existing = queues.get(k);
      if (Array.isArray(existing)) {
        for (const item of existing) {
          if (item && item.id && !seenIds.has(item.id)) {
            seenIds.add(item.id);
            merged.push(item);
          }
        }
        if (k !== targetKey) {
          queues.delete(k);
          mutated = true;
        }
      }
    }

    for (const id of ids) {
      if (aliasToCanonical.get(id) !== targetKey) {
        aliasToCanonical.set(id, targetKey);
      }
    }

    if (merged.length > 0) {
      const prev = queues.get(targetKey);
      if (!prev || prev.length !== merged.length || mutated) {
        queues.set(targetKey, merged);
        saveToDisk();
      }
    } else if (queues.has(targetKey)) {
      queues.delete(targetKey);
      saveToDisk();
    }

    return { key: targetKey, list: queues.get(targetKey) || [] };
  }

  function sanitizePublicItem(item, index) {
    return {
      id: item.id,
      position: index + 1,
      prompt: item.titlePrompt || item.prompt || "",
      rawPrompt: item.prompt || item.titlePrompt || "",
      model: item.model || "",
      auxiliaryModel: item.auxiliaryModel || "",
      engine: item.engine || "",
      cwd: item.cwd || "",
      queuedAt: item.queuedAt || Date.now(),
      editing: !!item.editing,
      editingBy: item.editingBy || null,
      editingAt: item.editingAt || null
    };
  }

  function list(aliases, canonicalId = null) {
    const { list: items } = consolidate(aliases, canonicalId);
    return items.map(sanitizePublicItem);
  }

  function count(aliases, canonicalId = null) {
    return consolidate(aliases, canonicalId).list.length;
  }

  function rekey(aliases, canonicalId) {
    return consolidate(aliases, canonicalId).list.map(sanitizePublicItem);
  }

  function get(aliases, queueId, canonicalId = null) {
    if (!queueId) return null;
    const { list: current } = consolidate(aliases, canonicalId);
    return current.find(item => item && item.id === queueId) || null;
  }

  function enqueue(aliases, canonicalId, payload = {}) {
    const prompt = typeof payload.prompt === "string" ? payload.prompt.trim() : "";
    if (!prompt) {
      return { ok: false, error: "Vui lòng nhập nội dung câu hỏi", items: list(aliases, canonicalId) };
    }
    const { key, list: current } = consolidate(aliases, canonicalId);
    if (!key) {
      return { ok: false, error: "Thiếu mã phiên chat", items: [] };
    }
    if (current.length >= maxQueue) {
      return {
        ok: false,
        full: true,
        maxQueue,
        error: `Hàng đợi của phiên này đã đầy (tối đa ${maxQueue} câu hỏi). Vui lòng đợi câu đang chạy hoàn tất.`,
        items: current.map(sanitizePublicItem)
      };
    }
    const titlePrompt = (typeof payload.titlePrompt === "string" && payload.titlePrompt.trim())
      ? payload.titlePrompt.trim()
      : prompt;
    const entry = {
      id: `q_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      prompt,
      titlePrompt,
      model: payload.model || "",
      auxiliaryModel: payload.auxiliaryModel || "",
      engine: payload.engine || "",
      cwd: payload.cwd || "",
      clientId: payload.clientId || null,
      queuedAt: Date.now(),
      editing: false,
      editingBy: null,
      editingAt: null
    };
    const updated = [...current, entry];
    queues.set(key, updated);
    saveToDisk();
    const publicItems = updated.map(sanitizePublicItem);
    return {
      ok: true,
      maxQueue,
      item: sanitizePublicItem(entry, updated.length - 1),
      items: publicItems
    };
  }

  function setEditing(aliases, queueId, editing = true, canonicalId = null, editingBy = null) {
    const { key, list: current } = consolidate(aliases, canonicalId);
    if (!key || current.length === 0) {
      return { ok: false, error: "Hàng đợi trống", items: [] };
    }
    let targetItem = null;
    let targetIdx = -1;
    let changed = false;
    for (let i = 0; i < current.length; i++) {
      const it = current[i];
      if (!it) continue;
      if (queueId === "*" && !editing) {
        if (it.editing || it.editingBy || it.editingAt) {
          it.editing = false;
          it.editingBy = null;
          it.editingAt = null;
          changed = true;
        }
      } else if (it.id === queueId) {
        const nextEditing = !!editing;
        const nextBy = nextEditing ? (editingBy || null) : null;
        if (Boolean(it.editing) !== nextEditing || (it.editingBy || null) !== nextBy) {
          it.editing = nextEditing;
          it.editingBy = nextBy;
          it.editingAt = nextEditing ? Date.now() : null;
          changed = true;
        }
        targetItem = it;
        targetIdx = i;
      } else if (editing && editingBy && it.editingBy === editingBy) {
        if (it.editing || it.editingBy || it.editingAt) {
          it.editing = false;
          it.editingBy = null;
          it.editingAt = null;
          changed = true;
        }
      }
    }
    if (queueId !== "*" && !targetItem) {
      return { ok: false, error: "Không tìm thấy câu hỏi trong hàng đợi", items: current.map(sanitizePublicItem) };
    }
    if (changed) {
      queues.set(key, current);
      saveToDisk();
    }
    return {
      ok: true,
      item: targetItem ? sanitizePublicItem(targetItem, targetIdx) : null,
      items: current.map(sanitizePublicItem)
    };
  }

  function update(aliases, queueId, patch = {}, canonicalId = null) {
    const { key, list: current } = consolidate(aliases, canonicalId);
    if (!key || current.length === 0 || !queueId) {
      return { ok: false, error: "Không tìm thấy câu hỏi trong hàng đợi", items: current.map(sanitizePublicItem) };
    }
    const idx = current.findIndex(item => item && item.id === queueId);
    if (idx === -1) {
      return { ok: false, error: "Câu hỏi này đã được chạy hoặc đã bị xóa khỏi hàng đợi", items: current.map(sanitizePublicItem) };
    }
    const target = current[idx];
    if (typeof patch.prompt === "string") {
      const nextPrompt = patch.prompt.trim();
      if (!nextPrompt) {
        return { ok: false, error: "Vui lòng nhập nội dung câu hỏi", items: current.map(sanitizePublicItem) };
      }
      target.prompt = nextPrompt;
      target.titlePrompt = (typeof patch.titlePrompt === "string" && patch.titlePrompt.trim())
        ? patch.titlePrompt.trim()
        : nextPrompt;
    } else if (typeof patch.titlePrompt === "string" && patch.titlePrompt.trim()) {
      target.titlePrompt = patch.titlePrompt.trim();
      target.prompt = patch.titlePrompt.trim();
    }
    if (typeof patch.model === "string" && patch.model.trim()) {
      target.model = patch.model.trim();
    }
    if (patch.auxiliaryModel !== undefined) {
      target.auxiliaryModel = patch.auxiliaryModel || "";
    }
    if (patch.editing !== undefined) {
      target.editing = !!patch.editing;
      target.editingBy = target.editing ? (patch.editingBy || target.editingBy || null) : null;
      target.editingAt = target.editing ? Date.now() : null;
    }
    queues.set(key, current);
    saveToDisk();
    return {
      ok: true,
      item: sanitizePublicItem(target, idx),
      items: current.map(sanitizePublicItem)
    };
  }

  function take(aliases, queueId, canonicalId = null) {
    const { key, list: current } = consolidate(aliases, canonicalId);
    if (!key || current.length === 0 || !queueId) return null;
    const idx = current.findIndex(item => item && item.id === queueId);
    if (idx === -1) return null;
    const [picked] = current.splice(idx, 1);
    if (current.length > 0) {
      queues.set(key, current);
    } else {
      queues.delete(key);
    }
    saveToDisk();
    return picked || null;
  }

  function shift(aliases, canonicalId = null) {
    const { key, list: current } = consolidate(aliases, canonicalId);
    if (!key || current.length === 0) return null;
    const [first, ...rest] = current;
    if (rest.length > 0) {
      queues.set(key, rest);
    } else {
      queues.delete(key);
    }
    saveToDisk();
    return first;
  }

  function remove(aliases, queueId, canonicalId = null) {
    const { key, list: current } = consolidate(aliases, canonicalId);
    if (!key || current.length === 0) return [];
    if (!queueId) return current.map(sanitizePublicItem);
    const filtered = current.filter(item => item.id !== queueId);
    if (filtered.length > 0) {
      queues.set(key, filtered);
    } else {
      queues.delete(key);
    }
    saveToDisk();
    return filtered.map(sanitizePublicItem);
  }

  function clear(aliases, canonicalId = null) {
    const { key } = consolidate(aliases, canonicalId);
    if (key && queues.has(key)) {
      queues.delete(key);
      saveToDisk();
    }
    return [];
  }

  return {
    maxQueue,
    list,
    count,
    rekey,
    get,
    enqueue,
    setEditing,
    update,
    take,
    peek: (aliases, canonicalId) => consolidate(aliases, canonicalId).list[0] || null,
    shift,
    remove,
    clear
  };
}

module.exports = {
  MAX_SESSION_QUEUE,
  createSessionQueue
};
