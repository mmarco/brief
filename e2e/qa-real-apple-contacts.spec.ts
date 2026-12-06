/** Opt-in read-only Contacts.framework smoke. Isolated Brief profile; aggregate assertions only. */
import { test, expect } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { contactGroupObservation, observeSourceChanges } from './helpers/sourceChangeObservation';

test('real Apple Contacts source smoke uses an isolated Brief profile', async () => {
  test.skip(process.env.BRIEF_CONTACTS_QA !== '1', 'opt-in real Contacts read');
  test.setTimeout(process.env.BRIEF_SOURCE_OBSERVATION_DIR ? 40 * 60_000 : 120_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-real-contacts-'));
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(dir, { BRIEF_CONTACTS_FIXTURE: '' });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const first = await page.evaluate(() => window.brief.connectConnector('apple-contacts'));
    if (first.status !== 'connected') {
      console.log(`[real-contacts] import unavailable: ${first.status}`);
      test.skip(true, 'Contacts permission or binding unavailable');
    }
    const path = join(dir, 'brief.db');
    const db = new Database(path);
    try {
      const before = db.prepare('SELECT count(*) n FROM apple_contacts_cards').get() as { n: number };
      expect(before.n).toBeGreaterThan(0);
      const groupCoverage = db.prepare('SELECT complete FROM contact_imported_group_state').all();
      expect(groupCoverage).toEqual([{ complete: 1 }]);
      const groupsBefore = db.prepare('SELECT count(*) n FROM contact_imported_groups').get() as { n: number };
      const membersBefore = db.prepare('SELECT count(*) n FROM contact_imported_group_members').get() as { n: number };
      expect(
        db.prepare('SELECT count(*) n FROM contact_imported_groups WHERE complete<>1 OR member_total IS NULL').get(),
      ).toEqual({ n: 0 });
      const identityBefore = db
        .prepare("SELECT count(*) n FROM source_records WHERE kind='apple-contacts' AND state='live'")
        .get() as { n: number };
      const keysBefore = db
        .prepare("SELECT native_key,id FROM source_records WHERE kind='apple-contacts' AND state='live'")
        .all() as { native_key: string; id: string }[];
      const account = db.prepare("SELECT id FROM source_accounts WHERE source='apple-contacts'").get() as {
        id: string;
      };
      await observeSourceChanges(
        () => contactGroupObservation(path, account.id, false),
        async () => {
          expect((await page.evaluate(() => window.brief.connectConnector('apple-contacts'))).status).toBe('connected');
        },
      );
      expect((await page.evaluate(() => window.brief.connectConnector('apple-contacts'))).status).toBe('connected');
      const after = db.prepare('SELECT count(*) n FROM apple_contacts_cards').get() as { n: number };
      const identityAfter = db
        .prepare("SELECT count(*) n FROM source_records WHERE kind='apple-contacts' AND state='live'")
        .get() as { n: number };
      const keysAfter = new Map(
        (
          db.prepare("SELECT native_key,id FROM source_records WHERE kind='apple-contacts' AND state='live'").all() as {
            native_key: string;
            id: string;
          }[]
        ).map((row) => [row.native_key, row.id]),
      );
      for (const row of keysBefore)
        if (keysAfter.has(row.native_key)) expect(keysAfter.get(row.native_key)).toBe(row.id);
      expect(identityAfter.n).toBe(after.n);
      expect(after.n).toBeGreaterThan(0);
      const disconnected = await page.evaluate(() =>
        window.brief.disconnectConnector('apple-contacts', { retention: 'delete' }),
      );
      expect(disconnected.status).toBe('not-connected');
      expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 0 });
      expect(db.prepare('SELECT count(*) n FROM contact_imported_groups').get()).toEqual({ n: 0 });
      expect(db.prepare('SELECT count(*) n FROM contact_imported_group_members').get()).toEqual({ n: 0 });
      console.log(
        `[real-contacts] first=${before.n} second=${after.n} stableCount=${identityBefore.n === identityAfter.n} groups=${groupsBefore.n} memberships=${membersBefore.n}`,
      );
    } finally {
      db.close();
    }
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
