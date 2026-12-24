'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEV_PORT = 9223;
const DEV_ENDPOINT = `http://127.0.0.1:${DEV_PORT}`;
const DEV_PROFILE = path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || '.', 'ai-hub', 'chrome-dev-profile');

let placeholderId = '';

function findChromeBinary() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
  ];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

function devEndpoint() {
  return DEV_ENDPOINT;
}

async function isDevRunning(timeoutMs = 1200, endpoint = DEV_ENDPOINT) {
  return Boolean((await versionInfo(timeoutMs, endpoint))?.Browser);
}

async function versionInfo(timeoutMs, endpoint) {
  try {
    const res = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// Opens a normal visible window without activating it, so the user's current app keeps focus.
async function openBackgroundWindow(endpoint) {
  const info = await versionInfo(2000, endpoint);
  if (!info?.webSocketDebuggerUrl) throw new Error('Chrome Dev debugging endpoint is unavailable.');
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Chrome Dev did not open a window in time.')), 5000);
      const fail = () => { clearTimeout(timer); reject(new Error('Chrome Dev connection failed.')); };
      ws.addEventListener('error', fail);
      ws.addEventListener('close', fail);
      ws.addEventListener('open', () => ws.send(JSON.stringify({
        id: 1, method: 'Target.createTarget', params: { url: 'about:blank', newWindow: true, background: true }
      })));
      ws.addEventListener('message', event => {
        const reply = JSON.parse(event.data);
        if (reply.id !== 1) return;
        clearTimeout(timer);
        if (reply.error) return reject(new Error(reply.error.message));
        placeholderId = reply.result.targetId;
        resolve();
      });
    });
  } finally { ws.close(); }
}

// Removes the blank tab we opened once a real tab exists. Tabs that were navigated since are kept.
async function closePlaceholder() {
  if (!placeholderId) return;
  const id = placeholderId;
  placeholderId = '';
  const endpoint = module.exports.devEndpoint();
  try {
    const res = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(2000) });
    const pages = (await res.json()).filter(target => target.type === 'page');
    if (pages.length < 2 || pages.find(page => page.id === id)?.url !== 'about:blank') return;
    await fetch(`${endpoint}/json/close/${id}`, { signal: AbortSignal.timeout(2000) });
  } catch {
    // Cosmetic cleanup only: never fail the browser action because of it.
  }
}

async function hasPage(endpoint) {
  const res = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(2000) });
  return (await res.json()).some(target => target.type === 'page');
}

async function ensureDevChrome({ port = DEV_PORT, profile = DEV_PROFILE } = {}) {
  const endpoint = `http://127.0.0.1:${port}`;
  if (!(await isDevRunning(800, endpoint))) {
    const chromeBin = findChromeBinary();
    if (!chromeBin) {
      throw new Error('Google Chrome binary not found for dedicated Dev mode.');
    }

    fs.mkdirSync(profile, { recursive: true });

    // A startup window always takes focus on Windows, even with windowsHide; open one over CDP instead.
    const child = spawn(chromeBin, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--no-startup-window'
    ], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    });
    child.unref();

    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) {
      await new Promise(r => setTimeout(r, 150));
      ready = await isDevRunning(500, endpoint);
    }
    if (!ready) throw new Error(`Chrome Dev failed to start on port ${port} within deadline.`);
  }
  // Chrome can outlive its last window, so check on every call.
  if (!(await hasPage(endpoint))) await openBackgroundWindow(endpoint);
  return endpoint;
}

module.exports = {
  DEV_PORT,
  devEndpoint,
  isDevRunning,
  ensureDevChrome,
  closePlaceholder,
  findChromeBinary
};
