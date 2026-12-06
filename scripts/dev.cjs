'use strict';
const path = require('node:path');
const { spawn } = require('node:child_process');
const { planDevLaunch, platformPaths } = require('./dev-launch-windows.cjs');
const ROOT = path.resolve(__dirname, '..');

function planDevServer({ platform = process.platform, root = ROOT, args = [], env = process.env }) {
  const paths = platformPaths(platform);
  const separator = args.indexOf('--');
  const viteArgs = separator < 0 ? args : args.slice(0, separator);
  const electronArgs = separator < 0 ? [] : args.slice(separator + 1);
  let inherited;
  try {
    inherited = JSON.parse(env.ELECTRON_CLI_ARGS || '[]');
  } catch {
    throw new Error('invalid-electron-cli-args');
  }
  const launch = planDevLaunch({ platform, root, args: inherited, env });
  launch.env.ELECTRON_CLI_ARGS = JSON.stringify([...inherited, ...electronArgs]);
  launch.env.ELECTRON_EXEC_PATH = launch.file;
  launch.env.ELECTRON_ENTRY = launch.args[0];
  delete launch.env.ELECTRON_RUN_AS_NODE;
  return {
    file: process.execPath,
    args: [
      paths.join(root, 'node_modules/electron-vite/bin/electron-vite.js'),
      'dev',
      ...viteArgs,
      '--',
      ...inherited,
      ...electronArgs,
    ],
    cwd: root,
    env: launch.env,
    shell: false,
  };
}

function planDevPreparation({ platform = process.platform, root = ROOT, env = process.env }) {
  const paths = platformPaths(platform);
  const plans = ['node_modules/electron/install.js', 'scripts/rebuild-native.cjs', 'scripts/install-helper.cjs'].map(
    (file) => ({ file: process.execPath, args: [paths.join(root, file)], cwd: root, env, shell: false }),
  );
  if (platform === 'darwin')
    plans.push({ file: 'bash', args: [paths.join(root, 'scripts/build-dev-app.sh')], cwd: root, env, shell: false });
  return plans;
}

/** Wait for close, including stdio, and retain nonzero cancellation/spawn failure. */
async function runCommand(plan, { signal, ownerHostPath, preparation = false } = {}) {
  if (process.platform !== 'win32' && preparation)
    return require('./dev-posix-preparation.cjs').runPosixPreparation(plan, { signal });
  if (process.platform === 'win32') {
    if (signal?.aborted) return 130;
    // The pinned Node 24 runtime supports native type stripping for this Node-only owner.
    const { startOwnedProcess } = await import('../src/shared/node/ownedProcess.ts');
    const owned = startOwnedProcess({
      file: plan.file,
      args: plan.args,
      cwd: plan.cwd,
      env: plan.env,
      ...(ownerHostPath ? { ownerHostPath } : {}),
      ...(signal ? { signal } : {}),
    });
    owned.child.stdout?.pipe(process.stdout, { end: false });
    owned.child.stderr?.pipe(process.stderr, { end: false });
    const input = owned.child.stdin;
    if (input) {
      input.on('error', () => {});
      process.stdin.pipe(input);
    }
    try {
      const outcome = await owned.result;
      return outcome.error ? 1 : signal?.aborted || outcome.signal ? 130 : (outcome.code ?? 1);
    } finally {
      if (input) process.stdin.unpipe(input);
      process.stdin.pause();
    }
  }
  if (signal?.aborted) return Promise.resolve(130);
  return new Promise((resolve) => {
    let failed = false;
    const child = spawn(plan.file, plan.args, {
      cwd: plan.cwd,
      env: plan.env,
      shell: false,
      stdio: 'inherit',
      windowsHide: true,
    });
    const abort = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', (error) => {
      failed = true;
      console.error('[dev] ' + error.message);
    });
    child.once('close', (code, childSignal) => {
      signal?.removeEventListener('abort', abort);
      resolve(failed ? 1 : signal?.aborted || childSignal ? 130 : (code ?? 1));
    });
  });
}

async function main(args = process.argv.slice(2)) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  try {
    if (args[0] === '--prepare') {
      const { prepareDevelopment } = require('./dev-prerequisites.cjs');
      return await prepareDevelopment({
        root: ROOT,
        platform: process.platform,
        arch: process.arch,
        env: process.env,
        plans: planDevPreparation({}),
        run: runCommand,
        signal: controller.signal,
      });
    }
    const plans = [planDevServer({ args })];
    for (const plan of plans) {
      const code = await runCommand(plan, { signal: controller.signal });
      if (code !== 0) return code;
    }
    return 0;
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
if (require.main === module)
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error('[dev] ' + error.message);
      process.exitCode = 1;
    },
  );
module.exports = { planDevServer, planDevPreparation, runCommand, main };
