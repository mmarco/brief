/**
 * Increment 12 — Gmail connector via the in-process API fixture.
 *
 * Scope 1 (BRIEF_GMAIL_FIXTURE=1): connect → connected; detached backfill
 * lands the fixture messages; source keyword search finds a subject;
 * derived-index rebuild preserves imports; disconnect with Delete removes
 * rows and returns Google's permissions page as revokeUrl.
 *
 * Scope 2 (BRIEF_GMAIL_FIXTURE=oauth-pending): the sign-in never
 * completes on its own — Cancel returns not-connected immediately, and
 * the timeout (BRIEF_GMAIL_OAUTH_TIMEOUT_MS) surfaces "Sign-in timed out".
 *
 * Scope 3 (no fixture, credentials blanked): Connect reports
 * "Gmail not configured" instead of opening a browser.
 *
 * Everything drives the preload IPC directly (same as increment-11.spec)
 * and keeps a zero console-error budget. No real Google calls anywhere.
 */

import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectorState } from '../src/shared/web/types.js';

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

  test('Connect returns connected quickly; the detached backfill lands fixture content', async () => {
    const t0 = Date.now();
    const state = await api(window).eval((b) => b.connectConnector('gmail', { backfillDays: 365 }));
    expect(state).toMatchObject({ id: 'gmail', status: 'connected' });
    // Detachment proof is weak by nature (the fixture backfill is instant); a
    // generous bound only catches the IPC blocking on the whole import.
    expect(Date.now() - t0).toBeLessThan(20_000);
    const results = await waitForGmailRows(window, 'launch', true);
    const gmail = results.hits.filter((r) => r.source === 'gmail');
    expect(gmail.length).toBeGreaterThan(0);
    // Anna's example.com is neither consumer nor declared work → ambiguous (Tier 0).
    expect(gmail.some((r) => r.context === 'ambiguous')).toBe(true);
  });

  test('a second Connect of the same account while connected is idempotent (no duplicate rows)', async () => {
    const state = await api(window).eval((b) => b.connectConnector('gmail', { accountKey: 'fixture-user@gmail.com' }));
    expect(state.status).toBe('connected');
    const results = await waitForGmailRows(window, 'launch', true);
    expect(new Set(results.hits.map((r) => r.recordId)).size).toBe(results.hits.length);
  });

  test('derived keyword rebuild preserves Gmail records and credentials', async () => {
    const before = await waitForGmailRows(window, 'launch', true);
    await api(window).eval((b) => b.sourceSearchRebuild());
    const after = await waitForGmailRows(window, 'launch', true, 30_000);
    expect(after.hits.map((r) => r.recordId).sort()).toEqual(before.hits.map((r) => r.recordId).sort());
    // Each Google account's credential is its own file (add-multiple-google-accounts).
    expect(readdirSync(join(userDataDir, 'connector-state', 'google-accounts'))).toHaveLength(1);
  });

  test("Disconnect with deletion wipes the account's gmail rows, credential, cursor and window and surfaces the Google permissions page", async () => {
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
    expect(result.revokeUrl).toBe('https://myaccount.google.com/permissions');
    const after = await waitForGmailRows(window, 'launch', false);
    expect(after.hits.some((r) => r.source === 'gmail')).toBe(false);
    for (const f of ['gmail-tokens.bin', 'gmail-backfill.json']) {
      expect(existsSync(join(userDataDir, 'connector-state', f)), f).toBe(false);
    }
    expect(readdirSync(join(userDataDir, 'connector-state', 'google-accounts'))).toEqual([]);
    const config = JSON.parse(readFileSync(join(userDataDir, 'connector-state', 'gmail-config.json'), 'utf8')) as {
      accounts: Record<string, number>;
    };
    expect(config.accounts).toEqual({});
  });

  test('console error budget: zero across the fixture-driven flow', () => {
    expect(consoleErrors).toEqual([]);
  });
});

test.describe('Gmail sign-in that never completes (oauth-pending fixture)', () => {
  let app: ElectronApplication;
  let window: Page;
  let userDataDir: string;
  let consoleErrors: string[];

  test.beforeAll(async () => {
    ({ app, window, userDataDir, consoleErrors } = await launch(
      { BRIEF_GMAIL_FIXTURE: 'oauth-pending', BRIEF_GMAIL_OAUTH_TIMEOUT_MS: '2500' },
      'pending',
    ));
  });
  test.afterAll(async () => teardown(app, userDataDir));

  test('Cancel during sign-in returns not-connected and a second Connect is refused while pending', async () => {
    await window.evaluate(() => {
      const b = (window as unknown as { brief: BriefApi; __pending?: Promise<ConnectorState> }).brief;
      (window as unknown as { __pending?: Promise<ConnectorState> }).__pending = b.connectConnector('gmail');
    });
    // Poll rather than sleep: the refusal proves the first call reached its
    // in-flight guard, whatever the handler does before it in future.
    let second: ConnectorState | undefined;
    for (const deadline = Date.now() + 5_000; Date.now() < deadline;) {
      second = await api(window).eval((b) => b.connectConnector('gmail'));
      if (second.error && /already in progress/.test(second.error)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(second?.error).toMatch(/already in progress/);
    const cancelled = await api(window).eval((b) => b.cancelConnect('gmail'));
    expect(cancelled.status).toBe('not-connected');
    const first = await window.evaluate(() => (window as unknown as { __pending: Promise<ConnectorState> }).__pending);
    expect(first.status).toBe('not-connected');
    expect(existsSync(join(userDataDir, 'connector-state', 'gmail-tokens.bin'))).toBe(false);
  });

  test('timeout surfaces "Sign-in timed out" as an error status', async () => {
    const state = await api(window).eval((b) => b.connectConnector('gmail'));
    expect(state.status).toBe('error');
    expect(state.error).toMatch(/timed out/i);
  });

  test('console error budget: zero', () => {
    expect(consoleErrors).toEqual([]);
  });
});

test.describe('Gmail without credentials', () => {
  let app: ElectronApplication;
  let window: Page;
  let userDataDir: string;

  test.beforeAll(async () => {
    // Empty strings are "defined" to process.loadEnvFile, so .env cannot refill them.
    ({ app, window, userDataDir } = await launch(
      { BRIEF_GMAIL_OAUTH_CLIENT_ID: '', BRIEF_GMAIL_OAUTH_CLIENT_SECRET: '' },
      'nocreds',
    ));
  });
  test.afterAll(async () => teardown(app, userDataDir));

  test('Connect reports "Gmail not configured" without opening a browser', async () => {
    const state = await api(window).eval((b) => b.connectConnector('gmail'));
    expect(state.status).toBe('error');
    expect(state.error).toMatch(/Gmail not configured/);
  });
});
