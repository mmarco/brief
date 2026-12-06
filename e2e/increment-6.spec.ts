/**
 * Increment 6 — Apple Contacts + Apple Notes connectors.
 *
 * Acceptance criteria (per docs/INCREMENT_6.md "Definition of done"):
 *   1. App boots in seed mode by default. Settings page is reachable.
 *   2. The mode toggle round-trips: seed → real → seed without crashing.
 *   3. The connector status surface lists apple-contacts + apple-notes in
 *      real mode and reflects the result of clicking Connect.
 *   4. Console error budget: zero across the routes visited.
 *
 * The native Contacts.framework binding is loaded only on darwin and only
 * when rebuilt for the current Electron ABI. In CI / dev where the binding
 * isn't rebuilt the connector status reports `error` ("Native binding
 * unavailable; rebuild required.") — that's the "rebuild required" failure
 * mode the spec asserts is surfaced cleanly. The Apple Notes connector
 * separately reports `permission-denied` when run without Full Disk Access
 * (which is the universal case in headless CI).
 *
 * Both errors are non-fatal: the rest of Brief still works.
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
  userDataDir = mkdtempSync(join(tmpdir(), 'brief-e2e-i6-'));
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: {
      ...process.env,
    },
    timeout: 30_000,
  });
  window = await app.firstWindow();
  window.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  window.on('pageerror', (err) => consoleErrors.push(String(err)));
  await window.waitForLoadState('domcontentloaded');
  await window.waitForFunction(
    () => {
      const w = window as unknown as {
        brief?: { getPreferences?: unknown; listConnectorStatus?: unknown };
      };
      return Boolean(
        w.brief && typeof w.brief.getPreferences === 'function' && typeof w.brief.listConnectorStatus === 'function',
      );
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

test('Settings page renders, and the seed/real mode toggle is gone', async () => {
  await navigate('#/settings');
  await expect(window.getByTestId('settings-page')).toBeVisible();
  // Inc 13 removed seed mode: there is no Data source section and no mode
  // radio group. Asserting the ABSENCE is the point — a stray toggle would
  // write a preference nothing reads.
  await expect(window.locator('input[name="mode"]')).toHaveCount(0);
  await expect(window.getByText('Data source')).toHaveCount(0);
});

test('connector status list includes apple-contacts and apple-notes', async () => {
  const statuses = await window.evaluate(() => window.brief.listConnectorStatus());
  const ids = statuses.map((s) => s.id);
  expect(ids).toContain('apple-contacts');
  expect(ids).toContain('apple-notes');
  // Status before any Connect click: not-connected.
  for (const s of statuses) {
    expect(['not-connected', 'connected', 'permission-denied', 'error']).toContain(s.status);
  }
});

test('setPreferences persists round-trip', async () => {
  const round = await window.evaluate(async () => {
    await window.brief.setPreferences({
      permissions: { contacts: 'denied' },
    } as any);
    return window.brief.getPreferences();
  });
  expect(round.permissions.contacts).toBe('denied');
  // Restore for any later tests.
  await window.evaluate(() =>
    window.brief.setPreferences({
      permissions: { contacts: 'unprompted' },
    } as any),
  );
});

test('console error budget: zero across visited routes', async () => {
  await navigate('#/');
  await navigate('#/contacts');
  await navigate('#/settings');
  await window.waitForTimeout(100);
  expect(consoleErrors).toEqual([]);
});
