#!/usr/bin/env node
/**
 * Build installed native modules for the selected Electron platform, then
 * build Brief's own Windows native pieces on Windows arm64. Required failures
 * are fatal, including during postinstall.
 */
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function rebuildNative({
  root = ROOT,
  platform = process.platform,
  arch = process.arch,
  spawn = spawnSync,
  error = console.error,
} = {}) {
  const fail = (message) => {
    throw new Error(message);
  };
  const resolve = createRequire(path.join(root, 'package.json')).resolve;
  const run = (script, args) => {
    const result = spawn(process.execPath, [script, ...args], { cwd: root, stdio: 'inherit', shell: false });
    if (result.error || result.status !== 0)
      fail(
        `native command failed (${result.error?.code ?? result.status ?? result.signal}); retry npm run rebuild:electron`,
      );
  };
  try {
    const builder = resolve('electron-builder/cli.js');
    run(builder, ['install-app-deps', '--platform', platform, '--arch', arch]);
    if (platform === 'win32' && arch === 'arm64') {
      run(path.join(root, 'scripts/windows/sqlite-vec-build.cjs'), []);
      run(path.join(root, 'scripts/windows/process-host-build.cjs'), []);
      run(path.join(root, 'scripts/windows/file-facts-build.cjs'), []);
    }
    return 0;
  } catch (cause) {
    error(`[rebuild-native] ${cause.message}; run npm ci if dependencies are missing`);
    return 1;
  }
}

if (require.main === module) process.exitCode = rebuildNative();
module.exports = { rebuildNative };
