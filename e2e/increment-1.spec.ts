/**
 * Increment 1 — Contact view on seed data.
 *
 * Acceptance criteria (per docs/INCREMENT_1.md "Definition of done"):
 *   1. /contacts route renders alphabetically including Anna L.
 *   2. Clicking Anna routes to her contact page; header + history
 *      list mount.
 *   3. Page-0 IPC fetch returns 100 rows (verified by .contact-content
 *      scroller height ≥ ~100 * row-min-height).
 *   4. ≥8 distinct source styles surface as the user scrolls.
 *   5. Scrolling triggers cursor pagination (next-page rows arrive).
 *   6. First-paint p95 across 3 navigations is < 800ms.
 *
 * Criteria 3–5 above describe the retired scroll-loading list. A Contact's
 * history is now a conversation (redesign-contact-page), covered by
 * e2e/contact-conversation.spec.ts.
 */

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let app: ElectronApplication;
let window: Page;
let userDataDir: string;

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'brief-e2e-i1-'));
  app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env },
    timeout: 30_000,
  });
  window = await app.firstWindow();
  await window.waitForLoadState('domcontentloaded');
  // Wait for seed bootstrap to complete: any contact request will tell us.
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
});

test('6. unknown contact id renders a clean not-found page (no infinite Loading…)', async () => {
  await window.evaluate(() => {
    window.location.hash = '#/contact/does-not-exist';
  });
  await expect(window.getByRole('heading', { name: 'Contact not found' })).toBeVisible({ timeout: 5_000 });
  await expect(window.getByTestId('people-detail-empty').getByRole('link', { name: 'People' })).toBeVisible();
});
