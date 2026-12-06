'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');

/** Native Node 24 strips this dependency-free owner before npm ci is available. */
async function runSetupCommand(file, args, { root, env, hostPath, signal }) {
  const { startOwnedProcess } = await import(
    pathToFileURL(path.resolve(__dirname, '../../src/shared/node/ownedProcess.ts')).href
  );
  const operation = startOwnedProcess({
    file,
    args,
    cwd: root,
    env,
    ownerHostPath: hostPath,
    stdio: 'inherit',
    ...(signal ? { signal } : {}),
  });
  const result = await operation.result;
  if (result.error || result.code !== 0 || signal?.aborted)
    throw Object.assign(Error('worktree command failed'), { code: 'windows-setup-command-failed' });
  return { ok: true };
}
module.exports = { runSetupCommand };
