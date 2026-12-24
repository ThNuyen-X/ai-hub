'use strict';

const { randomUUID } = require('node:crypto');
const { devEndpoint } = require('./browser-dev.cjs');

const TOKEN = '__ai_hub_capture_token';

async function openPageCdp(url) {
  const ws = new WebSocket(url);
  const pending = new Map();
  let id = 0;
  ws.addEventListener('message', event => {
    const reply = JSON.parse(event.data);
    pending.get(reply.id)?.(reply);
  });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Tab connection timed out')), 2000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Tab connection failed')); }, { once: true });
    });
  } catch (error) { ws.close(); throw error; }
  return {
    close: () => ws.close(),
    call: (method, params = {}) => new Promise((resolve, reject) => {
      const requestId = ++id;
      const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(method + ' timed out')); }, 2000);
      pending.set(requestId, reply => {
        clearTimeout(timer);
        pending.delete(requestId);
        if (reply.error) reject(new Error(reply.error.message)); else resolve(reply.result);
      });
      ws.send(JSON.stringify({ id: requestId, method, params }));
    })
  };
}

// MCP page IDs are not CDP target IDs, so tag the page through MCP and look for the tag.
async function findPage(evaluate) {
  const token = randomUUID();
  await evaluate(`() => { window.${TOKEN} = '${token}'; }`);
  const response = await fetch(devEndpoint() + '/json/list', { signal: AbortSignal.timeout(2000) });
  const pages = (await response.json()).filter(target => target.type === 'page' && target.webSocketDebuggerUrl);
  const matches = await Promise.all(pages.map(async target => {
    let cdp;
    try {
      cdp = await openPageCdp(target.webSocketDebuggerUrl);
      const { result } = await cdp.call('Runtime.evaluate', {
        expression: `window.${TOKEN} === '${token}' && delete window.${TOKEN}`, returnByValue: true
      });
      if (result.value === true) return cdp;
    } catch {}
    cdp?.close();
    return null;
  }));
  return matches.find(Boolean) || null;
}

// Chrome does not paint background tabs, so a capture waits until the user opens the tab.
// An active screencast keeps the tab painting without activating it.
async function withBackgroundPainting(evaluate, capture) {
  let cdp = null;
  try {
    cdp = await findPage(evaluate);
    await cdp?.call('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 10, maxHeight: 10 });
  } catch {}
  try {
    return await capture();
  } finally {
    if (cdp) {
      await cdp.call('Page.stopScreencast').catch(() => {});
      cdp.close();
    }
  }
}

module.exports = { withBackgroundPainting };
