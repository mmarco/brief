'use strict';
/**
 * `npm run build:test`: build `out/` the way the Electron specs need it, with development switches
 * (fixtures, `--brief-env`, `.env`; electron.vite.config.ts, devSwitchesDefine). A plain `npm run build` has
 * none, which is right for a package and for `npm start`, and wrong for a spec that passes a fixture or a QA
 * name. Extra arguments go to electron-vite, for example `npm run build:test -- --mode development`.
 *
 * `npm run test:e2e` does not need this: its preparation (scripts/e2e-prepare.cjs) builds the same way.
 */
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function buildTestPlan({ root = path.resolve(__dirname, '..'), env = process.env, args = [] } = {}) {
  return {
    file: process.execPath,
    args: [path.join(root, 'node_modules/electron-vite/bin/electron-vite.js'), 'build', ...args],
    cwd: root,
    env: { ...env, BRIEF_BUILD_DEV_SWITCHES: '1' },
  };
}

module.exports = { buildTestPlan };
if (require.main === module) {
  const plan = buildTestPlan({ args: process.argv.slice(2) });
  const run = spawnSync(plan.file, plan.args, { cwd: plan.cwd, env: plan.env, stdio: 'inherit' });
  if (run.error) console.error('[build-test] ' + run.error.message);
  process.exitCode = run.status ?? 1;
}
