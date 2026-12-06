function planWorktreeSetup(context, readiness, mode) {
  if (mode === 'IndexesOnly') return ['hooks', 'indexes', 'skills'].map((kind) => ({ kind, root: context.root }));
  if (mode !== 'Full')
    throw Object.assign(Error('Unknown worktree setup mode'), { code: 'windows-setup-mode', exitCode: 2 });
  if (!readiness.machineReady)
    throw Object.assign(Error('Full setup requires verified native machine tools and the ARM64 compiler'), {
      code: 'windows-app-prerequisites-incomplete',
      exitCode: 2,
    });
  return ['dependencies', 'prepare', 'runtime', 'resources', 'indexes', 'skills'].map((kind) => ({
    kind,
    root: context.root,
  }));
}
function setupReport(mode, facts) {
  const full = mode === 'Full';
  const stages = {
    index: !!facts.index,
    skills: !!facts.skills,
    dependencies: full && !!facts.dependencies,
    prepare: full && !!facts.prepare,
    runtime: full && !!facts.runtime,
    resources: full && !!facts.resources,
    parity: false,
  };
  return {
    mode,
    stages,
    dependencies: {
      state: stages.dependencies ? 'installed' : 'not-attempted',
      reason: full ? 'Locked worktree-local installation' : 'IndexesOnly does not install dependencies',
    },
    appReady:
      full && ['index', 'skills', 'dependencies', 'prepare', 'runtime', 'resources'].every((stage) => stages[stage]),
    copiedCredentialFiles: [],
  };
}
async function executeSetup(actions, run) {
  const facts = {},
    steps = [];
  for (const action of actions) {
    try {
      const result = await run(action);
      if (result?.ok !== true)
        throw Object.assign(Error('Setup step incomplete'), { code: 'windows-setup-step-incomplete' });
      facts[action.kind === 'indexes' ? 'index' : action.kind] = true;
      steps.push({ kind: action.kind, status: 'pass' });
    } catch (error) {
      steps.push({ kind: action.kind, status: 'failed', code: error.code ?? 'windows-setup-step-failed' });
      const report = { ...setupReport('Full', facts), failedStep: action.kind, steps };
      if (action.kind === 'dependencies') report.dependencies.state = 'failed';
      return report;
    }
  }
  return { ...setupReport('Full', facts), steps };
}
module.exports = { planWorktreeSetup, setupReport, executeSetup };
