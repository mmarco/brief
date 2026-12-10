/**
 * The user of the visible sign-in window in browser-session specs (add-browser-session-sources D3). The visible Chrome
 * has no DevTools endpoint, so a spec cannot drive it: it plays the user with the fixture's sign-in
 * (`globalThis.__briefBrowserFixture.complete`) and then quits the visible Chrome, as the user who closes the window.
 */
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
