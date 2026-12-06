import { calendarQaAccounts } from './helpers/calendarQaAccounts';
import { launchServices } from './helpers/launchServices';
/**
 * Google Calendar against the real dev account (task 7.3 / 9.4). Google
 * Calendar has no fixture (user decision, design decision 9): this spec is its
 * flow evidence. Opt-in: runs only with BRIEF_GOOGLE_CALENDAR_QA=1, real
 * BRIEF_GMAIL_OAUTH_CLIENT_ID / _SECRET (the main checkout's .env), the Calendar
 * API enabled for that client, and a person to complete Google's consent twice
 * (Connect, then Reconnect after a keep-Disconnect) as the configured QA account,
 * and to cancel one occurrence of the test series by hand while it waits.
 *
 * With BRIEF_GOOGLE_SECOND_ACCOUNT_QA=1 it also adds a second Google account
 * (add-multiple-google-accounts): the person picks a DIFFERENT account in
 * Google's account chooser, and the spec checks both import side by side and
 * that disconnecting the second leaves the first untouched.
 *
 * It runs an isolated profile through the shared bundle's LaunchServices
 * wrapper and records aggregates only: counts, states and booleans, never event
 * text, calendar names or addresses. Brief only reads from Google.
 */
import { expect, test, type Page } from '@playwright/test';
import { readonlySqlText } from './helpers/readonlySql';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectorState } from '../src/shared/web/types.js';
import type { InspectionSummary } from '../src/shared/web/sourceInspection.js';

const ENABLED = process.env.BRIEF_GOOGLE_CALENDAR_QA === '1';
type Brief = {
  connectConnector(id: string, o?: unknown): Promise<ConnectorState>;
  disconnectConnector(id: string, o?: unknown): Promise<ConnectorState>;
  deleteSourceData(id: string, o?: unknown): Promise<ConnectorState>;
  listConnectorStatus(): Promise<ConnectorState[]>;
  inspectionSummaries(): Promise<InspectionSummary[]>;
};
const brief = <T>(page: Page, fn: (b: Brief) => Promise<T>): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.brief)`) as Promise<T>;
const sql = (db: string, query: string): number => Number(readonlySqlText(db, query) || '0');
const calendar = (page: Page) =>
  brief(page, async (b) =>
    (await b.inspectionSummaries()).find((s) => s.source === 'google-calendar' && s.accountId !== null),
  );
// Passed as a real argument: `brief()` serializes its function, which drops closures.
const status = (page: Page, id: string) =>
  page.evaluate(
    async (want) =>
      (await (window as unknown as { brief: Brief }).brief.listConnectorStatus()).find((s) => s.id === want),
    id,
  );

test('Google Calendar against the real account: connect, Content, catch-up, keep/delete (opt-in)', async () => {
  test.skip(!ENABLED, 'set BRIEF_GOOGLE_CALENDAR_QA=1 (and real OAuth client credentials) to run');
  const accounts = calendarQaAccounts(process.env);
  test.setTimeout(25 * 60 * 1000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-qa-gcal-'));
  const db = join(dir, 'brief.db');
  const evidence: Record<string, unknown> = {};
  let app = await launchServices(dir, {});
  try {
    let page = await app.firstWindow();
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
      timeout: 15_000,
    });

    // 1. One sign-in from the Gmail row enables both sources (90-day mail window keeps the test mailbox small).
    console.log('[qa-real-google-calendar] Complete the Google consent in the browser (both boxes ticked)…');
    const gmail = await page.evaluate(
      (accountKey) =>
        (window as unknown as { brief: Brief }).brief.connectConnector('gmail', { backfillDays: 90, accountKey }),
      accounts.first,
    );
    expect(gmail.status, gmail.error ?? '').toBe('connected');
    await expect
      .poll(async () => (await status(page, 'google-calendar'))?.status, { timeout: 60_000 })
      .toBe('connected');
    await expect
      .poll(async () => (await calendar(page))?.phase, { timeout: 10 * 60_000, intervals: [2000] })
      .toBe('complete');
    let first = (await calendar(page))!;
    expect(first.count).toBeGreaterThan(0);
    // The verified account's key: used to address this Google account, never logged.
    const key = (await status(page, 'google-calendar'))!.accounts![0]!.key;
    const gmailAccount = (await brief(page, async (b) =>
      (await b.inspectionSummaries()).find((s) => s.source === 'gmail' && s.accountId !== null),
    ))!.accountId!;
    // An occurrence cancelled BEFORE the first import is skipped: the policy stores
    // no record for a cancellation Brief never imported.
    expect(first.cancelledCount ?? 0).toBe(0);

    // 1b. Keep-and-mark, live: the user cancels one more occurrence now; Connect's catch-up must keep it, marked.
    const importedBefore = first.count;
    console.log(
      '[qa-real-google-calendar] Now cancel ONE more occurrence of "brief test series" in Google Calendar (waiting up to 5 minutes)…',
    );
    const until = Date.now() + 5 * 60_000;
    while (Date.now() < until && ((await calendar(page))?.cancelledCount ?? 0) < 1) {
      await new Promise((r) => setTimeout(r, 15_000));
      await page.evaluate(
        (k) => (window as unknown as { brief: Brief }).brief.connectConnector('google-calendar', { accountKey: k }),
        key,
      ); // Connect runs a catch-up.
      await new Promise((r) => setTimeout(r, 5_000));
    }
    first = (await calendar(page))!;
    expect(first.cancelledCount ?? 0).toBeGreaterThanOrEqual(1);
    expect(first.count).toBe(importedBefore); // Kept, not deleted, and not duplicated.
    expect(
      sql(
        db,
        "SELECT count(*) FROM google_calendar_events WHERE status='cancelled' AND cancelled_at IS NOT NULL AND normalized_title IS NOT NULL AND series_id IS NOT NULL",
      ),
    ).toBeGreaterThanOrEqual(1);
    const recurring = sql(db, 'SELECT count(*) FROM google_calendar_events WHERE series_id IS NOT NULL');
    expect(recurring).toBeGreaterThan(0);
    expect(sql(db, "SELECT count(*) FROM google_calendar_series WHERE state='fetched'")).toBeGreaterThan(0);
    Object.assign(evidence, {
      cancelledBeforeImportStored: 0,
      occurrences: first.count,
      cancelled: first.cancelledCount,
      calendars: first.calendars?.length,
      recurring,
      calendarStates: first.calendars?.map((c) => c.state),
      allDay: sql(db, 'SELECT count(*) FROM google_calendar_events WHERE all_day=1'),
    });
    // fix-all-day-calendar-dates: every all-day occurrence is ordered by its date key (UTC midnight of
    // its start date), whatever its calendar's zone, and its derived index copy says so. Counts only.
    const allDayOffKey = sql(
      db,
      'SELECT count(*) FROM google_calendar_events WHERE all_day=1 AND timestamp<>unixepoch(start_date)*1000',
    );
    const allDayIndexUnmarked = sql(
      db,
      `SELECT count(*) FROM google_calendar_events e JOIN rag_documents d ON d.record_id=e.record_id
      WHERE e.all_day=1 AND (d.all_day<>1 OR d.timestamp<>e.timestamp)`,
    );
    // (End dates are stored as Google reported them; one with no end time ends when it starts.)
    expect({ allDayOffKey, allDayIndexUnmarked }).toEqual({ allDayOffKey: 0, allDayIndexUnmarked: 0 });
    Object.assign(evidence, { allDayOffKey, allDayIndexUnmarked });

    // 2. Content lists and opens occurrences from the source tables.
    await page.getByRole('link', { name: 'Content', exact: true }).click();
    await page.getByRole('tab', { name: /^Google Calendar/ }).click();
    await expect(page.getByText(`${first.count.toLocaleString()} stored items`)).toBeVisible();
    await expect(page.getByTestId('calendar-cancelled-count')).toContainText('cancelled occurrences kept');
    await page.locator('.content-browser__row').first().click();
    await expect(page.getByTestId('calendar-when')).toBeVisible();
    await expect(page.locator('.source-event-reader--google .content-detail__header h1')).toBeVisible();
    await expect(page.locator('.source-event-reader--google details.content-inspector__metadata')).not.toHaveAttribute(
      'open',
    );
    await page.getByRole('link', { name: 'Content', exact: true }).click();

    // 3. Relaunch: the catch-up runs and duplicates nothing; nothing we did changed an event.
    await app.close();
    app = await launchServices(dir, {});
    page = await app.firstWindow();
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
      timeout: 15_000,
    });
    await expect
      .poll(async () => (await calendar(page))?.lastSuccess ?? 0, { timeout: 5 * 60_000, intervals: [2000] })
      .toBeGreaterThan(first.lastSuccess ?? 0);
    const distinct = sql(
      db,
      'SELECT count(*) FROM (SELECT DISTINCT account_id,calendar_id,event_id FROM google_calendar_events)',
    );
    expect(distinct).toBe(sql(db, 'SELECT count(*) FROM google_calendar_events'));
    evidence.revisedByCatchUp = sql(
      db,
      "SELECT count(*) FROM source_records r JOIN source_accounts a ON a.id=r.account_id WHERE a.source='google-calendar' AND r.revision>1",
    );

    // 4. Keep-Disconnect from the Calendar row stops both; relaunch does not resume; data stays.
    const kept = await page.evaluate(
      (id) =>
        (window as unknown as { brief: Brief }).brief.disconnectConnector('google-calendar', {
          retention: 'keep',
          accountId: id,
        }),
      first.accountId!,
    );
    expect(kept.status).toBe('not-connected');
    expect((await status(page, 'gmail'))?.status).toBe('not-connected');
    await app.close();
    app = await launchServices(dir, {});
    page = await app.firstWindow();
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
      timeout: 15_000,
    });
    expect(await calendar(page)).toMatchObject({ enabled: false, count: first.count });
    expect((await status(page, 'google-calendar'))?.status).toBe('not-connected');

    // 5. Reconnect from the Calendar row (second consent): identities are kept.
    console.log('[qa-real-google-calendar] Complete the Google consent again (Reconnect)…');
    const again = await page.evaluate(
      (k) => (window as unknown as { brief: Brief }).brief.connectConnector('google-calendar', { accountKey: k }),
      key,
    );
    expect(again.status, again.error ?? '').toBe('connected');
    await expect.poll(async () => (await calendar(page))?.enabled, { timeout: 60_000 }).toBe(true);
    await expect
      .poll(async () => (await status(page, 'google-calendar'))?.status, { timeout: 5 * 60_000 })
      .toBe('connected');
    expect(
      sql(db, 'SELECT count(*) FROM (SELECT DISTINCT account_id,calendar_id,event_id FROM google_calendar_events)'),
    ).toBe(sql(db, 'SELECT count(*) FROM google_calendar_events'));

    // 6. Keep again, then delete Google Calendar's retained data alone: Gmail's stays.
    await page.evaluate(
      (id) =>
        (window as unknown as { brief: Brief }).brief.disconnectConnector('gmail', {
          retention: 'keep',
          accountId: id,
        }),
      gmailAccount,
    );
    const gmailRows = sql(db, 'SELECT count(*) FROM gmail_messages');
    const deleted = await page.evaluate(
      (id) => (window as unknown as { brief: Brief }).brief.deleteSourceData('google-calendar', { accountId: id }),
      first.accountId!,
    );
    expect(deleted.cleanup ?? null).toBeNull();
    expect(sql(db, 'SELECT count(*) FROM google_calendar_events')).toBe(0);
    expect(sql(db, 'SELECT count(*) FROM gmail_messages')).toBe(gmailRows);
    evidence.gmailRowsKept = gmailRows > 0;

    // 7. (opt-in) A second Google account beside the first.
    if (accounts.second) {
      const firstKept = sql(db, 'SELECT count(*) FROM gmail_messages');
      console.log('[qa-real-google-calendar] Add Google account: pick a DIFFERENT Google account in the chooser…');
      const added = await page.evaluate(
        (accountKey) =>
          (window as unknown as { brief: Brief }).brief.connectConnector('google-calendar', { accountKey }),
        accounts.second,
      );
      expect(added.error ?? '').toBe('');
      await expect
        .poll(async () => (await status(page, 'google-calendar'))?.accounts?.length ?? 0, { timeout: 60_000 })
        .toBe(2);
      const second = (await status(page, 'google-calendar'))!.accounts!.find((a) => a.key !== key)!;
      await expect
        .poll(
          async () =>
            (
              await brief(page, async (b) =>
                (await b.inspectionSummaries())
                  .filter((s) => s.source === 'google-calendar' && s.accountId !== null)
                  .map((s) => s.phase),
              )
            ).includes('complete'),
          { timeout: 10 * 60_000, intervals: [2000] },
        )
        .toBe(true);
      const secondId = (await status(page, 'google-calendar'))!.accounts!.find((a) => a.key === second.key)!.id;
      expect(sql(db, `SELECT count(*) FROM google_calendar_events WHERE account_id='${secondId}'`)).toBeGreaterThan(0);
      // The first account's retained Gmail is untouched by the second account's sign-in and import.
      expect(sql(db, 'SELECT count(*) FROM gmail_messages')).toBeGreaterThanOrEqual(firstKept);
      const secondGmail = sql(
        db,
        `SELECT count(*) FROM gmail_messages m JOIN source_records r ON r.id=m.record_id JOIN source_accounts a ON a.id=r.account_id WHERE a.account_key<>(SELECT account_key FROM source_accounts WHERE id='${gmailAccount}')`,
      );
      await page.evaluate(
        (id) =>
          (window as unknown as { brief: Brief }).brief.disconnectConnector('google-calendar', {
            retention: 'delete',
            accountId: id,
          }),
        secondId,
      );
      expect(sql(db, `SELECT count(*) FROM google_calendar_events WHERE account_id='${secondId}'`)).toBe(0);
      expect(
        sql(
          db,
          `SELECT count(*) FROM gmail_messages m JOIN source_records r ON r.id=m.record_id WHERE r.account_id='${gmailAccount}'`,
        ),
      ).toBe(gmailRows);
      Object.assign(evidence, {
        secondAccountImported: true,
        secondAccountGmailRows: secondGmail,
        secondAccountDeletedAlone: true,
      });
    }
    console.log(`[qa-real-google-calendar] evidence ${JSON.stringify(evidence)}`);
  } finally {
    await app.close().catch(() => undefined);
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});
