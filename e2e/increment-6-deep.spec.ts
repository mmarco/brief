/**
 * Increment 6: deep probe of the Settings IPC surface on an isolated profile. Settings renders the connector list
 * with no inactive-mode gate; the Full Disk Access probe, boot banner, bundle path and watcher are callable; and
 * Disconnect with Keep needs an account for an Apple source, which reads iCloud (add-browser-session-sources task
 * 17.10), and returns the Full Disk Access pane for Messages, which reads this Mac.
 * Console error budget: zero throughout.
 */

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let app: ElectronApplication;
let window: Page;
let userDataDir: string;
const consoleErrors: string[] = [];

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'brief-e2e-i6-deep-'));
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    timeout: 30_000,
  });
  window = await app.firstWindow();
  window.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  window.on('pageerror', (err) => consoleErrors.push(String(err)));
  // Auto-accept window.confirm() dialogs. The mode toggle that used to
  // raise them is gone (Inc 13); the surviving one is Disconnect..
  window.on('dialog', (dialog) => void dialog.accept());
  await window.waitForLoadState('domcontentloaded');
  await window.waitForFunction(
    () => {
      const w = window as unknown as { brief?: { getPreferences?: unknown } };
      return Boolean(w.brief && typeof w.brief.getPreferences === 'function');
    },
    null,
    { timeout: 15_000 },
  );
});

test.afterAll(async () => {
  await app?.close();
  if (userDataDir && existsSync(userDataDir)) {
    rmSync(userDataDir, { recursive: true, force: true });
  }
});

async function navigate(hash: string): Promise<void> {
  await window.evaluate((h) => {
    location.hash = h;
  }, hash);
  await window.waitForTimeout(80);
}

test('the connector list always renders — no inactive-mode gate', async () => {
  await navigate(process.platform === 'win32' ? '#/settings/google' : '#/settings/apple');
  await expect(window.getByTestId('settings-page')).toBeVisible();
  // Inc 13: connectors used to be hidden behind "Real connectors are
  // inactive in seed mode". With seed mode gone the list is unconditional.
  if (process.platform === 'win32') {
    await expect(window.getByTestId('add-google-account')).toBeVisible();
    await expect(window.getByTestId('settings-apple-mac')).toHaveCount(0);
  } else await expect(window.getByTestId('settings-apple-mac').locator('.settings-app').first()).toBeVisible();
  await expect(window.getByText(/Real connectors are inactive/)).toHaveCount(0);
});

test('FDA IPC surface: probe + getBootBanner + getAppBundlePath wired and callable', async () => {
  if (process.platform === 'win32')
    await expect(window.evaluate(() => window.brief.probeFda())).rejects.toThrow('source-platform-unsupported');
  else {
    const probeResult = await window.evaluate(() => window.brief.probeFda());
    expect(['granted', 'denied', 'no-file']).toContain(probeResult);
  }

  // Boot banner is null in this run (no fda_check_pending was set).
  const banner = await window.evaluate(() => window.brief.getBootBanner());
  expect(banner).toBeNull();

  if (process.platform === 'win32') {
    await expect(window.evaluate(() => window.brief.getAppBundlePath())).rejects.toThrow('source-platform-unsupported');
    return;
  }
  const path = await window.evaluate(() => window.brief.getAppBundlePath());
  expect(typeof path).toBe('string');
  // The dev test runs Electron; whatever path is returned ends in .app
  // for the bundled run or contains "Electron" for the unmodified
  // dev binary fallback.
  expect(path.length).toBeGreaterThan(0);
});

test('FDA watcher start/stop is idempotent', async () => {
  if (process.platform === 'win32') {
    await expect(window.evaluate(() => window.brief.startFdaWatcher())).rejects.toThrow('source-platform-unsupported');
    await expect(window.evaluate(() => window.brief.stopFdaWatcher())).resolves.toBeUndefined();
    return;
  }
  const started = await window.evaluate(() => window.brief.startFdaWatcher());
  expect(started).toBe(true);
  // Second call refuses (already running).
  const startedAgain = await window.evaluate(() => window.brief.startFdaWatcher());
  expect(startedAgain).toBe(false);
  await window.evaluate(() => window.brief.stopFdaWatcher());
  // After stop, can start again.
  const restarted = await window.evaluate(() => window.brief.startFdaWatcher());
  expect(restarted).toBe(true);
  await window.evaluate(() => window.brief.stopFdaWatcher());
});

test('Disconnect IPC: explicit keep flips status and returns the revoke link of its source', async () => {
  // An Apple source reads iCloud and disconnects 1 Apple Account at a time: with no account, Disconnect is refused.
  await expect(
    window.evaluate(() => window.brief.disconnectConnector('apple-contacts', { retention: 'keep' })),
  ).rejects.toThrow('account-required');
  if (process.platform !== 'win32') {
    // Messages reads this Mac. Disconnect is safe to call when it is not connected, and its link is the Full Disk
    // Access pane.
    const messages = await window.evaluate(async () => {
      return window.brief.disconnectConnector('imessage', { retention: 'keep' });
    });
    expect(messages.id).toBe('imessage');
    expect(messages.status).toBe('not-connected');
    expect(messages.revokeUrl).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
  }

  // openExternal allow-list refuses non-https, non-Settings schemes silently.
  // (Inc 12 widened the list to `https:` for the Google revoke page, so the
  // probe URL here must be a scheme that is still refused — an https URL
  // would open a real browser tab mid-run.)
  await window.evaluate(async () => {
    await window.brief.openExternal('vscode://evil');
  });
  // No throw, no crash — the main side just logged a warning.
});

test('console error budget: zero across all interactions in this spec', async () => {
  await navigate('#/');
  await window.waitForTimeout(100);
  expect(consoleErrors).toEqual([]);
});
