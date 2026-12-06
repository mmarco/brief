const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const native = require('../../scripts/native-bindings.cjs');
const apple = ['brief-apple-calendar-native', 'brief-apple-contacts-native', 'node-mac-permissions'];

test('Windows installation has no mandatory Darwin packages', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
  for (const name of apple) {
    assert.equal(pkg.dependencies[name], undefined, name + ' must be optional');
    assert.ok(pkg.optionalDependencies[name], name);
    assert.equal(lock.packages[''].dependencies[name], undefined);
    assert.equal(lock.packages[''].optionalDependencies[name], pkg.optionalDependencies[name]);
    const entry = lock.packages['node_modules/' + name];
    const target = entry.link ? lock.packages[entry.resolved] : entry;
    assert.equal(target.optional, true);
    assert.deepEqual(target.os, ['darwin']);
  }
});

test('binding selection excludes Apple builds on Windows and retains both on Mac', () => {
  assert.equal(typeof native.nativeBindingsFor, 'function', 'platform binding selector is missing');
  assert.deepEqual(native.nativeBindingsFor('win32', 'arm64'), []);
  assert.deepEqual(
    native.nativeBindingsFor('darwin', 'arm64').map((b) => b.name),
    apple.slice(0, 2),
  );
  assert.deepEqual(
    native.nativeBindingsFor('darwin', 'x64').map((b) => b.name),
    apple.slice(0, 2),
  );
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'brief install ü '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function put(file, body) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), body);
  }
  put('package.json', '{}');
  put('node_modules/electron/package.json', '{"version":"44.3.0"}');
  put('node_modules/electron-builder/package.json', '{"main":"cli.js"}');
  put('node_modules/electron-builder/cli.js', 'process.exit(Number(process.env.BRIEF_TEST_BUILD_EXIT || 0));');
  put('node_modules/@electron/rebuild/package.json', '{"main":"lib/main.js","exports":"./lib/main.js"}');
  put('node_modules/@electron/rebuild/lib/main.js', '');
  put('node_modules/@electron/rebuild/lib/cli.js', 'process.exit(0);');
  for (const b of native.BINDINGS) {
    put(b.dir + '/package.json', JSON.stringify({ name: b.name, main: b.artifact }));
    put(b.dir + '/binding.gyp', '{}');
    put(b.dir + '/src/binding.mm', 'exports.Set("requiredExport", value);');
  }
  put('node_modules/node-mac-permissions/package.json', JSON.stringify({ main: 'index.js' }));
  put('node_modules/node-mac-permissions/index.js', '');
  function installMacLinks() {
    for (const b of native.BINDINGS)
      fs.symlinkSync(path.join(dir, b.dir), path.join(dir, 'node_modules', b.name), 'junction');
  }
  return { dir, put, installMacLinks };
}

test('native rebuild runs platform CLI through Node and propagates failure', (t) => {
  assert.equal(typeof native.nativeBindingsFor, 'function', 'platform binding selector is missing');
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  assert.equal(typeof rebuildNative, 'function', 'testable native rebuild owner is missing');
  const { dir } = fixture(t);
  const calls = [];
  const run = (exe, args, opts) => {
    calls.push({ exe, args, opts });
    return spawnSync(exe, args, { ...opts, env: { ...process.env, BRIEF_TEST_BUILD_EXIT: '7' } });
  };
  assert.equal(rebuildNative({ root: dir, platform: 'win32', arch: 'arm64', spawn: run, log() {}, error() {} }), 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].exe, process.execPath);
  assert.deepEqual(calls[0].args.slice(1), ['install-app-deps', '--platform', 'win32', '--arch', 'arm64']);
  assert.equal(calls[0].opts.shell, false);
});

test('a successful builder cannot hide missing Mac bindings or permissions', (t) => {
  assert.equal(typeof native.nativeBindingsFor, 'function', 'platform binding selector is missing');
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  assert.equal(typeof rebuildNative, 'function', 'strict Mac rebuild owner is missing');
  const { dir, put, installMacLinks } = fixture(t);
  installMacLinks();
  const errors = [];
  const opts = { root: dir, platform: 'darwin', arch: 'arm64', log() {}, error: (m) => errors.push(m) };
  assert.equal(rebuildNative(opts), 1);
  assert.match(errors.join(' '), /brief-apple-calendar-native/);
  for (const b of native.BINDINGS) {
    put(b.dir + '/' + b.artifact, Buffer.from('\0requiredExport\0'));
    native.writeStamp(
      path.join(dir, b.dir),
      native.sourceHash(path.join(dir, b.dir), { electron: '44.3.0', arch: 'arm64' }),
    );
  }
  errors.length = 0;
  assert.equal(rebuildNative(opts), 1);
  assert.match(errors.join(' '), /node-mac-permissions/);
  put('node_modules/node-mac-permissions/build/Release/permissions.node', 'native bytes');
  assert.equal(rebuildNative(opts), 0);
});

test('postinstall returns required rebuild errors rather than lenient success', () => {
  assert.equal(typeof native.nativeBindingsFor, 'function', 'platform binding selector is missing');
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

test('Mac rebuild refuses missing exports without stamping a successful command', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  const { dir, put, installMacLinks } = fixture(t);
  installMacLinks();
  const b = native.BINDINGS[0];
  put(b.dir + '/' + b.artifact, Buffer.from('\0oldExport\0'));
  const errors = [];
  assert.equal(
    rebuildNative({ root: dir, platform: 'darwin', arch: 'arm64', log() {}, error: (m) => errors.push(m) }),
    1,
  );
  assert.match(errors.join(' '), /rebuilt binary lacks requiredExport/);
  assert.equal(native.readStamp(path.join(dir, b.dir)), null);
});

test('Windows rebuild succeeds without looking for any Mac artifacts', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  const { dir, put } = fixture(t);
  put('scripts/windows/sqlite-vec-build.cjs', 'process.exit(0)');
  put('scripts/windows/process-host-build.cjs', 'process.exit(0)');
  put('scripts/windows/file-facts-build.cjs', 'process.exit(0)');
  assert.equal(rebuildNative({ root: dir, platform: 'win32', arch: 'arm64', log() {}, error() {} }), 0);
});

test('Mac source changes force a rebuild and stamp only the verified result', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  const { dir, put, installMacLinks } = fixture(t);
  installMacLinks();
  const target = { electron: '44.3.0', arch: 'arm64' };
  for (const b of native.BINDINGS) {
    put(b.dir + '/' + b.artifact, Buffer.from('\0requiredExport\0'));
    native.writeStamp(path.join(dir, b.dir), native.sourceHash(path.join(dir, b.dir), target));
  }
  const b = native.BINDINGS[0];
  const before = native.readStamp(path.join(dir, b.dir));
  put(b.dir + '/src/binding.mm', 'exports.Set("newExport", value);');
  put('node_modules/node-mac-permissions/build/Release/permissions.node', 'native bytes');
  put(
    'node_modules/@electron/rebuild/lib/cli.js',
    `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(path.join(dir, b.dir, b.artifact))},Buffer.from('\\0newExport\\0'));`,
  );
  const logs = [];
  assert.equal(
    rebuildNative({ root: dir, platform: 'darwin', arch: 'arm64', log: (m) => logs.push(m), error() {} }),
    0,
  );
  assert.ok(logs.some((m) => m.includes('rebuilding (changed)')));
  assert.notEqual(native.readStamp(path.join(dir, b.dir)), before);
  assert.equal(native.staleReason(path.join(dir, b.dir), b.artifact, target), null);
});

test('optional local Darwin links may be absent without hiding required lock drift', () => {
  const { staleInstall } = require('../../scripts/check-install.cjs');
  const lock = {
    packages: {
      'node_modules/brief-apple-calendar-native': { link: true, resolved: 'src/connectors/apple-calendar/native' },
      'src/connectors/apple-calendar/native': { version: '0.0.0', optional: true, os: ['darwin'] },
      'node_modules/required': { version: '2.0.0' },
    },
  };
  assert.deepEqual(staleInstall(lock, { packages: { 'node_modules/required': { version: '2.0.0' } } }), []);
  assert.deepEqual(staleInstall(lock, { packages: {} }), ['node_modules/required is missing']);
});

test('Mac install rejects missing package links even when source-tree artifacts are current', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  const { dir, put } = fixture(t);
  const target = { electron: '44.3.0', arch: 'arm64' };
  for (const b of native.BINDINGS) {
    put(b.dir + '/' + b.artifact, Buffer.from('\0requiredExport\0'));
    native.writeStamp(path.join(dir, b.dir), native.sourceHash(path.join(dir, b.dir), target));
  }
  put('node_modules/node-mac-permissions/build/Release/permissions.node', 'native bytes');
  const errors = [];
  assert.equal(
    rebuildNative({ root: dir, platform: 'darwin', arch: 'arm64', log() {}, error: (m) => errors.push(m) }),
    1,
  );
  assert.match(errors.join(' '), /brief-apple-calendar-native/);
});

test('Windows native rebuild propagates its required vector build failure', (t) => {
  const { rebuildNative } = require('../../scripts/rebuild-native.cjs');
  const { dir } = fixture(t);
  const calls = [];
  const status = rebuildNative({
    root: dir,
    platform: 'win32',
    arch: 'arm64',
    log() {},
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
    log() {},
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
