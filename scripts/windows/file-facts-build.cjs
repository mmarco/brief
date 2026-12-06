'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  { createHash } = require('node:crypto'),
  { spawnSync } = require('node:child_process'),
  { createRequire } = require('node:module');
const { compilerEnvironment } = require('./sqlite-vec-compile.cjs'),
  { requireArm64 } = require('./native-artifact.cjs');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function ensurePinnedHeaders({ root, pin }) {
  const headers = path.join(
    root,
    'node_modules/.cache/brief-file-facts/headers',
    hash(Buffer.from(JSON.stringify(pin.headers))),
  );
  fs.mkdirSync(headers, { recursive: true });
  for (const [name, expected] of Object.entries(pin.headers.files)) {
    if (!/^[a-z_]+\.h$/.test(name) || !/^[a-f0-9]{64}$/.test(expected)) throw Error('file-facts-header-pin');
    const file = path.join(headers, name);
    if (fs.existsSync(file) && hash(fs.readFileSync(file)) === expected) continue;
    const response = await fetch(pin.headers.baseUrl + name, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw Error('file-facts-header-download ' + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (hash(bytes) !== expected) throw Error('file-facts-header-hash ' + name);
    const stage = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(stage, bytes);
    fs.renameSync(stage, file);
  }
  return headers;
}
async function buildFileFacts({
  root = path.resolve(__dirname, '../..'),
  platform = process.platform,
  arch = process.arch,
} = {}) {
  if (platform !== 'win32' || arch !== 'arm64') return { status: 'not-applicable' };
  const dir = path.join(root, 'src/native/windows-file-facts'),
    local = createRequire(path.join(root, 'package.json'));
  let manifest;
  try {
    manifest = local.resolve('brief-windows-file-facts/package.json');
    if (fs.realpathSync(manifest) !== fs.realpathSync(path.join(dir, 'package.json')))
      throw Error('wrong local package');
  } catch {
    throw Error('file-facts-package-link; run npm ci');
  }
  const packageVersion = JSON.parse(fs.readFileSync(manifest)).version;
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
  if (lock.packages['src/native/windows-file-facts']?.version !== packageVersion)
    throw Error('file-facts-package-lock');
  const pin = JSON.parse(fs.readFileSync(path.join(root, 'resources/windows-file-facts.lock.json')));
  const build = path.join(dir, 'build'),
    output = path.join(build, 'file-facts.node'),
    stamp = path.join(build, 'provenance.json'),
    source = path.join(dir, 'facts.cc');
  const sourceSha256 = hash(fs.readFileSync(source));
  const recipe = hash(
    Buffer.concat([
      fs.readFileSync(__filename),
      fs.readFileSync(source),
      fs.readFileSync(manifest),
      fs.readFileSync(path.join(dir, 'index.cjs')),
      Buffer.from(JSON.stringify(pin)),
    ]),
  );
  try {
    const previous = JSON.parse(fs.readFileSync(stamp));
    if (previous.recipe === recipe && previous.output.sha256 === requireArm64(output).sha256)
      return { status: 'current', ...previous };
  } catch {
    /* Verify the next staged output before replacing a previous binary. */
  }
  const headers = await ensurePinnedHeaders({ root, pin });
  const { compiler, env } = compilerEnvironment(pin);
  fs.mkdirSync(build, { recursive: true });
  const staging = fs.mkdtempSync(path.join(build, 'stage-'));
  try {
    const artifact = path.join(staging, 'file-facts.node');
    const result = spawnSync(
      compiler,
      [
        ...pin.compiler.flags,
        '/I' + headers,
        '/Fo' + path.join(staging, 'facts.obj'),
        '/Fe' + artifact,
        source,
        '/link',
        ...pin.compiler.linkFlags,
      ],
      { env, cwd: staging, stdio: 'inherit', shell: false, windowsHide: true },
    );
    if (result.error || result.status !== 0) throw Error('file-facts-compile-failed');
    const provenance = {
      recipe,
      target: 'win32-arm64',
      packageVersion,
      sourceSha256,
      headers: pin.headers,
      compiler: pin.compiler,
      output: { ...requireArm64(artifact), file: 'build/file-facts.node' },
    };
    fs.renameSync(artifact, output);
    fs.writeFileSync(stamp, JSON.stringify(provenance, null, 2) + '\n');
    return { status: 'built', ...provenance };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true, maxRetries: 4 });
  }
}
module.exports = { buildFileFacts, ensurePinnedHeaders };
if (require.main === module)
  buildFileFacts().then(
    (v) => console.log('[file-facts] ' + v.status),
    (error) => {
      console.error('[file-facts] ' + error.message);
      process.exitCode = 1;
    },
  );
