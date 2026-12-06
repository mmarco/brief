'use strict';
const path = require('node:path');
const fs = require('node:fs');
const prepared = new Map();
const FIXTURES = Object.freeze({ gog: 'gog', wacli: 'wacli', slacrawl: 'slacrawl' });
function planFixtureLaunch({
  kind,
  args = [],
  env = {},
  platform = process.platform,
  root = path.resolve(__dirname, '../..'),
  execPath = process.execPath,
}) {
  if (!Object.hasOwn(FIXTURES, kind)) throw new Error('Unsupported helper fixture');
  const directory = path.join(root, 'seeds', kind + '-fixture');
  if (platform !== 'win32')
    return { file: path.join(directory, kind + '-stub.sh'), args: [...args], env: { ...env }, shell: false };
  let entry = path.join(directory, kind + '-stub.mjs');
  if (kind === 'gog') {
    entry = prepared.get(root);
    if (!entry) {
      entry = path.join(
        root,
        'node_modules',
        '.cache',
        'brief-fixtures',
        process.pid + '-' + require('node:crypto').randomUUID(),
        'gog-stub.cjs',
      );
      fs.mkdirSync(path.dirname(entry), { recursive: true });
      // Test/dev-only bundling. No source fake is imported by a production connector.
      require('esbuild').buildSync({
        entryPoints: [path.join(root, 'seeds/gog-fixture/gog-stub.ts')],
        outfile: entry,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        packages: 'external',
        logLevel: 'silent',
      });
      prepared.set(root, entry);
    }
  }
  return { file: execPath, args: [entry, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, shell: false };
}
function createFixtureSpawn({
  kind,
  platform = process.platform,
  root,
  execPath,
  spawn = require('node:child_process').spawn,
}) {
  return (_file, args, options) => {
    const plan = planFixtureLaunch({ kind, platform, root, execPath, args, env: options.env });
    return spawn(plan.file, plan.args, { ...options, env: plan.env, shell: false });
  };
}
module.exports = { planFixtureLaunch, createFixtureSpawn };
