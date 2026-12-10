/**
 * Increment 11: Apple Mail fixture wiring. Boot with BRIEF_APPLE_MAIL_FIXTURE=1; Connect signs in to the fixture
 * iCloud (add-browser-session-sources task 17.10) and flips the status to connected; the import lands the fixture
 * messages, and source keyword search finds their subjects, also after a relaunch. iCloud needs no macOS access, so
 * Disconnect returns no System Settings link.
 */

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectAppleFixture } from './helpers/appleBrowserFixture';

const ON_DARWIN = process.platform === 'darwin';

interface ConnectorState {
  id: string;
  status: 'not-connected' | 'connected' | 'permission-denied' | 'error';
  error?: string;
}

interface SearchResults {
  hits: { source: string }[];
  indexing: boolean;
}

/** Wait for the independent source keyword projection to settle. */
async function searchUntil(
  window: Page,
  q: string,
  wantAppleMail: boolean,
  timeoutMs = 120_000,
): Promise<SearchResults> {
  const deadline = Date.now() + timeoutMs;
  let last: SearchResults = { hits: [], indexing: true };
  while (Date.now() < deadline) {
    last = await window.evaluate(
      (query) =>
        (
          window as unknown as {
            brief: { sourceSearch(request: { query: string; mode: 'lexical'; k: number }): Promise<SearchResults> };
          }
        ).brief.sourceSearch({ query, mode: 'lexical', k: 50 }),
      q,
    );
    const has = last.hits.some((r) => r.source === 'apple-mail');
    // An incomplete index is not a complete answer (basic-rag-search reports `indexing`).
    if (!last.indexing && has === wantAppleMail) return last;
    await new Promise((r) => setTimeout(r, 250));
  }
  return last;
}

test.describe('Apple Mail fixture wiring', () => {
  let app: ElectronApplication;
  let window: Page;
  let userDataDir: string;
  const consoleErrors: string[] = [];

  /** Launch (or relaunch) the app on this describe's profile. */
  async function launchApp(): Promise<void> {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        BRIEF_APPLE_MAIL_FIXTURE: '1',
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
      () => Boolean((window as unknown as { brief?: { connectConnector?: unknown } }).brief?.connectConnector),
      null,
      { timeout: 15_000 },
    );
  }

  test.beforeAll(async () => {
    test.skip(!ON_DARWIN, 'Apple Mail is macOS-only');
    userDataDir = mkdtempSync(join(tmpdir(), 'brief-e2e-i11-fixture-'));
    await launchApp();
  });

  test.afterAll(async () => {
    await app?.close();
    if (userDataDir && existsSync(userDataDir)) {
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  test('apple-mail row appears in the connector status list', async () => {
    const statuses = await window.evaluate(() =>
      (
        window as unknown as {
          brief: { listConnectorStatus(): Promise<ConnectorState[]> };
        }
      ).brief.listConnectorStatus(),
    );
    expect(statuses.map((s) => s.id)).toContain('apple-mail');
  });

  test('Connect signs in to the fixture iCloud and flips status to connected', async () => {
    const state = await connectAppleFixture(app, window, userDataDir);
    expect(state.status, state.error).toBe('connected');
  });

  test('a fixture mail subject is searchable without a downloaded body', async () => {
    const results = await searchUntil(window, 'unread', true);
    expect(results.hits.map((r) => r.source)).toContain('apple-mail');
  });

  test('source keyword search survives a relaunch without corpus conversion', async () => {
    await app.close();
    await launchApp();
    const results = await searchUntil(window, 'unread', true);
    expect(results.hits.map((r) => r.source)).toContain('apple-mail');
  });

  test('Disconnect wipes the apple-mail rows and returns no System Settings link', async () => {
    const result = await window.evaluate(() =>
      (
        window as unknown as {
          brief: {
            disconnectConnector(
              id: string,
              options: { retention: 'delete' },
            ): Promise<ConnectorState & { revokeUrl?: string }>;
          };
        }
      ).brief.disconnectConnector('apple-mail', { retention: 'delete' }),
    );
    expect(result.status).toBe('not-connected');
    expect(result.revokeUrl ?? '').toBe('');

    // Post-disconnect: search shouldn't return any apple-mail rows.
    const after = await searchUntil(window, 'unread', false);
    const sources = after.hits.map((r) => r.source);
    expect(sources).not.toContain('apple-mail');
  });

  test('console error budget: zero across the fixture-driven flow', () => {
    expect(consoleErrors).toEqual([]);
  });
});
