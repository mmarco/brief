/** WS-09: account retention over seeded, offline, owned source versions. */
import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { cpSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';
import { createTestProfile } from './helpers/profileOwnership';
import { retentionAcceptanceEnv, seedOwnedRetentionLab } from './helpers/retentionAcceptance';

/** Stock Electron on macOS and Linux; the Windows launcher on Windows. */
const launch = (dir: string, env: NodeJS.ProcessEnv) =>
  process.platform === 'win32'
    ? launchServices(dir, env)
    : electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        // retentionAcceptanceEnv clears inherited BRIEF_* names with undefined; Electron gets the set names only.
        env: Object.fromEntries(
          Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
        timeout: 30_000,
      });

for (const lifecycle of ['current', 'deleted-at-source', 'access-lost'] as const) {
  test(`Drive ${lifecycle}: Keep/restart retains read text and Delete purges only its account`, async () => {
    test.setTimeout(120_000);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-ws09-')));
    const profile = createTestProfile();
    let app: Awaited<ReturnType<typeof launch>> | undefined;
    try {
      const lab = await seedOwnedRetentionLab(root, 'drive-versions');
      // Transfer the closed synthetic DB into the launcher's existing ownership protocol.
      cpSync(lab.profileDir, profile.profileDir, { recursive: true });
      const dbPath = join(profile.profileDir, 'brief.db');
      const [a, b] = lab.records;
      if (lifecycle !== 'current') {
        const db = new Database(dbPath);
        try {
          db.transaction(() => {
            db.prepare('UPDATE source_record_lifecycle SET state=?,epoch=epoch+1 WHERE record_id=?').run(
              lifecycle,
              a!.recordId,
            );
            // Both retained states tombstone the registry through the source's owner.
            db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(a!.recordId);
            if (lifecycle === 'access-lost')
              db.prepare('UPDATE google_drive_files SET owned_by_me=0 WHERE record_id=?').run(a!.recordId);
          })();
        } finally {
          db.close();
        }
      }
      const account = lab.accounts[0]!;
      const read = (sql: string, id?: string): number => {
        const db = new Database(dbPath, { readonly: true });
        try {
          return db
            .prepare(sql)
            .pluck()
            .get(...(id ? [id] : [])) as number;
        } finally {
          db.close();
        }
      };
      const open = async (): Promise<Page> => {
        app = await launch(profile.profileDir, retentionAcceptanceEnv(lab));
        const page = await app.firstWindow();
        await page.waitForFunction(() => Boolean(window.brief));
        return page;
      };
      let page = await open();
      // Provider accounts are disabled and have no credentials. Rebuild reads held records only.
      await page.evaluate(() => window.brief.sourceSearchRebuild());
      const hits = () =>
        page.evaluate(async () =>
          ((await window.brief.search('ws09-version-b', { group: 'drive' })).sourceHits ?? []).map(
            (hit) => hit.recordId,
          ),
        );
      await expect.poll(hits, { timeout: 30_000 }).toContain(b!.recordId);
      if (lifecycle === 'access-lost') await expect.poll(hits).not.toContain(a!.recordId);
      else await expect.poll(hits).toContain(a!.recordId);
      await page.evaluate((id) => {
        location.hash = `/content/${id}`;
      }, a!.recordId);
      await expect(page.getByRole('heading', { name: 'WS09 A', exact: true })).toBeVisible();
      expect(
        read(
          "SELECT count(*) FROM google_drive_files WHERE record_id=? AND read_body LIKE '%ws09-version-b%'",
          a!.recordId,
        ),
      ).toBe(1);
      const kept = await page.evaluate(
        (accountId) => window.brief.disconnectConnector('google-drive', { retention: 'keep', accountId }),
        account.accountId,
      );
      expect(kept.status, kept.error).toBe('not-connected');
      await app!.close();
      app = undefined;
      page = await open();
      if (lifecycle === 'access-lost') await expect.poll(hits).not.toContain(a!.recordId);
      else await expect.poll(hits, { timeout: 30_000 }).toContain(a!.recordId);
      await expect.poll(hits, { timeout: 30_000 }).toContain(b!.recordId);
      expect(read('SELECT count(*) FROM source_record_versions WHERE record_id=?', a!.recordId)).toBe(2);
      await page.evaluate((id) => {
        location.hash = `/content/${id}`;
      }, a!.recordId);
      await expect(page.getByRole('heading', { name: 'WS09 A', exact: true })).toBeVisible();
      expect(
        read(
          "SELECT count(*) FROM google_drive_files WHERE record_id=? AND read_body LIKE '%ws09-version-b%'",
          a!.recordId,
        ),
      ).toBe(1);
      const deleted = await page.evaluate(
        (accountId) => window.brief.deleteSourceData('google-drive', { accountId }),
        account.accountId,
      );
      expect(deleted.status, deleted.error).toBe('not-connected');
      await expect
        .poll(() => read('SELECT count(*) FROM source_record_versions WHERE record_id=?', a!.recordId), {
          timeout: 30_000,
        })
        .toBe(0);
      expect(read('SELECT count(*) FROM source_record_versions WHERE record_id=?', b!.recordId)).toBe(2);
      await expect.poll(hits, { timeout: 30_000 }).not.toContain(a!.recordId);
      await expect.poll(hits, { timeout: 30_000 }).toContain(b!.recordId);
      await page.evaluate((id) => {
        location.hash = `/content/${id}`;
      }, b!.recordId);
      await expect(page.getByRole('heading', { name: 'WS09 B', exact: true })).toBeVisible();
    } finally {
      await app?.close();
      profile.cleanup();
      rmSync(root, { recursive: true, force: true });
    }
  });
}
