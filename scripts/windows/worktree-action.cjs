const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { pathToFileURL } = require('node:url');
const { defaultStateRoot } = require('./state-root.cjs');
const lock = require('../../resources/windows-dev-tools.lock.json');
function allocateDevProfile(root) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-worktree-dev-'));
  fs.writeFileSync(
    path.join(profile, '.brief-worktree-owner.json'),
    JSON.stringify({ owner: 'brief-worktree-action-v1', worktreeRoot: path.resolve(root) }),
    { flag: 'wx' },
  );
  return profile;
}
function actionPlan(action, root, { profile, stateRoot = defaultStateRoot() } = {}) {
  const nodeSpec = lock.tools.find((tool) => tool.id === 'node'),
    gitSpec = lock.tools.find((tool) => tool.id === 'git');
  const node = path.join(stateRoot, 'tools/node', nodeSpec.version, 'node.exe');
  const npm = path.join(path.dirname(node), 'node_modules/npm/bin/npm-cli.js');
  const prefix = [
    path.dirname(node),
    path.join(stateRoot, 'tools/git', gitSpec.version, 'cmd'),
    path.join(stateRoot, 'bin'),
  ];
  if (action === 'Doctor')
    return {
      file: process.env.PWSH_EXE || 'pwsh.exe',
      args: ['-NoProfile', '-File', path.join(root, 'scripts/doctor-windows.ps1'), '-StateRoot', stateRoot],
      cwd: root,
      prefix,
    };
  const script = { Check: 'check', Test: 'test', Dev: 'dev' }[action];
  if (!script) throw Error('worktree-action-unsupported');
  if (action === 'Dev' && !profile) throw Error('worktree-action-owned-profile-required');
  const args = [npm, 'run', script, ...(action === 'Dev' ? ['--', '--', '--user-data-dir=' + profile] : [])];
  return { file: node, args, cwd: root, prefix };
}
async function runAction(action, root, stateRoot = defaultStateRoot()) {
  if (process.platform !== 'win32' || process.arch !== 'arm64') throw Error('worktree-action-requires-windows-arm64');
  const profile = action === 'Dev' ? allocateDevProfile(root) : undefined;
  const plan = actionPlan(action, root, { profile, stateRoot });
  const env = require('./worktree-install.cjs').setupEnvironment(stateRoot).env;
  if (profile) console.log('[worktree-action] isolated dev profile: ' + profile);
  const { spawnOwned } = await import(pathToFileURL(path.join(root, 'src/shared/node/ownedProcess.ts')).href);
  const spawnAction = action === 'Doctor' ? require('node:child_process').spawn : spawnOwned;
  const child = spawnAction(plan.file, plan.args, { cwd: plan.cwd, env, stdio: 'inherit', shell: false });
  let cancelled = false;
  const abort = () => {
    cancelled = true;
    child.kill();
  };
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  try {
    return await new Promise((resolve, reject) => {
      let failure;
      child.on('error', (error) => {
        failure = error;
      });
      child.once('close', (code) => {
        if (cancelled) resolve(130);
        else if (failure) reject(failure);
        else resolve(code ?? 1);
      });
    });
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
module.exports = { actionPlan, allocateDevProfile, runAction };
if (require.main === module)
  runAction(process.argv[2], path.resolve(__dirname, '../..'))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
