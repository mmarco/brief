'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { compilerEnvironment } = require('./sqlite-vec-compile.cjs');
const { requireArm64 } = require('./native-artifact.cjs');
const hash = (value) => createHash('sha256').update(value).digest('hex');
function buildProcessHost({
  root = path.resolve(__dirname, '../..'),
  platform = process.platform,
  arch = process.arch,
  bootstrap = false,
} = {}) {
  if (platform !== 'win32' || arch !== 'arm64') return { status: 'not-applicable' };
  const packageDir = path.join(root, 'src/native/windows-process-host');
  const localRequire = createRequire(path.join(root, 'package.json'));
  try {
    const manifestFile = bootstrap
      ? path.join(packageDir, 'package.json')
      : localRequire.resolve('brief-windows-process-host/package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile));
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
    if (
      fs.realpathSync(manifestFile) !== fs.realpathSync(path.join(packageDir, 'package.json')) ||
      manifest.version !== lock.packages['src/native/windows-process-host']?.version ||
      manifest.exports?.['./host.exe'] !== './build/owned-process.exe' ||
      manifest.exports?.['./bootstrap.cjs'] !== './bootstrap.cjs' ||
      (!bootstrap &&
        fs.realpathSync(localRequire.resolve('brief-windows-process-host/bootstrap.cjs')) !==
          fs.realpathSync(path.join(packageDir, 'bootstrap.cjs')))
    )
      throw new Error('invalid local process-host package');
  } catch {
    throw new Error('owned-process-package-link; run npm ci');
  }
  const source = path.join(packageDir, 'host.c');
  const build = path.join(root, 'src/native/windows-process-host/build');
  const output = path.join(build, 'owned-process.exe'),
    stamp = path.join(build, 'provenance.json');
  const pin = JSON.parse(fs.readFileSync(path.join(root, 'resources/sqlite-vec.lock.json')));
  const flags = ['/O2', '/MT', '/W4', '/std:c11', '/D_CRT_SECURE_NO_WARNINGS'];
  const recipe = hash(
    Buffer.concat([
      fs.readFileSync(source),
      fs.readFileSync(__filename),
      fs.readFileSync(path.join(packageDir, 'package.json')),
      fs.readFileSync(path.join(packageDir, 'bootstrap.cjs')),
      Buffer.from(JSON.stringify(pin.compiler)),
      Buffer.from(JSON.stringify(flags)),
    ]),
  );
  try {
    const previous = JSON.parse(fs.readFileSync(stamp));
    if (previous.recipe === recipe && previous.output.sha256 === requireArm64(output).sha256)
      return { status: 'current', ...previous };
  } catch {
    /* Missing/changed output is rebuilt and verified before publication. */
  }
  const { compiler, env } = compilerEnvironment(pin);
  fs.mkdirSync(build, { recursive: true });
  const staging = fs.mkdtempSync(path.join(build, 'stage-'));
  try {
    const result = spawnSync(
      compiler,
      [
        ...flags,
        source,
        '/Fo' + path.join(staging, 'host.obj'),
        '/Fe' + path.join(staging, 'owned-process.exe'),
        '/link',
        '/MACHINE:ARM64',
        '/Brepro',
        '/INCREMENTAL:NO',
      ],
      { cwd: staging, env, shell: false, windowsHide: true, stdio: 'inherit' },
    );
    if (result.error || result.status !== 0) throw new Error('owned-process-host-build-failed');
    const artifact = path.join(staging, 'owned-process.exe');
    const inspected = requireArm64(artifact);
    const provenance = {
      recipe,
      target: 'win32-arm64',
      sourceSha256: hash(fs.readFileSync(source)),
      compiler: pin.compiler,
      flags,
      output: inspected,
    };
    fs.renameSync(artifact, output);
    fs.writeFileSync(stamp, JSON.stringify(provenance, null, 2) + '\n');
    return { status: 'built', ...provenance };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true, maxRetries: 4 });
  }
}
module.exports = { buildProcessHost };
if (require.main === module) {
  try {
    console.log('[owned-process] ' + buildProcessHost().status);
  } catch (error) {
    console.error('[owned-process] ' + error.message);
    process.exitCode = 1;
  }
}
