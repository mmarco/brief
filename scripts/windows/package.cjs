'use strict';
const path = require('node:path'),
  fs = require('node:fs');
const { runCommand } = require('../dev.cjs');
const { verifyWindowsResources, requireArm64PE } = require('./package-resources.cjs');
const { verifyWacliSource, verifyPackagedWacliSource, writeWacliDownloads } = require('../wacli-source-release.cjs');
const ROOT = path.resolve(__dirname, '../..');
function windowsPackagingEnv(parent) {
  const env = { ...parent, CSC_IDENTITY_AUTO_DISCOVERY: 'false', ELECTRON_BUILDER_7Z_FILTER: 'BCJ' };
  for (const key of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'WIN_CSC_LINK', 'WIN_CSC_KEY_PASSWORD']) delete env[key];
  return env;
}
/**
 * The preparation a package uses: `--package` builds the bundle without development switches
 * (scripts/e2e-prepare.cjs), so `Brief.exe --brief-env=…` and development environment names do nothing.
 */
function windowsPreparationArgs(root) {
  return [path.join(root, 'scripts/e2e-prepare.cjs'), '--package'];
}
async function main(args = process.argv.slice(2)) {
  if (process.platform !== 'win32' || process.arch !== 'arm64') throw Error('Package on native Windows ARM64');
  if (args.some((a) => a !== '--dir')) throw Error('Only --dir is supported; publishing is disabled');
  const source = verifyWacliSource(path.join(ROOT, 'release/wacli-sources/win32-arm64'), 'win32-arm64');
  const controller = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => controller.abort());
  const env = windowsPackagingEnv(process.env);
  process.env.ELECTRON_BUILDER_7Z_FILTER = env.ELECTRON_BUILDER_7Z_FILTER;
  const prepared = await runCommand(
    { file: process.execPath, args: windowsPreparationArgs(ROOT), cwd: ROOT, env, shell: false },
    { signal: controller.signal },
  );
  if (prepared !== 0) return prepared;
  verifyWindowsResources(path.join(ROOT, 'resources'));
  const { build, Platform, Arch } = require('electron-builder');
  const files = await build({
    targets: Platform.WINDOWS.createTarget(args.includes('--dir') ? 'dir' : 'nsis', Arch.arm64),
    publish: 'never',
    config: {
      directories: { output: 'release/windows-arm64' },
      npmRebuild: false,
      win: { signExecutable: false },
      electronDist: path.join(ROOT, 'node_modules/electron/dist'),
      publish: null,
      afterPack: async (context) => {
        const dest = path.join(context.appOutDir, 'resources');
        const verified = verifyWindowsResources(dest);
        verifyPackagedWacliSource(dest, 'win32-arm64');
        const entries = require('@electron/asar')
          .listPackage(path.join(dest, 'app.asar'))
          .map((p) => p.replaceAll('\\', '/'));
        if (!entries.includes('/node_modules/brief-windows-file-facts/facts.cc'))
          throw Error('Missing native provenance source');
        if (entries.some((p) => p.endsWith('/brief-sqlite-vec-win32-arm64/build/source.zip')))
          throw Error('Developer source archive included in package');
        requireArm64PE(path.join(context.appOutDir, 'Brief.exe'));
        const unpacked = path.join(dest, 'app.asar.unpacked/node_modules');
        for (const rel of [
          'brief-windows-file-facts/build/file-facts.node',
          'brief-windows-process-host/build/owned-process.exe',
          'brief-sqlite-vec-win32-arm64/build/vec0.dll',
        ])
          requireArm64PE(path.join(unpacked, rel));
        fs.writeFileSync(
          path.join(context.appOutDir, 'windows-resource-verification.json'),
          JSON.stringify({ target: 'win32-arm64', signed: false, publish: false, verified }, null, 2) + '\n',
        );
      },
    },
  });
  const downloads = files
    .filter((file) => file.endsWith('-setup.exe'))
    .map((file) => writeWacliDownloads(file, source));
  if (!args.includes('--dir') && downloads.length !== 1) throw Error('Expected 1 Windows installer');
  console.log(JSON.stringify({ target: 'win32-arm64', signed: false, published: false, files, downloads }));
  return 0;
}
module.exports = { main, windowsPackagingEnv, windowsPreparationArgs };
if (require.main === module)
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error('[windows-package] ' + error.stack);
      process.exitCode = 1;
    });
