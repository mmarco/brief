#!/usr/bin/env node
/**
 * Download + verify + extract a pinned helper binary.
 *
 *   node scripts/install-helper.cjs <name> [<name>…]
 *
 * Generalized from scripts/install-imsg.cjs (Inc 9 D1/D2) when the Gmail
 * connector took a second helper (gogcli). ONE installer, N lock files —
 * `<name>.lock.json` at the repo root is the only per-helper input.
 *
 * Sources of truth:
 *   <name>.lock.json    — version, URL(s), sha256, archive shape
 *   resources/<name>/   — extracted bundle (gitignored). The path produced
 *                         here is what resolveImsgBinaryPath() /
 *                         resolveGogBinaryPath() in src/main/index.ts read.
 *
 * Lock file shape. Two forms, because the two helpers ship differently:
 *
 *   A. single artifact (imsg — one universal Mach-O zip)
 *      { version, url, sha256, platform, archive, binaryRelativePath }
 *
 *   B. per-arch artifacts (gogcli — separate arm64 / amd64 tarballs)
 *      { version, platform, archive, binaryRelativePath,
 *        artifacts: { "darwin-arm64": { url, sha256 }, "darwin-x64": {…} } }
 *
 * Optional in both: `githubRelease` ({ repo, tag, asset }: a release of a
 * private repository, downloaded through the authenticated `gh` CLI instead of
 * the public `url`; slacrawl, add-slack-source), `skipEnv` (env var that skips this helper),
 * `stripComponents` (tar --strip-components), `name` (display only).
 *
 * What this script does, per helper:
 *   1. Skip when the lock file's `platform` doesn't match process.platform.
 *   2. Skip when `skipEnv` (or the legacy BRIEF_SKIP_IMSG_INSTALL) is '1'.
 *   3. If resources/<name>/<binary> exists AND the saved manifest matches the
 *      lock's version + sha256 → no-op.
 *   4. In a linked git worktree, if the main checkout already installed the
 *      same version + sha256, clone its resources/<name>/ (APFS `cp -c`: no
 *      network, no extra disk) → done. Every worktree after the first costs
 *      nothing, and an offline worktree still gets its helpers.
 *   5. Otherwise: download → sha256-verify → extract → chmod +x → manifest.
 *
 * Trust model: the lock file's sha256 IS the trust anchor. Step 4 reuses a
 * copy this installer already verified against the same sha256 in the main
 * checkout of this repository, on this machine; its manifest must match the
 * lock exactly, or the helper is downloaded and verified afresh. A network MITM or
 * a repo takeover would have to either match the locked hash
 * (cryptographically infeasible for SHA-256) or change both this file AND the
 * lock file in a PR (visible in git diff). An artifact with no pinned sha256
 * is NEVER downloaded — see `sha256` handling below.
 *
 * Idempotency: re-running on an already-installed correct version is a fast
 * no-op (one stat + one JSON read). Touch the lock file to force re-install.
 *
 * Failure posture: this script NEVER fails `npm install`. A network blip, a
 * hash mismatch, an unpinned architecture — all warn and exit 0. The affected
 * connector then reports the helper as unavailable in Settings; everything
 * else in Brief still works. This is load-bearing: `npm install` on a laptop
 * in a tunnel must not brick the repo.
 */

'use strict';

const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const {
  createWriteStream,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  writeFileSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * Helpers this installer knows about. `npm install` runs them all; the
 * per-helper scripts (`npm run install:imsg`) pass one name.
 *
 * `legacySkipEnv` keeps BRIEF_SKIP_IMSG_INSTALL=1 working for anyone with it
 * in their shell profile or CI config from Inc 9.
 */
const KNOWN_HELPERS = {
  imsg: { legacySkipEnv: 'BRIEF_SKIP_IMSG_INSTALL' },
  gog: { legacySkipEnv: null },
  wacli: { legacySkipEnv: null },
  slacrawl: { legacySkipEnv: null },
  'reader-media': { legacySkipEnv: null },
  ollama: { legacySkipEnv: null },
  'llama-prism': { legacySkipEnv: null },
};

function log(name, msg) {
  console.log(`[install-helper:${name}] ${msg}`);
}

function warn(name, msg) {
  console.warn(`[install-helper:${name}] ${msg}`);
}

/**
 * Lock-file `artifacts` keys use Node's own `process.arch` spelling
 * (`arm64`, `x64`), NOT Go's (`arm64`, `amd64`). Lock files translate.
 */
function currentArchKey() {
  return `${process.platform}-${process.arch}`;
}

function readLock(name) {
  const lockPath = path.join(REPO_ROOT, `${name}.lock.json`);
  if (!existsSync(lockPath)) {
    warn(name, `${lockPath} missing; cannot install ${name}`);
    return null;
  }
  try {
    return JSON.parse(readFileSync(lockPath, 'utf-8'));
  } catch (err) {
    warn(name, `failed to parse ${name}.lock.json: ${err.message}`);
    return null;
  }
}

/**
 * Resolve the { url, sha256 } for this machine. Form A returns the flat
 * fields; form B looks up `artifacts[<platform>-<arch>]`.
 *
 * An artifact whose sha256 is absent or empty is treated as NOT PINNED and
 * refused — downloading it would mean running an unverified binary, which is
 * exactly what the lock file exists to prevent.
 */
function hasLegacyMacArtifact(lock) {
  if (process.platform !== 'darwin') return false;
  if ((lock.platform || 'darwin') !== 'darwin') return false;
  return [lock.version, lock.url, lock.sha256].every(Boolean);
}
function resolveArtifact(name, lock) {
  if (lock.artifacts && typeof lock.artifacts === 'object') {
    const key = currentArchKey();
    const entry = lock.artifacts[key];
    if (!entry) {
      // Existing Mac locks pin one universal archive at the root. A new
      // Windows entry must not disable that unchanged Mac trust anchor.
      if (hasLegacyMacArtifact(lock)) return { url: lock.url, sha256: lock.sha256 };
      warn(name, `no artifact pinned for ${key}; skipping (add one to ${name}.lock.json)`);
      return null;
    }
    if (!entry.url) {
      warn(name, `artifact ${key} has no url; skipping`);
      return null;
    }
    if (!entry.sha256) {
      warn(
        name,
        `artifact ${key} has no sha256 in ${name}.lock.json — refusing to download an unpinned binary. ` +
          `Fill it in from the release's checksums.txt, then re-run \`npm run install:${name}\`.`,
      );
      return null;
    }
    return { url: entry.url, sha256: entry.sha256 };
  }
  if (!lock.version || !lock.url || !lock.sha256) {
    warn(name, `${name}.lock.json missing required fields (version, url, sha256)`);
    return null;
  }
  return { url: lock.url, sha256: lock.sha256 };
}

async function installWindowsIfSupported(name, lock) {
  if (process.platform !== 'win32') return false;
  if (!['gog', 'wacli', 'slacrawl'].includes(name)) return false;
  try {
    const result = await require('./windows/helper-install.cjs').installWindowsHelper({
      root: REPO_ROOT,
      name,
      lock,
      downloadFile,
      downloadGithubRelease,
    });
    log(name, 'verified Windows ARM64 helper at ' + result.executable);
  } catch (error) {
    warn(name, 'install failed: ' + error.message);
  }
  return true;
}
async function installOne(name) {
  const known = KNOWN_HELPERS[name] ?? { legacySkipEnv: null };
  const lock = readLock(name);
  if (!lock) return;

  const skipEnv = lock.skipEnv || `BRIEF_SKIP_${name.toUpperCase()}_INSTALL`;
  for (const v of [skipEnv, known.legacySkipEnv]) {
    if (v && process.env[v] === '1') {
      log(name, `${v}=1 — skipping`);
      return;
    }
  }

  if (await installWindowsIfSupported(name, lock)) return;

  const wantPlatform = lock.platform || 'darwin';
  if (
    process.platform !== wantPlatform &&
    !(process.platform === 'win32' && lock.kind === 'reader-media-source-build')
  ) {
    log(name, `platform=${process.platform} — ${name} is ${wantPlatform}-only; skipping`);
    return;
  }

  if (!lock.version) {
    warn(name, `${name}.lock.json has no version`);
    return;
  }

  if (lock.kind === 'reader-media-source-build') {
    try {
      await require('./reader-media-resources.cjs').installReaderMedia({
        root: REPO_ROOT,
        lock,
        downloadFile,
        extractArchive,
        log: (message) => log(name, message),
      });
    } catch (error) {
      warn(name, `install failed: ${error.message}`);
    }
    return;
  }

  const artifact = resolveArtifact(name, lock);
  if (!artifact) return;

  const resourcesDir = path.join(REPO_ROOT, 'resources', name);
  const manifestPath = path.join(resourcesDir, '.installed.json');
  const binaryRel = lock.binaryRelativePath || name;
  const binary = path.join(resourcesDir, binaryRel);

  // Idempotent fast path.
  if (existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
      if (manifest.sha256 === artifact.sha256 && manifest.version === lock.version && existsSync(binary)) {
        log(name, `${name} ${lock.version} already installed at ${binary}`);
        return;
      }
    } catch {
      // fall through to reinstall
    }
  }

  if (reuseFromMainCheckout(name, lock, artifact, mainCheckoutRoot(REPO_ROOT), REPO_ROOT)) return;

  log(name, `downloading ${name} ${lock.version} from ${artifact.url}`);

  const tmpDir = path.join(tmpdir(), `${name}-install-${process.pid}`);
  mkdirSync(tmpDir, { recursive: true });
  const archivePath = path.join(tmpDir, `${name}.archive`);

  try {
    if (lock.githubRelease) await downloadGithubRelease(lock.githubRelease, archivePath);
    else await downloadFile(artifact.url, archivePath);

    const gotHash = sha256OfFile(archivePath);
    if (gotHash !== artifact.sha256) {
      warn(
        name,
        `sha256 mismatch — expected ${artifact.sha256}, got ${gotHash}. ` +
          `Refusing to extract a binary that does not match ${name}.lock.json. ` +
          'Either the download was tampered with, or the lock file is out of date. ' +
          `The ${name} helper will be unavailable until this resolves.`,
      );
      return;
    }
    log(name, `sha256 verified: ${gotHash}`);

    // Re-extract fresh — wipe any stale install.
    if (existsSync(resourcesDir)) rmSync(resourcesDir, { recursive: true, force: true });
    mkdirSync(resourcesDir, { recursive: true });

    extractArchive(lock.archive || 'zip', archivePath, resourcesDir, lock.stripComponents);

    if (!existsSync(binary)) {
      warn(name, `extracted archive does not contain ${binaryRel}`);
      return;
    }

    // Ensure executable bit.
    const chmod = spawnSync('chmod', ['+x', binary]);
    if (chmod.status !== 0) {
      warn(name, `chmod +x failed for ${binary}`);
    }

    // Write the installed-manifest so the next run's fast-path is a simple
    // JSON read instead of re-hashing the binary.
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          name,
          version: lock.version,
          sha256: artifact.sha256,
          arch: currentArchKey(),
          installedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
    );

    log(name, `installed ${name} ${lock.version} at ${binary}`);
  } catch (err) {
    warn(name, `install failed: ${err.message}`);
    // Never fail npm install.
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  }
}

/**
 * The main checkout's root when `root` is a linked worktree of it, else null.
 * A linked worktree's common git dir is `<main>/.git`.
 */
function mainCheckoutRoot(root) {
  const out = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
    cwd: root,
    encoding: 'utf-8',
  });
  if (out.status !== 0) return null;
  const common = out.stdout.trim();
  if (path.basename(common) !== '.git') return null;
  const main = path.dirname(common);
  if (process.platform === 'win32') {
    // Git expands Windows short names; compare the same native path form.
    const realpath = require('node:fs').realpathSync.native;
    return path.resolve(realpath(main)) === path.resolve(realpath(root)) ? null : main;
  }
  return path.resolve(main) === path.resolve(root) ? null : main;
}

const MACH_O_MAGICS = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe', 'bebafeca']);

function isMachO(file) {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(4);
    return readSync(fd, head, 0, 4, 0) === 4 && MACH_O_MAGICS.has(head.toString('hex'));
  } finally {
    closeSync(fd);
  }
}

/** Every file under `dir`, or null when the tree holds a symlink or anything but files and directories. */
function regularFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const inner = regularFiles(full);
      if (!inner) return null;
      out.push(...inner);
    } else if (entry.isFile()) out.push(full);
    else return null;
  }
  return out;
}

/**
 * Whether the helper at `dir` is the upstream team's signed code: no symlink
 * anywhere, the entry binary is Mach-O, and every Mach-O file satisfies a
 * Developer ID requirement for `teamId` (`codesign --verify --strict` checks
 * the bytes against the signed code directory). Data files (a resource
 * bundle's JSON) are not code and are not checked.
 */
function verifyHelperSignature(dir, binaryRel, teamId) {
  const files = regularFiles(dir);
  if (!files) return false;
  const binary = path.join(dir, binaryRel);
  if (!files.includes(binary) || !isMachO(binary)) return false;
  const requirement = `anchor apple generic and certificate leaf[subject.OU] = "${teamId}"`;
  return files
    .filter(isMachO)
    .every(
      (file) =>
        spawnSync('codesign', ['--verify', '--strict', `-R=${requirement}`, file], { stdio: 'ignore' }).status === 0,
    );
}

/**
 * Clone `<fromRoot>/resources/<name>/` into `<toRoot>/resources/<name>/` when
 * its manifest names exactly the locked version and sha256 and the copy is
 * the upstream team's signed code (`teamId` in the lock; a lock without one
 * never reuses). The lock's sha256 is the archive's, so the extracted bytes
 * are verified by their signature instead, on the copy itself. Returns
 * whether it reused; any failure leaves the download path to run.
 */
function reuseFromMainCheckout(name, lock, artifact, fromRoot, toRoot, verify = verifyHelperSignature) {
  if (!fromRoot || typeof lock.teamId !== 'string' || !/^[A-Z0-9]{10}$/.test(lock.teamId)) return false;
  const source = path.join(fromRoot, 'resources', name);
  const binaryRel = lock.binaryRelativePath || name;
  try {
    if (!lstatSync(source).isDirectory()) return false;
    if (!lstatSync(path.join(source, binaryRel)).isFile()) return false;
    const manifest = JSON.parse(readFileSync(path.join(source, '.installed.json'), 'utf-8'));
    if (manifest.version !== lock.version || manifest.sha256 !== artifact.sha256) return false;
  } catch {
    return false;
  }
  const dest = path.join(toRoot, 'resources', name);
  try {
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(path.dirname(dest), { recursive: true });
    // -c clones on APFS (instant, no extra disk); -R copies the bundle as a
    // unit with its dylib and resource bundles; -p keeps modes and times.
    const copy = spawnSync('cp', ['-cRp', source, dest]);
    if (copy.status !== 0) throw new Error(`cp exited ${copy.status}`);
    if (!verify(dest, binaryRel, lock.teamId)) throw new Error(`not signed by ${lock.teamId}`);
  } catch (err) {
    try {
      rmSync(dest, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
    warn(name, `could not reuse the main checkout's ${name} (${err.message}); downloading instead`);
    return false;
  }
  log(name, `${name} ${lock.version} reused from the main checkout (${source}), signature verified`);
  return true;
}

function sha256OfFile(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

async function downloadFile(url, dest) {
  try {
    await downloadWithFetch(url, dest);
  } catch (error) {
    // macOS curl follows the system proxy/certificate configuration that
    // standalone Node can lack. This is install-time only; the locked SHA256
    // is still checked before extraction, and runtime never downloads media tools.
    if (process.platform !== 'darwin') throw error;
    const fallback = spawnSync(
      '/usr/bin/curl',
      [
        '--proto',
        '=https',
        '--tlsv1.2',
        '-fL',
        '--retry',
        '2',
        '--connect-timeout',
        '20',
        '--max-time',
        '120',
        url,
        '-o',
        dest,
      ],
      { encoding: 'utf8', timeout: 150_000, maxBuffer: 1024 * 1024 },
    );
    if (fallback.status !== 0) throw Error('helper-download-failed');
  }
}

/**
 * argv for `gh release download` of one asset of a private repository. The
 * locked sha256 is still checked before extraction; gh only authenticates.
 */
function githubReleaseArgs(release, dest) {
  const ok =
    release &&
    /^[\w.-]+\/[\w.-]+$/.test(release.repo ?? '') &&
    /^[\w.-]+$/.test(release.tag ?? '') &&
    /^[\w.+-]+$/.test(release.asset ?? '');
  if (!ok) throw new Error('githubRelease needs repo, tag and asset');
  return [
    'release',
    'download',
    release.tag,
    '--repo',
    release.repo,
    '--pattern',
    release.asset,
    '--output',
    dest,
    '--clobber',
  ];
}

async function downloadGithubRelease(release, dest) {
  const out = spawnSync('gh', githubReleaseArgs(release, dest), {
    encoding: 'utf8',
    timeout: 150_000,
    maxBuffer: 1024 * 1024,
  });
  if (out.error || out.status !== 0) {
    throw new Error(`gh release download failed (is gh installed and signed in with access to ${release.repo}?)`);
  }
}

async function downloadWithFetch(url, dest) {
  // Use built-in fetch (Node 18+) so we don't take a new dep just for an HTTP
  // GET. Manual redirect-following because GitHub release URLs bounce through
  // a redirect-302 chain.
  let current = url;
  for (let i = 0; i < 5; i++) {
    const res = await fetch(current, { redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error(`redirect with no Location at ${current}`);
      current = loc;
      continue;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText} from ${current}`);
    }
    if (!res.body) throw new Error(`empty response body from ${current}`);
    await pipeline(res.body, createWriteStream(dest));
    return;
  }
  throw new Error(`too many redirects starting from ${url}`);
}

function extractArchive(kind, archivePath, destDir, stripComponents) {
  if (kind === 'zip') {
    const out = spawnSync('unzip', ['-o', '-q', archivePath, '-d', destDir]);
    if (out.status !== 0) {
      throw new Error(`unzip failed: ${out.stderr?.toString() ?? 'unknown'}`);
    }
    return;
  }
  if (kind === 'tar.gz' || kind === 'tgz' || kind === 'tar.xz') {
    const args = [kind === 'tar.xz' ? '-xJf' : '-xzf', archivePath, '-C', destDir];
    if (Number.isInteger(stripComponents) && stripComponents > 0) {
      args.push(`--strip-components=${stripComponents}`);
    }
    const out = spawnSync('tar', args);
    if (out.status !== 0) {
      throw new Error(`tar failed: ${out.stderr?.toString() ?? 'unknown'}`);
    }
    return;
  }
  throw new Error(`unsupported archive kind: ${kind}`);
}

async function main() {
  const names = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const targets = names.length > 0 ? names : Object.keys(KNOWN_HELPERS);
  for (const name of targets) {
    // One helper's failure must never stop the next one.
    await installOne(name);
  }
}

if (require.main === module) main();

module.exports = { githubReleaseArgs, mainCheckoutRoot, reuseFromMainCheckout, verifyHelperSignature };
