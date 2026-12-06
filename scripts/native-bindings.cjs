/**
 * Brief's own native bindings (Contacts.framework, EventKit): what a build
 * came from, and whether the built `.node` still matches its source.
 *
 * WHY THIS EXISTS (2026-09-21). `electron-builder install-app-deps` runs
 * @electron/rebuild, which skips a module that already has a build for the
 * current Electron ABI. It never looks at the sources, so an edit to a `.mm`
 * file was never compiled: `listCalendars` (v1.11.0.0) and
 * `fetchBoundedSnapshot` were in the source and missing from the binaries,
 * the rebuild step printed "finished" every time, and Apple Calendar and
 * Contacts failed to connect with nothing in the log. A stamp holding a hash
 * of the sources is written next to each build; a different hash forces a
 * rebuild, and the built binary is checked for every function its source
 * exports.
 *
 * Plain CommonJS with no dependencies: scripts/rebuild-native.cjs runs it
 * under plain Node, and tests/nativeBindings.test.ts loads it through
 * createRequire.
 */

const { createHash } = require('node:crypto');
const { existsSync, readFileSync, readdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

/** Each binding: the package name the app requires, its folder, and its built artifact. */
const BINDINGS = [
  {
    appleOnly: true,
    name: 'brief-apple-calendar-native',
    dir: 'src/connectors/apple-calendar/native',
    artifact: 'build/Release/calendar.node',
  },
  {
    appleOnly: true,
    name: 'brief-apple-contacts-native',
    dir: 'src/connectors/apple-contacts/native',
    artifact: 'build/Release/contacts.node',
  },
  {
    appleOnly: true,
    name: 'brief-mac-web-auth-native',
    dir: 'src/native/mac-web-auth',
    artifact: 'build/Release/mac_web_auth.node',
  },
];

/** Local framework bindings have no Windows/Linux build. */
function nativeBindingsFor(platform, arch) {
  return platform === 'darwin' && ['arm64', 'x64'].includes(arch) ? BINDINGS : [];
}

/** Beside the artifact inside `build/`, so `node-gyp rebuild` (which deletes `build/`) also drops it. */
const STAMP = 'build/brief-build-stamp.json';

/** Everything node-gyp compiles from: binding.gyp, package.json and every file under src/. */
function sourceFiles(dir) {
  const files = ['binding.gyp', 'package.json'];
  const walk = (rel) => {
    for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = path.posix.join(rel, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile()) files.push(child);
    }
  };
  walk('src');
  return files.sort();
}

/**
 * The build's identity: the sources plus the Electron version and CPU arch it
 * was built for. Paths go into the hash, so a renamed file counts as a change.
 */
function sourceHash(dir, target) {
  const hash = createHash('sha256');
  hash.update(`electron=${target.electron}\narch=${target.arch}\n`);
  for (const rel of sourceFiles(dir)) {
    hash.update(`${rel}\0`);
    hash.update(readFileSync(path.join(dir, rel)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/** The names each `exports.Set("name", …)` in the binding's sources publishes. */
function declaredExports(dir) {
  const names = new Set();
  for (const rel of sourceFiles(dir)) {
    if (!/\.(mm|cc|cpp|c)$/.test(rel)) continue;
    const text = readFileSync(path.join(dir, rel), 'utf8');
    for (const match of text.matchAll(/exports\.Set\(\s*"([^"]+)"/g)) names.add(match[1]);
  }
  return [...names].sort();
}

/**
 * Declared exports the built binary does not contain. Export names are
 * NUL-terminated C strings in the binary, so a name is present when
 * `\0name\0` occurs. This reads bytes only: loading the binding would run
 * Contacts/EventKit code in the build process.
 */
function missingExports(binary, names) {
  return names.filter((name) => !binary.includes(Buffer.from(`\0${name}\0`, 'utf8')));
}

function readStamp(dir) {
  try {
    const value = JSON.parse(readFileSync(path.join(dir, STAMP), 'utf8'));
    return typeof value?.hash === 'string' ? value.hash : null;
  } catch {
    return null;
  }
}

function writeStamp(dir, hash) {
  writeFileSync(path.join(dir, STAMP), `${JSON.stringify({ hash }, null, 2)}\n`);
}

/** The Electron version and arch this checkout builds for. */
function electronTarget(root = ROOT) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8'));
  return { electron: pkg.version, arch: process.arch };
}

/**
 * Why a binding needs a rebuild, or null when its build is current:
 * `missing` (no artifact), `unstamped` (built by something other than
 * rebuild-native.cjs), `changed` (sources, Electron or arch differ), or
 * `exports` (the binary lacks a function its source exports).
 */
function staleReason(dir, artifact, target) {
  const artifactPath = path.join(dir, artifact);
  if (!existsSync(artifactPath)) return 'missing';
  const stamp = readStamp(dir);
  if (stamp === null) return 'unstamped';
  if (stamp !== sourceHash(dir, target)) return 'changed';
  if (missingExports(readFileSync(artifactPath), declaredExports(dir)).length > 0) return 'exports';
  return null;
}

module.exports = {
  ROOT,
  BINDINGS,
  nativeBindingsFor,
  STAMP,
  sourceFiles,
  sourceHash,
  declaredExports,
  missingExports,
  readStamp,
  writeStamp,
  electronTarget,
  staleReason,
};
