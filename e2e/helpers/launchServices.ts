/** Attach only to an isolated profile launched through the required TCC wrapper. */
import { chromium, type Page, type ElectronApplication } from '@playwright/test';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { reapProfile, trackLaunch } from './launchedApps';
import { assertLaunchableProfile } from './personalProfiles';
export async function launchServices(
  userDataDir: string,
  env: Record<string, string | undefined> = {},
  options: { platform?: NodeJS.Platform; signal?: AbortSignal; onOutput?: (chunk: string) => void } = {},
): Promise<{
  firstWindow: () => Promise<Page>;
  close: () => Promise<void>;
  evaluate: ElectronApplication['evaluate'];
}> {
  if ((options.platform ?? process.platform) === 'win32') {
    const { launchWindows } = await import('./windowsLaunch');
    return launchWindows(userDataDir, env, options.signal, options.onOutput);
  }
  // The shared bundle has no live test send guard: a live test profile (add-personal-test-profiles D12) never starts
  // here. On Windows the adoption of the profile (profileOwnership.ts) refuses it.
  assertLaunchableProfile(userDataDir);
  // gstack-shortcut(dec-e2e-inspector-port-race): the port is free when picked
  // but released before Brief binds it, so a parallel worker's Brief could take
  // it first. Node then runs without an inspector instead of failing, and this
  // port would reach the other app; evaluate() refuses any main process whose
  // pid is not this app's. A retry around the launch is the fix if it shows up.
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing inspector port');
  const inspectorPort = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const file = join(userDataDir, 'DevToolsActivePort');
  // A closed Electron instance can leave its old port file in the test profile.
  // Callers close the previous instance before reusing that isolated profile.
  rmSync(file, { force: true });
  // Pass the project directory so Electron reads package.json (including its
  // name and main entry). Passing out/main/index.js makes userData default to
  // Electron's profile on this shared bundle instead of the isolated Brief one.
  const child = spawn(
    process.execPath,
    [
      resolve('scripts/dev-launch.cjs'),
      resolve('.'),
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-port=0',
      `--inspect=127.0.0.1:${inspectorPort}`,
    ],
    { env: { ...process.env, ...env }, stdio: 'ignore' },
  );
  // `open -W` returns when the app exits. The app itself is launchd's child, so it outlives this worker unless the
  // launch is tracked: a test that times out never reaches close().
  const release = trackLaunch(userDataDir);
  let exited = false;
  child.on('exit', () => {
    exited = true;
    release();
  });
  const connect = async () => {
    const deadline = Date.now() + 30000;
    while (!existsSync(file) && !exited && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    if (!existsSync(file)) throw new Error('LaunchServices app did not expose its isolated debugging port');
    const port = Number(readFileSync(file, 'utf8').split('\n')[0]);
    const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 15000 });
    const session = await browser.newBrowserCDPSession();
    const processes = await session.send('SystemInfo.getProcessInfo');
    return { browser, session, pid: processes.processInfo.find((p) => p.type === 'browser')?.id };
  };
  let connected: Awaited<ReturnType<typeof connect>>;
  try {
    connected = await connect();
  } catch (error) {
    // A launch that fails half way still started an app: stop it rather than leave it running.
    reapProfile(userDataDir);
    throw error;
  }
  const { browser, session, pid } = connected;
  const evaluate: ElectronApplication['evaluate'] = async <R>(
    fn: Parameters<ElectronApplication['evaluate']>[0],
    arg?: unknown,
  ): Promise<R> => {
    const targets = (await fetch(`http://127.0.0.1:${inspectorPort}/json/list`).then((r) => r.json())) as Array<{
      webSocketDebuggerUrl: string;
    }>;
    const url = targets[0]?.webSocketDebuggerUrl;
    if (!url) throw Error('Missing isolated main inspector');
    const socket = new WebSocket(url);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve(), { once: true });
        socket.addEventListener('error', () => reject(Error('Main inspector unavailable')), { once: true });
      });
      // Only this app's main process: an unknown pid refuses too.
      const expression = `process.pid!==${JSON.stringify(pid ?? null)}?Promise.reject(new Error('Main inspector belongs to process '+process.pid+', not this app (${pid ?? 'unknown'})')):Promise.resolve((${fn.toString()})(process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron'),${JSON.stringify(arg) ?? 'undefined'}))`;
      return await new Promise<R>((resolve, reject) => {
        socket.addEventListener('message', (event) => {
          const response = JSON.parse(String(event.data));
          if (response.id !== 1) return;
          if (response.error || response.result?.exceptionDetails)
            reject(Error(response.result?.exceptionDetails?.exception?.description ?? 'Main evaluation failed'));
          else resolve(response.result.result.value);
        });
        socket.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: { expression, awaitPromise: true, returnByValue: true },
          }),
        );
      });
    } finally {
      socket.close();
    }
  };
  return {
    evaluate,
    firstWindow: async () => {
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const page = browser.contexts().flatMap((context) => context.pages())[0];
        if (page) return page;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('Isolated Brief window did not become available');
    },
    close: async () => {
      await session.send('Browser.close').catch(() => {});
      const end = Date.now() + 3000;
      while (!exited && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
      // Only the PID obtained from this isolated browser session may be stopped.
      if (!exited && pid)
        try {
          process.kill(pid, 'SIGTERM');
        } catch {
          /* Already exited. */
        }
      await browser.close().catch(() => {});
      const stopped = Date.now() + 5000;
      while (!exited && Date.now() < stopped) await new Promise((r) => setTimeout(r, 50));
      // A busy machine can hold an app past SIGTERM: stop every process of this isolated profile.
      if (!exited) reapProfile(userDataDir);
      const killed = Date.now() + 5000;
      while (!exited && Date.now() < killed) await new Promise((r) => setTimeout(r, 50));
      if (!exited) throw new Error('Isolated Brief process has not exited; preserving its profile');
    },
  };
}
