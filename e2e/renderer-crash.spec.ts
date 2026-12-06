/**
 * A crashed main window is reloaded once (app-resilience,
 * refactoring-roadmap-2026-10 D9). The renderer is killed from main with
 * `webContents.forcefullyCrashRenderer()`, which needs no test hook in the
 * IPC contract: the window comes back at the same route, usable. Killed
 * again within the minute, it is left gone, and main logs both events with a
 * `[window]` prefix.
 */
import {
  test,
  expect,
  chromium,
  _electron as electron,
  type Browser,
  type ElectronApplication,
} from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Event as ElectronEvent, RenderProcessGoneDetails } from 'electron';

test('a crashed renderer reloads at the same route once, and a second crash within a minute is left', async ({}, info) => {
  test.setTimeout(120_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-renderer-crash-'));
  let app: ElectronApplication | undefined;
  const lines: string[] = [];
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: { ...process.env, BRIEF_NOTESTORE_PATH: join(dir, 'absent') },
    });
    const electronApp = app;
    const collect = (chunk: Buffer): void => {
      lines.push(...chunk.toString('utf8').split('\n'));
    };
    app.process().stdout?.on('data', collect);
    app.process().stderr?.on('data', collect);

    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => {
      location.hash = '/settings/general';
    });
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/settings/general');
    const crash = (): Promise<void> =>
      electronApp.evaluate(async ({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
        if (!main) throw new Error('renderer-fault-window-missing');
        const contents = main.webContents;
        await new Promise<void>((resolve, reject) => {
          const gone = (_event: ElectronEvent, details: RenderProcessGoneDetails): void => {
            clearTimeout(timer);
            if (details.reason === 'clean-exit') reject(new Error('renderer-fault-was-clean-exit'));
            else resolve();
          };
          const timer = setTimeout(() => {
            contents.removeListener('render-process-gone', gone);
            reject(new Error('renderer-fault-not-observed'));
          }, 30_000);
          contents.once('render-process-gone', gone);
          try {
            contents.forcefullyCrashRenderer();
          } catch (error) {
            clearTimeout(timer);
            contents.removeListener('render-process-gone', gone);
            reject(error);
          }
        });
      });
    const crashed = (): Promise<boolean> =>
      electronApp.evaluate(
        ({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()
            .find((w) => !w.isDestroyed())
            ?.webContents.isCrashed() ?? true,
      );

    // Playwright marks its Page crashed for good, so the reloaded document is
    // read through main: its route, Brief's API, an IPC round trip and a rendered page.
    const reloaded = (): Promise<string> =>
      electronApp.evaluate(async ({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())?.webContents;
        if (!contents || contents.isCrashed() || contents.isLoading()) return 'not ready';
        try {
          const probe = contents.executeJavaScript(
            `(async () => window.brief && Array.isArray(await window.brief.listConnectorStatus()) && document.body.innerText.trim().length > 0 ? location.hash : 'not ready')()`,
          );
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            const result = await Promise.race([
              probe,
              new Promise<string>((resolve) => {
                timer = setTimeout(() => resolve('pending script'), 750);
              }),
            ]);
            console.log(
              '[recovery-probe]',
              JSON.stringify({
                url: contents.getURL(),
                crashed: contents.isCrashed(),
                loading: contents.isLoading(),
                result,
              }),
            );
            return result as string;
          } finally {
            clearTimeout(timer);
          }
        } catch {
          return 'not ready';
        }
      });

    // Establish a usable baseline, then observe the actual fault before timing recovery.
    await expect.poll(reloaded, { timeout: 30_000, intervals: [250] }).toBe('#/settings/general');
    await crash();
    // Reloaded within a few seconds, at the same route, usable.
    await expect.poll(reloaded, { timeout: 15_000, intervals: [250] }).toBe('#/settings/general');
    expect(lines.some((line) => /\[window\] renderer gone \(\w[\w-]*, exit -?\d+\); reloading/.test(line))).toBe(true);

    // A second crash within the minute: logged, not reloaded.
    await crash();
    await expect.poll(crashed, { timeout: 10_000 }).toBe(true);
    await expect
      .poll(() => lines.some((line) => line.includes('[window] renderer gone twice; not reloading')), {
        timeout: 10_000,
      })
      .toBe(true);
    await new Promise((r) => setTimeout(r, 5_000));
    expect(await crashed()).toBe(true);
    // No page content reaches the log: every [window] line is one of the fixed forms.
    for (const line of lines.filter((l) => l.includes('[window]')))
      expect(line).toMatch(/\[window\] renderer (gone|unresponsive|responsive)/);
  } finally {
    await info.attach('renderer-recovery-main-log', { body: lines.join('\n'), contentType: 'text/plain' });
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * complete-uat-ws10-navigation-recovery F03-e (task 2.8): a renderer that is
 * alive but not answering is only logged. Its process is stopped with
 * SIGSTOP, input is sent, Electron reports it unresponsive; after SIGCONT it
 * answers again and the same document is still loaded (a marker set on
 * `window` before the stop survives), with no reload line.
 *
 * Chromium never reports a renderer unresponsive while a DevTools client is
 * attached to it, and Playwright's `_electron` loader also appends
 * `--disable-hang-monitor`. So this test starts the stock Electron binary
 * itself, uses CDP only before the stop and after the SIGCONT (disconnected in
 * between), and sends input from main through its Node inspector.
 */
test('an unresponsive renderer is logged and not reloaded', async ({}, info) => {
  test.skip(process.platform === 'win32', 'SIGSTOP and SIGCONT are POSIX signals');
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-renderer-hang-'));
  const lines: string[] = [];
  let child: ChildProcess | undefined;
  let browser: Browser | undefined;
  let stoppedPid: number | undefined;
  const inspectorPort = await new Promise<number>((done) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => done(typeof address === 'object' && address ? address.port : 0));
    });
  });
  /** Runs `body` in this instance's main process (only after checking its pid) and returns its value. */
  const inMain = async <R>(body: string): Promise<R> => {
    const targets = (await fetch(`http://127.0.0.1:${inspectorPort}/json/list`).then((r) => r.json())) as {
      webSocketDebuggerUrl: string;
    }[];
    const socket = new WebSocket(targets[0]!.webSocketDebuggerUrl);
    try {
      await new Promise<void>((done, fail) => {
        socket.addEventListener('open', () => done(), { once: true });
        socket.addEventListener('error', () => fail(Error('main inspector unavailable')), { once: true });
      });
      const expression = `process.pid!==${child!.pid}?Promise.reject(new Error('not this instance')):(async (electron)=>{${body}})(process.getBuiltinModule('module').createRequire(process.cwd()+'/package.json')('electron'))`;
      const reply = new Promise<{ result?: { result?: { value?: unknown } }; error?: unknown }>((done) => {
        socket.addEventListener('message', (event) => {
          const message = JSON.parse(String(event.data)) as { id?: number };
          if (message.id === 1) done(message as never);
        });
      });
      socket.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: true, returnByValue: true },
        }),
      );
      const answer = await reply;
      if (answer.error) throw Error(JSON.stringify(answer.error));
      return answer.result?.result?.value as R;
    } finally {
      socket.close();
    }
  };
  const connect = async () => {
    const portFile = join(dir, 'DevToolsActivePort');
    await expect.poll(() => existsSync(portFile), { timeout: 30_000 }).toBe(true);
    const port = Number(readFileSync(portFile, 'utf8').split('\n')[0]);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 15_000 });
    const context = browser.contexts()[0]!;
    await expect.poll(() => context.pages().length, { timeout: 30_000 }).toBeGreaterThan(0);
    return context.pages()[0]!;
  };
  try {
    child = spawn(
      resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
      ['.', `--user-data-dir=${dir}`, '--remote-debugging-port=0', `--inspect=127.0.0.1:${inspectorPort}`],
      { env: { ...process.env, BRIEF_NOTESTORE_PATH: join(dir, 'absent') }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const collect = (chunk: Buffer): void => {
      lines.push(...chunk.toString('utf8').split('\n'));
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);

    let page = await connect();
    await page.waitForFunction(() => !!window.brief);
    await page.evaluate(() => {
      location.hash = '/settings/general';
    });
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/settings/general');
    await page.evaluate(() => {
      (window as unknown as { __ws10Marker?: string }).__ws10Marker = 'same-document';
    });
    // Detach every DevTools client from the window before the hang.
    await browser!.close();
    browser = undefined;

    const pid = await inMain<number>(
      `return electron.BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())?.webContents.getOSProcessId() ?? 0;`,
    );
    expect(pid).toBeGreaterThan(0);
    const sendInput = (): Promise<void> =>
      inMain<void>(`
        const window = electron.BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
        if (!window) return;
        if (!window.isFocused()) { electron.app.focus({ steal: true }); window.focus(); }
        window.webContents.sendInputEvent({ type: 'mouseDown', x: 600, y: 300, button: 'left', clickCount: 1 });
        window.webContents.sendInputEvent({ type: 'mouseUp', x: 600, y: 300, button: 'left', clickCount: 1 });
      `);

    process.kill(pid, 'SIGSTOP');
    stoppedPid = pid;
    // Electron reports a renderer unresponsive once an input event goes
    // unacknowledged past Chromium's hang timeout; keep sending input until then.
    await expect
      .poll(
        async () => {
          await sendInput();
          return lines.some((line) => line.includes('[window] renderer unresponsive; not reloading'));
        },
        { timeout: 90_000, intervals: [2_000] },
      )
      .toBe(true);

    process.kill(pid, 'SIGCONT');
    stoppedPid = undefined;
    await expect
      .poll(() => lines.some((line) => line.includes('[window] renderer responsive again')), { timeout: 30_000 })
      .toBe(true);

    // The same document in the same process: the marker survives and the route is unchanged.
    page = await connect();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __ws10Marker?: string }).__ws10Marker), {
        timeout: 15_000,
      })
      .toBe('same-document');
    expect(await page.evaluate(() => location.hash)).toBe('#/settings/general');
    expect(
      await inMain<number>(
        `return electron.BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())?.webContents.getOSProcessId() ?? 0;`,
      ),
    ).toBe(pid);
    expect(lines.some((line) => line.includes('[window] renderer gone'))).toBe(false);
    for (const line of lines.filter((l) => l.includes('[window]')))
      expect(line).toMatch(/\[window\] renderer (unresponsive; not reloading|responsive again)/);
  } finally {
    if (stoppedPid !== undefined) {
      try {
        process.kill(stoppedPid, 'SIGCONT');
      } catch {
        // already gone
      }
    }
    await info.attach('renderer-hang-main-log', { body: lines.join('\n'), contentType: 'text/plain' });
    await browser?.close().catch(() => {});
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise<void>((done) => child!.once('exit', () => done()));
      await inMain<void>('electron.app.quit();').catch(() => child!.kill('SIGTERM'));
      const timer = setTimeout(() => child!.kill('SIGKILL'), 20_000);
      await exited;
      clearTimeout(timer);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
