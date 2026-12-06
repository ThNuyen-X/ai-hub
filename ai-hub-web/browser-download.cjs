'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { devEndpoint } = require('./browser-dev.cjs');

const DEFAULT_DOWNLOAD_DIR = path.resolve(__dirname, '..', 'ai-hub-data', 'scratch', 'up_file');

async function resolveDownloadDirectory(customPath) {
  const targetDir = (typeof customPath === 'string' && customPath.trim())
    ? path.resolve(customPath.trim())
    : DEFAULT_DOWNLOAD_DIR;
  try {
    const real = await fs.realpath(targetDir);
    const normalize = p => process.platform === 'win32' ? p.toLowerCase() : p;
    if (normalize(real) === normalize(targetDir) && (await fs.stat(real)).isDirectory()) return real;
  } catch (_) {}
  throw new Error('AI download directory must already exist and must not be redirected: ' + targetDir);
}

async function browserCdp() {
  const base = new URL(devEndpoint());
  const res = await fetch(new URL('/json/version', base), { signal: AbortSignal.timeout(3000), redirect: 'error' });
  if (!res.ok) throw new Error('Cannot connect to AI Hub Chrome downloads');
  const endpoint = new URL((await res.json()).webSocketDebuggerUrl);
  if (endpoint.protocol !== 'ws:' || endpoint.host !== base.host ||
      endpoint.username || endpoint.password || !/^\/devtools\/browser\/[\w-]+$/.test(endpoint.pathname)) {
    throw new Error('Invalid AI Hub Chrome debugging endpoint');
  }
  const ws = new WebSocket(endpoint);
  const pending = new Map();
  let id = 0;
  ws.addEventListener('message', event => {
    const reply = JSON.parse(event.data);
    pending.get(reply.id)?.(reply);
  });
  ws.addEventListener('close', () => {
    for (const settle of pending.values()) settle({ error: { message: 'Chrome disconnected' } });
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chrome connection timed out')), 3000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Chrome connection failed')); }, { once: true });
    });
  } catch (error) {
    ws.close();
    throw error;
  }
  return {
    close: () => ws.close(),
    call(method, params = {}) {
      return new Promise((resolve, reject) => {
        const requestId = ++id;
        const finish = reply => {
          clearTimeout(timer);
          pending.delete(requestId);
          if (reply.error) reject(new Error(reply.error.message));
          else resolve(reply.result);
        };
        const timer = setTimeout(() => finish({ error: { message: 'Chrome command timed out: ' + method } }), 3000);
        pending.set(requestId, finish);
        try { ws.send(JSON.stringify({ id: requestId, method, params })); }
        catch (error) { finish({ error }); }
      });
    }
  };
}

// Per-action auto-download guard for AI Hub Chrome:
// Enables auto-save to targetPath (or DEFAULT_DOWNLOAD_DIR when no path is given) ONLY during AI tool execution,
// then restores behavior: 'default' so user's manual downloads in the browser still show the Save As dialog.
async function withTaskDownloadBehavior(runAction, options = {}) {
  const connect = options.connect || browserCdp;
  const directory = options.directory || resolveDownloadDirectory;
  const customPath = options.downloadPath;
  let downloadPath;
  try {
    downloadPath = await directory(customPath);
  } catch (err) {
    if (customPath) throw err;
    return runAction();
  }
  let cdp;
  try {
    cdp = await connect();
    await cdp.call('Browser.setDownloadBehavior', {
      behavior: 'allow',
      downloadPath,
      eventsEnabled: true
    });
  } catch (err) {
    if (cdp) cdp.close();
    if (customPath) throw err;
    return runAction();
  }
  try {
    return await runAction(downloadPath);
  } finally {
    try {
      await cdp.call('Browser.setDownloadBehavior', { behavior: 'default' });
    } catch (_) {}
    cdp.close();
  }
}

async function setTaskDownloadDirectory(customPath, owner, { connect = browserCdp, directory = resolveDownloadDirectory } = {}) {
  if (!owner || owner.closed) throw new Error('AI browser task has ended.');
  if (customPath === null || customPath === '' || customPath === 'default') {
    owner.customDownloadPath = null;
  } else {
    owner.customDownloadPath = await directory(customPath);
  }
  const effectivePath = owner.customDownloadPath || await directory();
  return {
    downloadPath: effectivePath,
    isCustom: Boolean(owner.customDownloadPath)
  };
}

async function openDownloadPage(openPage, owner, { connect = browserCdp, directory = resolveDownloadDirectory, downloadPath: customPath } = {}) {
  if (!owner || owner.closed || owner.download) throw new Error('Close the existing AI download context before opening another.');
  const downloadPath = await directory(customPath || owner?.customDownloadPath);
  const cdp = await connect();
  let browserContextId;
  try {
    const isolatedContext = 'ai-hub-download-' + randomUUID();
    const url = 'about:blank#' + isolatedContext;
    const before = await cdp.call('Target.getBrowserContexts');
    const page = await openPage({ url, isolatedContext, background: true });
    const { targetInfos } = await cdp.call('Target.getTargets');
    const target = targetInfos.find(info => info.type === 'page' && info.url === url);
    if (!target?.browserContextId || before.browserContextIds.includes(target.browserContextId)) {
      throw new Error('Could not verify a newly isolated AI download context; no download policy changed.');
    }
    browserContextId = target.browserContextId;
    if (page.isError || owner.closed) throw new Error('AI download page could not be opened.');
    await cdp.call('Browser.setDownloadBehavior', { behavior: 'allow', browserContextId, downloadPath });
    if (owner.closed) throw new Error('AI browser task has ended.');
    owner.download = { browserContextId, downloadPath, close: async () => {
      try { await cdp.call('Target.disposeBrowserContext', { browserContextId }); }
      finally { cdp.close(); }
    } };
    return { ...page, content: [...(page.content || []), { type: 'text', text: `Use only the new ${isolatedContext} tab for this download. Files auto-save to ${downloadPath}. Verify completion before closing the AI download context.` }] };
  } catch (error) {
    try {
      if (browserContextId) await cdp.call('Target.disposeBrowserContext', { browserContextId });
    } finally { cdp.close(); }
    throw error;
  }
}

async function closeDownloadPage(owner) {
  const download = owner?.download;
  if (!download) return;
  owner.download = null;
  await download.close();
}

module.exports = {
  DEFAULT_DOWNLOAD_DIR,
  resolveDownloadDirectory,
  withTaskDownloadBehavior,
  setTaskDownloadDirectory,
  openDownloadPage,
  closeDownloadPage
};
