import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { assertOwnedTestProfile, testHome } from './profileOwnership';
export function planTestLaunch({
  profileDir,
  fixtureEnv = {},
  platform = process.platform,
  root = process.cwd(),
}: {
  profileDir: string;
  fixtureEnv?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  root?: string;
}) {
  assertOwnedTestProfile(profileDir);
  root = resolve(root);
  for (const file of ['out/main/index.js', 'out/preload/index.mjs', 'out/renderer/index.html'])
    if (!existsSync(join(root, file))) throw Error('Missing E2E preparation: run npm run pretest:e2e');
  const env: Record<string, string | undefined> = { ...process.env, ...fixtureEnv, BRIEF_DEV_PROJECT_DIR: root };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const args = [root, '--user-data-dir=' + profileDir, '--remote-debugging-port=0'];
  if (platform === 'darwin')
    return {
      file: process.execPath,
      args: [join(root, 'scripts/dev-launch.cjs'), ...args],
      env,
      cwd: root,
      shell: false as const,
    };
  if (platform !== 'win32') throw Error('Unsupported E2E platform');
  const file = join(root, 'node_modules/electron/dist/electron.exe');
  if (!existsSync(file)) throw Error('Missing Electron E2E preparation: run npm run pretest:e2e');
  const home = testHome(profileDir);
  // The fixture app needs the installed test browser after it switches to its isolated home.
  env.PLAYWRIGHT_BROWSERS_PATH ||= join(
    process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
    'ms-playwright',
  );
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData/Roaming'),
    LOCALAPPDATA: join(home, 'AppData/Local'),
  });
  return { file, args, env, cwd: root, shell: false as const };
}
