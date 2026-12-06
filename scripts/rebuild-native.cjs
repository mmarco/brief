#!/usr/bin/env node
/**
 * Build installed native modules for the selected Electron platform, then
 * force stale local Mac bindings to rebuild. Source stamps and declared
 * exports remain mandatory: an ABI-current build can still have old sources.
 * Required failures are fatal, including during postinstall.
 */
const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync, realpathSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const {
  ROOT,
  nativeBindingsFor,
  sourceHash,
  declaredExports,
  missingExports,
  writeStamp,
  electronTarget,
  staleReason,
} = require('./native-bindings.cjs');

function rebuildNative({
  root = ROOT,
  platform = process.platform,
  arch = process.arch,
  spawn = spawnSync,
  log = console.log,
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
    const bindings = nativeBindingsFor(platform, arch);
    if (platform === 'darwin' && bindings.length === 0) fail(`unsupported Mac architecture: ${arch}`);
    if (bindings.length > 0) {
      const target = { ...electronTarget(root), arch };
      for (const binding of bindings) resolve(binding.name + '/package.json');
      for (const binding of bindings) {
        const dir = path.join(root, binding.dir);
        const reason = staleReason(dir, binding.artifact, target);
        if (reason === null) {
          log(`[rebuild-native] ${binding.name}: current`);
          continue;
        }
        log(`[rebuild-native] ${binding.name}: rebuilding (${reason})`);
        // Resolve the installed JS entry, never a Windows .cmd shim or a shell.
        const rebuild = path.join(path.dirname(resolve('@electron/rebuild')), 'cli.js');
        run(rebuild, ['--force', '--only', binding.name, '--version', target.electron, '--arch', arch]);
        const artifact = path.join(dir, binding.artifact);
        if (!existsSync(artifact)) fail(`${binding.name}: rebuild produced no ${binding.artifact}; run npm ci`);
        const missing = missingExports(readFileSync(artifact), declaredExports(dir));
        if (missing.length > 0) fail(`${binding.name}: rebuilt binary lacks ${missing.join(', ')}`);
        writeStamp(dir, sourceHash(dir, target));
        log(`[rebuild-native] ${binding.name}: rebuilt and stamped`);
      }
      for (const binding of bindings) {
        const expected = path.join(root, binding.dir, binding.artifact);
        if (realpathSync(resolve(binding.name)) !== realpathSync(expected))
          fail(binding.name + ': installed package does not resolve to the verified binding; run npm ci');
      }
      // Optional to npm for other platforms, required by Brief on macOS.
      const permissions = path.join(root, 'node_modules/node-mac-permissions/build/Release/permissions.node');
      resolve('node-mac-permissions');
      if (!existsSync(permissions)) fail('node-mac-permissions: required Mac binding missing; run npm ci');
    }
    return 0;
  } catch (cause) {
    error(`[rebuild-native] ${cause.message}; run npm ci if dependencies are missing`);
    return 1;
  }
}

if (require.main === module) process.exitCode = rebuildNative();
module.exports = { rebuildNative };
