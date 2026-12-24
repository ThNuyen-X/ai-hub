'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ModelLevels = require('./public/model-levels.js');
const html = fs.readFileSync(__dirname + '/public/index.html', 'utf8');
const source = fs.readFileSync(__dirname + '/server.js', 'utf8');
const ModelCatalog = require('./public/model-catalog.js');
const context = vm.createContext({ ModelLevels, ModelCatalog });
vm.runInContext(html.match(/const MODELS = ModelCatalog[^\n]*/)[0] + '\nthis.models = MODELS;', context);
const models = context.models;
assert.ok(!models.some(m => /3\.1-pro/.test(m.id)));
assert.ok(models.some(m => m.id === 'ag/gemini-4-carbon-high'));
const hydrogen = models.find(m => m.id.includes('hydrogen'));
assert.deepEqual(ModelLevels.variants(hydrogen).map(m => m.id), [
 'ag/gemini-4-hydrogen-low', 'ag/gemini-4-hydrogen-medium', 'ag/gemini-4-hydrogen-high', 'ag/gemini-4-hydrogen-xhigh'
]);
const argon = models.find(m => m.id.includes('argon'));
assert.deepEqual(ModelLevels.variants(argon).map(m => m.id), [
 'ag/gemini-4-argon-low', 'ag/gemini-4-argon-medium', 'ag/gemini-4-argon-high'
]);
const flash = models.find(m => m.id.includes('flash'));
assert.equal(ModelLevels.variants(flash).length, 4);
assert.equal(ModelLevels.variants(flash)[3].id, 'ag/gemini-3.8-flash-high');
for (const m of models.filter(m => m.id.startsWith('ag/claude-'))) {
 assert.deepEqual(ModelLevels.variants(m).map(v => v.level), ['low', 'medium', 'high']);
}
for (const m of models.filter(m => m.group === 'chatgpt')) assert.equal(ModelLevels.variants(m).length, 1);
const normalize = html.slice(html.indexOf('    function normalizeModelId('), html.indexOf('    function setSessionModel('));
vm.runInContext(normalize + '\nthis.resolve = resolveModelMeta; this.normalize = normalizeModelId;', context);
for (const model of models.flatMap(ModelLevels.variants)) {
 assert.equal(context.normalize(model.id), model.id);
 assert.equal(context.resolve(model.id).id, model.id);
 assert.equal(context.resolve(model.id).name, model.name);
}
assert.ok(source.includes('const AVAILABLE_MODELS = profileModels(activeLlmProfile()).flatMap(modelLevelVariants);'));
assert.ok(!source.includes('if (modelId === "ag/gemini-3.8-flash-high")'));
assert.ok(html.indexOf('src="/model-levels.js"') < html.indexOf('const MODELS ='));
assert.ok(html.indexOf('src="/model-catalog.js"') < html.indexOf('const MODELS ='));
assert.ok(html.includes('aria-label="Reasoning level"'));
console.log('PASS: supported per-model levels, exact variant metadata, Flash High preserved, shared server catalog');

// Server catalog = active profile models; with no saved profile it is the shared 9Router catalog.
const { profileModels } = require('./llm-profiles.cjs');
const backendContext = { models: profileModels({ models: require('./llm-profiles.cjs').CATALOG_MODELS }).flatMap(ModelLevels.variants) };
assert.deepEqual(Array.from(backendContext.models, m => m.id), Array.from(models.flatMap(ModelLevels.variants), m => m.id));
assert.deepEqual(Array.from(backendContext.models, m => m.group), Array.from(models.flatMap(ModelLevels.variants), m => m.group));
assert.equal(new Set(backendContext.models.map(m => m.id)).size, 111);
assert.equal(ModelLevels.normalize('ag/claude-opus-5-5'), 'ag/claude-opus-5-5-high');
assert.equal(ModelLevels.normalize('ag/gemini-3.8-flash-high'), 'ag/gemini-3.8-flash-high');
assert.ok(source.includes('!AVAILABLE_MODELS.some(item => item.id === model)'));
assert.ok(html.includes('normalizedSavedModel) ? normalizedSavedModel : MODELS[0].id'));

const neon = models.find(m => m.id === 'ag/gemini-4-neon-high');
assert.deepEqual(ModelLevels.variants(neon).map(m => m.id), ['ag/gemini-4-neon-low', 'ag/gemini-4-neon-medium', 'ag/gemini-4-neon-high', 'ag/gemini-4-neon-xhigh']);
assert.deepEqual(ModelLevels.variants({id: 'ag/gemini-4-neon-xhigh'}).map(m => m.id), ['ag/gemini-4-neon-xhigh']);

const os = require('node:os');
const path = require('node:path');
const catalogSection = source.slice(
  source.indexOf('const GOOSE_MODEL_CATALOG_PATH ='),
  source.indexOf('ensureGooseModelCatalogVisionAliases();')
);
const catalogCtx = vm.createContext({
  fs,
  path,
  process,
  console,
  AVAILABLE_MODELS: backendContext.models
});
vm.runInContext(
  catalogSection + '\nthis.deriveGooseCatalogAliasSpec = deriveGooseCatalogAliasSpec; this.ensureGooseModelCatalogVisionAliases = ensureGooseModelCatalogVisionAliases;',
  catalogCtx
);

const tmpCatalogFile = path.join(os.tmpdir(), `goose_catalog_test_${process.pid}_${Date.now()}.json`);
try {
  const sampleCatalog = {
    google: {
      models: {
        'gemini-4-neon': { id: 'gemini-4-neon', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1048576, output: 65536 } },
        'gemini-4-hydrogen': { id: 'gemini-4-hydrogen', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1048576, output: 65536 } },
        'gemini-4-argon': { id: 'gemini-4-argon', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1048576, output: 65536 } },
        'gemini-4-carbon': { id: 'gemini-4-carbon', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1048576, output: 65536 } },
        'gemini-3.8-flash': { id: 'gemini-3.8-flash', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1048576, output: 65536 } },
        'gemini-2.5-flash': { id: 'gemini-2.5-flash', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1048576, output: 65536 } }
      }
    },
    anthropic: {
      models: {
        'claude-opus-5-6': { id: 'claude-opus-5-6', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1000000, output: 128000 } },
        'claude-sonnet-5-6': { id: 'claude-sonnet-5-6', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1000000, output: 128000 } },
        'claude-sonnet-5-5': { id: 'claude-sonnet-5-5', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1000000, output: 128000 } },
        'claude-opus-5-5': { id: 'claude-opus-5-5', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1000000, output: 128000 } },
        'claude-sonnet-5': { id: 'claude-sonnet-5', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1000000, output: 128000 } },
        'claude-opus-5': { id: 'claude-opus-5', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1000000, output: 128000 } },
        'claude-opus-4-8': { id: 'claude-opus-4-8', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 64000 } },
        'claude-opus-4-7': { id: 'claude-opus-4-7', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 64000 } },
        'claude-opus-4-5': { id: 'claude-opus-4-5', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 64000 } },
        'claude-sonnet-4-6': { id: 'claude-sonnet-4-6', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 64000 } },
        'claude-sonnet-4-5': { id: 'claude-sonnet-4-5', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 64000 } },
        'claude-haiku-5-5': { id: 'claude-haiku-5-5', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 64000 } },
        'claude-haiku-4-5': { id: 'claude-haiku-4-5', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 64000 } },
        'claude-haiku-4-5-20251001': { id: 'claude-haiku-4-5-20251001', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 200000, output: 64000 } }
      }
    },
    openai: {
      models: {
        'gpt-6.1-sol': { id: 'gpt-6.1-sol', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-6.1-terra': { id: 'gpt-6.1-terra', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-6-astra': { id: 'gpt-6-astra', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-6-sol': { id: 'gpt-6-sol', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-6-luna': { id: 'gpt-6-luna', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-6.2-sol': { id: 'gpt-6.2-sol', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-6.2-astra': { id: 'gpt-6.2-astra', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-6.3-astra': { id: 'gpt-6.3-astra', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 1050000, output: 128000 } },
        'gpt-5.6-sol': { id: 'gpt-5.6-sol', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-5.6-terra': { id: 'gpt-5.6-terra', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-5.6-luna': { id: 'gpt-5.6-luna', modalities: { input: ['text', 'image'], output: ['text'] }, limit: { context: 272000, output: 128000 } },
        'gpt-oss-120b': { id: 'gpt-oss-120b', modalities: { input: ['text'], output: ['text'] }, limit: { context: 128000, output: 32768 } }
      }
    },
    deepseek: { models: { 'deepseek-v3.2': { id: 'deepseek-v3.2', modalities: { input: ['text'], output: ['text'] } } } },
    alibaba: { models: { 'qwen3-coder-next': { id: 'qwen3-coder-next', modalities: { input: ['text'], output: ['text'] } } } },
    zhipuai: { models: { 'glm-5': { id: 'glm-5', modalities: { input: ['text'], output: ['text'] } } } },
    minimax: { models: { 'MiniMax-M2.5': { id: 'MiniMax-M2.5', modalities: { input: ['text'], output: ['text'] } } } }
  };
  fs.writeFileSync(tmpCatalogFile, JSON.stringify(sampleCatalog), 'utf8');
  const syncRes = catalogCtx.ensureGooseModelCatalogVisionAliases(backendContext.models, tmpCatalogFile);
  assert.equal(syncRes.synced, true);
  assert.ok(syncRes.added > 0);
  const updated = JSON.parse(fs.readFileSync(tmpCatalogFile, 'utf8'));
  for (const m of backendContext.models) {
    const spec = catalogCtx.deriveGooseCatalogAliasSpec(m.id);
    const entry = updated[spec.provider]?.models?.[spec.gooseModelKey];
    assert.ok(entry, `Expected catalog entry for ${m.id} (${spec.provider}/${spec.gooseModelKey})`);
    assert.ok(entry.modalities?.input?.includes('image'), `Expected image modality for ${m.id}`);
  }
  assert.equal(updated.openai.models['gpt-6.1-sol[1m]'].limit.context, 1000000);
} finally {
  try { fs.unlinkSync(tmpCatalogFile); } catch {}
}
