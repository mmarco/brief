/**
 * One Brief process per profile folder (src/main/index.ts,
 * app.requestSingleInstanceLock).
 *
 * Boot deletes and rewrites shared files: half-downloaded model files, orphan
 * Markdown files, the corpus itself. A second launch on the same profile must
 * therefore quit at once, and the running Brief shows its window instead: the
 * one it has, or a new one when the user had closed it.
 */

import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication | undefined;
let userDataDir: string;
let executable: string;

type SecondInstanceGlobal = { briefSecondInstance?: Promise<void> };

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'brief-e2e-single-instance-'));
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env },
    timeout: 30_000,
  });
  const window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  executable = await app.evaluate(() => process.execPath);
});

test.afterAll(async () => {
  await app?.close();
  if (userDataDir && existsSync(userDataDir)) rmSync(userDataDir, { recursive: true, force: true });
});

/** Listen for the next second-instance event in the running Brief; returns a wait for it. */
async function armSecondInstance(running: ElectronApplication): Promise<() => Promise<void>> {
  await running.evaluate(({ app: electronApp }) => {
    (globalThis as SecondInstanceGlobal).briefSecondInstance = new Promise<void>((resolve) => {
      electronApp.once('second-instance', () => resolve());
    });
  });
  return async () => {
    await running.evaluate(() => (globalThis as SecondInstanceGlobal).briefSecondInstance);
  };
}

/** Launch Brief again on the same profile; resolves with its exit code once it is gone. */
function launchSecond(): Promise<number | null> {
  const second = spawn(executable, ['.', `--user-data-dir=${userDataDir}`], {
    cwd: process.cwd(),
    env: { ...process.env },
    stdio: 'ignore',
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      second.kill();
      reject(new Error('the second launch was still running after 20 s'));
    }, 20_000);
    second.on('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

test('a second launch on the same profile quits, and the running window stays the only one', async () => {
  const heard = await armSecondInstance(app!);
  expect(await launchSecond()).toBe(0);
  await heard();
  // Counted in the main process: Playwright adds a window to its own list only
  // after an asynchronous event, so that list could miss an extra window.
  expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(await app!.windows()[0]!.evaluate(() => document.readyState)).toBe('complete');
});

test('with its window closed, the running Brief opens one for a second launch', async () => {
  test.skip(process.platform !== 'darwin', 'The Mac Dock keeps Brief running after its last window closes.');
  await app!.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
  });
  await expect.poll(() => app!.windows().length).toBe(0);

  const heard = await armSecondInstance(app!);
  expect(await launchSecond()).toBe(0);
  await heard();
  expect(await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test('Windows closes the final window, releases its profile and opens it on a new launch', async () => {
  test.skip(process.platform !== 'win32', 'Windows quits after its last window closes.');
  const child = app!.process();
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  await app!
    .evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.close();
    })
    .catch((error) => {
      if (child.exitCode === null) throw error;
    });
  expect(await exited).toBe(0);
  app = undefined;
  app = await electron.launch({
    args: ['.', '--user-data-dir=' + userDataDir],
    env: { ...process.env },
    timeout: 30_000,
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});
