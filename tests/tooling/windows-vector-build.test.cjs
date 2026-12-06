const { test } = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
test('Mac vector rebuild never probes, downloads or writes a Windows dependency', async () => {
  const { buildSqliteVec } = require('../../scripts/windows/sqlite-vec-build.cjs');
  assert.deepEqual(await buildSqliteVec({ platform: 'darwin', arch: 'arm64', root: 'nonexistent' }), {
    state: 'not-applicable',
  });
});
test('corrupt pinned input is refused while preserving the previous DLL', async () => {
  const { buildSqliteVec } = require('../../scripts/windows/sqlite-vec-build.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-vec-build-'));
  try {
    fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'resources/sqlite-vec.lock.json'),
      JSON.stringify({ source: { sha256: '0'.repeat(64) } }),
    );
    const target = path.join(root, 'src/native/sqlite-vec-win32-arm64/build');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'vec0.dll'), 'previous verified bytes');
    const archive = path.join(root, 'bad.zip');
    fs.writeFileSync(archive, 'corrupt archive');
    await assert.rejects(
      buildSqliteVec({ root, platform: 'win32', arch: 'arm64', archiveFile: archive }),
      /sqlite-vec-source-integrity/,
    );
    assert.equal(fs.readFileSync(path.join(target, 'vec0.dll'), 'utf8'), 'previous verified bytes');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('native smoke refuses an installed package version that differs from its lock', () => {
  const { verifyLockedPackage } = require('../../scripts/windows/native-artifact.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-vec-version-'));
  try {
    fs.mkdirSync(path.join(root, 'node_modules/required'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'package-lock.json'),
      JSON.stringify({ packages: { 'node_modules/required': { version: '13.0.3' } } }),
    );
    fs.writeFileSync(path.join(root, 'node_modules/required/package.json'), JSON.stringify({ version: '13.0.2' }));
    assert.throws(() => verifyLockedPackage(root, 'required'), /native-version-mismatch/);
    fs.writeFileSync(path.join(root, 'node_modules/required/package.json'), JSON.stringify({ version: '13.0.3' }));
    assert.equal(verifyLockedPackage(root, 'required'), '13.0.3');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(
  'a missing optional Windows package link cannot make a verified source DLL look installed',
  { skip: process.platform !== 'win32' || process.arch !== 'arm64' },
  async () => {
    const { buildSqliteVec } = require('../../scripts/windows/sqlite-vec-build.cjs');
    const checkout = path.resolve(__dirname, '../..'),
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-vec-link-'));
    try {
      fs.mkdirSync(path.join(root, 'resources'), { recursive: true });
      fs.copyFileSync(
        path.join(checkout, 'resources/sqlite-vec.lock.json'),
        path.join(root, 'resources/sqlite-vec.lock.json'),
      );
      const source = 'src/native/sqlite-vec-win32-arm64/build';
      const build = path.join(root, source);
      fs.mkdirSync(build, { recursive: true });
      for (const name of ['vec0.dll', 'provenance.json'])
        fs.copyFileSync(path.join(checkout, source, name), path.join(build, name));
      const headers = path.join(root, 'node_modules/better-sqlite3/deps/sqlite3');
      fs.mkdirSync(headers, { recursive: true });
      for (const name of ['sqlite3.h', 'sqlite3ext.h'])
        fs.copyFileSync(
          path.join(checkout, 'node_modules/better-sqlite3/deps/sqlite3', name),
          path.join(headers, name),
        );
      fs.copyFileSync(
        path.join(checkout, 'node_modules/better-sqlite3/package.json'),
        path.join(root, 'node_modules/better-sqlite3/package.json'),
      );
      const before = fs.readFileSync(path.join(build, 'vec0.dll'));
      await assert.rejects(
        buildSqliteVec({
          root,
          platform: 'win32',
          arch: 'arm64',
          archiveFile: path.join(checkout, source, 'source.zip'),
        }),
        /sqlite-vec-package-link/,
      );
      assert.deepEqual(fs.readFileSync(path.join(build, 'vec0.dll')), before);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);

test(
  'pinned sqlite-vec archive extracts through native tar in Unicode and ampersand directories',
  {
    skip: process.platform !== 'win32' || process.arch !== 'arm64',
  },
  () => {
    const { extractSourceArchive } = require('../../scripts/windows/sqlite-vec-build.cjs');
    const { createHash } = require('node:crypto');
    const checkout = path.resolve(__dirname, '../..');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-vec-Ω & archive-'));
    try {
      const archive = path.join(root, 'pinned Ω & source.zip'),
        work = path.join(root, 'work Ω & files');
      fs.mkdirSync(work);
      fs.copyFileSync(path.join(checkout, 'src/native/sqlite-vec-win32-arm64/build/source.zip'), archive);
      extractSourceArchive(archive, work);
      const lock = require('../../resources/sqlite-vec.lock.json');
      for (const [name, expected] of Object.entries(lock.source.files)) {
        assert.equal(
          createHash('sha256')
            .update(fs.readFileSync(path.join(work, name)))
            .digest('hex'),
          expected,
        );
      }
    } finally {
      const relative = path.relative(fs.realpathSync.native(os.tmpdir()), fs.realpathSync.native(root));
      assert.ok(!relative.startsWith('..') && !path.isAbsolute(relative));
      assert.ok(path.basename(root).startsWith('brief-vec-Ω & archive-'));
      assert.equal(fs.lstatSync(root).isSymbolicLink(), false);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 });
    }
  },
);
