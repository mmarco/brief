const { test } = require('node:test');
const assert = require('node:assert/strict');
const { auditSkills } = require('../../scripts/windows/skills.cjs');
test('resolves plugin and repository skills without reinstalling unrelated plugins', () => {
  const report = auditSkills(['plugin', 'repo'], ['brainstorming', 'openspec-propose'], {
    discover: (root) =>
      root === 'plugin'
        ? [{ name: 'brainstorming', path: 'v7/SKILL.md', body: '' }]
        : [{ name: 'openspec-propose', path: 'repo/SKILL.md', body: '' }],
    exists: () => true,
  });
  assert.deepEqual(report.missing, []);
  assert.equal(report.present.length, 2);
  assert.equal(report.pluginInstalls, undefined);
});
test('reports missing skill and broken supporting resource truthfully', () => {
  const report = auditSkills(['plugin'], ['writing-plans', 'brainstorming'], {
    discover: () => [{ name: 'brainstorming', path: 'v9/SKILL.md', body: '[guide](references/no.md)\nRun osascript' }],
    exists: () => false,
  });
  assert.deepEqual(report.missing, ['writing-plans']);
  assert.equal(report.unsupportedReferences[0].kind, 'missing-reference');
  assert.ok(report.unsupportedReferences.some((r) => r.kind === 'macos-command'));
});
