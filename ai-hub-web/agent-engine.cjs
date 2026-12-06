"use strict";

const { spawn, execSync } = require("node:child_process");

const DEFAULT_ENGINE_ID = "goose-cli";

function killCliProcess(proc, { asyncKill = false, spawnImpl = spawn, execSyncImpl = execSync } = {}) {
  if (!proc) return;
  const pid = proc.pid;
  if (!pid) {
    try { if (typeof proc.kill === "function") proc.kill(); } catch {}
    return;
  }
  try {
    if (process.platform === "win32") {
      if (asyncKill) {
        try {
          spawnImpl("taskkill", ["/pid", String(pid), "/f", "/t"], { windowsHide: true, stdio: "ignore" });
        } catch {
          try { proc.kill(); } catch {}
        }
      } else {
        try {
          execSyncImpl(`taskkill /pid ${pid} /f /t`, { windowsHide: true });
        } catch {
          try { proc.kill(); } catch {}
        }
      }
    } else {
      process.kill(pid);
    }
  } catch {}
}

function stopTurnHandle(handle, opts = {}) {
  if (!handle) return;
  if (typeof handle.stopTurn === "function") {
    try { handle.stopTurn(opts); } catch {}
    return;
  }
  killCliProcess(handle, opts);
}

function createGooseCliEngine({ goosePath = "goose", spawnImpl = spawn, execSyncImpl = execSync } = {}) {
  return {
    id: DEFAULT_ENGINE_ID,
    label: "Goose CLI",
    mode: "cli",
    isAvailable() {
      return Boolean(goosePath);
    },
    startTurn({ args, cwd, env } = {}) {
      const child = spawnImpl(goosePath, args, { cwd, env, windowsHide: true });
      child.engine = DEFAULT_ENGINE_ID;
      child.stopTurn = (opts = {}) => killCliProcess(child, { ...opts, spawnImpl, execSyncImpl });
      return child;
    },
    stopTurn(handle, opts = {}) {
      killCliProcess(handle, { ...opts, spawnImpl, execSyncImpl });
    }
  };
}

function createEngineRegistry({ goosePath = "goose", defaultEngineId, spawnImpl = spawn, execSyncImpl = execSync } = {}) {
  const engines = new Map();
  const fallbackId = String(defaultEngineId || process.env.AI_HUB_ENGINE || DEFAULT_ENGINE_ID).trim().toLowerCase() || DEFAULT_ENGINE_ID;

  function register(engine) {
    if (!engine || !engine.id) throw new Error("Engine must have an id");
    const id = String(engine.id).trim().toLowerCase();
    engines.set(id, { ...engine, id });
    return engines.get(id);
  }

  register(createGooseCliEngine({ goosePath, spawnImpl, execSyncImpl }));

  function get(id) {
    if (!id) return null;
    return engines.get(String(id).trim().toLowerCase()) || null;
  }

  function resolve(requestedId) {
    const req = String(requestedId || "").trim().toLowerCase();
    if (req) {
      const candidate = engines.get(req);
      if (candidate && candidate.isAvailable()) return candidate;
    }
    const preferred = engines.get(fallbackId);
    if (preferred && preferred.isAvailable()) return preferred;
    return engines.get(DEFAULT_ENGINE_ID);
  }

  function list() {
    const out = [];
    for (const eng of engines.values()) {
      let available = false;
      try { available = Boolean(eng.isAvailable()); } catch { available = false; }
      out.push({
        id: eng.id,
        label: eng.label || eng.id,
        mode: eng.mode || "cli",
        available
      });
    }
    return out;
  }

  function getDefaultId() {
    const resolved = resolve(fallbackId);
    return resolved ? resolved.id : DEFAULT_ENGINE_ID;
  }

  return {
    register,
    get,
    resolve,
    list,
    getDefaultId
  };
}

module.exports = {
  DEFAULT_ENGINE_ID,
  killCliProcess,
  stopTurnHandle,
  createGooseCliEngine,
  createEngineRegistry
};
