'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_THREADS = 2000;
const MAX_SEGMENTS_PER_THREAD = 50;
const defaultFile = path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || '.', 'ai-hub', 'session-threads.json');

function isOpencodeId(id) {
  return typeof id === 'string' && /^ses_[A-Za-z0-9_-]+$/.test(id.trim());
}

function inferFamily(engine, sessionId) {
  const e = String(engine || '').trim().toLowerCase();
  if (e === 'opencode' || e === 'opencode-server') return 'opencode';
  if (e === 'goose' || e === 'goose-cli' || e === 'goose-acp') return 'goose';
  return isOpencodeId(sessionId) ? 'opencode' : 'goose';
}

function inferEngine(engine, sessionId) {
  const e = String(engine || '').trim();
  if (e) return e;
  return isOpencodeId(sessionId) ? 'opencode-server' : 'goose';
}

function cleanSegment(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId.trim() : '';
  if (!sessionId) return null;
  const engine = inferEngine(raw.engine, sessionId);
  const family = inferFamily(raw.family || engine, sessionId);
  const linkedAt = Number.isFinite(Number(raw.linkedAt)) ? Number(raw.linkedAt) : Date.now();
  return { sessionId, engine, family, linkedAt };
}

function createThreadStore(filename = defaultFile) {
  let loaded = false;
  // threadId -> { id, title, updatedAt, segments: [{ sessionId, engine, family, linkedAt }] }
  let threads = new Map();
  // sessionId -> threadId
  let sessionIndex = new Map();

  function rebuildIndex() {
    sessionIndex = new Map();
    for (const [tid, thread] of threads.entries()) {
      for (const seg of thread.segments) {
        sessionIndex.set(seg.sessionId, tid);
      }
    }
  }

  function load() {
    if (loaded) return;
    loaded = true;
    threads = new Map();
    sessionIndex = new Map();
    try {
      if (!fs.existsSync(filename)) return;
      if (fs.statSync(filename).size > 5 * 1024 * 1024) return;
      const saved = JSON.parse(fs.readFileSync(filename, 'utf8'));
      const rawThreads = saved && typeof saved === 'object' && saved.threads && typeof saved.threads === 'object'
        ? saved.threads
        : {};
      for (const [tid, rawThread] of Object.entries(rawThreads)) {
        if (!rawThread || typeof rawThread !== 'object') continue;
        const id = typeof rawThread.id === 'string' && rawThread.id.trim() ? rawThread.id.trim() : tid;
        const seen = new Set();
        const segments = [];
        for (const rawSeg of Array.isArray(rawThread.segments) ? rawThread.segments : []) {
          const seg = cleanSegment(rawSeg);
          if (!seg || seen.has(seg.sessionId)) continue;
          seen.add(seg.sessionId);
          segments.push(seg);
        }
        if (segments.length < 2) continue;
        threads.set(id, {
          id,
          title: typeof rawThread.title === 'string' ? rawThread.title.trim() : '',
          updatedAt: Number.isFinite(Number(rawThread.updatedAt)) ? Number(rawThread.updatedAt) : Date.now(),
          segments: segments.slice(-MAX_SEGMENTS_PER_THREAD)
        });
      }
      rebuildIndex();
    } catch {
      threads = new Map();
      sessionIndex = new Map();
    }
  }

  function pruneIfNeeded() {
    if (threads.size <= MAX_THREADS) return;
    const sorted = Array.from(threads.values()).sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));
    const toRemove = sorted.length - MAX_THREADS;
    for (let i = 0; i < toRemove; i++) {
      threads.delete(sorted[i].id);
    }
    rebuildIndex();
  }

  function save() {
    pruneIfNeeded();
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    const obj = { version: 1, threads: {} };
    for (const [tid, thread] of threads.entries()) {
      obj.threads[tid] = thread;
    }
    const temp = filename + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(obj), { mode: 0o600 });
    fs.renameSync(temp, filename);
  }

  function cloneThread(thread) {
    if (!thread) return null;
    return {
      id: thread.id,
      title: thread.title || '',
      updatedAt: thread.updatedAt,
      segments: thread.segments.map(s => ({ ...s }))
    };
  }

  function getThreadBySessionId(sessionId) {
    load();
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!sid) return null;
    const tid = sessionIndex.get(sid);
    return tid ? cloneThread(threads.get(tid)) : null;
  }

  function getHeadSessionId(sessionId) {
    load();
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!sid) return sid;
    const tid = sessionIndex.get(sid);
    if (!tid) return sid;
    const thread = threads.get(tid);
    if (!thread || !thread.segments.length) return sid;
    return thread.segments[thread.segments.length - 1].sessionId;
  }

  function getAllSegmentIds(sessionId) {
    load();
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!sid) return [];
    const tid = sessionIndex.get(sid);
    if (!tid) return [sid];
    const thread = threads.get(tid);
    if (!thread || !thread.segments.length) return [sid];
    return thread.segments.map(s => s.sessionId);
  }

  function isHiddenPredecessor(sessionId) {
    load();
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!sid) return false;
    const tid = sessionIndex.get(sid);
    if (!tid) return false;
    const thread = threads.get(tid);
    if (!thread || thread.segments.length < 2) return false;
    return thread.segments[thread.segments.length - 1].sessionId !== sid;
  }

  function linkHandoff({ fromSessionId, fromEngine = '', toSessionId, toEngine = '', title = '' } = {}) {
    load();
    const fromId = typeof fromSessionId === 'string' ? fromSessionId.trim() : '';
    const toId = typeof toSessionId === 'string' ? toSessionId.trim() : '';
    if (!fromId || !toId || fromId === toId) return null;

    const now = Date.now();
    const fromTid = sessionIndex.get(fromId);
    const toTid = sessionIndex.get(toId);
    let thread;

    if (fromTid && threads.has(fromTid)) {
      thread = threads.get(fromTid);
    } else {
      const newTid = `thr_${now}_${Math.random().toString(36).slice(2, 7)}`;
      thread = {
        id: newTid,
        title: typeof title === 'string' ? title.trim() : '',
        updatedAt: now,
        segments: [{
          sessionId: fromId,
          engine: inferEngine(fromEngine, fromId),
          family: inferFamily(fromEngine, fromId),
          linkedAt: now - 1
        }]
      };
      threads.set(newTid, thread);
    }

    // If toId somehow already belonged to a different thread, detach it cleanly
    if (toTid && toTid !== thread.id && threads.has(toTid)) {
      const other = threads.get(toTid);
      other.segments = other.segments.filter(s => s.sessionId !== toId);
      if (other.segments.length < 2) threads.delete(toTid);
    }

    const existingTo = thread.segments.find(s => s.sessionId === toId);
    if (!existingTo) {
      thread.segments.push({
        sessionId: toId,
        engine: inferEngine(toEngine, toId),
        family: inferFamily(toEngine, toId),
        linkedAt: now
      });
      if (thread.segments.length > MAX_SEGMENTS_PER_THREAD) {
        thread.segments = thread.segments.slice(-MAX_SEGMENTS_PER_THREAD);
      }
    }
    if (!thread.title && typeof title === 'string' && title.trim()) {
      thread.title = title.trim();
    }
    thread.updatedAt = now;
    rebuildIndex();
    save();
    return cloneThread(thread);
  }

  function replaceSegmentId(oldId, newId) {
    load();
    const prev = typeof oldId === 'string' ? oldId.trim() : '';
    const next = typeof newId === 'string' ? newId.trim() : '';
    if (!prev || !next || prev === next) return false;
    const tid = sessionIndex.get(prev);
    if (!tid || !threads.has(tid)) return false;

    const thread = threads.get(tid);
    const prevIdx = thread.segments.findIndex(s => s.sessionId === prev);
    if (prevIdx < 0) return false;

    const nextIdx = thread.segments.findIndex(s => s.sessionId === next);
    if (nextIdx >= 0) {
      // Already contains newId: remove the stale temp entry
      thread.segments.splice(prevIdx, 1);
    } else {
      const seg = thread.segments[prevIdx];
      seg.sessionId = next;
      seg.family = inferFamily(seg.engine, next);
    }
    thread.updatedAt = Date.now();
    rebuildIndex();
    save();
    return true;
  }

  function renameThread(sessionId, newTitle) {
    load();
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const title = typeof newTitle === 'string' ? newTitle.trim() : '';
    if (!sid || !title) return false;
    const tid = sessionIndex.get(sid);
    if (!tid || !threads.has(tid)) return false;
    const thread = threads.get(tid);
    thread.title = title;
    thread.updatedAt = Date.now();
    save();
    return true;
  }

  function removeThreadBySessionId(sessionId) {
    load();
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!sid) return [];
    const tid = sessionIndex.get(sid);
    if (!tid || !threads.has(tid)) return [sid];
    const thread = threads.get(tid);
    const ids = thread.segments.map(s => s.sessionId);
    threads.delete(tid);
    rebuildIndex();
    save();
    return ids;
  }

  function mergeSessionsList(rawList, isTechnicalNameFn = null) {
    load();
    if (!Array.isArray(rawList) || rawList.length === 0 || threads.size === 0) {
      return Array.isArray(rawList) ? rawList : [];
    }

    const byTid = new Map();
    const standalone = [];

    for (const item of rawList) {
      if (!item || !item.id) continue;
      const tid = sessionIndex.get(item.id) || (item.tempName ? sessionIndex.get(item.tempName) : null);
      if (!tid || !threads.has(tid)) {
        standalone.push(item);
        continue;
      }
      if (!byTid.has(tid)) byTid.set(tid, []);
      byTid.get(tid).push(item);
    }

    if (byTid.size === 0) return rawList;

    const mergedThreadEntries = new Map();
    for (const [tid, items] of byTid.entries()) {
      const thread = threads.get(tid);
      const orderMap = new Map();
      thread.segments.forEach((seg, idx) => orderMap.set(seg.sessionId, idx));

      // Pick the latest segment present in rawList as the canonical visible entry
      items.sort((a, b) => {
        const ia = orderMap.has(a.id) ? orderMap.get(a.id) : (a.tempName && orderMap.has(a.tempName) ? orderMap.get(a.tempName) : -1);
        const ib = orderMap.has(b.id) ? orderMap.get(b.id) : (b.tempName && orderMap.has(b.tempName) ? orderMap.get(b.tempName) : -1);
        return ib - ia;
      });
      const primary = items[0];

      // Aggregate metadata across segments
      let isRunning = false;
      let queuedCount = 0;
      let newestDate = primary.date || '';
      let newestMs = Date.parse(newestDate) || 0;
      let bestName = primary.name || '';
      const isTech = (n) => typeof isTechnicalNameFn === 'function' ? isTechnicalNameFn(n) : (!n || /^session_\d+$/i.test(n));

      for (const it of items) {
        if (it.isRunning) isRunning = true;
        if (Number(it.queuedCount) > 0) queuedCount += Number(it.queuedCount);
        const ms = Date.parse(it.date || '') || 0;
        if (ms > newestMs) {
          newestMs = ms;
          newestDate = it.date;
        }
        if (isTech(bestName) && it.name && !isTech(it.name)) {
          bestName = it.name;
        }
      }
      if (thread.title && (isTech(bestName) || !bestName)) {
        bestName = thread.title;
      }

      const merged = {
        ...primary,
        name: bestName || primary.name,
        date: newestDate || primary.date,
        isRunning,
        ...(queuedCount > 0 ? { queuedCount } : {}),
        threadId: thread.id,
        segmentCount: thread.segments.length,
        threadSegments: thread.segments.map(s => ({ sessionId: s.sessionId, engine: s.engine, family: s.family }))
      };
      if (queuedCount === 0) delete merged.queuedCount;
      mergedThreadEntries.set(tid, merged);
    }

    // Preserve original ordering: emit each thread once at the position of its first appearance
    const emittedTids = new Set();
    const result = [];
    for (const item of rawList) {
      if (!item || !item.id) continue;
      const tid = sessionIndex.get(item.id) || (item.tempName ? sessionIndex.get(item.tempName) : null);
      if (!tid || !mergedThreadEntries.has(tid)) {
        result.push(item);
        continue;
      }
      if (emittedTids.has(tid)) continue;
      emittedTids.add(tid);
      result.push(mergedThreadEntries.get(tid));
    }
    return result;
  }

  return {
    getThreadBySessionId,
    getHeadSessionId,
    getAllSegmentIds,
    isHiddenPredecessor,
    linkHandoff,
    replaceSegmentId,
    renameThread,
    removeThreadBySessionId,
    mergeSessionsList
  };
}

function sliceMergedConversation(conversation, historyOptions) {
  const list = Array.isArray(conversation) ? conversation : [];
  if (!historyOptions) {
    return { conversation: list, historyPage: null };
  }
  const limit = Math.max(1, Math.min(100, Number(historyOptions.limit) || 60));
  const beforeNum = Number(historyOptions.before);
  const endIndex = (Number.isSafeInteger(beforeNum) && beforeNum > 0)
    ? Math.min(list.length, beforeNum)
    : list.length;
  const startIndex = Math.max(0, endIndex - limit);
  const slice = list.slice(startIndex, endIndex);
  const hasMore = startIndex > 0;
  return {
    conversation: slice,
    historyPage: { hasMore, before: hasMore ? startIndex : null, limit }
  };
}

module.exports = {
  createThreadStore,
  sliceMergedConversation,
  inferFamily,
  inferEngine
};
