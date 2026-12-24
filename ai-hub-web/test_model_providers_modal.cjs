const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

console.log('Testing Model Providers & Sub-popup Modal UI...');

const htmlPath = path.join(__dirname, 'public', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

// 1. Kiem tra HTML elements
assert(html.includes('id="modelDropdownBtn"'), 'Must have modelDropdownBtn in header');
assert(html.includes('id="modelDropdownMenu"'), 'Must have modelDropdownMenu container');
assert(html.includes('id="modelListOptions"'), 'Must have modelListOptions container for 3 provider options');
assert(html.includes('id="modelProviderModal"'), 'Must have modelProviderModal modal container');
assert(html.includes('id="modelProviderModalTitle"'), 'Must have modelProviderModalTitle');
assert(html.includes('id="modelProviderModalSubtitle"'), 'Must have modelProviderModalSubtitle');
assert(html.includes('id="modelProviderModalIcon"'), 'Must have modelProviderModalIcon');
assert(html.includes('id="modelProviderModalList"'), 'Must have modelProviderModalList for provider models');
assert(html.includes('id="modelProviderTabs"'), 'Must have modelProviderTabs for quick provider switching');
assert(html.includes('id="modelProviderModalCurrentLabel"'), 'Must have modelProviderModalCurrentLabel');
assert(html.includes('backToModelMenu(event)'), 'Must have backToModelMenu() trigger');
assert(html.includes('closeModelProviderModal()'), 'Must have closeModelProviderModal() trigger');

// 2. Kiem tra du lieu MODELS va MODEL_PROVIDERS trong index.html
const modelsMatch = html.match(/const MODELS = ModelCatalog[^\n]*/);
const providersMatch = html.match(/const MODEL_PROVIDERS = ModelCatalog[^\n]*/);
assert(modelsMatch, 'MODELS array must exist in index.html');
assert(providersMatch, 'MODEL_PROVIDERS array must exist in index.html');

const sandbox = {
  console,
  ModelLevels: require('./public/model-levels.js'),
  ModelCatalog: require('./public/model-catalog.js'),
  localStorage: {
    data: {},
    getItem(k) { return this.data[k] || null; },
    setItem(k, v) { this.data[k] = String(v); }
  },
  soundEffects: { playBop() {} },
  showToast() {},
  setSessionModel() {},
  currentSessionId: null,
  currentSelectedModel: 'cx/gpt-6.1-sol'
};

vm.createContext(sandbox);
vm.runInContext(`${modelsMatch[0]}\n${providersMatch[0]}\nthis.MODELS = MODELS;\nthis.MODEL_PROVIDERS = MODEL_PROVIDERS;`, sandbox);

const { MODELS, MODEL_PROVIDERS } = sandbox;

const providerIds = Array.from(MODEL_PROVIDERS, p => p.id);
assert.deepStrictEqual(providerIds, ['chatgpt', 'claude', 'gemini', 'kiro']);

// Kiem tra model ChatGPT
const chatgptModels = Array.from(MODELS.filter(m => m.group === 'chatgpt'));
assert.equal(chatgptModels.length, 27, 'ChatGPT group must have all verified GPT routes');
assert.deepStrictEqual(Array.from(chatgptModels, m => m.id), ["cx/gpt-6.1-sol","cx/gpt-6.1-sol[1m]","cx/gpt-6.1-terra","cx/gpt-6.1-terra[1m]","cx/gpt-6-astra","cx/gpt-6-astra[1m]","cx/gpt-6-sol","cx/gpt-6-sol[1m]","cx/gpt-6-luna","cx/gpt-6-luna[1m]","cx/gpt-5.6-sol","cx/gpt-5.6-sol[1m]","cx/gpt-5.6-sol-review","cx/gpt-5.6-terra","cx/gpt-5.6-terra[1m]","cx/gpt-5.6-terra-review","cx/gpt-5.6-luna","cx/gpt-5.6-luna[1m]","cx/gpt-5.6-luna-review","cx/gpt-reserve","cx/codex-auto-review","cx/gpt-6.2-sol","cx/gpt-6.2-sol[1m]","cx/gpt-6.2-astra","cx/gpt-6.2-astra[1m]","cx/gpt-6.3-astra","cx/gpt-6.3-astra[1m]"]);

// Models are grouped by route, not model brand.
const claudeModels = Array.from(MODELS.filter(m => m.group === 'claude'));
const claudeIds = [
  'cc/claude-opus-5-6', 'cc/claude-sonnet-5-6',
  'cc/claude-opus-5-5', 'cc/claude-opus-5', 'cc/claude-sonnet-5-5', 'cc/claude-sonnet-5',
  'cc/claude-haiku-5-5', 'cc/claude-haiku-4-5-20251001'
];
assert.deepStrictEqual(Array.from(claudeModels, m => m.id), claudeIds);
const serverSource = fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8');
assert.ok(serverSource.includes('profileModels(activeLlmProfile())'), 'Server catalog follows the active LLM profile');
const serverCatalog = require('./llm-profiles.cjs').profileModels({ models: require('./llm-profiles.cjs').CATALOG_MODELS });
assert.deepStrictEqual(serverCatalog.filter(m => m.id.startsWith('cc/claude-')).map(m => m.id), claudeIds);
const geminiModels = Array.from(MODELS.filter(m => m.group === 'gemini'));
assert.equal(geminiModels.length, 9, 'Gemini includes all Antigravity models');
assert.deepStrictEqual(Array.from(geminiModels, m => m.id), [
  'ag/gpt-oss-120b-medium',
  'ag/claude-sonnet-5-5-high',
  'ag/claude-opus-5-5-high',
  'ag/gemini-4-neon-high',
  'ag/gemini-4-hydrogen-high',
  'ag/gemini-3.8-flash',
  'ag/gemini-2.5-flash',
  'ag/gemini-4-argon-high',
  'ag/gemini-4-carbon-high'
]);
assert(MODELS.every(m => !m.id.startsWith('ag/') || m.group === 'gemini'));

// Kiem tra model Kiro
const kiroModels = Array.from(MODELS.filter(m => m.group === 'kiro'));
assert.equal(kiroModels.length, 50, 'Kiro group contains all verified Kiro models');
assert(kiroModels.some(m => m.id === 'kr/claude-opus-5.5'));
assert(kiroModels.some(m => m.id === 'kr/claude-sonnet-5.5'));
assert(kiroModels.some(m => m.id === 'kr/claude-sonnet-5'));
assert(kiroModels.some(m => m.id === 'kr/claude-sonnet-4.6'));
assert(kiroModels.some(m => m.id === 'kr/qwen3-coder-next'));
assert(kiroModels.some(m => m.id === 'kr/glm-5'));

const openCodeModels = Array.from(MODELS.filter(m => m.group === 'opencode'));
assert.equal(openCodeModels.length, 0);
assert(!MODELS.some(m => m.id.startsWith('oc/')));
assert(chatgptModels.some(m => m.id === 'cx/gpt-6.2-sol'));
assert(chatgptModels.some(m => m.id === 'cx/gpt-6.2-astra[1m]'));
assert(!MODELS.some(m => /daybreak|3\.7-flash|3\.6-flash|3\.1-pro|mimo-auto|jev-1\.13/.test(m.id)));

// 3. Kiem tra logic JavaScript tuong tac: renderModelSelector & openModelProviderPopup
const helperCode = `
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  const MODEL_ICONS = {
    openai: '<svg id="mock-openai"></svg>',
    claude: '<svg id="mock-claude"></svg>',
    gemini: '<svg id="mock-gemini"></svg>',
    argon: '<svg id="mock-argon"></svg>',
    kiro: '<svg id="mock-kiro"></svg>'
  };

  function normalizeModelId(modelId) {
    if (modelId === 'ag/gemini-3.8-flash-high') return 'ag/gemini-3.8-flash';
    return modelId;
  }

  function resolveModelMeta(modelId) {
    const normalized = normalizeModelId(modelId);
    if (!normalized) return MODELS[0];
    const exact = MODELS.find(m => m.id === normalized || m.full === normalized);
    if (exact) return exact;
    return MODELS[0];
  }
`;

const jsSnippetMatch = html.match(/\/\/ MODEL SELECTOR & PROVIDER POPUP[\s\S]*?function closeModelDropdown\(\) \{[\s\S]*?\n    \}/);
assert(jsSnippetMatch, 'Model selector and provider popup JS functions must exist in index.html');

// Fake DOM Elements
const fakeDom = {
  currentModelIcon: { innerHTML: '' },
  currentModelName: { textContent: '' },
  modelListOptions: { innerHTML: '', dataset: {}, addEventListener() {} },
  modelDropdownMenu: {
    classList: {
      classes: new Set(['hidden-popover']),
      add(c) { this.classes.add(c); },
      remove(c) { this.classes.delete(c); },
      contains(c) { return this.classes.has(c); }
    }
  },
  modelProviderModal: {
    classList: {
      classes: new Set(['hidden']),
      add(c) { this.classes.add(c); },
      remove(c) { this.classes.delete(c); },
      contains(c) { return this.classes.has(c); }
    }
  },
  modelProviderModalTitle: { textContent: '' },
  modelProviderModalSubtitle: { textContent: '' },
  modelProviderModalIcon: { innerHTML: '', style: {} },
  modelProviderModalList: { innerHTML: '', dataset: {}, addEventListener() {} },
  modelProviderTabs: { innerHTML: '', dataset: {}, addEventListener() {} },
  modelProviderModalCurrentLabel: { innerHTML: '' }
};

sandbox.document = {
  getElementById(id) {
    return fakeDom[id] || null;
  }
};
sandbox.closeMobileActionMenu = () => {};

vm.runInContext(`
  ${helperCode}
  ${html.slice(html.indexOf('    const auxiliarySettingsLoads ='), html.indexOf('    // MODEL SELECTOR & PROVIDER POPUP'))}
  ${jsSnippetMatch[0]}
  this.renderModelSelector = renderModelSelector;
  this.openModelProviderPopup = openModelProviderPopup;
  this.selectModelFromPopup = selectModelFromPopup;
  this.closeModelProviderModal = closeModelProviderModal;
  this.backToModelMenu = backToModelMenu;
  this.selectModel = selectModel;
  this.toggleModelDropdown = toggleModelDropdown;
  this.closeModelDropdown = closeModelDropdown;
`, sandbox);

// Test 1: renderModelSelector() phai render 3 options (ChatGPT, Claude, Gemini) vao modelListOptions
sandbox.renderModelSelector();
assert.equal(fakeDom.currentModelName.textContent, 'GPT-6.1 Sol');
assert(fakeDom.modelListOptions.innerHTML.includes('ChatGPT'), 'Dropdown must show ChatGPT');
assert(fakeDom.modelListOptions.innerHTML.includes('data-provider-id="claude"'), 'Dropdown must show the Claude provider');
assert(fakeDom.modelListOptions.innerHTML.includes('Gemini'), 'Dropdown must show Gemini');
assert(fakeDom.modelListOptions.innerHTML.includes('data-provider-id="chatgpt"'));
assert(fakeDom.modelListOptions.innerHTML.includes('data-provider-id="kiro"'));
assert(fakeDom.modelListOptions.innerHTML.includes('data-provider-id="gemini"'));

// Test 2: Bấm vào ChatGPT -> Popup hien thi GPT-6.1 Sol va GPT OSS 120B
sandbox.openModelProviderPopup('chatgpt');
assert(!fakeDom.modelProviderModal.classList.contains('hidden'), 'modelProviderModal must be open');
assert(fakeDom.modelProviderModalTitle.textContent.includes('ChatGPT'), 'Title must mention ChatGPT');
assert(fakeDom.modelProviderTabs.innerHTML.includes('ChatGPT'), 'Tabs must include ChatGPT');
assert(fakeDom.modelProviderTabs.innerHTML.includes('data-provider-id="claude"'), 'Tabs must include the Claude provider');
assert(fakeDom.modelProviderTabs.innerHTML.includes('Gemini'), 'Tabs must include Gemini');
assert(fakeDom.modelProviderModalList.innerHTML.includes('GPT-6.1 Sol'), 'List must include GPT-6.1 Sol');
assert(!fakeDom.modelProviderModalList.innerHTML.includes('GPT OSS 120B'), 'ChatGPT excludes Antigravity GPT OSS');
assert(!fakeDom.modelProviderModalList.innerHTML.includes('Claude Sonnet'), 'ChatGPT popup must not include Claude');

// Test 3: Bấm chọn GPT OSS 120B tu popup
sandbox.openModelProviderPopup('gemini');
assert(fakeDom.modelProviderModalList.innerHTML.includes('GPT OSS 120B'));
sandbox.selectModelFromPopup('ag/gpt-oss-120b-medium');
assert.equal(sandbox.currentSelectedModel, 'ag/gpt-oss-120b-medium');
assert(fakeDom.modelProviderModal.classList.contains('hidden'), 'Popup must close after selection');
assert.equal(fakeDom.currentModelName.textContent, 'GPT OSS 120B', 'Active model name in header must update');

sandbox.openModelProviderPopup('claude');
assert.equal(fakeDom.modelProviderModalTitle.textContent.includes('Anthropic'), true);
for (const id of claudeIds) assert(fakeDom.modelProviderModalList.innerHTML.includes(id));
assert(!fakeDom.modelProviderModalList.innerHTML.includes('ag/claude-'));
assert(!fakeDom.modelProviderModalList.innerHTML.includes('kr/claude-'));
sandbox.selectModelFromPopup('cc/claude-sonnet-5-5');
assert.equal(sandbox.currentSelectedModel, 'cc/claude-sonnet-5-5');
assert.equal(fakeDom.currentModelName.textContent, 'Claude Sonnet 5.5');

// Antigravity Claude routes remain under Gemini.
sandbox.openModelProviderPopup('gemini');
assert(!fakeDom.modelProviderModal.classList.contains('hidden'), 'modelProviderModal must be open for Claude');
assert(fakeDom.modelProviderModalTitle.textContent.includes('Gemini'), 'Claude is listed under Gemini');
assert(fakeDom.modelProviderModalList.innerHTML.includes('Claude Sonnet 5.5'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('Claude Opus 5.5'));
assert(!fakeDom.modelProviderModalList.innerHTML.includes('Claude Sonnet 4.6'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('Gemini 4 Neon'));

// Test 5: Bấm chọn Claude Sonnet 5.5 tu popup
sandbox.selectModelFromPopup('ag/claude-sonnet-5-5-high');
assert.equal(sandbox.currentSelectedModel, 'ag/claude-sonnet-5-5-high');
assert(fakeDom.modelProviderModal.classList.contains('hidden'));
assert.equal(fakeDom.currentModelName.textContent, 'Claude Sonnet 5.5');

// Test 6: Bấm vào Gemini -> Popup hien thi 3.8 Flash, 4 Argon, 3.1 Pro
sandbox.openModelProviderPopup('gemini');
assert(!fakeDom.modelProviderModal.classList.contains('hidden'), 'modelProviderModal must be open for Gemini');
assert(fakeDom.modelProviderModalTitle.textContent.includes('Gemini'), 'Title must mention Gemini');
const familySections = Array.from(fakeDom.modelProviderModalList.innerHTML.matchAll(/<section data-model-family="([^"]+)"[\s\S]*?<\/section>/g));
assert.deepStrictEqual(familySections.map(match => match[1]), ['opus', 'sonnet', 'gpt-other', 'gemini']);
assert(familySections[0][0].includes('Claude Opus 5.5'));
assert(familySections[1][0].includes('Claude Sonnet 5.5'));
assert(familySections[2][0].includes('GPT OSS 120B'));
assert(!familySections[2][0].includes('Claude Sonnet'));
assert(familySections[3][0].includes('Gemini 4 Neon'));
assert(!familySections[3][0].includes('Claude Sonnet'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('Gemini 4 Hydrogen'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('ag/gemini-4-hydrogen-high'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('Gemini 3.8 Flash'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('Gemini 4 Argon'));
assert(!fakeDom.modelProviderModalList.innerHTML.includes('Gemini 3.1 Pro'));

// Test 7: Nút backToModelMenu() dong popup va mo dropdown
fakeDom.modelDropdownMenu.classList.add('hidden-popover');
sandbox.backToModelMenu();
assert(fakeDom.modelProviderModal.classList.contains('hidden'), 'Popup must be closed');
assert(fakeDom.modelDropdownMenu.classList.contains('visible-popover'), 'Dropdown menu must be reopened');

console.log('All Model Providers & Sub-popup Modal UI tests passed successfully!');

assert(fakeDom.modelProviderModalList.innerHTML.includes('Gemini 4 Neon'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('ag/gemini-4-neon-xhigh'));

// Test 8: Bấm vào Kiro -> Popup hien thi cac model Kiro va chon duoc
sandbox.openModelProviderPopup('kiro');
assert(!fakeDom.modelProviderModal.classList.contains('hidden'), 'modelProviderModal must be open for Kiro');
assert(fakeDom.modelProviderModalTitle.textContent.includes('Kiro'), 'Title must mention Kiro');
assert(fakeDom.modelProviderModalList.innerHTML.includes('kr/claude-opus-5.5'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('kr/claude-sonnet-5'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('data-model-family="opus"'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('data-model-family="sonnet"'));
const kiroList = fakeDom.modelProviderModalList.innerHTML;
assert(kiroList.indexOf('data-model-id="kr/claude-opus-5.5"') < kiroList.indexOf('data-model-id="kr/claude-opus-5.5-thinking"'));
assert(kiroList.indexOf('data-model-id="kr/claude-opus-5.5-thinking"') < kiroList.indexOf('data-model-id="kr/claude-opus-5.5-agentic"'));
sandbox.selectModelFromPopup('kr/claude-sonnet-5');
assert.equal(sandbox.currentSelectedModel, 'kr/claude-sonnet-5');
assert.equal(fakeDom.currentModelName.textContent, 'Kiro Claude Sonnet 5');

// Newly discovered providers remain selectable.
sandbox.selectModelFromPopup('cx/gpt-6.2-sol');
assert.equal(sandbox.currentSelectedModel, 'cx/gpt-6.2-sol');

// Profile tuy bien: model khong co tien to, ten co ky tu HTML, nhom moi -> van mo duoc popup va chon duoc.
sandbox.MODELS.splice(0, sandbox.MODELS.length,
  { id: 'claude-opus-5', name: 'Claude Opus 5', group: 'claude', provider: 'X', tag: '', iconType: 'claude' },
  { id: 'gpt-6.2-sol', name: 'GPT <6.2>', group: 'custom', groupLabel: 'Custom', provider: 'X', tag: '', iconType: 'openai' });
sandbox.renderModelSelector();
assert(fakeDom.modelListOptions.innerHTML.includes('data-provider-id="custom"'), 'Custom group must be listed');
assert(!fakeDom.modelListOptions.innerHTML.includes('data-provider-id="kiro"'), 'Empty groups are hidden');
sandbox.openModelProviderPopup('custom');
assert(!fakeDom.modelProviderModal.classList.contains('hidden'));
assert(fakeDom.modelProviderModalList.innerHTML.includes('GPT &lt;6.2&gt;'), 'Model names are escaped');
sandbox.selectModelFromPopup('gpt-6.2-sol');
assert.equal(sandbox.currentSelectedModel, 'gpt-6.2-sol');
sandbox.selectModelFromPopup('not-in-profile');
assert.equal(sandbox.currentSelectedModel, 'gpt-6.2-sol', 'Unknown model ids are rejected');
console.log('Custom profile picker tests passed');
