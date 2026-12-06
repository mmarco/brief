'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  { createHash } = require('node:crypto'),
  { spawnSync } = require('node:child_process');
const { requireArm64 } = require('./native-artifact.cjs');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
function checked(file, expected, code) {
  if (hash(fs.readFileSync(file)) !== expected) throw Error(code);
}
function extractSourceArchive(archive, work) {
  const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT;
  // Windows tar decodes argv through the active code page. Keep argv ASCII; cwd uses CreateProcessW.
  fs.copyFileSync(archive, path.join(work, 'source.zip'));
  const extracted = spawnSync(path.join(systemRoot, 'System32/tar.exe'), ['-xf', 'source.zip'], {
    cwd: work,
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
  });
  if (extracted.error || extracted.status !== 0) throw Error('sqlite-vec-source-extract');
}
async function buildSqliteVec({
  root = path.resolve(__dirname, '../..'),
  platform = process.platform,
  arch = process.arch,
  archiveFile,
  rebuild = false,
} = {}) {
  if (platform !== 'win32' || arch !== 'arm64') return { state: 'not-applicable' };
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'resources/sqlite-vec.lock.json')));
  const build = path.join(root, 'src/native/sqlite-vec-win32-arm64/build');
  const archive = archiveFile ?? path.join(build, 'source.zip');
  // Verify an explicit offline archive before any mutation, including cache directory creation.
  if (archiveFile) checked(archive, lock.source.sha256, 'sqlite-vec-source-integrity');
  fs.mkdirSync(build, { recursive: true });
  if (!fs.existsSync(archive)) {
    const response = await fetch(lock.source.url);
    if (!response.ok) throw Error('sqlite-vec-source-download');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (hash(bytes) !== lock.source.sha256) throw Error('sqlite-vec-source-integrity');
    fs.writeFileSync(archive, bytes);
  }
  checked(archive, lock.source.sha256, 'sqlite-vec-source-integrity');
  const resolve = require('node:module').createRequire(path.join(root, 'package.json')).resolve;
  try {
    const installed = resolve('brief-sqlite-vec-win32-arm64/package.json');
    const expected = path.join(root, 'src/native/sqlite-vec-win32-arm64/package.json');
    const metadata = JSON.parse(fs.readFileSync(installed));
    if (
      fs.realpathSync(installed) !== fs.realpathSync(expected) ||
      metadata.version !== lock.version ||
      metadata.exports?.['./vec0.dll'] !== './build/vec0.dll'
    )
      throw Error('invalid link');
  } catch {
    throw Error('sqlite-vec-package-link; run npm ci');
  }
  const headers = path.join(root, 'node_modules/better-sqlite3/deps/sqlite3');
  if (
    JSON.parse(fs.readFileSync(path.join(root, 'node_modules/better-sqlite3/package.json'))).version !==
    lock.headers.version
  )
    throw Error('sqlite-vec-header-version');
  for (const [name, sha] of Object.entries(lock.headers.files))
    checked(path.join(headers, name), sha, 'sqlite-vec-header-integrity');
  const recipe = hash(
    JSON.stringify(lock) +
      fs.readFileSync(__filename) +
      fs.readFileSync(path.join(__dirname, 'sqlite-vec-compile.cjs')),
  );
  const output = path.join(build, 'vec0.dll'),
    stamp = path.join(build, 'provenance.json');
  try {
    const prior = JSON.parse(fs.readFileSync(stamp));
    if (!rebuild && prior.recipe === recipe && requireArm64(output).sha256 === prior.output.sha256) {
      if (fs.realpathSync(resolve('brief-sqlite-vec-win32-arm64/vec0.dll')) !== fs.realpathSync(output))
        throw Error('sqlite-vec-package-link');
      return { state: 'current', ...prior };
    }
  } catch {}
  const work = fs.mkdtempSync(path.join(build, 'staging-'));
  try {
    fs.copyFileSync(path.join(headers, 'sqlite3.h'), path.join(work, 'sqlite3.h'));
    fs.copyFileSync(path.join(headers, 'sqlite3ext.h'), path.join(work, 'sqlite3ext.h'));
    extractSourceArchive(archive, work);
    for (const [name, sha] of Object.entries(lock.source.files))
      checked(path.join(work, name), sha, 'sqlite-vec-extracted-integrity');
    const c = fs.readFileSync(path.join(work, 'sqlite-vec.c'));
    const h = fs.readFileSync(path.join(work, 'sqlite-vec.h'));
    require('./sqlite-vec-compile.cjs').compile(work, path.join(root, 'resources/sqlite-vec.lock.json'));
    const artifact = path.join(work, 'vec0.dll'),
      verified = requireArm64(artifact);
    const Database = require(path.join(root, 'node_modules/better-sqlite3'));
    const db = new Database(':memory:');
    try {
      db.loadExtension(artifact);
      if (
        db.prepare('SELECT vec_version() version').get().version !== 'v' + lock.version ||
        db.prepare("SELECT vec_distance_L2('[1,0]','[1,0]') distance").get().distance !== 0
      )
        throw Error('sqlite-vec-build-probe');
    } finally {
      db.close();
    }
    const provenance = {
      version: lock.version,
      revision: lock.revision,
      target: 'win32-arm64',
      recipe,
      source: { archiveSha256: lock.source.sha256, cSha256: hash(c), hSha256: hash(h) },
      headers: lock.headers,
      compiler: JSON.parse(fs.readFileSync(path.join(work, 'compiler.json'), 'utf8').replace(/^\uFEFF/, '')),
      output: verified,
    };
    // Publish only after compilation, PE validation and a real extension query; failure keeps the old DLL.
    fs.renameSync(artifact, output);
    const pending = path.join(work, 'provenance.json');
    fs.writeFileSync(pending, JSON.stringify(provenance, null, 2) + '\n');
    fs.renameSync(pending, stamp);
    return { state: 'built', ...provenance };
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 4 });
  }
}
module.exports = { buildSqliteVec, extractSourceArchive };
if (require.main === module)
  buildSqliteVec({ rebuild: process.argv.includes('--rebuild') })
    .then((r) => console.log('[sqlite-vec] ' + r.state))
    .catch((e) => {
      console.error('[sqlite-vec] ' + e.message);
      process.exitCode = 1;
    });
