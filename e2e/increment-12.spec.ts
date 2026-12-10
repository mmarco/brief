/**
 * Increment 12 — Gmail connector on the browser session with fixture pages (add-browser-session-sources task 17.1).
 *
 * BRIEF_GMAIL_FIXTURE=1: Connect opens the fixture sign-in window; after the
 * sign-in, Connect returns connected and the detached backfill lands the
 * fixture messages; source keyword search finds a subject; derived-index
 * rebuild preserves imports; disconnect with Delete removes rows, forgets the
 * account's window and returns no OAuth-era revokeUrl (the Disconnect dialog
 * links Google's own device list instead, browser-session-sources D11).
 *
 * Everything else drives the preload IPC directly (same as increment-11.spec)
 * and keeps a zero console-error budget. No real Google calls anywhere.
 */

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectorState } from '../src/shared/web/types.js';
import { signInInWindow } from './helpers/browserSessionWindow';
import { GOOGLE_FIXTURE_EMAIL } from './helpers/googleBrowserFixture';

/** A subject word of the fixture mailbox: "Quarterly report" and its reply. */
const SUBJECT_WORD = 'report';

interface SearchResults {
  hits: { recordId: string; source: string; context: string }[];
  indexing: boolean;
}
type BriefApi = {
  listConnectorStatus(): Promise<ConnectorState[]>;
  connectConnector(id: string, opts?: unknown): Promise<ConnectorState>;
  cancelConnect(id: string): Promise<ConnectorState>;
  disconnectConnector(
    id: string,
    options?: { retention: 'keep' | 'delete'; accountId?: string },
  ): Promise<ConnectorState & { revokeUrl?: string }>;
  inspectionSummaries(): Promise<Array<{ source: string; accountId: string | null }>>;
  sourceSearch(request: { query: string; mode: 'lexical'; k: number }): Promise<SearchResults>;
  sourceSearchRebuild(): Promise<unknown>;
};
/**
 * Run `fn(brief, arg)` inside the renderer. The callback is serialized, so it
 * must not close over test-scope variables — pass them through `arg`.
 */
const api = (w: Page) => ({
  eval: <T, A = undefined>(fn: (b: BriefApi, arg: A) => Promise<T>, arg?: A): Promise<T> =>
    w.evaluate(
      ([src, a]: [string, unknown]) => {
        const b = (window as unknown as { brief: BriefApi }).brief;
        // eslint-disable-next-line no-new-func
        return (new Function('b', 'arg', `return (${src})(b, arg)`) as (b: BriefApi, arg: unknown) => Promise<T>)(b, a);
      },
      [fn.toString(), arg] as [string, unknown],
    ),
});

async function launch(env: Record<string, string>, tag: string) {
  const userDataDir = mkdtempSync(join(tmpdir(), `brief-e2e-i12-${tag}-`));
  const consoleErrors: string[] = [];
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${userDataDir}`],
    env: { ...process.env, ...env },
    timeout: 30_000,
  });
  const window = await app.firstWindow();
  window.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  window.on('pageerror', (err) => consoleErrors.push(String(err)));
  await window.waitForLoadState('domcontentloaded');
  await window.waitForFunction(
    () => Boolean((window as unknown as { brief?: { cancelConnect?: unknown } }).brief?.cancelConnect),
    null,
    { timeout: 15_000 },
  );
  return { app, window, userDataDir, consoleErrors };
}
async function teardown(app: ElectronApplication | undefined, dir: string | undefined) {
  await app?.close();
  if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}
/**
 * Poll the search engine until its answer is current (basic-rag-search reports `indexing`).
 */
async function waitForGmailRows(window: Page, q: string, want: boolean, timeoutMs = 20_000): Promise<SearchResults> {
  const deadline = Date.now() + timeoutMs;
  let last: SearchResults = { hits: [], indexing: true };
  while (Date.now() < deadline) {
    last = await api(window).eval((b, query: string) => b.sourceSearch({ query, mode: 'lexical', k: 50 }), q);
    const has = last.hits.some((r) => r.source === 'gmail');
    if (!last.indexing && has === want) return last;
    await new Promise((r) => setTimeout(r, 250));
  }
  return last;
}

test.describe('Gmail fixture wiring', () => {
  let app: ElectronApplication;
  let window: Page;
  let userDataDir: string;
  let consoleErrors: string[];

  test.beforeAll(async () => {
    ({ app, window, userDataDir, consoleErrors } = await launch({ BRIEF_GMAIL_FIXTURE: '1' }, 'fixture'));
  });
  test.afterAll(async () => teardown(app, userDataDir));

  test('gmail row appears in the connector status list', async () => {
    const statuses = await api(window).eval((b) => b.listConnectorStatus());
    expect(statuses.map((s) => s.id)).toContain('gmail');
    expect(statuses.find((s) => s.id === 'gmail')?.status).toBe('not-connected');
  });

  test('cancelConnect with nothing in flight is a harmless no-op', async () => {
    const state = await api(window).eval((b) => b.cancelConnect('gmail'));
    expect(state).toMatchObject({ id: 'gmail', status: 'not-connected' });
  });

  test('Connect returns connected quickly after the sign-in; the detached backfill lands fixture content', async () => {
    test.setTimeout(120_000);
    const connected = api(window).eval((b) => b.connectConnector('gmail', { backfillDays: 365 }));
    // The fixture user signs in in the visible window, then closes it (browser-session D3).
    await signInInWindow(realpathSync(userDataDir), () =>
      app.evaluate(
        (_electron, email) =>
          (
            globalThis as unknown as {
              __briefBrowserFixture: { complete(provider: string, who: { email: string }): void };
            }
          ).__briefBrowserFixture.complete('google', { email }),
        GOOGLE_FIXTURE_EMAIL,
      ),
    );
    const t0 = Date.now();
    const state = await connected;
    expect(state).toMatchObject({ id: 'gmail', status: 'connected' });
    // Detachment proof is weak by nature (the fixture backfill is instant); a
    // generous bound only catches the IPC blocking on the whole import.
    expect(Date.now() - t0).toBeLessThan(20_000);
    const results = await waitForGmailRows(window, SUBJECT_WORD, true, 60_000);
    const gmail = results.hits.filter((r) => r.source === 'gmail');
    expect(gmail.length).toBeGreaterThan(0);
    // Ben's example.org is neither consumer nor declared work → ambiguous (Tier 0).
    expect(gmail.some((r) => r.context === 'ambiguous')).toBe(true);
  });

  test('a second Connect of the same account while connected is idempotent (no duplicate rows)', async () => {
    // A connected account's Connect opens no sign-in window.
    const state = await api(window).eval(
      (b, key) => b.connectConnector('gmail', { accountKey: key }),
      GOOGLE_FIXTURE_EMAIL,
    );
    expect(state.status).toBe('connected');
    const results = await waitForGmailRows(window, SUBJECT_WORD, true);
    expect(new Set(results.hits.map((r) => r.recordId)).size).toBe(results.hits.length);
  });

  test('derived keyword rebuild preserves Gmail records', async () => {
    const before = await waitForGmailRows(window, SUBJECT_WORD, true);
    await api(window).eval((b) => b.sourceSearchRebuild());
    const after = await waitForGmailRows(window, SUBJECT_WORD, true, 30_000);
    expect(after.hits.map((r) => r.recordId).sort()).toEqual(before.hits.map((r) => r.recordId).sort());
  });

  test("Disconnect with deletion wipes the account's gmail rows and window and surfaces the Google permissions page", async () => {
    // Deletion is an explicit choice since keep/delete Disconnect (imessage-source-storage);
    // a Google Disconnect names its Google account (add-multiple-google-accounts).
    const accountId = await api(window).eval(
      async (b) => (await b.inspectionSummaries()).find((s) => s.source === 'gmail')!.accountId!,
    );
    const result = await window.evaluate(
      (id) =>
        (window as unknown as { brief: BriefApi }).brief.disconnectConnector('gmail', {
          retention: 'delete',
          accountId: id,
        }),
      accountId,
    );
    expect(result.status).toBe('not-connected');
    expect(result.revokeUrl ?? '').toBe('');
    const after = await waitForGmailRows(window, SUBJECT_WORD, false);
    expect(after.hits.some((r) => r.source === 'gmail')).toBe(false);
    // The browser session holds no Google credential file; Delete forgets the account's import window.
    const config = JSON.parse(readFileSync(join(userDataDir, 'connector-state', 'gmail-config.json'), 'utf8')) as {
      accounts: Record<string, number>;
    };
    expect(config.accounts).toEqual({});
  });

  test('console error budget: zero across the fixture-driven flow', () => {
    expect(consoleErrors).toEqual([]);
  });
});
