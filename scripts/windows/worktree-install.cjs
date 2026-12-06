const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { defaultStateRoot } = require('./state-root.cjs');
const { inspectMachine } = require('./tooling.cjs');
const { resolveWorktree } = require('./worktree-index.cjs');
const { planWorktreeSetup, executeSetup, setupReport } = require('./worktree-setup.cjs');
const { requiredResources } = require('./required-resources.cjs');
const { auditSkills, defaultRoots } = require('./skills.cjs');
const lock = require('../../resources/windows-dev-tools.lock.json');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function saveReport(file, report) {
  const temporary = file + '.pending-' + crypto.randomUUID();
  fs.writeFileSync(temporary, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  try {
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}
function managedExecutable(id, stateRoot) {
  const spec = lock.tools.find((tool) => tool.id === id),
    managed = path.join(stateRoot, 'tools', spec.id, spec.version, spec.bin);
  if (fs.existsSync(managed) || !spec.fallback) return managed;
  const fallback = path.join(stateRoot, spec.fallback.relativeRoot, spec.bin);
  return fs.existsSync(fallback) ? fallback : managed;
}
function setupEnvironment(stateRoot) {
  const node = managedExecutable('node', stateRoot),
    python = managedExecutable('python', stateRoot),
    gitRoot = path.dirname(path.dirname(managedExecutable('git', stateRoot))),
    shell = path.join(gitRoot, 'usr', 'bin', 'sh.exe');
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(path|python|npm_config_python|npm_config_script_shell|bash_env|env)$/i.test(key)) delete env[key];
  const directories = ['node', 'git', 'python', 'uv', 'gh'].map((id) => path.dirname(managedExecutable(id, stateRoot)));
  // npm's cmd shims split ampersand paths. Use the pinned Git shell and its utilities only for these commands.
  env.PATH = [...directories, path.dirname(shell), path.join(stateRoot, 'bin'), process.env.PATH || ''].join(
    path.delimiter,
  );
  env.npm_config_script_shell = shell;
  env.PYTHON = python;
  env.npm_config_python = python;
  return { node, npm: path.join(path.dirname(node), 'node_modules/npm/bin/npm-cli.js'), env };
}
async function runCommand(file, args, root, env) {
  const { buildProcessHost } = require('./process-host-build.cjs');
  const { runSetupCommand } = require('./setup-command.cjs');
  buildProcessHost({ root, bootstrap: true });
  const abort = new AbortController();
  const cancel = () => abort.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  try {
    return await runSetupCommand(file, args, {
      root,
      env,
      hostPath: path.join(root, 'src/native/windows-process-host/build/owned-process.exe'),
      signal: abort.signal,
    });
  } finally {
    process.off('SIGINT', cancel);
    process.off('SIGTERM', cancel);
  }
}
function compilerReady(root, stateRoot, env) {
  const result = spawnSync(
    process.env.PWSH_EXE || 'pwsh.exe',
    [
      '-NoProfile',
      '-File',
      path.join(root, 'scripts/windows/setup-compiler.ps1'),
      '-ProbeOnly',
      '-StateRoot',
      stateRoot,
    ],
    { cwd: root, env, shell: false, windowsHide: true, encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024 },
  );
  try {
    return result.status === 0 && JSON.parse(result.stdout).state === 'installed';
  } catch {
    return false;
  }
}
function removeOwnedProbe(profile) {
  const relative = path.relative(fs.realpathSync.native(os.tmpdir()), fs.realpathSync.native(profile));
  if (
    relative.startsWith('..') ||
    path.isAbsolute(relative) ||
    !path.basename(profile).startsWith('brief-native-smoke-') ||
    fs.lstatSync(profile).isSymbolicLink()
  )
    throw Error('worktree-probe-cleanup-refused');
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 4 });
}
async function nativeRuntime(root) {
  const { smokeNativeRuntime } = require(path.join(root, 'scripts/windows/native-smoke.cjs'));
  const reports = {};
  for (const runtime of ['node', 'electron']) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-native-smoke-worktree-'));
    try {
      const report = await smokeNativeRuntime({ target: 'win32-arm64', profileDir: profile, runtime });
      if (!report.ok)
        throw Object.assign(Error('Native runtime probe failed'), { code: 'windows-native-runtime-failed' });
      reports[runtime] = report;
    } finally {
      removeOwnedProbe(profile);
    }
  }
  return reports;
}
function phaseRunner({ root, stateRoot, tools, evidence }) {
  const run = (file, args) => runCommand(file, args, root, tools.env);
  return async ({ kind }) => {
    console.log('[worktree-setup] ' + kind);
    if (kind === 'dependencies') return run(tools.node, [tools.npm, 'ci']);
    if (kind === 'prepare') return run(tools.node, [tools.npm, 'run', 'build']);
    if (kind === 'runtime') {
      evidence.native = await nativeRuntime(root);
      return { ok: true };
    }
    if (kind === 'resources') {
      const failures = requiredResources(root);
      if (failures.length) {
        console.error('[worktree-setup] ' + failures.join('; '));
        return { ok: false };
      }
      return { ok: true };
    }
    if (kind === 'indexes')
      return run(process.env.PWSH_EXE || 'pwsh.exe', [
        '-NoProfile',
        '-File',
        path.join(root, 'scripts/setup-worktree.ps1'),
        '-Mode',
        'IndexesOnly',
        '-Root',
        root,
        '-StateRoot',
        stateRoot,
      ]);
    if (kind === 'skills') {
      const audit = auditSkills(defaultRoots(root));
      return {
        ok: !audit.missing.length && !audit.unsupportedReferences.some((item) => item.kind === 'missing-reference'),
      };
    }
    throw Error('worktree-setup-unknown-step');
  };
}
async function fullSetup(root, stateRoot = defaultStateRoot()) {
  if (process.platform !== 'win32' || process.arch !== 'arm64') throw Error('worktree-setup-requires-windows-arm64');
  root = path.resolve(root);
  process.chdir(root);
  const tools = setupEnvironment(stateRoot);
  process.env.PATH = tools.env.PATH;
  const context = resolveWorktree(root),
    reportFile = path.join(context.gitDir, 'brief-readiness.json');
  const identity = { root: context.root, head: context.head, lockHash: hash(path.join(root, 'package-lock.json')) };
  saveReport(reportFile, { ...setupReport('Full', {}), ...identity, at: new Date().toISOString() });
  const machine = await inspectMachine(stateRoot),
    machineReady = machine.stages.tools && compilerReady(root, stateRoot, tools.env);
  const actions = planWorktreeSetup(context, { machineReady }, 'Full'),
    evidence = {};
  const report = await executeSetup(actions, phaseRunner({ root, stateRoot, tools, evidence }));
  const result = {
    ...report,
    ...identity,
    at: new Date().toISOString(),
    artifactDistribution: 'see helper locks for provenance; see stages.resources for verification',
    parityComplete: false,
  };
  if (evidence.native)
    saveReport(path.join(context.gitDir, 'brief-native-runtime.json'), { ...identity, native: evidence.native });
  saveReport(reportFile, result);
  return result;
}
module.exports = { fullSetup, setupEnvironment };
if (require.main === module)
  fullSetup(process.argv[2] || process.cwd(), process.argv[3] || defaultStateRoot())
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exitCode = report.appReady ? 0 : 2;
    })
    .catch((error) => {
      console.error('[worktree-setup] ' + error.message);
      process.exitCode = 2;
    });
