const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief install ü '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function put(file, body) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), body);
  }
  put('package.json', '{}');
  put('node_modules/electron-builder/package.json', '{"main":"cli.js"}');
  put('node_modules/electron-builder/cli.js', 'process.exit(Number(process.env.BRIEF_TEST_BUILD_EXIT || 0));');
  return { dir, put };
}

test('native rebuild runs platform CLI through Node and propagates failure', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  assert.equal(typeof rebuildNative, 'function', 'testable native rebuild owner is missing');
  const { dir } = fixture(t);
  const calls = [];
  const run = (exe, args, opts) => {
    calls.push({ exe, args, opts });
    return spawnSync(exe, args, { ...opts, env: { ...process.env, BRIEF_TEST_BUILD_EXIT: '7' } });
  };
  assert.equal(rebuildNative({ root: dir, platform: 'win32', arch: 'arm64', spawn: run, error() {} }), 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].exe, process.execPath);
  assert.deepEqual(calls[0].args.slice(1), ['install-app-deps', '--platform', 'win32', '--arch', 'arm64']);
  assert.equal(calls[0].opts.shell, false);
});

test('Mac rebuild runs only the platform builder', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  const { dir } = fixture(t);
  const calls = [];
  const run = (exe, args, opts) => {
    calls.push({ exe, args, opts });
    return spawnSync(exe, args, opts);
  };
  assert.equal(rebuildNative({ root: dir, platform: 'darwin', arch: 'arm64', spawn: run, error() {} }), 0);
  assert.deepEqual(
    calls.map((call) => call.args.slice(1)),
    [['install-app-deps', '--platform', 'darwin', '--arch', 'arm64']],
  );
});

test('postinstall returns required rebuild errors rather than lenient success', () => {
  const { postinstall } = require('../../scripts/postinstall.cjs');
  assert.equal(typeof postinstall, 'function', 'strict postinstall owner is missing');
  let invoked;
  assert.equal(
    postinstall({
      root,
      env: { BRIEF_SKIP_ELECTRON_DOWNLOAD: '1' },
      log() {},
      error() {},
      spawn(exe, args) {
        invoked = { exe, args };
        return { status: 9 };
      },
    }),
    9,
  );
  assert.equal(invoked.exe, process.execPath);
  assert.deepEqual(invoked.args, [path.join(root, 'scripts/rebuild-native.cjs')]);
});

test('lock drift still exits nonzero with npm ci recovery', (t) => {
  const { dir, put } = fixture(t);
  put('scripts/check-install.cjs', fs.readFileSync(path.join(root, 'scripts/check-install.cjs')));
  put('package-lock.json', JSON.stringify({ packages: { 'node_modules/required': { version: '2.0.0' } } }));
  put(
    'node_modules/.package-lock.json',
    JSON.stringify({ packages: { 'node_modules/required': { version: '1.0.0' } } }),
  );
  put('node_modules/required/package.json', '{"version":"1.0.0"}');
  const result = spawnSync(process.execPath, [path.join(dir, 'scripts/check-install.cjs')], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /required.*lock wants 2.0.0.*run npm ci/);
});

test('Windows rebuild runs the builder and the 3 Windows native builds', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  const { dir, put } = fixture(t);
  put('scripts/windows/sqlite-vec-build.cjs', 'process.exit(0)');
  put('scripts/windows/process-host-build.cjs', 'process.exit(0)');
  put('scripts/windows/file-facts-build.cjs', 'process.exit(0)');
  assert.equal(rebuildNative({ root: dir, platform: 'win32', arch: 'arm64', error() {} }), 0);
});

test('optional local platform links may be absent without hiding required lock drift', () => {
  const { staleInstall } = require('../../scripts/check-install.cjs');
  const lock = {
    packages: {
      'node_modules/brief-windows-file-facts': { link: true, resolved: 'src/native/windows-file-facts' },
      'src/native/windows-file-facts': { version: '0.0.0', optional: true, os: ['win32'] },
      'node_modules/required': { version: '2.0.0' },
    },
  };
  assert.deepEqual(staleInstall(lock, { packages: { 'node_modules/required': { version: '2.0.0' } } }), []);
  assert.deepEqual(staleInstall(lock, { packages: {} }), ['node_modules/required is missing']);
});

test('Windows native rebuild propagates its required vector build failure', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  const { dir } = fixture(t);
  const calls = [];
  const status = rebuildNative({
    root: dir,
    platform: 'win32',
    arch: 'arm64',
    error() {},
    spawn(exe, args, opts) {
      calls.push({ exe, args, opts });
      return { status: args[0].endsWith('sqlite-vec-build.cjs') ? 17 : 0 };
    },
  });
  assert.equal(status, 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].exe, process.execPath);
  assert.equal(calls[1].opts.shell, false);
});

test('Windows native process host rebuild is required and preserves native literal execution', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  const { dir, put } = fixture(t);
  put('scripts/windows/sqlite-vec-build.cjs', 'process.exit(0)');
  put('scripts/windows/process-host-build.cjs', 'process.exit(17)');
  const calls = [];
  const result = rebuildNative({
    root: dir,
    platform: 'win32',
    arch: 'arm64',
    error() {},
    spawn(file, args, options) {
      calls.push({ file, args, options });
      return spawnSync(file, args, options);
    },
  });
  assert.equal(result, 1);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].file, process.execPath);
  assert.deepEqual(calls[2].args, [path.join(dir, 'scripts/windows/process-host-build.cjs')]);
  assert.equal(calls[2].options.shell, false);
});
