import { chromium, type ElectronApplication, type Page } from '@playwright/test';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnOwned } from '../../src/shared/node/ownedProcess';
import { planTestLaunch } from './launchPlan';
import { adoptTestProfile, holdTestProfile } from './profileOwnership';
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function bounded<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export async function waitForOwnedDebuggingPort(
  file: string,
  options: { hasExited: () => boolean; signal?: AbortSignal | undefined; timeoutMs?: number },
): Promise<number | undefined> {
  options.signal?.throwIfAborted();
  const deadline = Date.now() + (options.timeoutMs ?? 30000);
  while (!options.hasExited() && !options.signal?.aborted && Date.now() < deadline) {
    try {
      // File creation precedes completion of Electron's exclusive Windows write.
      const first = readFileSync(file, 'utf8').split('\n')[0]?.trim() ?? '';
      const port = /^\d+$/.test(first) ? Number(first) : NaN;
      if (Number.isInteger(port) && port >= 1 && port <= 65535) return port;
    } catch (error) {
      if (!['ENOENT', 'EBUSY', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
    await sleep(50);
  }
  options.signal?.throwIfAborted();
  return undefined;
}
export async function launchWindows(
  userDataDir: string,
  env: Record<string, string | undefined>,
  signal?: AbortSignal,
  onOutput?: (chunk: string) => void,
): Promise<{ firstWindow(): Promise<Page>; close(): Promise<void>; evaluate: ElectronApplication['evaluate'] }> {
  signal?.throwIfAborted();
  adoptTestProfile(userDataDir);
  const plan = planTestLaunch({ profileDir: userDataDir, fixtureEnv: env, platform: 'win32' });
  const fresh = spawnSync(process.execPath, [join(plan.cwd, 'scripts/check-install.cjs')], {
    cwd: plan.cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (fresh.status !== 0) throw Error('E2E dependency installation is stale: run npm run pretest:e2e');
  const reserve = createServer();
  await new Promise<void>((resolve) => reserve.listen(0, '127.0.0.1', resolve));
  const address = reserve.address();
  if (!address || typeof address === 'string') throw Error('Missing isolated inspector port');
  const inspectorPort = address.port;
  await new Promise<void>((resolve) => reserve.close(() => resolve()));
  const file = join(userDataDir, 'DevToolsActivePort');
  rmSync(file, { force: true });
  const release = holdTestProfile(userDataDir);
  const child = spawnOwned(plan.file, [...plan.args, '--inspect=127.0.0.1:' + inspectorPort], {
    cwd: plan.cwd,
    env: plan.env,
    stdio: onOutput ? ['ignore', 'pipe', 'pipe'] : 'ignore',
    windowsHide: true,
    shell: false,
  });
  if (onOutput) {
    child.stdout?.on('data', (chunk: Buffer) => onOutput(chunk.toString('utf8')));
    child.stderr?.on('data', (chunk: Buffer) => onOutput(chunk.toString('utf8')));
  }
  let exited = false,
    launchError: Error | undefined;
  child.on('error', (error) => {
    launchError = error;
  });
  const stopped = new Promise<void>((resolve) =>
    child.once('close', () => {
      exited = true;
      resolve();
    }),
  );
  const abort = (): void => {
    child.kill('SIGTERM');
  };
  signal?.addEventListener('abort', abort, { once: true });
  let browser: Awaited<ReturnType<typeof chromium.connectOverCDP>> | undefined;
  try {
    const port = await waitForOwnedDebuggingPort(file, { hasExited: () => exited, signal });
    if (port === undefined)
      throw Error(
        launchError ? 'Native E2E process failed to start' : 'Native E2E app did not expose its owned debugging port',
      );
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 15000 });
    const session = await browser.newBrowserCDPSession();
    const processes = await session.send('SystemInfo.getProcessInfo');
    const pid = processes.processInfo.find((entry) => entry.type === 'browser')?.id;
    if (!pid) throw Error('Missing owned browser PID');
    const evaluate: ElectronApplication['evaluate'] = async <R>(
      fn: Parameters<ElectronApplication['evaluate']>[0],
      arg?: unknown,
    ): Promise<R> => {
      signal?.throwIfAborted();
      const targets = (await fetch('http://127.0.0.1:' + inspectorPort + '/json/list').then((response) =>
        response.json(),
      )) as Array<{ webSocketDebuggerUrl: string }>;
      const url = targets[0]?.webSocketDebuggerUrl;
      if (!url) throw Error('Missing isolated main inspector');
      const socket = new WebSocket(url);
      try {
        await bounded(
          new Promise<void>((resolve, reject) => {
            socket.addEventListener('open', () => resolve(), { once: true });
            socket.addEventListener('error', () => reject(Error('Main inspector unavailable')), { once: true });
          }),
          10000,
          'Main inspector connection timed out',
        );
        const expression =
          'process.pid!==' +
          JSON.stringify(pid) +
          "?Promise.reject(new Error('Main inspector belongs to another app')):Promise.resolve((" +
          fn.toString() +
          ")(process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron')," +
          (JSON.stringify(arg) ?? 'undefined') +
          '))';
        return await bounded(
          new Promise<R>((resolve, reject) => {
            socket.addEventListener('message', (event) => {
              const response = JSON.parse(String(event.data));
              if (response.id !== 1) return;
              if (response.error || response.result?.exceptionDetails)
                reject(Error(response.result?.exceptionDetails?.exception?.description ?? 'Main evaluation failed'));
              else resolve(response.result.result.value);
            });
            socket.addEventListener('close', () => reject(Error('Owned main inspector closed')), { once: true });
            socket.send(
              JSON.stringify({
                id: 1,
                method: 'Runtime.evaluate',
                params: { expression, awaitPromise: true, returnByValue: true },
              }),
            );
          }),
          15000,
          'Owned main evaluation timed out',
        );
      } finally {
        socket.close();
      }
    };
    let closing: Promise<void> | undefined;
    const close = (): Promise<void> =>
      (closing ??= (async () => {
        if (!exited) await session.send('Browser.close').catch(() => {});
        try {
          await bounded(stopped, 5000, 'Owned app is still running');
        } catch {
          child.kill('SIGTERM');
          await bounded(stopped, 10000, 'Owned app did not settle; preserving its profile');
        }
        await browser!.close().catch(() => {});
        signal?.removeEventListener('abort', abort);
        release();
      })());
    return {
      evaluate,
      close,
      firstWindow: async () => {
        const deadline = Date.now() + 30000;
        while (!exited && Date.now() < deadline) {
          signal?.throwIfAborted();
          const page = browser!.contexts().flatMap((context) => context.pages())[0];
          if (page) return page;
          await sleep(50);
        }
        throw Error('Owned Brief window did not become available');
      },
    };
  } catch (error) {
    child.kill('SIGTERM');
    await bounded(stopped, 10000, 'Failed E2E app has not settled; preserving its profile');
    await browser?.close().catch(() => {});
    signal?.removeEventListener('abort', abort);
    release();
    throw error;
  }
}
