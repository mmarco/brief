'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const ROOT = path.resolve(__dirname, '../..');
async function smokeNativeRuntime({ target, profileDir, runtime = 'node', sqliteBindingOverride }) {
  if (target !== 'win32-arm64' || process.platform !== 'win32' || process.arch !== 'arm64')
    throw new Error('native-smoke-host-unsupported');
  if (!['node', 'electron'].includes(runtime)) throw new Error('native-smoke-runtime-unsupported');
  if (
    !path.basename(profileDir).startsWith('brief-native-smoke-') ||
    fs.lstatSync(profileDir).isSymbolicLink() ||
    fs.readdirSync(profileDir).length
  )
    throw new Error('native-smoke-owned-empty-profile-required');
  const loader = path.join(profileDir, 'loader.cjs');
  require('esbuild').buildSync({
    entryPoints: [path.join(ROOT, 'src/main/sqliteVecExtension.ts')],
    outfile: loader,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    define: {
      'import.meta.url': JSON.stringify(pathToFileURL(path.join(ROOT, 'src/main/sqliteVecExtension.ts')).href),
    },
    banner: {
      js: 'require = require("node:module").createRequire(' + JSON.stringify(path.join(ROOT, 'package.json')) + ');',
    },
  });
  const options = path.join(profileDir, 'options.json');
  fs.writeFileSync(options, JSON.stringify({ root: ROOT, profileDir, loader, runtime, sqliteBindingOverride }));
  const executable = runtime === 'electron' ? require('electron') : process.execPath;
  const fixture = path.join(ROOT, 'tests/fixtures/native-smoke-electron.cjs');
  const args =
    runtime === 'electron'
      ? ['--user-data-dir=' + path.join(profileDir, 'electron'), fixture, options]
      : [fixture, options];
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  const systemRoot = Object.entries(env).find(([key]) => key.toLowerCase() === 'systemroot')?.[1];
  if (!systemRoot) throw new Error('native-smoke-system-root-missing');
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
  env.PATH = [path.dirname(executable), path.join(systemRoot, 'System32'), systemRoot].join(path.delimiter);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: ROOT,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '',
      diagnostic = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('native-smoke-timeout'));
    }, 60_000);
    child.stdout.on('data', (bytes) => {
      output += bytes;
    });
    child.stderr.on('data', (bytes) => {
      diagnostic += bytes;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const line = output.split(/\r?\n/).find((s) => s.startsWith('BRIEF_NATIVE_SMOKE:'));
      if (!line) {
        reject(new Error('native-smoke-no-report: ' + code + ' ' + diagnostic.slice(-500)));
        return;
      }
      const report = JSON.parse(line.slice('BRIEF_NATIVE_SMOKE:'.length));
      if ((code === 0) !== report.ok) {
        reject(new Error('native-smoke-exit-report-mismatch'));
        return;
      }
      resolve(report);
    });
  });
}
module.exports = { smokeNativeRuntime };
