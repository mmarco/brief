'use strict';
const path = require('node:path');
const { runCommand } = require('./dev.cjs');
function planE2ePreparation({
  platform = process.platform,
  root = path.resolve(__dirname, '..'),
  env = process.env,
  devSwitches = true,
} = {}) {
  const plans = [
    'node_modules/electron/install.js',
    'scripts/rebuild-native.cjs',
    'scripts/install-helper.cjs',
    'scripts/check-install.cjs',
  ].map((file) => ({ file: process.execPath, args: [path.join(root, file)], cwd: root, env, shell: false }));
  plans.push({
    file: process.execPath,
    args: [path.join(root, 'node_modules/electron-vite/bin/electron-vite.js'), 'build'],
    cwd: root,
    // The specs' bundle carries development switches (fixtures, `--brief-env`); a plain build does not
    // (electron.vite.config.ts, devSwitchesDefine). Only this step asks for them, and a package
    // preparation (`--package`, scripts/windows/package.cjs) never does.
    env: buildEnv(env, devSwitches),
    shell: false,
  });
  // e2e/component-gallery.spec.ts serves out/component-gallery; a package needs no gallery.
  if (devSwitches)
    plans.push({
      file: process.execPath,
      args: [path.join(root, 'scripts/build-component-gallery.mjs')],
      cwd: root,
      env,
      shell: false,
    });
  if (platform === 'darwin')
    plans.push({ file: 'bash', args: [path.join(root, 'scripts/build-dev-app.sh')], cwd: root, env, shell: false });
  return plans;
}
/** The build step's environment: with the request for development switches, or with any such request removed. */
function buildEnv(env, devSwitches) {
  const out = { ...env };
  if (devSwitches) out.BRIEF_BUILD_DEV_SWITCHES = '1';
  else delete out.BRIEF_BUILD_DEV_SWITCHES;
  return out;
}
/** `--package` prepares a bundle for a package: no development switches. An unknown argument is refused. */
function preparationOptions(args) {
  const unknown = args.find((arg) => arg !== '--package');
  if (unknown !== undefined) throw Error('unknown argument ' + unknown);
  return { devSwitches: !args.includes('--package') };
}
async function main(args = process.argv.slice(2)) {
  const abort = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM']) process.once(name, () => abort.abort());
  for (const plan of planE2ePreparation(preparationOptions(args))) {
    const code = await runCommand(plan, { signal: abort.signal });
    if (code !== 0) return code;
  }
  return 0;
}
module.exports = { planE2ePreparation, preparationOptions };
if (require.main === module)
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error('[e2e-prepare] ' + error.message);
      process.exitCode = 1;
    });
