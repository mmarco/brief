'use strict';
const { app, utilityProcess } = require('electron');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const [profile, ownerModule, workerPath, file, mode, node] = process.argv.slice(2);
app.setPath('userData', profile);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
app
  .whenReady()
  .then(async () => {
    const { forkOwnedUtility } = await import(pathToFileURL(ownerModule).href);
    let raw;
    const owned = forkOwnedUtility(
      workerPath,
      { serviceName: 'owned-tree-test', env: { ...process.env, BRIEF_TEST_NODE: node } },
      (file, options) => {
        raw = utilityProcess.fork(file, [], { serviceName: options.serviceName, env: options.env, stdio: 'pipe' });
        return raw;
      },
    );
    owned.stdout?.resume();
    owned.stderr?.pipe(process.stderr);
    const done = new Promise((resolve) => owned.on('exit', resolve));
    const ready = new Promise((resolve) => owned.on('message', resolve));
    owned.postMessage({ file });
    await ready;
    const leaf = JSON.parse(fs.readFileSync(file + '.leaf'));
    const root = JSON.parse(fs.readFileSync(file + '.root'));
    if (mode === 'crash') raw.kill();
    else owned.kill();
    await done;
    const report = { ok: !alive(leaf.pid) && !alive(root.pid), mode };
    console.log('OWNED_UTILITY_RESULT=' + JSON.stringify(report));
    app.exit(report.ok ? 0 : 1);
  })
  .catch((error) => {
    console.error('owned-utility-probe-failed: ' + error.stack);
    app.exit(1);
  });
setTimeout(() => {
  console.error('owned-utility-probe-timeout');
  app.exit(1);
}, 20000).unref();
