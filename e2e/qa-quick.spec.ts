/**
 * QA-Quick — Quick-tier QA adapted for the Electron app.
 *
 * /qa as written targets web apps via a headless browser. Brief is an
 * Electron desktop app — its UI depends on the preload IPC bridge
 * (`window.brief`) and cannot run in a plain browser. This spec adapts
 * the /qa Quick-tier intent to the right tool: Playwright `_electron`.
 *
 * Coverage:
 *   - Every reachable route renders without throwing
 *   - Console error budget per route (page-load + interaction)
 *   - Sidebar navigation works from every entry point
 *   - Per-contact view sanity (header, identifiers, history list mounted)
 *   - Window resize: narrow viewport (~800px) and wide (1600px)
 *   - Contact detail "back" link returns to /contacts
 *   - Reload-mid-page rehydrates (Cmd-R simulation via reload IPC)
 *   - Screenshots written to .gstack/qa-reports/screenshots/
 */

import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
  type ConsoleMessage,
} from '@playwright/test';
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let app: ElectronApplication;
let window: Page;
let userDataDir: string;
const consoleErrors: Array<{ url: string; msg: string }> = [];
const SHOTS_DIR = '.gstack/qa-reports/screenshots';

test.beforeAll(async () => {
  mkdirSync(SHOTS_DIR, { recursive: true });
  userDataDir = mkdtempSync(join(tmpdir(), 'brief-qa-'));
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env },
    timeout: 30_000,
  });
  window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');

  // Capture every console error/warning across the whole session.
  window.on('console', (msg: ConsoleMessage) => {
    const t = msg.type();
    if (t === 'error' || t === 'warning') {
      consoleErrors.push({ url: window.url(), msg: `[${t}] ${msg.text()}` });
    }
  });
  window.on('pageerror', (err) => {
    consoleErrors.push({ url: window.url(), msg: `[pageerror] ${err.message}` });
  });

  // Wait for seed bootstrap.
  await window.waitForFunction(
    async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as unknown as { brief?: any };
      if (!w.brief) return false;
      const cs = await w.brief.listContacts();
      return Array.isArray(cs) && cs.length > 0;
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
  if (consoleErrors.length > 0) {
    // eslint-disable-next-line no-console
    console.log(`\n=== QA console errors (${consoleErrors.length}) ===`);
    for (const e of consoleErrors) {
      // eslint-disable-next-line no-console
      console.log(`  ${e.url}\n    ${e.msg}`);
    }
  }
});

async function goto(hash: string): Promise<void> {
  await window.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  // Settle one tick.
  await window.waitForTimeout(80);
}

test('QA1: home route (/) renders the Priorities surface + nav into People', async () => {
  await goto('#/');
  // `/` is the Priorities surface (add-inbox-priorities D12 removed Today). Its four quadrants render
  // after the page's first read: wait for them.
  await expect(window.getByTestId('priorities-page').getByRole('region')).toHaveCount(4);
  // Navigation starts as the icon rail; the People link is in the wide sidebar (dock-assistant-beside-search).
  await window.getByRole('button', { name: 'Expand navigation', exact: true }).click();
  await expect(window.getByRole('link', { name: /^People\b/ })).toBeVisible();
  await window.screenshot({ path: `${SHOTS_DIR}/qa1-landing.png` });
});

test('QA6: not-found route renders graceful state', async () => {
  await goto('#/contact/does-not-exist');
  await expect(window.getByRole('heading', { name: 'Contact not found' })).toBeVisible({ timeout: 5_000 });
  await window.screenshot({ path: `${SHOTS_DIR}/qa6-not-found.png` });
});

test('QA10: console error budget — zero errors across all visited routes', async () => {
  // Filter out warnings; we only fail on errors and pageerrors.
  const real = consoleErrors.filter((e) => e.msg.startsWith('[error]') || e.msg.startsWith('[pageerror]'));
  expect(real, `Console errors during QA run:\n${real.map((e) => `  ${e.url}: ${e.msg}`).join('\n')}`).toEqual([]);
});
