/**
 * Outlook Mail against a real Microsoft account (add-microsoft-outlook-mail 12.3).
 *
 * Opt-in: runs only with BRIEF_OUTLOOK_MAIL_QA=1 and a BRIEF_MICROSOFT_CLIENT_ID. The app reads the client id from
 * .env (process.loadEnvFile; the dev launcher never forwards it), and so does this gate (the shell's value wins, as in
 * the app), so a client id set only in .env runs the spec rather than skipping it. A person must complete Microsoft's
 * sign-in and consent in the browser that opens; the spec waits up to 5 minutes for it.
 *
 * An isolated temporary profile, launched through the LaunchServices wrapper (e2e/helpers/launchServices.ts) so the
 * walk runs in the backfill worker as it does for a user. It imports a 3-month window and logs aggregates only
 * (accounts, messages per folder role, unread and flagged counts, attachments by kind, files downloaded, the first-walk
 * duration and the 429 count): never an address, subject, body, folder name or id. It asserts that Inbox, Content and
 * Search show the account, and that Brief sent Graph nothing but GET: the dev request log (BRIEF_QA_REQUEST_LOG,
 * src/main/qaRequestLog.ts) records each request's time, source, host, method and status, never its URL.
 *
 * Evidence: docs/validation/outlook-mail-source-storage.md.
 */
import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { resolveDotenvFile } from '../src/main/dotenv';

/** BRIEF_MICROSOFT_CLIENT_ID as the app resolves it: the shell's value, else the checkout's .env (that key only). */
function microsoftClientId(): string {
  const shell = process.env.BRIEF_MICROSOFT_CLIENT_ID?.trim() ?? '';
  if (shell !== '') return shell;
  const file = resolveDotenvFile(process.cwd());
  if (!file) return '';
  const line = /^\s*BRIEF_MICROSOFT_CLIENT_ID\s*=\s*(.*)$/m.exec(readFileSync(file.path, 'utf-8'));
  return (line?.[1] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
}

const ENABLED = process.env.BRIEF_OUTLOOK_MAIL_QA === '1' && microsoftClientId() !== '';
const WINDOW_DAYS = 90;
const SIGN_IN_MS = 5 * 60_000;
const WALK_MS = 30 * 60_000;
const FILES_MS = 15 * 60_000;

test.describe('Outlook Mail against a real Microsoft account (opt-in)', () => {
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let page: Page;
  let dir: string;
  let requestLog: string;
  const consoleErrors: string[] = [];

  test.beforeAll(async () => {
    test.skip(!ENABLED, 'set BRIEF_OUTLOOK_MAIL_QA=1 and BRIEF_MICROSOFT_CLIENT_ID (in the shell or .env) to run');
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-qa-outlook-')));
    requestLog = join(dir, 'provider-requests.log');
    app = await launchServices(dir, { BRIEF_QA_REQUEST_LOG: requestLog });
    page = await app.firstWindow();
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => consoleErrors.push(String(err)));
    await page.waitForLoadState('domcontentloaded');
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
      timeout: 15_000,
    });
    await page.setViewportSize({ width: 1600, height: 960 });
  });
  test.afterAll(async () => {
    await app?.close();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  test('Add Microsoft account → real sign-in → 3-month import → Inbox, Content, Search; Graph sees GET only', async ({}, info) => {
    test.setTimeout(SIGN_IN_MS + WALK_MS + FILES_MS + 10 * 60_000);
    const all = <T>(sql: string, ...args: unknown[]): T[] => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return db.prepare(sql).all(...args) as T[];
      } finally {
        db.close();
      }
    };
    const n = (sql: string, ...args: unknown[]): number => all<{ n: number }>(sql, ...args)[0]!.n;
    /** Every Outlook account row's state, by position only (no key or address leaves the window). */
    const accountStates = () =>
      page.evaluate(async () =>
        ((await window.brief.listConnectorStatus()).find((s) => s.id === 'outlook-mail')?.accounts ?? []).map(
          (a) => a.state,
        ),
      );

    // ── Sign-in: a person completes Microsoft's sign-in and consent in the browser ──
    console.log(
      '[qa-real-outlook-mail] Complete the Microsoft sign-in in the browser that just opened (5 min budget)…',
    );
    const state = await page.evaluate(
      (days) => window.brief.connectConnector('outlook-mail', { backfillDays: days }),
      WINDOW_DAYS,
    );
    expect(state.error ?? '', 'sign-in').toBe('');
    const walkStarted = Date.now();
    expect(n("SELECT count(*) n FROM source_accounts WHERE source='outlook-mail'")).toBe(1);

    // ── The first walk: the account reads Connected once its 3-month window is imported ──
    await expect.poll(accountStates, { timeout: WALK_MS, intervals: [2_000] }).toEqual(['connected']);
    const firstWalkMs = Date.now() - walkStarted;
    const accountId = all<{ id: string }>("SELECT id FROM source_accounts WHERE source='outlook-mail'")[0]!.id;
    const held = n('SELECT count(*) n FROM outlook_mail_messages WHERE account_id=? AND held=1', accountId);
    expect(held).toBeGreaterThan(0);

    // ── Files: wait for the attachment queue to settle (bounded), then count ──
    await expect
      .poll(
        () =>
          n(
            "SELECT count(*) n FROM outlook_mail_attachment_downloads WHERE account_id=? AND state IN ('pending','downloading')",
            accountId,
          ),
        { timeout: FILES_MS, intervals: [5_000] },
      )
      .toBe(0);

    // ── Inbox: the account is a choice in the source menu, and its mail lists ──
    const counts = await page.evaluate(() => window.brief.inboxFilterCounts());
    expect(counts.some((row) => row.source === 'outlook-mail' && row.accountId === accountId)).toBe(true);
    await page.evaluate(() => {
      location.hash = '/inbox?source=outlook-mail&mode=standard';
    });
    await expect(page.getByTestId('inbox-list').getByTestId('inbox-row').first()).toBeVisible({ timeout: 60_000 });

    // ── Content: the account has a summary with its messages ──
    await expect
      .poll(() =>
        page.evaluate(
          async (id) => (await window.brief.inspectionSummaries()).find((s) => s.accountId === id)?.count ?? 0,
          accountId,
        ),
      )
      .toBeGreaterThan(0);

    // ── Search: a word from a held message's subject (never logged) finds an Outlook Mail result ──
    const titles = all<{ t: string }>(
      'SELECT normalized_title t FROM outlook_mail_messages WHERE account_id=? AND held=1 AND normalized_title IS NOT NULL ORDER BY timestamp DESC LIMIT 200',
      accountId,
    );
    const word = titles.flatMap((r) => r.t.match(/[A-Za-z]{5,}/g) ?? [])[0];
    expect(word, 'a held subject with a searchable word').toBeTruthy();
    await expect
      .poll(
        async () => {
          const result = await page.evaluate((q) => window.brief.searchCounts(q), word!);
          return result.counts.mail > 0 && !result.indexing;
        },
        { timeout: 10 * 60_000, intervals: [5_000] },
      )
      .toBe(true);
    await page.evaluate((q) => {
      location.hash = `/search?q=${encodeURIComponent(q)}&in=mail`;
    }, word!);
    await expect(page.locator('.search-panel--full .search-row[data-source="outlook-mail"]').first()).toBeVisible({
      timeout: 60_000,
    });

    // ── Graph saw GET only: the dev request log, by method and status (no URL is ever written) ──
    const graph = (existsSync(requestLog) ? readFileSync(requestLog, 'utf8').trim().split('\n') : [])
      .map((line) => line.split(' '))
      .filter(([, source, host]) => source === 'outlook-mail' && host === 'graph.microsoft.com');
    const byMethod: Record<string, number> = {};
    for (const [, , , method] of graph) byMethod[method ?? '?'] = (byMethod[method ?? '?'] ?? 0) + 1;
    const rateLimited = graph.filter(([, , , , status]) => status === '429').length;
    expect(byMethod.GET ?? 0).toBeGreaterThan(0);
    expect(Object.keys(byMethod)).toEqual(['GET']);

    // ── Aggregates only ──
    const aggregates = {
      accounts: n("SELECT count(*) n FROM source_accounts WHERE source='outlook-mail'"),
      accountTypes: all<{ type: string; n: number }>(
        'SELECT account_type type, count(*) n FROM microsoft_accounts GROUP BY account_type ORDER BY account_type',
      ),
      windowDays: WINDOW_DAYS,
      messagesByFolderRole: all<{ role: string; held: number; n: number }>(
        `SELECT coalesce(folder_role,'(none)') role, held, count(*) n FROM outlook_mail_messages WHERE account_id=?
         GROUP BY 1,2 ORDER BY 1,2`,
        accountId,
      ),
      foldersHeld: all<{ held: number; n: number }>(
        'SELECT held, count(*) n FROM outlook_mail_folders WHERE account_id=? GROUP BY held ORDER BY held',
        accountId,
      ),
      unread: n(
        'SELECT count(*) n FROM outlook_mail_messages WHERE account_id=? AND held=1 AND provider_unread=1',
        accountId,
      ),
      flagged: n(
        'SELECT count(*) n FROM outlook_mail_messages WHERE account_id=? AND held=1 AND provider_starred=1',
        accountId,
      ),
      bodyStatus: all<{ status: string; n: number }>(
        'SELECT body_status status, count(*) n FROM outlook_mail_messages WHERE account_id=? GROUP BY 1 ORDER BY 1',
        accountId,
      ),
      attachmentsByKind: all<{ kind: string; inline: number; n: number }>(
        `SELECT a.kind, a.is_inline inline, count(*) n FROM outlook_mail_attachments a
         JOIN outlook_mail_messages m ON m.record_id=a.record_id WHERE m.account_id=? GROUP BY 1,2 ORDER BY 1,2`,
        accountId,
      ),
      // error_code is a fixed failure code (never a value), so a failed or missing file says why.
      filesByState: all<{ state: string; errorCode: string | null; n: number; bytes: number | null }>(
        `SELECT state, error_code errorCode, count(*) n, sum(byte_count) bytes FROM outlook_mail_attachment_downloads
         WHERE account_id=? GROUP BY state, error_code ORDER BY state, error_code`,
        accountId,
      ),
      firstWalkMs,
      graphRequests: { byMethod, total: graph.length, rateLimited },
    };
    console.log(`[qa-real-outlook-mail] ${JSON.stringify(aggregates)}`);
    await info.attach('outlook-mail-aggregates', {
      body: JSON.stringify(aggregates, null, 2),
      contentType: 'application/json',
    });
    // A console message can name a subject, address or path: only the count is ever printed (aggregates only).
    expect(consoleErrors.length, 'console errors (count only; messages are not printed)').toBe(0);
  });
});
