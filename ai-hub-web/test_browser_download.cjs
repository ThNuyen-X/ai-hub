'use strict';

const assert = require('node:assert/strict');
const { openDownloadPage, closeDownloadPage, withTaskDownloadBehavior, setTaskDownloadDirectory } = require('./browser-download.cjs');

async function run() {
  const downloadPath = 'existing-folder';
  const owner = { closed: false };
  const other = { closed: false };
  const calls = [];
  let pageUrl;
  let contextId = 'new-context';
  const deps = {
    directory: async custom => custom ? (String(custom).startsWith('resolved:') ? custom : `resolved:${custom}`) : downloadPath,
    connect: async () => ({
      close: () => calls.push(['close']),
      async call(method, params) {
        calls.push([method, params]);
        if (method === 'Target.getBrowserContexts') return { browserContextIds: ['existing'] };
        if (method === 'Target.getTargets') return { targetInfos: [{ type: 'page', url: pageUrl, browserContextId: contextId }] };
        return {};
      }
    })
  };

  // 1. Automatic per-action download guard: no path specified -> auto-saves to default up_file during AI action, then restores default
  const actionResult = await withTaskDownloadBehavior(async activeDir => {
    calls.push(['ai_tool_action', activeDir]);
    return 'clicked';
  }, deps);
  assert.equal(actionResult, 'clicked');
  assert.deepEqual(calls, [
    ['Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: 'existing-folder', eventsEnabled: true }],
    ['ai_tool_action', 'existing-folder'],
    ['Browser.setDownloadBehavior', { behavior: 'default' }],
    ['close']
  ]);

  // 2. When user specifies an explicit path -> setTaskDownloadDirectory + withTaskDownloadBehavior uses that path, then restores default
  calls.length = 0;
  const dirInfo = await setTaskDownloadDirectory('D:\\CustomUserFolder', owner, deps);
  assert.equal(dirInfo.downloadPath, 'resolved:D:\\CustomUserFolder');
  assert.equal(dirInfo.isCustom, true);
  await withTaskDownloadBehavior(async activeDir => {
    calls.push(['ai_tool_action_custom', activeDir]);
  }, { ...deps, downloadPath: owner.customDownloadPath });
  assert.deepEqual(calls, [
    ['Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: 'resolved:D:\\CustomUserFolder', eventsEnabled: true }],
    ['ai_tool_action_custom', 'resolved:D:\\CustomUserFolder'],
    ['Browser.setDownloadBehavior', { behavior: 'default' }],
    ['close']
  ]);
  await setTaskDownloadDirectory('', owner, deps);
  assert.equal(owner.customDownloadPath, null);
  calls.length = 0;
  const open = async ({ url, isolatedContext, background }) => {
    assert.equal(url, 'about:blank#' + isolatedContext);
    assert.equal(background, true);
    pageUrl = url;
    return { content: [{ type: 'text', text: '42: blank' }] };
  };
  const page = await openDownloadPage(open, owner, deps);
  assert.match(page.content[0].text, /42/);
  assert.deepEqual(calls[2], ['Browser.setDownloadBehavior', { behavior: 'allow', browserContextId: contextId, downloadPath }]);
  await assert.rejects(openDownloadPage(open, owner, deps), /existing AI download context/);
  await closeDownloadPage(other);
  assert.equal(calls.length, 3);
  await closeDownloadPage(owner);
  assert.deepEqual(calls.slice(3), [['Target.disposeBrowserContext', { browserContextId: contextId }], ['close']]);

  for (const invalid of ['existing', undefined]) {
    calls.length = 0;
    contextId = invalid;
    await assert.rejects(openDownloadPage(open, owner, deps), /no download policy changed/);
    assert.deepEqual(calls.map(([method]) => method), ['Target.getBrowserContexts', 'Target.getTargets', 'close']);
  }
  calls.length = 0;
  await assert.rejects(openDownloadPage(open, owner, { ...deps, directory: async () => { throw new Error('Missing folder'); } }), /Missing folder/);
  assert.equal(calls.length, 0);
  contextId = 'another-new-context';
  await assert.rejects(openDownloadPage(async args => {
    const result = await open(args);
    owner.closed = true;
    return result;
  }, owner, deps), /could not be opened/);
  assert.deepEqual(calls.map(([method]) => method), ['Target.getBrowserContexts', 'Target.getTargets', 'Target.disposeBrowserContext', 'close']);
  console.log('AI Hub Chrome downloads: isolated policy, ownership, missing directory, and cleanup passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
