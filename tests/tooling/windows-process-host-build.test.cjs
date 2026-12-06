const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildProcessHost } = require('../../scripts/windows/process-host-build.cjs');
const root = path.resolve(__dirname, '../..');
test('Mac never probes the Windows process-host package or toolchain', () => {
  assert.deepEqual(buildProcessHost({ root: 'Z:/does-not-exist', platform: 'darwin', arch: 'arm64' }), {
    status: 'not-applicable',
  });
});
test(
  'missing optional native host link cannot be hidden by a valid cached executable',
  { skip: process.platform !== 'win32' || process.arch !== 'arm64' },
  (t) => {
    const owned = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-host-link-'));
    t.after(() => fs.rmSync(owned, { recursive: true, force: true }));
    for (const file of [
      'host.c',
      'bootstrap.cjs',
      'package.json',
      'build/owned-process.exe',
      'build/provenance.json',
    ]) {
      const dest = path.join(owned, 'src/native/windows-process-host', file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(root, 'src/native/windows-process-host', file), dest);
    }
    fs.mkdirSync(path.join(owned, 'resources'));
    fs.copyFileSync(
      path.join(root, 'resources/sqlite-vec.lock.json'),
      path.join(owned, 'resources/sqlite-vec.lock.json'),
    );
    fs.writeFileSync(path.join(owned, 'package.json'), '{}');
    fs.writeFileSync(
      path.join(owned, 'package-lock.json'),
      JSON.stringify({ packages: { 'src/native/windows-process-host': { version: '1.0.0' } } }),
    );
    const file = path.join(owned, 'src/native/windows-process-host/build/owned-process.exe'),
      bytes = fs.readFileSync(file);
    assert.throws(() => buildProcessHost({ root: owned }), /owned-process-package-link/);
    assert.deepEqual(fs.readFileSync(file), bytes);
  },
);
