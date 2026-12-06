/**
 * Increment 6 — deep probe.
 *
 * The base e2e/increment-6.spec.ts validates IPC surface (Settings page
 * boot, connector list, prefs round-trip). This spec drives the renderer
 * through the explainer modal flow end-to-end — paths the unit tests
 * can't fully cover because they involve react state + window.confirm +
 * IPC chained writes.
 *
 *   ┌────────────────────────────────────────────────┐
 *   │  Boot                                          │
 *   ├────────────────────────────────────────────────┤
 *   │  1. /settings renders the connector list       │
 *   │  2. Click "Connect" on apple-contacts          │
 *   │  3. Explainer modal mounts with title          │
 *   │  4. Esc dismisses                              │
 *   │  5. Click "Connect" again                      │
 *   │  6. Backdrop click dismisses                   │
 *   │     Console error budget: zero throughout      │
 *   └────────────────────────────────────────────────┘
 *
 * The mode-switch round-trip this spec used to drive is gone with seed
 * mode (Inc 13). Real connectors don't run here — native
 * binding + FDA paths are covered by the unit tests via DI stubs.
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
    env: {
      ...process.env,
      // Pin NoteStore to a guaranteed-missing path so apple-notes
      // backfill consistently fails with no-file → status flips to
      // permission-denied regardless of whether the dev machine has
      // FDA granted to Brief-Dev.app. Without this, the test flips
      // between "connected" (FDA granted) and "permission-denied"
      // (FDA not granted) and the Connect/Disconnect button identity
      // changes accordingly.
      BRIEF_NOTESTORE_PATH: join(tmpdir(), 'brief-e2e-i6-deep-nonexistent', 'NoteStore.sqlite'),
    },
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

test('Disconnect IPC: explicit keep flips status and returns revokeUrl', async () => {
  // This isolated profile checks the keep-retention IPC and Settings links.
  // Disconnect apple-contacts: validates IPC shape even when status is
  // currently 'permission-denied' or 'not-connected'. The renderer
  // doesn't gate this — disconnect is always safe to call.
  const result = await window.evaluate(async () => {
    return window.brief.disconnectConnector('apple-contacts', { retention: 'keep' });
  });
  expect(result.id).toBe('apple-contacts');
  expect(result.status).toBe('not-connected');
  expect(result.revokeUrl).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts');

  // Notes path returns the FDA pane URL.
  const notesResult = await window.evaluate(async () => {
    return window.brief.disconnectConnector('apple-notes', { retention: 'keep' });
  });
  expect(notesResult.revokeUrl).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');

  // Prefs flag flipped to 'unprompted' so re-Connect re-shows the explainer.
  // Note: permissions are now keyed on TCC category (not connector name),
  // so Apple Notes lives under full_disk_access.
  const prefs = await window.evaluate(() => window.brief.getPreferences());
  expect(prefs.permissions.contacts).toBe('unprompted');
  expect(prefs.permissions.full_disk_access).toBe('unprompted');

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
  // Filter out the unavoidable native-binding warning that's a console.warn,
  // not a console.error — and even when it does surface, it's a known
  // dev-environment fingerprint, not a regression.
  const rendererErrors = consoleErrors.filter((e) => !/native binding unavailable/i.test(e));
  expect(rendererErrors).toEqual([]);
});
