/** Source-build recipe called only by the shared pinned helper installer. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
// macOS signing versions can produce different envelopes for the same pinned payload.
const outputHashes = (lock, arch, name) => [
  lock.outputs[arch]?.[name],
  ...(lock.signedOutputAlternates?.[arch]?.[name] ?? []),
];
/** macOS 26 requires LC_UUID. Make it reproducible, then renew the ad-hoc signature. */
function normalizeMachO(file, lock, arch, name) {
  run('/usr/bin/codesign', ['--remove-signature', file], path.dirname(file));
  const binary = fs.readFileSync(file);
  if (binary.readUInt32LE(0) !== 0xfeedfacf) throw Error('media-build-not-mach-o');
  const uuid = createHash('sha256')
    .update(lock.version + '\0' + arch + '\0' + name + '\0' + JSON.stringify(lock.ffmpegFlags))
    .digest()
    .subarray(0, 16);
  let offset = 32,
    found = false;
  for (let i = 0; i < binary.readUInt32LE(16); i++) {
    const command = binary.readUInt32LE(offset),
      size = binary.readUInt32LE(offset + 4);
    if (size < 8 || offset + size > binary.length) throw Error('media-build-malformed-mach-o');
    if (command === 0x1b) {
      uuid.copy(binary, offset + 8);
      found = true;
    }
    offset += size;
  }
  if (!found) throw Error('media-build-uuid-missing');
  fs.writeFileSync(file, binary);
  run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', file], path.dirname(file));
  run('/usr/bin/codesign', ['--verify', '--strict', file], path.dirname(file));
}
function run(binary, args, cwd, env) {
  const r = spawnSync(binary, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 20 * 60 * 1000,
  });
  if (r.status !== 0)
    throw Error(`${path.basename(binary)} failed: ${(r.stderr || r.stdout || r.error?.message || '').slice(-3000)}`);
  return r.stdout;
}
function regularTree(root) {
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    const p = path.join(root, d.name);
    if (d.isDirectory()) regularTree(p);
    else if (!d.isFile()) throw Error('media-resource-symlink');
  }
}
function installed(root, lock, arch) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, '.installed.json')));
    if (manifest.version !== lock.version) return false;
    regularTree(root);
    for (const name of Object.keys(lock.outputs[arch] || {}))
      if (!outputHashes(lock, arch, name).includes(digest(path.join(root, 'ffmpeg', arch, name)))) return false;
    return (
      Object.keys(lock.outputs[arch] || {}).length === 2 && fs.existsSync(path.join(root, 'pdfjs/web/viewer.html'))
    );
  } catch {
    return false;
  }
}
async function installReaderMedia({ root, lock, downloadFile, extractArchive, log, cacheRoot }) {
  if (process.platform === 'win32') {
    await require('./windows/helper-install.cjs').installWindowsMedia({ root, lock, downloadFile, cacheRoot });
    log('installed verified Windows ARM64 reader media resources');
    return;
  }
  const arch = process.env.BRIEF_MEDIA_BUILD_ARCH ?? process.arch;
  if (!['arm64', 'x64'].includes(arch) || !lock.outputs[arch]) throw Error('media-build-architecture-unpinned');
  const destination = path.join(root, 'resources/reader-media');
  if (installed(destination, lock, arch)) {
    log(`reader media ${lock.version} already verified`);
    return;
  }
  const developerDir = process.env.BRIEF_MEDIA_DEVELOPER_DIR ?? process.env.DEVELOPER_DIR;
  const mediaEnv = {
    ...(developerDir ? { DEVELOPER_DIR: developerDir } : {}),
    MACOSX_DEPLOYMENT_TARGET: lock.deploymentTarget,
  };
  mediaEnv.SDKROOT = run('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'], root, {
    ...mediaEnv,
    SDKROOT: 'macosx',
  }).trim();
  const mediaRun = (binary, args, cwd, env) => run(binary, args, cwd, { ...env, ...mediaEnv });
  const clang = mediaRun('/usr/bin/clang', ['--version'], root);
  if (!clang.includes(lock.toolchain)) throw Error(`media-build-requires-${lock.toolchain}`);
  if (mediaRun('/usr/bin/xcrun', ['--show-sdk-version'], root).trim() !== lock.sdk)
    throw Error(`media-build-requires-sdk-${lock.sdk}`);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-media-install-'));
  try {
    for (const [name, source] of Object.entries(lock.sources)) {
      if (!/^[a-f0-9]{64}$/.test(source.sha256)) throw Error('media-source-unpinned');
      const archive = path.join(temp, name + '.archive');
      await downloadFile(source.url, archive);
      if (digest(archive) !== source.sha256) throw Error(`media-source-hash-${name}`);
      const target = name === 'pdfjs' ? path.join(temp, 'pdfjs') : temp;
      fs.mkdirSync(target, { recursive: true });
      extractArchive(source.archive, archive, target);
      regularTree(path.join(temp, source.directory));
    }
    const cc = `clang -arch ${arch === 'x64' ? 'x86_64' : 'arm64'}`;
    const vpx = path.join(temp, lock.sources.vpx.directory),
      opus = path.join(temp, lock.sources.opus.directory),
      pkg = path.join(temp, lock.sources.pkgconf.directory);
    mediaRun('./configure', ['--prefix=' + path.join(temp, 'pkgconf-tool'), '--disable-shared'], pkg);
    mediaRun('make', ['-j4'], pkg);
    mediaRun('make', ['install'], pkg);
    fs.copyFileSync(path.join(temp, 'pkgconf-tool/bin/pkgconf'), path.join(temp, 'pkgconf'));
    mediaRun(
      './configure',
      [
        '--target=generic-gnu',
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
      { CC: cc, CXX: cc.replace('clang', 'clang++') },
    );
    mediaRun('make', ['-j4'], vpx);
    mediaRun('make', ['install', 'DESTDIR=' + temp], vpx);
    mediaRun(
      './configure',
      [
        ...(arch === 'x64' ? ['--host=x86_64-apple-darwin'] : []),
        '--prefix=/brief-media',
        '--disable-shared',
        '--enable-static',
        '--disable-extra-programs',
        '--disable-doc',
      ],
      opus,
      { CC: cc },
    );
    mediaRun('make', ['-j4'], opus);
    mediaRun('make', ['install', 'DESTDIR=' + temp], opus);
    const ffmpeg = path.join(temp, lock.sources.ffmpeg.directory);
    mediaRun(
      './configure',
      [
        `--arch=${arch === 'x64' ? 'x86_64' : 'aarch64'}`,
        ...(arch === 'x64' ? ['--enable-cross-compile', '--disable-x86asm'] : []),
        lock.ffmpegFlags[0],
        `--cc=${cc}`,
        `--ld=${cc}`,
        ...lock.ffmpegFlags.slice(1),
      ],
      ffmpeg,
      { PKG_CONFIG_SYSROOT_DIR: '..', PKG_CONFIG_LIBDIR: '../brief-media/lib/pkgconfig' },
    );
    mediaRun('make', ['-j4', 'ffmpeg', 'ffprobe'], ffmpeg);
    const output = path.join(temp, 'resource-output');
    fs.mkdirSync(path.join(output, 'ffmpeg', arch), { recursive: true });
    for (const name of ['ffmpeg', 'ffprobe']) {
      const source = path.join(ffmpeg, name);
      normalizeMachO(source, lock, arch, name);
      const observed = digest(source);
      if (!outputHashes(lock, arch, name).includes(observed)) {
        // Verification failures never become active resources. Keep only owned
        // candidate binaries for diagnosing the first reproducible-build pin.
        const candidate = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-media-build-candidate-'));
        for (const helper of ['ffmpeg', 'ffprobe'])
          fs.copyFileSync(path.join(ffmpeg, helper), path.join(candidate, helper));
        throw Error(
          `media-output-hash-${name}: expected ${lock.outputs[arch][name]}, got ${observed}; owned candidate ${candidate}`,
        );
      }
      const version = mediaRun(source, ['-version'], temp);
      if (
        !version.includes('version ' + lock.sources.ffmpeg.version) ||
        version.includes('--enable-gpl') ||
        version.includes('--enable-nonfree')
      )
        throw Error('media-helper-version-policy');
      fs.copyFileSync(source, path.join(output, 'ffmpeg', arch, name));
    }
    for (const [directory, files] of [
      [ffmpeg, ['COPYING.LGPLv2.1', 'LICENSE.md']],
      [vpx, ['LICENSE', 'PATENTS']],
      [opus, ['COPYING']],
    ]) {
      const names = path.basename(directory);
      fs.mkdirSync(path.join(output, 'notices', names), { recursive: true });
      for (const name of files) fs.copyFileSync(path.join(directory, name), path.join(output, 'notices', names, name));
    }
    fs.writeFileSync(
      path.join(output, 'notices', lock.sources.ffmpeg.directory, `codecs-${arch}.txt`),
      mediaRun(path.join(ffmpeg, 'ffmpeg'), ['-hide_banner', '-codecs'], temp),
    );
    fs.writeFileSync(
      path.join(output, 'notices', lock.sources.ffmpeg.directory, `license-${arch}.txt`),
      mediaRun(path.join(ffmpeg, 'ffmpeg'), ['-L'], temp),
    );
    fs.writeFileSync(path.join(output, 'build-manifest.json'), JSON.stringify(lock, null, 2) + '\n');
    fs.cpSync(path.join(temp, 'pdfjs'), path.join(output, 'pdfjs'), { recursive: true });
    fs.rmSync(path.join(output, 'pdfjs/web/compressed.tracemonkey-pldi-09.pdf'), { force: true });
    fs.writeFileSync(
      path.join(output, '.installed.json'),
      JSON.stringify({ version: lock.version, sources: lock.sources, outputs: lock.outputs, arch }, null, 2) + '\n',
    );
    regularTree(output);
    const other = arch === 'arm64' ? 'x64' : 'arm64';
    if (installed(destination, lock, other))
      fs.cpSync(path.join(destination, 'ffmpeg', other), path.join(output, 'ffmpeg', other), { recursive: true });
    // Completed verified resource set replaces the old one only at publication.
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const previous = destination + '.previous';
    fs.rmSync(previous, { recursive: true, force: true });
    if (fs.existsSync(destination)) fs.renameSync(destination, previous);
    try {
      fs.renameSync(output, destination);
    } catch (error) {
      if (fs.existsSync(previous)) fs.renameSync(previous, destination);
      throw error;
    }
    fs.rmSync(previous, { recursive: true, force: true });
    log('installed verified reader media resources');
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
module.exports = { installReaderMedia, installed, normalizeMachO };
