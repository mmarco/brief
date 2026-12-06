const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readinessFacts } = require('../../scripts/windows/readiness.cjs');
test('stale or another worktree readiness cannot pass index stage', () => {
  assert.equal(
    readinessFacts({ root: 'a', head: 'one' }, { root: 'b', head: 'one', stages: { index: true } }).index,
    false,
  );
  assert.equal(
    readinessFacts({ root: 'a', head: 'two' }, { root: 'a', head: 'one', stages: { index: true } }).index,
    false,
  );
  assert.equal(
    readinessFacts({ root: 'a', head: 'one' }, { root: 'a', head: 'one', stages: { index: true } }, 'one').index,
    true,
  );
});
test('a current local marker cannot hide an older live repowise index', () => {
  const c = { root: 'a', head: '123456789012abcdef' };
  const saved = { ...c, stages: { index: true } };
  assert.equal(readinessFacts(c, saved, '000000000000').index, false);
});
