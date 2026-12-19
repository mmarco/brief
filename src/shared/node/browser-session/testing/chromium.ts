/**
 * The test Chromium (add-browser-session-sources D10). Tests use Playwright's own Chromium in place of the
 * installed Google Chrome, on a temporary profile, and never the user's Chrome or its profile.
 * Install it once with `npx playwright install chromium`.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { Socket } from 'node:net';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { devToolsEndpointFromPortFile } from '../attach';

/** The path of Playwright's Chromium for tests. */
export function testChromiumPath(): string {
  const path = chromium.executablePath();
  if (!existsSync(path))
    throw new Error(`Playwright's Chromium is not installed at ${path}. Run: npx playwright install chromium`);
  return path;
}

/**
 * The flags every test start adds. Without `--use-mock-keychain` the test Chromium asks macOS for the
 * keychain on a new profile, shows a prompt to the user and never opens its DevTools endpoint.
 */
export const TEST_CHROMIUM_ARGS: readonly string[] = ['--use-mock-keychain'];

export interface TestChromium {
  endpoint: string;
  process: ChildProcess;
  stop(): Promise<void>;
}

/**
 * Starts the test Chromium headless on `profileDir` with a loopback DevTools endpoint on a random port. As Brief's
 * hidden Chrome, it also gets a DevTools pipe on fds 3 and 4 that the test process holds, so it quits when the test
 * process ends, also when a test run is stopped.
 */
export async function startTestChromium(o: { profileDir: string; args?: readonly string[] }): Promise<TestChromium> {
  const portFile = join(o.profileDir, 'DevToolsActivePort');
  rmSync(portFile, { force: true });
  const child = spawn(
    testChromiumPath(),
    [
      '--headless=new',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      '--remote-debugging-pipe',
      `--user-data-dir=${o.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      ...TEST_CHROMIUM_ARGS,
      ...(o.args ?? []),
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  const lifetimePipe = child.stdio.slice(3, 5);
  for (const end of lifetimePipe) {
    end?.on('error', () => undefined);
    (end as Socket | null | undefined)?.unref();
  }
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    // Close the pipe first so Chromium can close its child processes and release their profile files.
    for (const end of lifetimePipe) end?.destroy();
    const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  };
  const deadline = Date.now() + 30_000;
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error(`the test Chromium exited with ${child.exitCode ?? child.signalCode}`);
      try {
        const endpoint = devToolsEndpointFromPortFile(readFileSync(portFile, 'utf8'));
        if (endpoint) return { endpoint, process: child, stop };
      } catch (error) {
        // The file can be absent or briefly locked while Chromium writes it on Windows.
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'EBUSY' && code !== 'EPERM') throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('the test Chromium did not write its DevTools port in 30 s');
  } catch (error) {
    await stop();
    throw error;
  }
}
