const { test } = require('node:test');
const assert = require('node:assert/strict');
const { planWorktreeSetup, setupReport, executeSetup } = require('../../scripts/windows/worktree-setup.cjs');
test('index-only reports dependencies not attempted and never copies private data', () => {
  const actions = planWorktreeSetup({ root: 'C:/owned' }, {}, 'IndexesOnly');
  assert.deepEqual(
    actions.map((a) => a.kind),
    ['hooks', 'indexes', 'skills'],
  );
  const r = setupReport('IndexesOnly', { index: true, skills: true });
  assert.equal(r.dependencies.state, 'not-attempted');
  assert.equal(r.appReady, false);
  assert.deepEqual(r.copiedCredentialFiles, []);
});
test('Full refuses current Darwin manifest before any actions', () => {
  assert.throws(
    () => planWorktreeSetup({ root: 'C:/owned' }, {}, 'Full'),
    (e) => e.code === 'windows-app-prerequisites-incomplete' && e.exitCode === 2,
  );
});

test('Full orders locked install, build, native runtime, resources and current-worktree indexes', () => {
  const plan = planWorktreeSetup({ root: 'C:/owned' }, { machineReady: true }, 'Full');
  assert.deepEqual(
    plan.map((a) => a.kind),
    ['dependencies', 'prepare', 'runtime', 'resources', 'indexes', 'skills'],
  );
  assert.ok(plan.every((a) => a.root === 'C:/owned'));
  assert.ok(plan.every((a) => !a.kind.includes('copy')));
});
test('Full stops at the first unavailable artifact and never reports runtime readiness', async () => {
  const calls = [],
    plan = planWorktreeSetup({ root: 'C:/owned' }, { machineReady: true }, 'Full');
  const report = await executeSetup(plan, async (action) => {
    calls.push(action.kind);
    if (action.kind === 'dependencies') throw Error('uncached npm artifact unavailable');
    return { ok: true };
  });
  assert.deepEqual(calls, ['dependencies']);
  assert.equal(report.appReady, false);
  assert.equal(report.failedStep, 'dependencies');
  assert.equal(report.stages.runtime, false);
});
test('Full has separate development and parity facts and always reinstalls the current lock', async () => {
  const calls = [],
    plan = planWorktreeSetup({ root: 'C:/owned' }, { machineReady: true }, 'Full');
  const phase = async (action) => {
    calls.push(action.kind);
    return { ok: true };
  };
  const first = await executeSetup(plan, phase),
    warm = await executeSetup(plan, phase);
  assert.equal(first.appReady, true);
  assert.equal(warm.appReady, true);
  assert.equal(first.stages.parity, false);
  assert.equal(calls.filter((kind) => kind === 'dependencies').length, 2);
  assert.deepEqual(first.copiedCredentialFiles, []);
});
