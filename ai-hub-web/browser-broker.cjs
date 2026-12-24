const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
let buildDoraemonFeedback = null;
function getDoraemonFeedback(name, args) {
  try {
    delete require.cache[require.resolve('./doraemon-cursor.cjs')];
    return require('./doraemon-cursor.cjs').buildDoraemonFeedback(name, args);
  } catch {
    return null;
  }
}
const { CAPTURE_TOOLS, markArgs, releaseArgs, selectedPageId } = require('./browser-tab-marker.cjs');
const { withBackgroundPainting } = require('./browser-screenshot.cjs');
const mode = process.argv.includes('--sso') ? 'sso' : (process.argv.includes('--personal') ? 'personal' : 'dev');
// A new pipe namespace prevents proxies from reusing an eager-start daemon.
const basePipe = '\\\\.\\pipe\\ai-hub-browser-lazy-v10-' + crypto.createHash('sha256').update(__dirname + (process.env.USERNAME || '')).digest('hex').slice(0, 20);
const pipeFor = target => basePipe + (target === 'sso' ? '-sso' : '') + (target === 'personal' ? '-personal' : (target === 'dev' ? '-downloads-v2-dev' : ''));
const { openDownloadPage, closeDownloadPage, setTaskDownloadDirectory, withTaskDownloadBehavior } = require('./browser-download.cjs');
const downloadTools = [
  {
    name: 'set_download_directory',
    description: 'Set the download destination directory for this AI task when the user specifies an explicit save path. Omit downloadPath (or pass "") to reset to the default D:\\ai-hub\\ai-hub-data\\scratch\\up_file directory. User manual browser downloads outside AI tool execution remain unaffected.',
    inputSchema: {
      type: 'object',
      properties: {
        downloadPath: {
          type: 'string',
          description: 'Existing directory path requested by the user. Omit or pass "" to use D:\\ai-hub\\ai-hub-data\\scratch\\up_file.'
        }
      },
      additionalProperties: false
    }
  },
  {
    name: 'open_download_page',
    description: 'Open a task-scoped AI Hub Chrome tab for downloads. Auto-saves into the user-specified downloadPath or into the existing up_file folder when no path was specified.',
    inputSchema: {
      type: 'object',
      properties: {
        downloadPath: {
          type: 'string',
          description: 'Optional existing directory path requested by the user. Defaults to D:\\ai-hub\\ai-hub-data\\scratch\\up_file.'
        }
      },
      additionalProperties: false
    }
  },
  { name: 'close_download_page', description: 'Close only this task\'s isolated download context after verifying downloads have completed.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }
];
const DOWNLOAD_TRIGGER_TOOLS = new Set(['click', 'navigate_page', 'new_page', 'press_key', 'evaluate_script', 'fill', 'fill_form']);
const pipe = pipeFor(mode);
const entry = path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || '.', 'ai-hub', 'browser-mcp', 'node_modules', 'chrome-devtools-mcp', 'build', 'src', 'bin', 'chrome-devtools-mcp.js');
const MAX_FRAME = 16 * 1024 * 1024;
function readLines(stream, consume) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    if (buffer.length > MAX_FRAME) { stream.destroy(new Error('Browser MCP frame too large')); return; }
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
      if (line.trim()) { try { consume(JSON.parse(line)); } catch { stream.destroy(new Error('Invalid browser MCP JSON')); return; } }
    }
  });
}
const ALLOWED_WRITE_ROOTS = [
  path.resolve(__dirname, '..', 'ai-hub-data', 'previews'),
  path.resolve(__dirname, '..', 'ai-hub-data', 'scratch'),
  path.resolve(os.tmpdir()),
  process.env.TEMP ? path.resolve(process.env.TEMP) : null,
  process.env.TMP ? path.resolve(process.env.TMP) : null
].filter(Boolean);
const WRITE_PATH_KEYS = ['filePath', 'requestFilePath', 'responseFilePath', 'outputDirPath'];
function isPathInsideRoot(targetPath, rootPath) {
  const normTarget = process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
  const normRoot = process.platform === 'win32' ? rootPath.toLowerCase() : rootPath;
  return normTarget === normRoot || normTarget.startsWith(normRoot + path.sep);
}
function validateBrowserOutputPaths(callParams) {
  const args = callParams?.arguments;
  if (!args || typeof args !== 'object') return;
  for (const key of WRITE_PATH_KEYS) {
    const raw = args[key];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const resolved = path.resolve(raw.trim());
    const allowed = ALLOWED_WRITE_ROOTS.some(root => isPathInsideRoot(resolved, root));
    if (!allowed) {
      throw new Error(`Access denied: "${raw}" is outside allowed AI Hub output directories (previews, scratch, temp).`);
    }
    const dirToCreate = key === 'outputDirPath' ? resolved : path.dirname(resolved);
    try { fs.mkdirSync(dirToCreate, { recursive: true }); } catch {}
  }
}
class BrowserHub {
  constructor(start) {
    this.customStart = Boolean(start);
    if (!start) {
      if (mode === 'sso') {
        start = () => spawn(process.execPath, [entry,
          '--ws-endpoint=' + require('./browser-sso.cjs').ssoEndpoint(),
          '--allow-unrestricted-paths',
          '--no-usage-statistics', '--no-performance-crux'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
      } else if (mode === 'personal') {
        start = () => spawn(process.execPath, [entry,
          ...['--autoConnect'],
          '--allow-unrestricted-paths',
          '--no-usage-statistics', '--no-performance-crux'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
      } else {
        start = () => spawn(process.execPath, [entry,
          '--browserUrl=' + require('./browser-dev.cjs').devEndpoint(),
          '--allow-unrestricted-paths',
          '--no-usage-statistics', '--no-performance-crux'], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
      }
    }
    this.start = start; this.pending = new Map(); this.nextId = 0; this.queue = Promise.resolve(); this.queued = 0;
    this.emptyParamTools = new Set(['list_pages']);
  }
  launch() {
    if (this.child) return;
    const child = this.start(); this.child = child;
    const failed = () => {
      if (this.child !== child) return;
      this.child = null; this.ready = null;
      for (const item of this.pending.values()) { clearTimeout(item.timer); item.reject(new Error('Browser MCP disconnected; action was not retried.')); }
      this.pending.clear();
    };
    child.on('error', failed); child.on('exit', failed); child.stdin.on('error', failed);
    child.stdout.on('error', failed);
    readLines(child.stdout, message => {
      const item = this.pending.get(message.id);
      if (!item) return;
      this.pending.delete(message.id); clearTimeout(item.timer);
      if (message.error) item.reject(new Error(message.error.message));
      else item.resolve(message.result);
    });
  }
  request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // Do not release the queue onto an upstream operation with an ambiguous outcome.
        if (this.child) this.child.kill();
        reject(new Error('Browser request timed out; not retried. Check page state before trying again.'));
      }, 120000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  async initialize(params) {
    if (!this.ready) {
      // MCP initialization and tool discovery must not open a browser.
      this.launch();
      this.ready = this.request('initialize', { ...params, capabilities: {}, clientInfo: { name: 'ai-hub-shared-browser', version: '1.0' } }).then(result => {
        this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        return result;
      }).catch(error => { this.ready = null; throw error; });
    }
    return this.ready;
  }
  async triggerDoraemon(params) {
    if (!this.child || !params?.name) return;
    const feedback = getDoraemonFeedback(params.name, params.arguments);
    if (!feedback) return;
    try {
      await Promise.race([
        this.request('tools/call', {
          name: 'evaluate_script',
          arguments: feedback
        }),
        new Promise(resolve => setTimeout(resolve, 700))
      ]);
    } catch {
      // Non-blocking: visual animation failure never interrupts real tool execution
    }
  }
  // Decoration only: failures and slow pages never affect the real action.
  async evaluateQuietly(args) {
    if (!this.child) return;
    await Promise.race([
      this.request('tools/call', { name: 'evaluate_script', arguments: args }).catch(() => {}),
      new Promise(resolve => setTimeout(resolve, 700))
    ]);
  }
  async markTab(owner, pageId) {
    if (!owner?.id || owner.closed || typeof pageId !== 'number') return;
    owner.marked.add(pageId);
    await this.evaluateQuietly(markArgs(pageId, owner));
  }
  // Navigation wipes the marker and captures hide it, so restore it after each action.
  async afterAction(owner, tool, pageId, result) {
    if (!owner?.marked) return;
    if (tool === 'close_page') { owner.marked.delete(pageId); return; }
    await this.markTab(owner, tool === 'new_page' ? selectedPageId(result) : pageId);
  }
  releaseTabs(owner) {
    if (!owner?.marked?.size) return;
    this.queue = this.queue.then(async () => {
      for (const pageId of owner.marked) await this.evaluateQuietly(releaseArgs(pageId, owner));
      owner.marked.clear();
    }).catch(() => {});
  }
  async handle(message, owner) {
    if (message.method === 'initialize') {
      const result = await this.initialize(message.params);
      // Clients do not share upstream subscriptions or roots; expose supported proxy tools only.
      return { ...result, capabilities: { tools: {} } };
    }
    if (message.method === 'ping') return {};
    if (!['tools/list', 'tools/call'].includes(message.method)) throw new Error('Unsupported shared browser method');
    if (!this.ready) throw new Error('Initialize browser MCP first');
    await this.ready;
    if (this.queued >= 32) throw new Error('Browser queue full; wait for current browser actions');
    this.queued++;
    const result = this.queue.then(async () => {
      if (!this.child) throw new Error('Browser MCP disconnected; initialize again');
      if (message.method === 'tools/call') {
        const tool = message.params?.name;
        if (downloadTools.some(item => item.name === tool)) {
          if (mode !== 'dev' || !owner || owner.closed) throw new Error('AI download tools require a dedicated AI Hub Chrome task.');
          if (tool === 'close_download_page') {
            await closeDownloadPage(owner);
            return { content: [{ type: 'text', text: 'AI download context closed.' }] };
          }
          await require('./browser-dev.cjs').ensureDevChrome();
          if (tool === 'set_download_directory') {
            const rawDir = message.params?.arguments?.downloadPath;
            const info = await setTaskDownloadDirectory(rawDir, owner);
            return {
              content: [{
                type: 'text',
                text: `AI task download directory set to: ${info.downloadPath} (${info.isCustom ? 'user-specified path' : 'default up_file'})`
              }]
            };
          }
          return openDownloadPage(
            args => this.request('tools/call', { name: 'new_page', arguments: args }),
            owner,
            { downloadPath: message.params?.arguments?.downloadPath }
          );
        }
        // Keep startup inside the shared queue, before feedback or the real action.
        if (mode === 'dev' && !this.customStart) {
          await require('./browser-dev.cjs').ensureDevChrome();
        }
        const pageId = message.params?.arguments?.pageId;
        if (owner?.marked && !owner.marked.has(pageId) && !CAPTURE_TOOLS.has(tool) && tool !== 'close_page') await this.markTab(owner, pageId);
        await this.triggerDoraemon(message.params).catch(() => {});
        let callParams = message.params;
        // Work in the background unless the caller explicitly asked for a foreground tab.
        if (tool === 'new_page' && callParams.arguments?.background === undefined) {
          callParams = { ...callParams, arguments: { ...callParams.arguments, background: true } };
        }
        if (callParams && this.emptyParamTools.has(callParams.name) && callParams.arguments && typeof callParams.arguments === 'object' && Object.prototype.hasOwnProperty.call(callParams.arguments, 'reason')) {
          const rest = { ...callParams.arguments };
          delete rest.reason;
          callParams = { ...callParams, arguments: rest };
        }
        validateBrowserOutputPaths(callParams);
        if (mode === 'dev' && !this.customStart && DOWNLOAD_TRIGGER_TOOLS.has(callParams?.name)) {
          const result = await withTaskDownloadBehavior(
            () => this.request(message.method, callParams),
            { downloadPath: owner?.customDownloadPath }
          );
          if (tool === 'new_page' && !result?.isError) await require('./browser-dev.cjs').closePlaceholder();
          await this.afterAction(owner, tool, pageId, result);
          return result;
        }
        const capture = () => this.request(message.method, callParams);
        const result = mode === 'dev' && !this.customStart && tool === 'take_screenshot'
          ? await withBackgroundPainting(source => this.evaluateQuietly({ pageId, function: source, args: [], waitForStableDom: false }), capture)
          : await capture();
        await this.afterAction(owner, tool, pageId, result);
        return result;
      }
      const res = await this.request(message.method, message.params);
      if (message.method === 'tools/list' && res && Array.isArray(res.tools)) {
        if (mode === 'dev' && owner) res.tools.push(...downloadTools);
        for (const t of res.tools) {
          const props = t?.inputSchema?.properties;
          if (t?.name === 'new_page' && props?.background) props.background.description = 'Defaults to true: the tab opens without interrupting the user. Set false only when the user explicitly asks to be shown the tab.';
          if (t?.name === 'select_page' && props?.bringToFront) props.bringToFront.description = 'Leave unset. Set true only when the user explicitly asks to be shown the tab; it interrupts their work.';
          if (t?.name && (!props || typeof props !== 'object' || Object.keys(props).length === 0)) {
            this.emptyParamTools.add(t.name);
          }
        }
      }
      return res;
    });
    this.queue = result.catch(() => {});
    try { return await result; } finally { this.queued--; }
  }
}
function runDaemon(target = mode) {
  const hub = new BrowserHub();
  const server = net.createServer(socket => {
    const owner = { id: crypto.randomUUID(), marked: new Set(), closed: false, download: null };
    socket.on('close', () => {
      owner.closed = true;
      hub.releaseTabs(owner);
      closeDownloadPage(owner).catch(() => {});
    });
    socket.on('error', () => {});
    readLines(socket, message => {
      if (message.id === undefined) return;
      const send = payload => {
        if (socket.destroyed) return;
        if (socket.writableLength > MAX_FRAME) { socket.destroy(); return; }
        socket.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...payload }) + '\n');
      };
      hub.handle(message, owner).then(result => send({ result }), error => send({ error: { code: -32000, message: error.message } }));
    });
  });
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
  server.listen(pipeFor(target));
}
function connect(target = 'dev') {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipeFor(target));
    socket.once('connect', () => { socket.removeListener('error', reject); resolve(socket); });
    socket.once('error', reject);
  });
}
async function runProxy(target = 'dev') {
  let socket;
  try { socket = await connect(target); } catch (error) {
    if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
    const dir = path.join(process.env.LOCALAPPDATA || '.', 'ai-hub', 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const log = fs.openSync(path.join(dir, 'browser-broker.log'), 'a');
    try {
      const modeFlag = target === 'sso' ? ['--sso'] : (target === 'personal' ? ['--personal'] : ['--dev']);
      const child = spawn(process.execPath, [__filename, '--daemon', ...modeFlag], { detached: true, stdio: ['ignore', log, log], windowsHide: true });
      await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
      child.unref();
    } finally { fs.closeSync(log); }
    for (let i = 0; i < 50; i++) {
      try { socket = await connect(target); break; } catch { await new Promise(resolve => setTimeout(resolve, 100)); }
    }
    if (!socket) throw new Error(`Shared Chrome broker (${target}) did not start`);
  }
  socket.on('error', error => { console.error(error.message); process.exitCode = 1; });
  // Only this proxy ends with the turn. The daemon and authorized Chrome connection survive.
  process.stdin.pipe(socket); socket.pipe(process.stdout);
  process.stdin.on('end', () => socket.end());
}
if (require.main === module) {
  if (process.argv.includes('--daemon')) runDaemon(mode);
  else runProxy(mode).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { BrowserHub, pipe, pipeFor, runProxy };
