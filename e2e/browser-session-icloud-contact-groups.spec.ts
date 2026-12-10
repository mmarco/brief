/**
 * iCloud contact groups through the browser session in fixture mode. `BRIEF_CONTACTS_FIXTURE=groups` serves the
 * fixture iCloud Contacts with 2 contact groups: "UAT Family" (Sam and Jo Park) and "UAT Work" (Anna and a member id
 * that matches no card). The Apple Contacts run imports them as read-only Apple groups with their members, as the
 * removed local reader did. A group removed at iCloud leaves Brief at the next run, through the change set.
 *
 * Stock Electron on a temporary profile. Apple Calendar has no fixture (D10): the spec holds its check back and does
 * the user's Check again, as `apple-notes-source-content.spec.ts` does.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { connectAppleFixture } from './helpers/appleBrowserFixture';

const CHECK_MS = 180_000;

interface ContactsControl {
  __briefBrowserFixture: { icloud: { contacts: { removeGroup(id: string): void } } };
}

type Imported = { name: string; source: string | null; memberCount: number; unresolvedCount: number | null };

test('iCloud contact groups arrive with their members, and a group removed at iCloud leaves Brief', async () => {
  test.setTimeout(420_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-icloud-groups-'));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: { ...process.env, BRIEF_CONTACTS_FIXTURE: 'groups', BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1' },
    });
    const running = app;
    const page: Page = await running.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const state = await connectAppleFixture(running, page, dir, 'apple-contacts');
    expect(state.status, state.error).toBe('connected');

    const imported = (): Promise<Imported[]> =>
      page.evaluate(async () =>
        (await window.brief.listContactGroups()).groups
          .filter((g) => g.origin === 'imported')
          .map((g) => {
            const i = g as typeof g & { source?: string; unresolvedCount?: number };
            return {
              name: g.name,
              source: i.source ?? null,
              memberCount: g.memberCount,
              unresolvedCount: i.unresolvedCount ?? null,
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
    /** Holds the Calendar check back, makes the Contacts check due, does Check again and wakes the scheduler. */
    const runContacts = async (): Promise<void> => {
      const db = new Database(join(dir, 'brief.db'));
      let contacts: string | undefined;
      try {
        const account = (source: string) =>
          db.prepare('SELECT id FROM source_accounts WHERE source=?').pluck().get(source) as string | undefined;
        contacts = account('apple-contacts');
        // A block of its own cause, which Check again does not lift (see `holdAppleCalendarBack`).
        db.prepare(
          "UPDATE source_sync_schedule SET blocked_reason='unavailable',error_code='held-by-test',next_eligible_at=? WHERE account_id=?",
        ).run(Date.now() + 86_400_000, account('apple-calendar') ?? '');
        db.prepare(
          'UPDATE source_sync_schedule SET next_eligible_at=0,failure_count=0,error_code=NULL,blocked_reason=NULL WHERE account_id=?',
        ).run(contacts ?? '');
      } finally {
        db.close();
      }
      if (contacts) await page.evaluate((id) => window.brief.checkBrowserAccount('apple-contacts', id), contacts);
      await running.evaluate(({ powerMonitor }) => {
        powerMonitor.emit('suspend');
        powerMonitor.emit('resume');
      });
    };

    // Both groups arrive, from Apple Contacts, with their resolved members counted and the unmatched member disclosed.
    await expect
      .poll(
        async () => {
          const groups = await imported();
          if (groups.length === 0) await runContacts();
          return groups;
        },
        { timeout: CHECK_MS, intervals: [10_000] },
      )
      .toEqual([
        { name: 'UAT Family', source: 'apple-contacts', memberCount: 2, unresolvedCount: 0 },
        { name: 'UAT Work', source: 'apple-contacts', memberCount: 1, unresolvedCount: 1 },
      ]);
    const family = await page.evaluate(
      async () => (await window.brief.listContactGroups()).groups.find((g) => g.name === 'UAT Family')!.id,
    );
    expect(
      await page.evaluate(
        async (group) =>
          (await window.brief.listContactsPage({ limit: 50, filter: 'all', group })).items
            .map((c) => c.displayName)
            .sort(),
        family,
      ),
    ).toEqual(['Jo Park', 'Sam Park']);

    // "UAT Work" is removed at iCloud: the next run's change set names it, and only it leaves.
    await running.evaluate((_electron) =>
      (globalThis as unknown as ContactsControl).__briefBrowserFixture.icloud.contacts.removeGroup(
        'FIXTURE-GROUP-WORK',
      ),
    );
    await expect
      .poll(
        async () => {
          const names = (await imported()).map((g) => g.name);
          if (names.includes('UAT Work')) await runContacts();
          return names;
        },
        { timeout: CHECK_MS, intervals: [10_000] },
      )
      .toEqual(['UAT Family']);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
