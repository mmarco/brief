/**
 * The user of the visible sign-in window in browser-session specs (add-browser-session-sources D3). The visible Chrome
 * has no DevTools endpoint, so a spec cannot drive it: it plays the user with the fixture's sign-in
 * (`globalThis.__briefBrowserFixture.complete`) and then quits the visible Chrome, as the user who closes the window.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { devToolsEndpointFromPortFile } from '../../src/shared/node/browser-session/attach';
import { quitVisibleChrome, waitForVisibleChrome } from '../../src/main/browser-session/testing/fakes';

/** Waits until the visible window of the Brief profile in `profileDir` is open. */
export async function waitForSignInWindow(profileDir: string): Promise<void> {
  await waitForVisibleChrome(profileDir, 60_000);
}

/** The user closes the visible window: the visible Chrome quits. */
export async function closeSignInWindow(profileDir: string): Promise<void> {
  await quitVisibleChrome(profileDir, 60_000);
}

/** The user signs in in the visible window with `signIn`, then closes the window. */
export async function signInInWindow(profileDir: string, signIn: () => Promise<unknown>): Promise<void> {
  await waitForSignInWindow(profileDir);
  await signIn();
  await closeSignInWindow(profileDir);
}

/** Count distinct pages in the test profile only. Chrome may retain its own start page. */
export async function expectFeaturePages(profileDir: string, minimum: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const endpoint = devToolsEndpointFromPortFile(
          readFileSync(join(profileDir, 'browser-profile', 'DevToolsActivePort'), 'utf8'),
        );
        if (!endpoint) throw new Error('No hidden fixture browser');
        const browser = await chromium.connectOverCDP(endpoint);
        try {
          return new Set(browser.contexts().flatMap((context) => context.pages())).size;
        } finally {
          await browser.close();
        }
      },
      { timeout: 30_000, intervals: [500, 1000, 2000] },
    )
    .toBeGreaterThanOrEqual(minimum);
}
