#!/usr/bin/env node
/**
 * Electron 42+ needs an explicit binary download. Network download failures
 * retain the existing retry advice. Native rebuild failures must fail install:
 * npm may suppress optional Mac package build failures, but Brief requires them
 * on Mac. Node-API bindings need no host-Node/Electron ABI swap before tests.
 */
const { spawnSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./native-bindings.cjs');

function postinstall({
  root = ROOT,
  env = process.env,
  spawn = spawnSync,
  log = console.log,
  error = console.error,
} = {}) {
  const options = { cwd: root, stdio: 'inherit', shell: false, env };
  const electronInstall = path.join(root, 'node_modules/electron/install.js');
  if (env.BRIEF_SKIP_ELECTRON_DOWNLOAD === '1') {
    log('[postinstall] BRIEF_SKIP_ELECTRON_DOWNLOAD=1 — skipping Electron download');
  } else if (existsSync(electronInstall)) {
    log('[postinstall] Fetching the Electron binary…');
    const download = spawn(process.execPath, [electronInstall], options);
    if (download.status !== 0 || download.error) {
      error('[postinstall] Electron download failed; retry npm run install:electron');
    }
  }
  if (env.BRIEF_SKIP_ELECTRON_REBUILD === '1') {
    log('[postinstall] BRIEF_SKIP_ELECTRON_REBUILD=1 — skipping native rebuild');
    return 0;
  }
  log('[postinstall] Rebuilding native modules for Electron…');
  const result = spawn(process.execPath, [path.join(root, 'scripts/rebuild-native.cjs')], options);
  if (result.error || result.status !== 0) {
    error('[postinstall] Required native rebuild failed; retry npm run rebuild:electron');
    return result.status || 1;
  }
  return 0;
}

if (require.main === module) process.exitCode = postinstall();
module.exports = { postinstall };
