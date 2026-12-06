const { defaultStateRoot } = require('./state-root.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { inspectMachine } = require('./tooling.cjs');
const { resolveWorktree } = require('./worktree-index.cjs');
const { auditSkills, defaultRoots } = require('./skills.cjs');
function readinessFacts(context, saved, indexedHead) {
  return {
    index:
      !!saved &&
      saved.root === context.root &&
      saved.head === context.head &&
      saved.stages?.index === true &&
      indexedHead === context.head.slice(0, 12),
  };
}
function jsonCommand(exe, args, timeout = 60000) {
  const r = spawnSync(exe, args, {
    encoding: 'utf8',
    windowsHide: true,
    shell: false,
    timeout,
    maxBuffer: 1024 * 1024,
  });
  try {
    return r.status === 0 ? JSON.parse(r.stdout) : null;
  } catch {
    return null;
  }
}
async function inspectReadiness(root, stateRoot) {
  const report = await inspectMachine(stateRoot);
  let context, saved;
  try {
    context = resolveWorktree(root);
    saved = JSON.parse(fs.readFileSync(path.join(context.gitDir, 'brief-readiness.json'), 'utf8'));
  } catch {}
  const skills = auditSkills(defaultRoots(root));
  report.skills = skills;
  report.stages.skills =
    skills.missing.length === 0 && !skills.unsupportedReferences.some((r) => r.kind === 'missing-reference');
  report.stages.index = false;
  const python = path.join(stateRoot, 'python-tools/repowise/Scripts/python.exe');
  const mcp = jsonCommand(python, [path.join(__dirname, 'mcp_probe.py'), root, path.join(stateRoot, 'bin')]);
  report.mcp = mcp || { repowise: false, jcodemunch: false, reason: 'stdio-probe-failed' };
  report.stages.mcp = !!mcp?.repowise && !!mcp?.jcodemunch;
  report.stages.index = !!context && readinessFacts(context, saved, mcp?.repowiseHead).index;
  const pwsh = process.env.PWSH_EXE || 'pwsh.exe';
  const compiler = jsonCommand(pwsh, [
    '-NoProfile',
    '-File',
    path.join(__dirname, 'setup-compiler.ps1'),
    '-ProbeOnly',
    '-StateRoot',
    stateRoot,
  ]);
  report.compiler = compiler || { state: 'missing' };
  report.stages.compiler = compiler?.state === 'installed';
  const installation = require('./installed-readiness.cjs').inspectInstalled(root, context, saved);
  Object.assign(report.stages, installation.facts);
  report.dependencies = {
    state: installation.facts.dependencies ? 'installed' : 'not-verified',
    problems: installation.dependencyProblems,
  };
  report.resources = {
    state: installation.facts.resources ? 'verified' : 'not-ready',
    problems: installation.resourceProblems,
  };
  report.appReady = [
    'tools',
    'compiler',
    'skills',
    'index',
    'mcp',
    'dependencies',
    'prepare',
    'runtime',
    'resources',
  ].every((stage) => report.stages[stage] === true);
  report.parityComplete = false;
  report.root = root;
  report.head = context?.head;
  return report;
}
module.exports = { readinessFacts, inspectReadiness };
if (require.main === module) {
  const root = process.cwd();
  const state = process.argv[2] || defaultStateRoot();
  inspectReadiness(root, state).then((r) => {
    console.log(JSON.stringify(r, null, 2));
    process.exitCode = r.stages.tools && r.stages.compiler && r.stages.skills && r.stages.index && r.stages.mcp ? 0 : 2;
  });
}
