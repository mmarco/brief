'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');

function requiredDevOutputs({ root, platform, arch, env }) {
  const problems = [];
  const json = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const check = (name, inspect) => {
    try {
      if (inspect() === false) throw Error('required output missing or stale');
    } catch (error) {
      problems.push(name + ': ' + error.message);
    }
  };
  const exists = (file) => fs.existsSync(path.join(root, file));
  check('Electron', () => {
    const executable = platform === 'win32' ? 'electron.exe' : 'Electron.app/Contents/MacOS/Electron';
    return (
      exists('node_modules/electron/dist/' + executable) &&
      fs.readFileSync(path.join(root, 'node_modules/electron/dist/version'), 'utf8').trim() ===
        json('node_modules/electron/package.json').version
    );
  });
  check('better-sqlite3', () => exists('node_modules/better-sqlite3/prebuilds/' + platform + '-' + arch + '.node'));

  if (platform === 'win32') {
    const { requireArm64 } = require('./windows/native-artifact.cjs');
    for (const [name, directory, artifact] of [
      ['process-host', 'windows-process-host', 'owned-process.exe'],
      ['file-facts', 'windows-file-facts', 'file-facts.node'],
      ['sqlite-vec', 'sqlite-vec-win32-arm64', 'vec0.dll'],
    ]) {
      check(name, () => {
        const base = 'src/native/' + directory + '/build/';
        const facts = requireArm64(path.join(root, base, artifact));
        return facts.sha256 === json(base + 'provenance.json').output.sha256;
      });
    }
  } else if (platform === 'darwin') {
    const { nativeBindingsFor, staleReason } = require('./native-bindings.cjs');
    for (const binding of nativeBindingsFor(platform, arch))
      check(
        binding.name,
        () =>
          staleReason(path.join(root, binding.dir), binding.artifact, {
            electron: json('node_modules/electron/package.json').version,
            arch,
          }) === null,
      );
    check('node-mac-permissions', () => exists('node_modules/node-mac-permissions/build/Release/permissions.node'));
    check('macOS dev bundle', () =>
      fs.existsSync(
        path.join(
          env.BRIEF_DEV_APP_DIR || path.join(homedir(), 'Library/Application Support/Brief-Dev'),
          'Brief-Dev.app/Contents/MacOS/Brief-Dev',
        ),
      ),
    );
  }

  const helpers =
    platform === 'darwin'
      ? ['imsg', 'gog', 'wacli', 'slacrawl', 'reader-media']
      : ['gog', 'wacli', 'slacrawl', 'reader-media'];
  const skipped = new Set();
  const locks = new Map();
  for (const name of helpers) {
    try {
      const lock = json(name + '.lock.json');
      locks.set(name, lock);
      const key = lock.skipEnv || 'BRIEF_SKIP_' + name.toUpperCase() + '_INSTALL';
      if (env[key] === '1' || (name === 'imsg' && env.BRIEF_SKIP_IMSG_INSTALL === '1')) skipped.add(name);
    } catch (error) {
      problems.push(name + ': ' + error.message);
    }
  }
  if (platform === 'win32') {
    const { requiredResources } = require('./windows/required-resources.cjs');
    problems.push(...requiredResources(root).filter((problem) => !skipped.has(problem.split(':')[0])));
  } else {
    const { selectArtifact } = require('./windows/helper-artifact.cjs');
    for (const name of helpers) {
      if (skipped.has(name) || !locks.has(name)) continue;
      const lock = locks.get(name);
      check(name, () => {
        const resource = path.join(root, 'resources', name);
        if (name === 'reader-media') return require('./reader-media-resources.cjs').installed(resource, lock, arch);
        const artifact = selectArtifact(lock, { platform, arch });
        if (artifact.available === false) throw Error(artifact.reason);
        const installed = json('resources/' + name + '/.installed.json');
        return (
          installed.version === lock.version &&
          installed.sha256 === artifact.sha256 &&
          fs.existsSync(path.join(resource, artifact.executable))
        );
      });
    }
  }
  return problems;
}

module.exports = { requiredDevOutputs };
