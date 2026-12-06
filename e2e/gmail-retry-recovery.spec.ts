import { expect, test } from '@playwright/test';

import Database from 'better-sqlite3';

import { writeFileSync, unlinkSync } from 'node:fs';

import { join } from 'node:path';

import { launchServices } from './helpers/launchServices';

import { createTestProfile } from './helpers/profileOwnership';

test('a transient Gmail boot failure replaces stale health and automatically recovers with held mail', async () => {
  test.setTimeout(180000);

  const profile = createTestProfile();

  const failureFile = join(profile.root, 'gmail-read-failure');

  let app: Awaited<ReturnType<typeof launchServices>> | undefined;

  const launch = () =>
    launchServices(profile.profileDir, {
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_GMAIL_FIXTURE_READ_FAILURE_FILE: failureFile,
      BRIEF_BACKFILL_IN_PROCESS: '0',
      BRIEF_NOTESTORE_PATH: join(profile.root, 'absent'),
    });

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

  try {
    app = await launch();
    let page = await app.firstWindow();

    await page.waitForFunction(() => !!window.brief);

    await page.evaluate(() => window.brief.connectConnector('gmail'));

    const count = () =>
      page.evaluate(async () => (await window.brief.inspectionSummaries()).find((r) => r.source === 'gmail')?.count);

    await expect.poll(count, { timeout: 30000 }).toBe(6);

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
        { timeout: 30000 },
      )
      .toEqual({ count: 6, pendingBodies: 0, pendingAttachments: 0 });

    await app.close();
    app = undefined;

    const db = new Database(join(profile.profileDir, 'brief.db'));

    let held: unknown[];
    let accounts: unknown[];

    const previousSuccess = health().last_success_at;

    try {
      held = db
        .prepare(
          "SELECT id,revision,payload_hash FROM source_records WHERE account_id IN (SELECT id FROM source_accounts WHERE source='gmail') ORDER BY id",
        )
        .all();

      accounts = db.prepare('SELECT id,source,account_key FROM source_accounts ORDER BY id').all();

      db.prepare(
        "UPDATE source_sync_schedule SET blocked_reason='unavailable',error_code='source-check-failed',next_eligible_at=0 WHERE account_id IN (SELECT id FROM source_accounts WHERE source='gmail')",
      ).run();
    } finally {
      db.close();
    }

    writeFileSync(failureFile, '503');

    app = await launch();
    page = await app.firstWindow();

    await page.waitForFunction(() => !!window.brief);

    await expect
      .poll(
        () =>
          page.evaluate(
            async () =>
              (await window.brief.listConnectorStatus()).find((r) => r.id === 'gmail')?.accounts?.[0]?.message,
          ),
        { timeout: 60000 },
      )
      .toBe('Gmail is temporarily unavailable — imported messages are kept; Brief will retry.');

    const failed = health();

    expect(failed).toMatchObject({
      blocked_reason: null,
      error_code: 'gmail-unavailable',
      failure_count: 1,
      last_success_at: previousSuccess,
    });

    expect(failed.next_eligible_at).toBeGreaterThan(failed.last_attempt_at);

    unlinkSync(failureFile);

    await expect.poll(() => health().last_success_at, { timeout: 60000 }).toBeGreaterThan(previousSuccess);

    expect(health()).toMatchObject({ blocked_reason: null, error_code: null, failure_count: 0 });

    expect(await count()).toBe(6);

    const after = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });

    try {
      expect(
        after
          .prepare(
            "SELECT id,revision,payload_hash FROM source_records WHERE account_id IN (SELECT id FROM source_accounts WHERE source='gmail') ORDER BY id",
          )
          .all(),
      ).toEqual(held);

      expect(after.prepare('SELECT id,source,account_key FROM source_accounts ORDER BY id').all()).toEqual(accounts);
    } finally {
      after.close();
    }
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
