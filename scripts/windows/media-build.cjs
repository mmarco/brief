const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const project = path.resolve(__dirname, '../..'),
  native = require('./native-artifact.cjs');
const read = (file) => JSON.parse(fs.readFileSync(path.join(project, file), 'utf8'));
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const mediaBuildInputs = () => read('resources/reader-media-recipes/windows-arm64.json');
function coffArchiveHash(file) {
  const raw = Buffer.from(fs.readFileSync(file));
  if (raw.subarray(0, 8).toString() !== '!<arch>\n') throw Error('media-library-not-archive');
  let offset = 8,
    objects = 0;
  while (offset < raw.length) {
    if (offset + 60 > raw.length || raw.subarray(offset + 58, offset + 60).toString() !== '\x60\n')
      throw Error('media-library-header');
    const text = raw
      .subarray(offset + 48, offset + 58)
      .toString()
      .trim();
    if (!/^[0-9]+$/.test(text)) throw Error('media-library-size');
    const size = Number(text),
      start = offset + 60;
    if (!Number.isSafeInteger(size) || start + size > raw.length) throw Error('media-library-size');
    if (size >= 20 && raw.readUInt16LE(start) === 0xaa64) {
      raw.fill(0, start + 4, start + 8);
      objects++;
    }
    offset = start + size + (size % 2);
  }
  if (offset !== raw.length || !objects) throw Error('media-library-no-arm64-objects');
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function ownedWorkspace(requestedWorkspace) {
  const original = requestedWorkspace
    ? path.resolve(requestedWorkspace)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'brief-media-native-'));
  if (fs.lstatSync(original).isSymbolicLink() || !fs.statSync(original).isDirectory())
    throw Error('media-build-linked-workspace');
  const workspace = fs.realpathSync.native(original),
    temp = fs.realpathSync.native(os.tmpdir());
  const relative = path.relative(temp, workspace);
  if (
    relative.startsWith('..') ||
    path.isAbsolute(relative) ||
    !path.basename(workspace).startsWith('brief-media-native-')
  )
    throw Error('unowned workspace');
  return workspace;
}
function buildEnvironment({ workspace, msys, compiler }) {
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT']) if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, {
    PATH: compiler + ';' + path.join(msys, 'usr/bin') + ';' + path.join(process.env.SystemRoot, 'System32'),
    HOME: workspace,
    USERPROFILE: workspace,
    APPDATA: workspace,
    LOCALAPPDATA: workspace,
    TEMP: workspace,
    TMP: workspace,
    MSYSTEM: 'MSYS',
    MSYS2_PATH_TYPE: 'strict',
    MSYS2_ARG_CONV_EXCL: '--prefix=;--pkg-config=;--extra-cflags=;--extra-ldflags=;DESTDIR=',
    LC_ALL: 'C',
    TZ: 'UTC',
    SOURCE_DATE_EPOCH: '0',
    CC: 'aarch64-w64-mingw32-clang',
    CXX: 'aarch64-w64-mingw32-clang++',
    AR: 'llvm-ar',
    RANLIB: 'llvm-ranlib',
    NM: 'llvm-nm',
    STRIP: 'llvm-strip',
    CFLAGS: '-O2 -fdebug-compilation-dir=.',
    CXXFLAGS: '-O2 -fdebug-compilation-dir=.',
    LDFLAGS: '-static -Wl,--no-insert-timestamp',
  });

  return env;
}
function createRunner({ workspace, msys, env, signal }) {
  require('esbuild').buildSync({
    entryPoints: [path.join(project, 'src/shared/node/ownedProcess.ts')],
    outfile: path.join(workspace, 'owned-process.cjs'),
    platform: 'node',
    format: 'cjs',
    bundle: true,
    packages: 'external',
    define: {
      'import.meta.url': JSON.stringify(pathToFileURL(path.join(project, 'src/shared/node/ownedProcess.ts')).href),
    },
  });
  const { startOwnedProcess } = require(path.join(workspace, 'owned-process.cjs'));

  async function run(file, args, cwd = workspace, extra = {}) {
    console.log(JSON.stringify({ program: path.basename(file), args, cwd: path.basename(cwd) }));
    const owner = startOwnedProcess({ file, args, cwd, env: { ...env, ...extra }, signal });
    owner.child.stdin.end();
    owner.child.stdout.pipe(process.stdout);
    owner.child.stderr.pipe(process.stderr);
    let timeout = false;
    const timer = setTimeout(() => {
      timeout = true;
      void owner.terminate();
    }, 1800000);
    try {
      const result = await owner.result;
      if (result.code !== 0 || result.error || timeout)
        throw Error(
          'media build child ' + path.basename(file) + ' exit ' + result.code + ' ' + (result.error?.message ?? ''),
        );
    } finally {
      clearTimeout(timer);
    }
  }
  const bash = path.join(msys, 'usr/bin/bash.exe'),
    make = path.join(msys, 'usr/bin/make.exe');
  const configure = (args, cwd, extra) => run(bash, ['--noprofile', '--norc', './configure', ...args], cwd, extra);

  return { run, configure, make, bash };
}
function buildContext(requestedWorkspace, signal) {
  const lock = read('reader-media.lock.json'),
    recipe = mediaBuildInputs(),
    toolchain = read(recipe.toolchainLock),
    tools = path.join(os.homedir(), '.local/share/brief-dev');
  const workspace = ownedWorkspace(requestedWorkspace),
    msys = path.join(tools, toolchain.buildDrivers.rootRelativePath),
    compiler = path.join(tools, toolchain.compiler.rootRelativePath, 'bin'),
    cache = path.join(tools, 'cache/media-sources');
  for (const [name, entry] of Object.entries(toolchain.buildDrivers.executables))
    if (sha(path.join(msys, name)) !== entry.sha256) throw Error('media-build-driver-hash:' + name);
  if (native.requireArm64(path.join(compiler, 'aarch64-w64-mingw32-clang.exe')).sha256 !== toolchain.compiler.ccSha256)
    throw Error('compiler hash');
  const env = buildEnvironment({ workspace, msys, compiler });
  return {
    workspace,
    msys,
    compiler,
    cache,
    lock,
    recipe,
    env,
    ...createRunner({ workspace, msys, env, signal }),
    pkg: path.join(workspace, lock.sources.pkgconf.directory),
    vpx: path.join(workspace, lock.sources.vpx.directory),
    opus: path.join(workspace, lock.sources.opus.directory),
    ffmpeg: path.join(workspace, lock.sources.ffmpeg.directory),
  };
}
function stageMedia({ workspace, lock, recipe, compiler }) {
  const stage = path.join(workspace, 'resource-output');
  if (fs.existsSync(stage)) throw Error('media-build-preserve-existing-stage');
  fs.mkdirSync(path.join(stage, 'ffmpeg/arm64'), { recursive: true });
  for (const name of ['ffmpeg', 'ffprobe']) {
    const source = path.join(workspace, lock.sources.ffmpeg.directory, name + '.exe');
    if (native.requireArm64(source).sha256 !== recipe.outputs[name]) throw Error('media-output-hash:' + name);
    fs.copyFileSync(source, path.join(stage, 'ffmpeg/arm64', name + '.exe'));
  }
  if (
    sha(path.join(workspace, 'pkgconf.exe')) !== recipe.pkgconf.executableSha256 ||
    coffArchiveHash(path.join(workspace, 'brief-media/lib/libvpx.a')) !== recipe.vpx.coffArchiveSha256 ||
    coffArchiveHash(path.join(workspace, 'brief-media/lib/libopus.a')) !== recipe.opus.coffArchiveSha256
  )
    throw Error('media-build-dependency-hash');
  fs.cpSync(path.join(workspace, 'pdfjs'), path.join(stage, 'pdfjs'), { recursive: true });
  fs.rmSync(path.join(stage, 'pdfjs/web/compressed.tracemonkey-pldi-09.pdf'), { force: true });
  for (const [name, names] of [
    ['ffmpeg', ['COPYING.LGPLv2.1', 'LICENSE.md']],
    ['vpx', ['LICENSE', 'PATENTS']],
    ['opus', ['COPYING']],
  ]) {
    const directory = lock.sources[name].directory,
      dest = path.join(stage, 'notices', directory);
    fs.mkdirSync(dest, { recursive: true });
    for (const file of names) fs.copyFileSync(path.join(workspace, directory, file), path.join(dest, file));
  }
  fs.mkdirSync(path.join(stage, 'notices/llvm-mingw'), { recursive: true });
  fs.copyFileSync(path.join(compiler, '../LICENSE.TXT'), path.join(stage, 'notices/llvm-mingw/LICENSE.TXT'));
  fs.cpSync(path.join(compiler, '../aarch64-w64-mingw32/share/mingw32'), path.join(stage, 'notices/mingw-w64'), {
    recursive: true,
  });
  fs.writeFileSync(path.join(stage, 'build-manifest.json'), JSON.stringify(recipe, null, 2) + '\n');
  for (const [directory, entries] of [
    ['pdfjs', recipe.pdfjsFiles],
    ['notices', recipe.noticeFiles],
  ])
    for (const entry of entries)
      if (sha(path.join(stage, directory, entry.path)) !== entry.sha256)
        throw Error('media-build-payload-hash:' + directory);
  console.log(JSON.stringify({ workspace, stage, outputs: recipe.outputs }));
  return { workspace, stage };
}
async function extractSources({ workspace, lock, cache, run }) {
  for (const [name, entry] of Object.entries(lock.sources)) {
    const archive = path.join(cache, path.basename(new URL(entry.url).pathname)),
      hash = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    if (hash !== entry.sha256) throw Error('source ' + name);
    const target = name === 'pdfjs' ? path.join(workspace, 'pdfjs') : workspace;
    fs.mkdirSync(target, { recursive: true });
    await run(path.join(process.env.SystemRoot, 'System32/tar.exe'), ['-xf', archive, '-C', target]);
  }
  return;
}
async function buildPkgconf({ workspace, pkg, env, configure, make, run }) {
  const extra = { MSYS2_ARG_CONV_EXCL: '*', MSYS_NO_PATHCONV: '1', CFLAGS: env.CFLAGS + ' -DPKGCONFIG_IS_STATIC' };
  if (fs.existsSync(path.join(pkg, 'Makefile'))) await run(make, ['clean'], pkg, extra);
  await configure(
    ['--host=aarch64-w64-mingw32', '--prefix=/brief-media', '--disable-shared', '--enable-static'],
    pkg,
    extra,
  );
  await run(make, ['-j4'], pkg, extra);
  fs.copyFileSync(path.join(pkg, 'pkgconf.exe'), path.join(workspace, 'pkgconf.exe'));
  console.log(JSON.stringify(native.requireArm64(path.join(workspace, 'pkgconf.exe'))));
}
async function buildVpx({ workspace, vpx, configure, make, run }) {
  if (fs.existsSync(path.join(vpx, 'Makefile'))) await run(make, ['clean'], vpx);
  await configure(
    [
      '--target=arm64-win64-gcc',
      '--disable-runtime-cpu-detect',
      '--disable-neon-asm',
      '--disable-neon-dotprod',
      '--disable-neon-i8mm',
      '--disable-sve',
      '--disable-sve2',
      '--prefix=/brief-media',
      '--disable-shared',
      '--disable-examples',
      '--disable-tools',
      '--disable-docs',
      '--disable-unit-tests',
      '--disable-vp8',
      '--enable-vp9',
    ],
    vpx,
  );
  await run(make, ['-j4'], vpx);
  await run(make, ['install', 'DESTDIR=' + workspace.replaceAll('\\', '/')], vpx);
  return;
}
async function buildOpus({ workspace, opus, configure, make, run }) {
  await configure(
    [
      '--host=aarch64-w64-mingw32',
      '--prefix=/brief-media',
      '--disable-shared',
      '--enable-static',
      '--disable-rtcd',
      '--disable-intrinsics',
      '--disable-extra-programs',
      '--disable-doc',
    ],
    opus,
  );
  await run(make, ['-j4'], opus);
  await run(make, ['install', 'DESTDIR=' + workspace.replaceAll('\\', '/')], opus);
  return;
}
async function buildFfmpeg({ workspace, ffmpeg, lock, configure, make, run }) {
  for (const name of ['ffmpeg.exe', 'ffmpeg_g.exe', 'ffprobe.exe', 'ffprobe_g.exe']) {
    const file = path.join(ffmpeg, name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  const flags = lock.ffmpegFlags.filter(
    (flag) => !flag.includes('darwin') && !flag.includes('videotoolbox') && !flag.startsWith('--pkg-config='),
  );
  flags.push(
    '--pkg-config=../pkgconf.exe',
    '--pkg-config-flags=--static',
    '--extra-ldflags=-L../brief-media/lib -static -Wl,--no-insert-timestamp',
  );
  await configure(
    [
      '--target-os=mingw32',
      '--arch=aarch64',
      '--enable-cross-compile',
      '--cc=aarch64-w64-mingw32-clang',
      '--cxx=aarch64-w64-mingw32-clang++',
      '--ld=aarch64-w64-mingw32-clang',
      '--ar=llvm-ar',
      '--nm=llvm-nm',
      '--ranlib=llvm-ranlib',
      '--strip=llvm-strip',
      ...flags,
    ],
    ffmpeg,
    { PKG_CONFIG_SYSROOT_DIR: '..', PKG_CONFIG_LIBDIR: '../brief-media/lib/pkgconfig' },
  );
  await run(make, ['-j4', 'ffmpeg.exe', 'ffprobe.exe'], ffmpeg);
  for (const name of ['ffmpeg', 'ffprobe'])
    console.log(JSON.stringify({ name, ...native.requireArm64(path.join(ffmpeg, name + '.exe')) }));
  return;
}
async function probeTools({ bash, run }) {
  await run(bash, [
    '--noprofile',
    '--norc',
    '-c',
    'printf "PATH=%s\\n" "$PATH"; command -v aarch64-w64-mingw32-clang; make --version; sed --version | head -1; awk --version | head -1',
  ]);
  return;
}
async function probeOutput({ workspace, ffmpeg, run }) {
  for (const name of ['ffmpeg', 'ffprobe'])
    await run(path.join(ffmpeg, name + '.exe'), ['-version'], workspace, {
      PATH: path.join(process.env.SystemRoot, 'System32'),
    });
  for (const flag of ['-buildconf', '-protocols', '-decoders', '-encoders'])
    await run(path.join(ffmpeg, 'ffmpeg.exe'), ['-hide_banner', flag], workspace, {
      PATH: path.join(process.env.SystemRoot, 'System32'),
    });
  return;
}
const buildSteps = {
  extract: extractSources,
  pkgconf: buildPkgconf,
  vpx: buildVpx,
  opus: buildOpus,
  ffmpeg: buildFfmpeg,
  stage: stageMedia,
  probe: probeTools,
  'probe-output': probeOutput,
  'help-vpx': ({ vpx, configure }) => configure(['--help'], vpx),
};
async function buildMedia({ workspace: requestedWorkspace, mode = 'all', signal } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'arm64')
    throw Error('media-build-requires-native-windows-arm64');
  if (mode !== 'all' && !Object.hasOwn(buildSteps, mode)) throw Error('unknown media build mode');
  const context = buildContext(requestedWorkspace, signal);
  if (mode !== 'all') return buildSteps[mode](context);
  for (const step of ['extract', 'pkgconf', 'vpx', 'opus', 'ffmpeg', 'stage']) await buildSteps[step](context);
  return { workspace: context.workspace, stage: path.join(context.workspace, 'resource-output') };
}

if (require.main === module) {
  const controller = new AbortController(),
    abort = () => controller.abort();
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  buildMedia({ mode: process.argv[2] ?? 'all', workspace: process.argv[3], signal: controller.signal })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = controller.signal.aborted ? 130 : 1;
    })
    .finally(() => {
      process.off('SIGINT', abort);
      process.off('SIGTERM', abort);
    });
}
module.exports = { buildMedia, mediaBuildInputs };
