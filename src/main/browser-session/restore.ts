/**
 * Clean "continue where you left off" (add-browser-session-sources D4). The profile has Chrome's
 * restore-on-startup setting on, so session-only cookies survive a restart. Brief sets it through Chrome's own
 * settings interface, because the preference is integrity-protected on disk, in a hidden start. Brief closes every
 * tab before it stops a hidden Chrome and after it starts one, so a start restores cookies and no pages. A visible
 * Chrome has no DevTools endpoint: the tabs that the user leaves open in it close at the next hidden start.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AttachedBrowser } from '../../shared/node/browser-session/attach';

/** Chrome's value of `session.restore_on_startup` for "Continue where you left off". */
export const RESTORE_LAST_SESSION = 1;
const RESTORE_PREF = 'session.restore_on_startup';

function restoreValue(file: string): unknown {
  try {
    const prefs = JSON.parse(readFileSync(file, 'utf8')) as { session?: { restore_on_startup?: unknown } };
    return prefs.session?.restore_on_startup;
  } catch {
    return undefined;
  }
}

/** True when the profile's preferences on disk have restore-on-startup on. Reads only; never writes. */
export function restoreOnStartupIsOn(profileDir: string): boolean {
  const dir = join(profileDir, 'Default');
  return [join(dir, 'Preferences'), join(dir, 'Secure Preferences')].some(
    (file) => restoreValue(file) === RESTORE_LAST_SESSION,
  );
}

/** Turns restore-on-startup on through Chrome's own settings page, which keeps the preference's integrity. */
export async function prepareNewProfile(browser: AttachedBrowser): Promise<void> {
  const { page } = await browser.newPage();
  try {
    await page.goto('chrome://settings/onStartup');
    const done = await page.evaluate(
      ([pref, value]) =>
        new Promise<boolean>((resolve) => {
          type SettingsPrivate = {
            setPref(name: string, value: unknown, pageId: string, done: (ok: boolean) => void): void;
          };
          const settings = (globalThis as unknown as { chrome?: { settingsPrivate?: SettingsPrivate } }).chrome
            ?.settingsPrivate;
          if (!settings) return resolve(false);
          settings.setPref(pref, value, '', (ok) => resolve(ok === true));
        }),
      [RESTORE_PREF, RESTORE_LAST_SESSION] as const,
    );
    if (!done) throw new Error('Chrome refused the restore-on-startup setting');
  } finally {
    await page.close().catch(() => undefined);
  }
}

/** Closes every open page and returns how many it closed. Only a hidden Chrome has the DevTools endpoint for it. */
export async function closeAllTabs(browser: AttachedBrowser): Promise<number> {
  const open = await browser.pages();
  for (const { page } of open) await page.close();
  return open.length;
}
