'use strict';
const path = require('node:path');

function platformPaths(platform) {
  if (platform === 'win32') return path.win32;
  if (platform === 'darwin') return path.posix;
  throw new Error('unsupported-dev-platform: ' + platform);
}

/**
 * The executable contract electron-vite consumes; no CJS execution on Windows. The Mac entry is the checkout
 * folder, as electron-vite passed before: Electron names the app from the package.json beside its entry
 * ("brief"), and userData follows the name. Given out/main/index.js the name falls back to "Electron" and
 * Brief-Dev opens ~/Library/Application Support/Electron instead of the user's profile.
 */
function planDevLaunch({ platform = process.platform, root, args = [], env = process.env }) {
  const paths = platformPaths(platform);
  if (!paths.isAbsolute(root)) throw new Error('dev-root-must-be-absolute');
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) throw new Error('invalid-electron-cli-args');
  return {
    file:
      platform === 'win32'
        ? paths.join(root, 'node_modules/electron/dist/electron.exe')
        : paths.join(root, 'scripts/dev-launch.cjs'),
    args: [platform === 'win32' ? paths.join(root, 'out/main/index.js') : root, ...args],
    cwd: root,
    env: { ...env, BRIEF_DEV_PROJECT_DIR: root },
    shell: false,
  };
}
module.exports = { planDevLaunch, platformPaths };
