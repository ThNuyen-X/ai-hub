'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { ROOT, UPLOADS, safeName, validLink, handle } = require('./zalo-source.cjs');
assert.equal(ROOT, require('node:path').resolve(__dirname, '../ai-hub-data/zalo-inbox'));
assert.equal(UPLOADS, require('node:path').resolve(__dirname, '../ai-hub-data/uploads'));
assert.equal(safeName('../bad:file.docx'), '.._bad_file.docx');
assert.equal(safeName('CON.txt'), '_CON.txt');
assert.equal(validLink('javascript:alert(1)'), null);
assert.equal(validLink('file:///C:/secret'), null);
assert.equal(validLink('https://user:pass@example.com'), null);
assert.equal(validLink('https://example.com/a'), 'https://example.com/a');
function request(method, origin, url = '/api/zalo-source', headers = {}) {
  const req = new EventEmitter(); Object.assign(req, { url, method, headers: { host: 'localhost:39999', origin, ...headers } });
  const res = { writeHead(code) { this.code = code; }, end(body) { this.body = JSON.parse(body); } };
  handle(req, res); return { req, res };
}
assert.equal(request('GET').res.code, 405);
assert.equal(request('POST', 'https://evil.example').res.code, 403);
const malformed = request('POST'); malformed.req.emit('data', '{'); malformed.req.emit('end');
assert.equal(malformed.res.code, 400);
const oversized = request('POST'); oversized.req.emit('data', 'x'.repeat(5000)); oversized.req.emit('end');
assert.equal(oversized.res.code, 400);
const html = fs.readFileSync('public/index.html', 'utf8');
assert.ok(html.includes('onclick="openZaloSource()"'));
assert.match(html, /<span\b[^>]*>Đính kèm<\/span>/, 'Attach button keeps its visible label (may be responsive-hidden on narrow screens)');
assert.ok(html.includes('src="/zalo-source.js"'));
const ui = fs.readFileSync('public/zalo-source.js', 'utf8'); new vm.Script(ui);
assert.ok(ui.includes('session() !== ownerSession'));
assert.ok(ui.includes("if (busy) return"));
assert.ok(!ui.includes('innerHTML = item'));
assert.ok(ui.includes("action: 'select'"));
assert.ok(!ui.includes("await api('download'"));
assert.ok(!ui.includes('promptInput.value = (promptInput.value'));
assert.ok(ui.includes("chips.id = 'zaloAttachmentChips'"));
assert.ok(ui.includes("chips.style.display = 'none'"));
async function testPasteLoading() {
  const requests = [];
  const errors = [];
  const opened = [];
  let paste;
  function element(tagName) {
    return {
      tagName, children: [], style: {}, attrs: {},
      get childElementCount() { return this.children.filter(child => typeof child === 'object').length; },
      replaceChildren(...children) { this.children = children; },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.append(child); },
      setAttribute(key, value) { this.attrs[key] = value; }
    };
  }
  let chips;
  const context = vm.createContext({
    window: { addEventListener() {}, previewLocalFile: path => opened.push(path) },
    document: { createElement: element, getElementById: element, createDocumentFragment: element },
    promptInput: { before(el) { chips = el; }, addEventListener(_, handler) { paste = handler; } },
    MutationObserver: class { observe() {} }, AbortSignal, crypto: require('node:crypto').webcrypto,
    currentSessionId: 'first', currentWorkspace: 'workspace', showToast: message => errors.push(message),
    fetch: (url, options) => new Promise(resolve => requests.push({ url, options, resolve }))
  });
  const section = (begin, end) => ui.slice(ui.indexOf(begin), ui.indexOf(end));
  vm.runInContext(html.slice(html.indexOf('    function isAttachmentImage('), html.indexOf('    // MESSAGE BUBBLE BUILDERS')), context);
  vm.runInContext(section('  const session =', '  async function loadLocal(')
    + section("  promptInput.addEventListener('paste'", '  window.openZaloSource'), context);
  const event = (files, text = '') => ({ clipboardData: { files, getData: () => text }, preventDefault() { this.prevented = true; } });
  const reply = (ok, body) => requests.shift().resolve({ ok, json: async () => body });
  const loading = () => chips.children.some(child => child.attrs.role === 'status');

  const plain = event([], 'text');
  await paste(plain);
  assert.equal(plain.prevented, undefined);
  assert.equal(requests.length, 0);

  const image = event([{ name: 'image.png' }]);
  const attaching = paste(image);
  assert.equal(image.prevented, true);
  assert.equal(chips.hidden, false);
  assert.equal(loading(), true, 'Show loading before the clipboard lookup resolves');
  reply(true, { files: [] });
  await new Promise(setImmediate);
  assert.equal(requests[0].url, '/api/attach-upload');
  assert.equal(loading(), true, 'Keep loading through the upload fallback');
  const uploadedName = () => decodeURIComponent(requests[0].options.headers['X-File-Name']);
  const imageName = uploadedName();
  assert.match(imageName, /^anh-dan-[\d-]+-[a-f0-9]{8}\.png$/);
  const imagePath = 'D:/uploads/test & #1/' + imageName;
  reply(true, { file: { path: imagePath, name: imageName } });
  await attaching;
  assert.equal(loading(), false);
  assert.equal(context.window.zaloComposer.snapshot().length, 1);
  const preview = chips.children[0].children[0];
  const cardName = card => card.children[0].children[1].children[0].textContent;
  assert.equal(preview.tagName, 'button');
  assert.equal(cardName(chips.children[0]), imageName);
  assert.equal(preview.children[0].children[0].src, '/api/file-raw?path=' + encodeURIComponent(imagePath));
  assert.deepEqual(opened, []);
  preview.onclick();
  assert.deepEqual(opened, [imagePath]);

  const bubble = element('div');
  const pdf = 'E:\\Docs\\Report final.pdf';
  bubble.textContent = `Review these:\r\n[Đính kèm (Clipboard PC)]:\r\n- Tệp: "${imagePath}"\r\n- Tệp: "${pdf}"\r\nThanks`;
  context.renderUserAttachments(bubble);
  const [gallery, content] = bubble.children;
  const [before, links, after] = content.children;
  assert.match(gallery.className, /attachment-gallery/);
  assert.deepEqual(gallery.children.map(cardName), [imageName]);
  assert.equal(before, 'Review these:');
  assert.equal(after, 'Thanks');
  assert.deepEqual(links.children.map(cardName), ['Report final.pdf']);
  assert.equal(links.children[0].children[0].children[0].children.length, 0);
  links.children[0].children[0].onclick();
  assert.deepEqual(opened, [imagePath, pdf]);

  const failed = paste(image);
  reply(true, { files: [] });
  await new Promise(setImmediate);
  assert.notEqual(uploadedName(), imageName, 'Repeated generic clipboard names are unique');
  reply(false, { error: 'upload failed' });
  await failed;
  assert.equal(loading(), false);
  assert.match(errors[0], /upload failed/);

  const explorer = paste(event([]));
  context.currentSessionId = 'other';
  reply(true, { files: [{ name: 'from-explorer.txt', path: 'from-explorer.txt' }] });
  await explorer;
  assert.equal(loading(), false);
  assert.equal(context.window.zaloComposer.snapshot().length, 0);
  context.currentSessionId = 'first';
  assert.equal(context.window.zaloComposer.snapshot().length, 2);

  context.window.zaloComposer.addPaths([{ path: pdf }, { path: 'D:/notes.txt' }]);
  chips.children.at(-2).children[1].onclick();
  const remaining = context.window.zaloComposer.snapshot().at(-1);
  assert.equal(remaining.items.length, 1);
  assert.match(remaining.reference, /notes\.txt/);
  assert.doesNotMatch(remaining.reference, /Report final\.pdf/);
  assert.equal(context.clipboardFilename({ name: 'photo-from-camera.jpg', type: 'image/jpeg' }), 'photo-from-camera.jpg');
}
assert.ok(ui.includes('window.zaloComposer ='));
assert.ok(html.includes('const requestPrompt = prompt +'));
assert.ok(html.includes('window.zaloComposer.consume(zaloAttachments)'));
assert.ok(ui.includes('data-action="media"'));
assert.ok(ui.includes('data-mode="local"'));
assert.ok(ui.includes('data-mode="upload"'));
assert.ok(ui.includes('data-mode="zalo"'));
assert.ok(ui.includes('/api/attach-upload'));
assert.ok(ui.includes('/api/clipboard-files'));
assert.ok(ui.includes("promptInput.addEventListener('paste'"));
assert.ok(ui.includes('check.disabled = false'));
assert.ok(!ui.includes('check.disabled = busy'));
assert.ok(ui.includes('signal: AbortSignal.timeout(20000)'));
assert.ok(ui.includes("fetch('/api/fs-files?dir='"));
assert.ok(!ui.includes('attachFilesViaExplorer'));
assert.ok(html.includes('#zaloSourceModal'));
const backend = fs.readFileSync('zalo-source.cjs', 'utf8');
assert.ok(backend.includes("['file', 'image', 'video'].includes(item.kind)"));
assert.ok(backend.includes('div_MediaStore_MediaItem'));
assert.ok(backend.includes("if(data.action==='select') return await saveSelection(data.ids)"));
assert.ok(backend.includes("pathname === '/api/attach-upload'"));
assert.ok(backend.includes("pathname === '/api/clipboard-files'"));
testPasteLoading().then(() => console.log('Zalo source and clipboard loading checks passed')).catch(err => {
  console.error(err);
  process.exitCode = 1;
});
