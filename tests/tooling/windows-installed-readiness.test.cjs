const { test } = require('node:test'),
  assert = require('node:assert/strict');
const { installedFacts } = require('../../scripts/windows/installed-readiness.cjs');
const context = { root: 'C:/owned/a', head: 'current' },
  saved = { ...context, mode: 'Full', lockHash: 'one', stages: { prepare: true, runtime: true } };
const evidence = {
  lockHash: 'one',
  dependencyProblems: [],
  resourceProblems: [],
  native: { ...context, lockHash: 'one', native: { node: { ok: true }, electron: { ok: true } } },
};
test('changed lockfiles, missing packages and foreign runtime evidence cannot inherit readiness', () => {
  assert.equal(installedFacts(context, saved, evidence).runtime, true);
  assert.equal(installedFacts(context, saved, { ...evidence, lockHash: 'two' }).runtime, false);
  assert.equal(
    installedFacts(context, saved, { ...evidence, dependencyProblems: ['missing package'] }).dependencies,
    false,
  );
  assert.equal(
    installedFacts(context, saved, { ...evidence, native: { ...evidence.native, root: 'C:/owned/b' } }).runtime,
    false,
  );
  assert.equal(installedFacts({ ...context, head: 'new' }, saved, evidence).runtime, false);
});
test('unavailable resources remain separate from verified native dependencies', () => {
  const facts = installedFacts(context, saved, { ...evidence, resourceProblems: ['wacli missing'] });
  assert.equal(facts.dependencies, true);
  assert.equal(facts.runtime, true);
  assert.equal(facts.resources, false);
  assert.equal(installedFacts(context, undefined, evidence).runtime, false);
});
