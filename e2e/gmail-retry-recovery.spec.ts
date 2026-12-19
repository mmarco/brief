/**
 * A transient Gmail failure after a restart (add-browser-session-sources task 17.1): Gmail goes through the browser
 * session and the fixture Gmail web app. A new start has no signed-in fixture session, so the user reconnects. While
 * the fixture Gmail answers 503 (`__briefBrowserFixture.gmail.setFailure`), the reconnect's read fails; when Gmail
 * answers again, Brief recovers on its own and keeps every held record. `BRIEF_GMAIL_FIXTURE_STATE` keeps the fixture
 * mailbox through the restart, so the held records do not change.
 */
import { _electron as electron, expect, test, type Page } from '@playwright/test';

import Database from 'better-sqlite3';

import { realpathSync } from 'node:fs';

import { join } from 'node:path';

import { signInInWindow } from './helpers/browserSessionWindow';
import { connectGoogleFixture, GOOGLE_FIXTURE_EMAIL } from './helpers/googleBrowserFixture';
import { launchServices } from './helpers/launchServices';
import { openSettings } from './helpers/settings';

import { createTestProfile } from './helpers/profileOwnership';

type FixtureApp = { evaluate: Awaited<ReturnType<typeof launchServices>>['evaluate'] };

/** Every later fixture Gmail data call answers `status`, until null. */
const setGmailFailure = (app: FixtureApp, status: number | null) =>
  app.evaluate(
    (_electron, s) =>
      (
        globalThis as unknown as { __briefBrowserFixture: { gmail: { setFailure(status: number | null): void } } }
      ).__briefBrowserFixture.gmail.setFailure(s),
    status,
  );

const BAD_MAIL = ['18c0000000000001', '18c0000000000002', '18c0000000000003', '18c0000000000004'];

/** A form fault of 4 distinct fixture messages; null lets the next source read succeed. */
const setGmailFormFaults = (app: FixtureApp, fault: 'list-entry' | null) =>
  app.evaluate(
    (_electron, { ids, next }) => {
      const fixture = (
        globalThis as unknown as {
          __briefBrowserFixture: { gmail: { setMessageFault(id: string, fault: 'list-entry' | null): void } };
        }
      ).__briefBrowserFixture.gmail;
      for (const id of ids) fixture.setMessageFault(id, next);
    },
    { ids: BAD_MAIL, next: fault },
  );

test('one changed Gmail reader pauses only Gmail and Check again resumes its held mail', async () => {
  test.setTimeout(240_000);
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile.profileDir}`],
      env: { ...process.env, BRIEF_GMAIL_FIXTURE: '1', BRIEF_BACKFILL_IN_PROCESS: '0' },
      timeout: 30_000,
    });
    const running = app;
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await connectGoogleFixture(running, page, profile.profileDir, GOOGLE_FIXTURE_EMAIL, {
      beforeSignIn: () => setGmailFormFaults(running, 'list-entry'),
    });

    const health = () => {
      const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });
      try {
        return db
          .prepare(
            "SELECT a.source, a.id, s.error_code, s.recovery_operation, s.last_success_at FROM source_accounts a JOIN source_sync_schedule s ON s.account_id=a.id WHERE a.source IN ('gmail','google-calendar','google-contacts','google-drive') ORDER BY a.source",
          )
          .all() as Array<{
          source: string;
          id: string;
          error_code: string | null;
          recovery_operation: string | null;
          last_success_at: number | null;
        }>;
      } finally {
        db.close();
      }
    };
    const row = (source: string) => health().find((item) => item.source === source);
    await expect.poll(() => row('gmail')?.error_code, { timeout: 90_000 }).toBe('source-needs-update');
    expect(row('gmail')?.recovery_operation).toBe('items.message');
    for (const source of ['google-calendar', 'google-contacts', 'google-drive'])
      await expect.poll(() => row(source)?.last_success_at, { timeout: 90_000 }).toBeGreaterThan(0);

    // Recreate the previous build's stored stop in this fixture while its verified session is still available.
    const accountId = row('gmail')!.id;
    const legacy = new Database(join(profile.profileDir, 'brief.db'));
    try {
      legacy.transaction(() => {
        legacy
          .prepare("UPDATE browser_accounts SET state='needs-update' WHERE provider='google' AND account_key=?")
          .run(GOOGLE_FIXTURE_EMAIL);
        legacy
          .prepare(
            "UPDATE source_sync_schedule SET error_code='needs-update',blocked_reason='unavailable',recovery_operation=NULL WHERE account_id=?",
          )
          .run(accountId);
        legacy
          .prepare(
            "UPDATE source_sync_schedule SET error_code='sign-in-needed',blocked_reason='reconnect-required' WHERE account_id=?",
          )
          .run(row('google-calendar')!.id);
      })();
    } finally {
      legacy.close();
    }
    expect(await page.evaluate((id) => window.brief.checkBrowserAccount('gmail', id), accountId)).toBe('connected');
    expect(row('gmail')?.error_code).toBe('source-needs-update');
    expect(row('google-calendar')?.error_code).toBeNull();

    await openSettings(page, 'google');
    await expect(page.getByTestId(`google-account-${GOOGLE_FIXTURE_EMAIL}-status`)).toContainText('Connected');
    const gmail = page.getByTestId(`account-gmail-${GOOGLE_FIXTURE_EMAIL}`);
    await expect(gmail.getByTestId(`account-gmail-${GOOGLE_FIXTURE_EMAIL}-status`)).toHaveText('Import paused');
    await setGmailFormFaults(running, null);
    await gmail.getByRole('button', { name: 'Check Gmail again' }).click();
    await expect.poll(() => row('gmail')?.error_code, { timeout: 90_000 }).toBeNull();
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.inspectionSummaries()).find((item) => item.source === 'gmail')?.count,
          ),
        { timeout: 60_000 },
      )
      .toBe(4);
    const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });
    try {
      expect(
        db.prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'").pluck().get(accountId),
      ).toBe(4);
    } finally {
      db.close();
    }
  } finally {
    await app?.close();
    profile.cleanup();
  }
});

test('a transient Gmail failure replaces stale health and automatically recovers with held mail', async () => {
  test.setTimeout(240000);

  const profile = createTestProfile();

  const env = {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_GMAIL_FIXTURE_STATE: join(profile.root, 'gmail-fixture-state.json'),
    BRIEF_BACKFILL_IN_PROCESS: '0',
  };

  /** Stock Electron on macOS and Linux; the Windows launcher on Windows. */
  const launch = async () =>
    process.platform === 'win32'
      ? launchServices(profile.profileDir, env)
      : electron.launch({
          args: ['.', `--user-data-dir=${profile.profileDir}`],
          env: { ...process.env, ...env },
          timeout: 30000,
        });

  let app: Awaited<ReturnType<typeof launch>> | undefined;

  const health = () => {
    const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });
    try {
      return db
        .prepare(
          "SELECT h.* FROM source_sync_schedule h JOIN source_accounts a ON a.id=h.account_id WHERE a.source='gmail'",
        )
        .get() as {
        blocked_reason: string | null;
        error_code: string | null;
        last_success_at: number;
        last_attempt_at: number;
        next_eligible_at: number;
        failure_count: number;
      };
    } finally {
      db.close();
    }
  };

  const heldRecords = (db: Database.Database) =>
    db
      .prepare(
        "SELECT id,revision,payload_hash FROM source_records WHERE account_id IN (SELECT id FROM source_accounts WHERE source='gmail') ORDER BY id",
      )
      .all();

  try {
    app = await launch();
    let page: Page = await app.firstWindow();

    await page.waitForFunction(() => !!window.brief);

    await connectGoogleFixture(app, page, profile.profileDir);

    const count = () =>
      page.evaluate(async () => (await window.brief.inspectionSummaries()).find((r) => r.source === 'gmail')?.count);

    // The fixture mailbox: 4 messages.
    await expect.poll(count, { timeout: 60000 }).toBe(4);

    await expect.poll(() => health()?.last_success_at, { timeout: 15000 }).toBeGreaterThan(0);

    // Metadata success starts deferred body/file work; freeze only the settled corpus.
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const summary = (await window.brief.inspectionSummaries()).find((row) => row.source === 'gmail');
            return {
              count: summary?.count,
              pendingBodies: summary?.pendingBodies,
              pendingAttachments: summary?.pendingAttachments,
            };
          }),
        { timeout: 60000 },
      )
      .toEqual({ count: 4, pendingBodies: 0, pendingAttachments: 0 });

    await app.close();
    app = undefined;

    const db = new Database(join(profile.profileDir, 'brief.db'));

    let held: unknown[];
    let accounts: unknown[];

    const previousSuccess = health().last_success_at;

    try {
      held = heldRecords(db);

      accounts = db.prepare('SELECT id,source,account_key FROM source_accounts ORDER BY id').all();

      db.prepare(
        "UPDATE source_sync_schedule SET blocked_reason='unavailable',error_code='source-check-failed',next_eligible_at=0 WHERE account_id IN (SELECT id FROM source_accounts WHERE source='gmail')",
      ).run();
    } finally {
      db.close();
    }

    app = await launch();
    const relaunched = app;
    page = await relaunched.firstWindow();

    await page.waitForFunction(() => !!window.brief);

    // A new start has no signed-in fixture session. Gmail is out of reach while the user reconnects.
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.listConnectorStatus()).find((r) => r.id === 'gmail')?.accounts?.[0]?.state,
          ),
        { timeout: 60000 },
      )
      .toBe('sign-in-needed');
    await setGmailFailure(relaunched, 503);
    const reconnected = page.evaluate(
      (key) => window.brief.connectConnector('gmail', { accountKey: key }),
      GOOGLE_FIXTURE_EMAIL,
    );
    await signInInWindow(realpathSync(profile.profileDir), () =>
      relaunched.evaluate(
        (_electron, email) =>
          (
            globalThis as unknown as {
              __briefBrowserFixture: { complete(provider: string, who: { email: string; name?: string }): void };
            }
          ).__briefBrowserFixture.complete('google', { email, name: 'Fixture User' }),
        GOOGLE_FIXTURE_EMAIL,
      ),
    );
    await reconnected;

    // The read fails: the account is interrupted, the stale block is gone, and a retry is due.
    await expect
      .poll(
        () =>
          page.evaluate(
            async () => (await window.brief.listConnectorStatus()).find((r) => r.id === 'gmail')?.accounts?.[0]?.state,
          ),
        { timeout: 60000 },
      )
      .toBe('interrupted');

    const failed = health();

    expect(failed).toMatchObject({
      blocked_reason: null,
      error_code: 'source-check-failed',
      last_success_at: previousSuccess,
    });

    expect(failed.failure_count).toBeGreaterThanOrEqual(1);

    expect(failed.next_eligible_at).toBeGreaterThan(failed.last_attempt_at);

    // Gmail answers again: the scheduled retry reads it without the user.
    await setGmailFailure(relaunched, null);

    await expect.poll(() => health().last_success_at, { timeout: 120000 }).toBeGreaterThan(previousSuccess);

    expect(health()).toMatchObject({ blocked_reason: null, error_code: null, failure_count: 0 });

    expect(await count()).toBe(4);

    const after = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });

    try {
      expect(heldRecords(after)).toEqual(held);

      expect(after.prepare('SELECT id,source,account_key FROM source_accounts ORDER BY id').all()).toEqual(accounts);
    } finally {
      after.close();
    }
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
