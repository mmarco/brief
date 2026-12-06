const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os'),
  { spawnSync } = require('node:child_process');
const { setupEnvironment } = require('../../scripts/windows/worktree-install.cjs');
const { defaultStateRoot } = require('../../scripts/windows/state-root.cjs');
test('setup pins node-gyp Python and managed tool paths instead of depending on a newly opened terminal', () => {
  const tools = setupEnvironment('C:/managed');
  assert.equal(path.basename(tools.env.PYTHON), 'python.exe');
  assert.equal(tools.env.npm_config_python, tools.env.PYTHON);
  assert.ok(tools.env.PATH.split(path.delimiter).includes(path.dirname(tools.env.PYTHON)));
  assert.ok(tools.env.PATH.includes('C:' + path.sep + 'managed'));
});
test('npm shell is scoped to managed Git with its required utilities and no shell startup injection', () => {
  const before = { ...process.env };
  try {
    process.env.BASH_ENV = 'untrusted-startup';
    process.env.ENV = 'untrusted-startup';
    process.env.NPM_CONFIG_SCRIPT_SHELL = 'untrusted-shell';
    const tools = setupEnvironment('C:/managed');
    const git = require('../../resources/windows-dev-tools.lock.json').tools.find((tool) => tool.id === 'git');
    const shell = path.join('C:/managed', 'tools', 'git', git.version, 'usr/bin/sh.exe');
    assert.equal(tools.env.npm_config_script_shell, shell);
    assert.ok(tools.env.PATH.split(path.delimiter).includes(path.dirname(shell)));
    assert.equal(tools.env.BASH_ENV, undefined);
    assert.equal(tools.env.ENV, undefined);
    assert.equal(tools.env.NPM_CONFIG_SCRIPT_SHELL, undefined);
    assert.equal(process.env.BASH_ENV, 'untrusted-startup');
    assert.equal(process.env.NPM_CONFIG_SCRIPT_SHELL, 'untrusted-shell');
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
  }
});
test(
  'real npm shims retain literal arguments and ARM64 Node in a Unicode ampersand checkout',
  {
    skip: process.platform !== 'win32',
    timeout: 120000,
  },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-npm-Ω & sh-'));
    try {
      const tools = setupEnvironment(defaultStateRoot());
      assert.ok(fs.existsSync(tools.env.npm_config_script_shell));
      fs.mkdirSync(path.join(root, 'tool'));
      fs.writeFileSync(
        path.join(root, 'tool/package.json'),
        JSON.stringify({
          name: 'brief-shell-probe',
          version: '1.0.0',
          bin: { 'brief-shell-probe': 'probe.cjs' },
        }),
      );
      fs.writeFileSync(
        path.join(root, 'tool/probe.cjs'),
        '#!/usr/bin/env node\nconsole.log(JSON.stringify({arch:process.arch,args:process.argv.slice(2)}))\n',
      );
      fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({
          private: true,
          dependencies: { 'brief-shell-probe': 'file:./tool' },
          scripts: { probe: 'brief-shell-probe "space value" "Ω & literal" "apostrophe\'s"' },
        }),
      );
      const run = (args) =>
        spawnSync(tools.node, [tools.npm, ...args], {
          cwd: root,
          env: { ...tools.env, npm_config_update_notifier: 'false' },
          encoding: 'utf8',
          windowsHide: true,
          shell: false,
          timeout: 60000,
        });
      const install = run(['install', '--offline', '--no-audit', '--no-fund']);
      assert.equal(install.status, 0, install.error?.message || install.stderr);
      const probe = run(['run', 'probe']);
      assert.equal(probe.status, 0, probe.error?.message || probe.stderr);
      const result = JSON.parse(probe.stdout.split(/\r?\n/).find((line) => line.startsWith('{"arch"')));
      assert.deepEqual(result, { arch: 'arm64', args: ['space value', 'Ω & literal', "apostrophe's"] });
    } finally {
      const relative = path.relative(fs.realpathSync.native(os.tmpdir()), fs.realpathSync.native(root));
      assert.ok(!relative.startsWith('..') && !path.isAbsolute(relative));
      assert.ok(path.basename(root).startsWith('brief-npm-Ω & sh-'));
      assert.equal(fs.lstatSync(root).isSymbolicLink(), false);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
    }
  },
);
