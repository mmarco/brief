const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { actionPlan, allocateDevProfile } = require('../../scripts/windows/worktree-action.cjs');
test('each worktree action allocates a separate owned profile and keeps arguments literal', () => {
  const roots = ['C:/owned/tree one & (Ω)', 'C:/owned/tree two'];
  const profiles = roots.map((root) => allocateDevProfile(root));
  try {
    assert.notEqual(profiles[0], profiles[1]);
    for (let i = 0; i < profiles.length; i++) {
      const profile = profiles[i],
        plan = actionPlan('Dev', roots[i], { profile, stateRoot: 'C:/managed' });
      assert.deepEqual(plan.args.slice(1, 5), ['run', 'dev', '--', '--']);
      assert.equal(plan.args.at(-1), '--user-data-dir=' + profile);
      assert.equal(plan.cwd, roots[i]);
      const marker = JSON.parse(fs.readFileSync(path.join(profile, '.brief-worktree-owner.json'), 'utf8'));
      assert.equal(marker.owner, 'brief-worktree-action-v1');
      assert.equal(marker.worktreeRoot, path.resolve(roots[i]));
    }
  } finally {
    for (const profile of profiles) {
      const relative = path.relative(fs.realpathSync.native(os.tmpdir()), fs.realpathSync.native(profile));
      assert.ok(
        !relative.startsWith('..') &&
          !path.isAbsolute(relative) &&
          path.basename(profile).startsWith('brief-worktree-dev-'),
      );
      fs.rmSync(profile, { recursive: true, force: true });
    }
  }
});
