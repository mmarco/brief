'use strict';
// Keep this module loadable before npm has installed any dependencies.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { staleInstall, diskVersion } = require('./check-install.cjs');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function platformPackages(platform) {
  if (platform === 'win32')
    return ['brief-windows-process-host', 'brief-windows-file-facts', 'brief-sqlite-vec-win32-arm64'];
  if (platform === 'darwin')
    return ['brief-apple-contacts-native', 'brief-apple-calendar-native', 'node-mac-permissions'];
  throw Error('unsupported development platform: ' + platform);
}

function dependencyProblems({ root, platform, arch }) {
  const requiredPackages = platformPackages(platform);
  if ((platform === 'win32' && arch !== 'arm64') || !['arm64', 'x64'].includes(arch))
    throw Error('unsupported development architecture: ' + platform + '/' + arch);
  const lock = readJson(path.join(root, 'package-lock.json'));
  let installed;
  try {
    installed = readJson(path.join(root, 'node_modules/.package-lock.json'));
  } catch {
    return ['node_modules/.package-lock.json is missing or incomplete'];
  }
  const version = diskVersion(root);
  const matches = (values, value) =>
    !values ||
    (!values.includes('!' + value) && (values.includes(value) || values.every((item) => item.startsWith('!'))));
  const scopedPackages = Object.fromEntries(
    Object.entries(lock.packages || {}).map(([key, entry]) => [
      key,
      /(?:^|\/)node_modules\/(?:@esbuild\/|@img\/sharp-|@rollup\/rollup-|sqlite-vec-)/.test(key) &&
      entry.optional &&
      !entry.peer &&
      !entry.link &&
      (entry.os || entry.cpu) &&
      matches(entry.os, platform) &&
      matches(entry.cpu, arch)
        ? { ...entry, optional: false }
        : entry,
    ]),
  );
  const problems = staleInstall({ packages: scopedPackages }, installed, (key) => {
    try {
      return version(key);
    } catch {
      return null;
    }
  });
  for (const name of requiredPackages) {
    const key = 'node_modules/' + name;
    const entry = lock.packages?.[key];
    const expected = entry?.link ? lock.packages?.[entry.resolved] : entry;
    try {
      const manifest = path.join(root, key, 'package.json');
      if (!expected || readJson(manifest).version !== expected.version) throw Error('missing or stale');
      if (entry.link && fs.realpathSync(manifest) !== fs.realpathSync(path.join(root, entry.resolved, 'package.json')))
        throw Error('incorrect local package link');
    } catch {
      problems.push(name + ': required platform package is missing, stale or incorrectly linked');
    }
  }
  for (const file of ['electron/install.js', 'electron-vite/bin/electron-vite.js', 'electron-builder/cli.js']) {
    if (!fs.existsSync(path.join(root, 'node_modules', file))) problems.push(file + ' is missing');
  }
  // v13 ships its Node-API binaries inside the npm package; rebuild cannot restore a missing payload.
  if (!fs.existsSync(path.join(root, 'node_modules/better-sqlite3/prebuilds', platform + '-' + arch + '.node')))
    problems.push('better-sqlite3: packaged native prebuild is missing');
  return problems;
}

function planDependencyRepair({ root, env, nodePath = process.execPath }) {
  const npm = env.npm_execpath;
  if (!npm || !path.isAbsolute(npm) || !fs.existsSync(npm) || !/\.[cm]?js$/i.test(npm))
    throw Error('npm JavaScript entry is unavailable; launch with npm run dev using an installed Node/npm');
  return {
    file: nodePath,
    args: [npm, 'ci', '--include=dev', '--include=optional'],
    cwd: root,
    env,
    shell: false,
  };
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'ESRCH' ? false : undefined;
  }
}

function reclaimDeadLock(file, isAlive) {
  // Serialize reclaimers too: an old observation must not unlink a new live owner.
  const guard = file + '.reclaim';
  try {
    fs.mkdirSync(guard);
  } catch (error) {
    if (error.code === 'EEXIST') return;
    throw error;
  }
  try {
    const held = readJson(file);
    if (Number.isSafeInteger(held.pid) && held.pid > 0 && typeof held.token === 'string' && isAlive(held.pid) === false)
      fs.unlinkSync(file);
  } catch {
    // Missing/unreadable ownership never justifies taking a live preparation's lock.
  } finally {
    fs.rmdirSync(guard);
  }
}

async function withPreparationLock(root, signal, operation, options = {}) {
  let canonical = fs.realpathSync(root);
  if (process.platform === 'win32') canonical = canonical.toLowerCase();
  const file = options.lockFile || path.join(canonical, '.brief-dev-prepare.lock');
  const isAlive = options.isAlive || processIsAlive;
  const now = options.now || Date.now;
  const sleep = options.sleep || ((ms) => delay(ms, undefined, { signal }));
  const started = now();
  const token = randomUUID();
  for (;;) {
    if (signal?.aborted) throw Error('development preparation cancelled');
    let fd;
    try {
      fd = fs.openSync(file, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      reclaimDeadLock(file, isAlive);
      if (!fs.existsSync(file)) continue;
      if (now() - started >= (options.timeoutMs ?? 600000))
        throw Error('development preparation busy; close the other preparation or inspect its lock: ' + file);
      try {
        await sleep(options.pollMs ?? 250);
      } catch (error) {
        if (signal?.aborted) throw Error('development preparation cancelled');
        throw error;
      }
      continue;
    }
    try {
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token }));
    } finally {
      fs.closeSync(fd);
    }
    break;
  }
  try {
    if (signal?.aborted) throw Error('development preparation cancelled');
    return await operation();
  } finally {
    if (readJson(file).token === token) fs.unlinkSync(file);
  }
}

async function prepareDevelopment(options, ports = {}) {
  const { root, platform, arch, env, plans, run, signal } = options;
  const inspect = ports.inspectDependencies || dependencyProblems;
  const bootstrap = ports.bootstrapHost || require('./windows/process-host-build.cjs').buildProcessHost;
  const withLock = ports.withLock || withPreparationLock;
  const verify = ports.verify || requiredDevOutputs;
  const log = ports.log || console.log;
  const error = ports.error || console.error;
  try {
    return await withLock(root, signal, async () => {
      if (signal?.aborted) return 130;
      let problems = inspect({ root, platform, arch });
      let ownerHostPath;
      if (platform === 'win32') {
        try {
          bootstrap({ root, bootstrap: true });
        } catch (cause) {
          throw Error(
            cause.message + '; required Windows compiler/SDK unavailable: run the explicit Windows machine setup',
          );
        }
        ownerHostPath = path.join(root, 'src/native/windows-process-host/build/owned-process.exe');
      }
      const execute = async (plan) => {
        if (signal?.aborted) return 130;
        const code = await run(plan, { signal, preparation: true, ...(ownerHostPath ? { ownerHostPath } : {}) });
        return signal?.aborted ? 130 : code;
      };
      if (problems.length) {
        log('[dev] Repairing project dependencies: ' + problems.slice(0, 5).join('; '));
        const code = await execute(planDependencyRepair({ root, env }));
        if (code !== 0) {
          error('[dev] Dependency repair failed; close any app using this checkout and retry npm run dev.');
          return code;
        }
        problems = inspect({ root, platform, arch });
        if (problems.length) throw Error('dependency repair incomplete: ' + problems.slice(0, 5).join('; '));
      }
      for (const plan of plans) {
        const code = await execute(plan);
        if (code !== 0) return code;
      }
      if (signal?.aborted) return 130;
      const missing = verify({ root, platform, arch, env });
      if (missing.length) throw Error('preparation incomplete: ' + missing.join('; '));
      return 0;
    });
  } catch (cause) {
    error('[dev] ' + cause.message);
    return signal?.aborted ? 130 : 1;
  }
}

function requiredDevOutputs(options) {
  return require('./dev-prerequisite-outputs.cjs').requiredDevOutputs(options);
}

module.exports = {
  dependencyProblems,
  planDependencyRepair,
  prepareDevelopment,
  withPreparationLock,
  requiredDevOutputs,
};
