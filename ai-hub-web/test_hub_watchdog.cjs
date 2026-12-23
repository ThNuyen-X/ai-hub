const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createWatchdog } = require('./hub-watchdog.cjs');

async function run() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hubwd-'));
  try {
    const checkpointPath = path.join(tmp, 'restart-recovery.json');
    let alive = true, responsive = true, requests = 0, checkpointAvailable = false;
    const wd = createWatchdog({
      pid: 4242, port: 39999, maxFailures: 2, checkpointPath,
      isAlive: () => alive, probe: async () => responsive, log() {},
      requestRestart: async pid => {
        assert.equal(pid, 4242);
        requests++;
        if (!checkpointAvailable) throw new Error('server did not checkpoint');
      }
    });
    responsive = false;
    assert.equal(await wd.tick(), 'fail');
    responsive = true;
    assert.equal(await wd.tick(), 'ok');
    assert.equal(wd.failures, 0);
    responsive = false;
    fs.writeFileSync(checkpointPath, '{}');
    assert.equal(await wd.tick(), 'fail');
    assert.equal(await wd.tick(), 'fail');
    assert.equal(requests, 0);
    fs.unlinkSync(checkpointPath);
    assert.equal(await wd.tick(), 'fail');
    assert.equal(await wd.tick(), 'fail');
    assert.equal(requests, 1);
    checkpointAvailable = true;
    assert.equal(await wd.tick(), 'fail');
    assert.equal(await wd.tick(), 'scheduled');
    assert.equal(requests, 2);
    assert.equal(await wd.tick(), 'fail');
    alive = false;
    assert.equal(await wd.tick(), 'exit');
    assert.equal(requests, 2);
    console.log('Hub watchdog: transient stall, checkpoint failure and safe restart passed');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
