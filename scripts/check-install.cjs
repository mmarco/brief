#!/usr/bin/env node
/**
 * Refuse a stale install before `npm test` runs (remove-unused-deps-check-install).
 *
 *   node scripts/check-install.cjs
 *
 * A worktree whose node_modules is older than its package-lock.json fails in
 * misleading ways: Node resolves a missing package from the main checkout one
 * directory up, which can load a second React, and the tests fail with
 * "Cannot read properties of null (reading 'useMemo')". This script compares
 * package-lock.json with the record npm leaves in node_modules/.package-lock.json
 * (`npm ci` always writes it) and stops with the fix when they disagree. The
 * record alone cannot see a package removed from disk after the install (it
 * still lists it), so each locked package is also looked up on disk through
 * its own package.json; a folder that is gone is reported the same way.
 *
 * Rules (design D1), reading only `packages[path].version`, `.optional` and
 * `.link`:
 *   - the root entry (the "" key) is ignored;
 *   - `optional` packages are ignored (platform binaries are legitimately absent);
 *   - `link` entries are checked by presence only (a symlink has no version);
 *   - every other package must be installed at the locked version.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_SHOWN = 5;

/**
 * @param {{packages?: Record<string, {version?: string, optional?: boolean, link?: boolean, resolved?: string}>}} lock
 * @param {{packages?: Record<string, {version?: string}>} | null | undefined} installed
 * @param {(path: string) => string | null | undefined} [onDisk] the version in
 *   `<path>/package.json`, null when the folder is absent; undefined means
 *   "not checked" (tests of the record comparison alone)
 * @returns {string[]} one line per problem; empty when the install matches the lock
 */
function staleInstall(lock, installed, onDisk) {
  if (!installed) return ['node_modules/.package-lock.json is missing'];
  const want = (lock && lock.packages) || {};
  const have = installed.packages || {};
  const problems = [];
  for (const [key, entry] of Object.entries(want)) {
    // Optional and peer entries may legitimately be absent (an unsupported
    // platform, or an install with legacy-peer-deps or --omit=peer).
    if (key === '' || !entry || entry.optional || (entry.link && want[entry.resolved]?.optional) || entry.peer)
      continue;
    const got = have[key];
    if (!got) {
      problems.push(`${key} is missing`);
      continue;
    }
    if (!entry.link && got.version !== entry.version) {
      problems.push(`${key} is ${got.version ?? 'unversioned'}, the lock wants ${entry.version}`);
      continue;
    }
    if (!onDisk) continue;
    const present = onDisk(key);
    if (present === undefined) continue;
    if (present === null) problems.push(`${key} is missing from disk`);
    else if (!entry.link && present !== entry.version)
      problems.push(`${key} is ${present} on disk, the lock wants ${entry.version}`);
  }
  return problems;
}

/** The version in `<root>/<path>/package.json`, or null when the folder is gone. */
function diskVersion(root) {
  return (key) => {
    const file = path.join(root, key, 'package.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return typeof parsed.version === 'string' ? parsed.version : 'unversioned';
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  };
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function main() {
  const root = path.resolve(__dirname, '..');
  const lock = readJson(path.join(root, 'package-lock.json'));
  if (!lock) {
    console.error('[check-install] package-lock.json is missing');
    process.exit(1);
  }
  const problems = staleInstall(
    lock,
    readJson(path.join(root, 'node_modules', '.package-lock.json')),
    diskVersion(root),
  );
  if (problems.length === 0) {
    if (process.platform === 'win32' && process.arch === 'arm64') {
      const resources = require('./windows/required-resources.cjs').requiredResources(root);
      if (resources.length) {
        console.error('[check-install] required Windows ARM64 resources are not ready: ' + resources.join('; '));
        process.exit(1);
      }
    }
    return;
  }
  const shown = problems.slice(0, MAX_SHOWN).join('; ');
  const more = problems.length > MAX_SHOWN ? ` (and ${problems.length - MAX_SHOWN} more)` : '';
  console.error(`[check-install] node_modules does not match package-lock.json: ${shown}${more}; run npm ci`);
  process.exit(1);
}

if (require.main === module) main();

module.exports = { staleInstall, diskVersion };
