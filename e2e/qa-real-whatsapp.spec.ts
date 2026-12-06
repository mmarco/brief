/**
 * Opt-in real-account check for the WhatsApp source (add-whatsapp-source
 * task 8.2). Runs only with BRIEF_WHATSAPP_QA=1, and needs a person at the Mac
 * to scan the linking code with their phone.
 *
 *   npm run build:test && BRIEF_WHATSAPP_QA=1 npx playwright test e2e/qa-real-whatsapp.spec.ts
 *   With BRIEF_SOURCE_OBSERVATION_DIR=/path/empty-dir, the run pauses after
 *   first import and download at changed.ready. Mute an existing chat and star
 *   one exact message on the phone, then create changed. Restore both and
 *   create restored when restored.ready appears. Each marker awaits the next
 *   read-only WhatsApp check before Disconnect.
 *
 * An isolated temp profile under stock Electron from this checkout (wacli
 * needs no macOS privacy grant, so the shared dev bundle is not involved and
 * no grant can be lost). It links the phone through the Settings dialog with a
 * 3-month window, waits for the first import and the FIRST media download
 * (never the whole media history), then Disconnects with Delete at once: the device must leave the
 * phone's Linked devices and the helper store must be gone. The profile is
 * deleted at the end.
 *
 * Nothing here prints message text, names, numbers, chat names or file names:
 * only counts, timings and booleans are logged (and written to
 * BRIEF_WHATSAPP_QA_RESULT when set).
 */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';
import { observeSourceChanges } from './helpers/sourceChangeObservation';
import { whatsappPreferenceObservation } from './helpers/providerPreferenceObservation';

const ENABLED = process.env.BRIEF_WHATSAPP_QA === '1';

test.describe('WhatsApp against a real account', () => {
  test.skip(!ENABLED, 'Opt-in: set BRIEF_WHATSAPP_QA=1 and be ready to scan the code with your phone');
  test.skip(process.platform !== 'darwin', 'macOS only');

  test('link, 3-month import, first download, Disconnect with Delete', async () => {
    test.setTimeout((process.env.BRIEF_SOURCE_OBSERVATION_DIR ? 65 : 45) * 60_000);
    const dir = mkdtempSync(join(tmpdir(), 'brief-whatsapp-qa-'));
    writeFileSync(join(dir, '.brief-attention-qa-owned'), 'improve-attention-rules\n', { mode: 0o600 });
    const started = Date.now();
    const result: Record<string, unknown> = {};
    let completed = false;
    const q = <T>(sql: string, ...args: unknown[]): T => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return db.prepare(sql).get(...args) as T;
      } finally {
        db.close();
      }
    };
    const n = (sql: string, ...args: unknown[]): number => q<{ n: number }>(sql, ...args).n;
    const stores = (): string[] => {
      const root = join(dir, 'whatsapp', 'stores');
      return existsSync(root) ? readdirSync(root) : [];
    };
    let app: ElectronApplication | undefined;
    try {
      app = await electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        timeout: 60_000,
        env: { ...process.env, BRIEF_NOTESTORE_PATH: join(dir, 'absent') },
      });
      const page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await openSettings(page, 'whatsapp');
      await page.getByTestId('whatsapp-backfill-days').selectOption('90');
      await page.getByTestId('add-whatsapp-account').click();
      const dialog = page.getByTestId('whatsapp-pair-dialog');
      await expect(dialog.getByTestId('whatsapp-qr')).toBeVisible({ timeout: 60_000 });
      console.log(
        "[qa-whatsapp] SCAN NOW: WhatsApp on your phone → Settings → Linked devices → Link a device, then scan the code in Brief's window.",
      );
      // The scan within 3.5 minutes; then WhatsApp's first history sync, which Brief caps at 10.
      await expect(dialog.getByTestId('whatsapp-connected')).toBeVisible({ timeout: 3.5 * 60_000 });
      result.scannedAfterMs = Date.now() - started;
      // The dialog may be closed after the scan (it says so): read the link from the account itself.
      await expect
        .poll(() => n("SELECT count(*) n FROM source_accounts WHERE source='whatsapp'"), {
          timeout: 12 * 60_000,
          intervals: [5_000],
        })
        .toBe(1);
      result.linkedAfterMs = Date.now() - started;

      const summary = () =>
        page.evaluate(async () =>
          (await window.brief.inspectionSummaries()).find((s) => s.source === 'whatsapp' && s.accountId),
        );
      await expect
        .poll(async () => (await summary())?.phase, { timeout: 20 * 60_000, intervals: [5_000] })
        .toBe('complete');
      result.firstImportMs = Date.now() - started;
      const account = (await summary())!.accountId!;
      // Media downloads run beside older history. Stop at the FIRST downloaded file: this run
      // proves downloading works, it must not fetch the account's whole media history.
      await expect
        .poll(
          async () => {
            const s = await summary();
            return (s?.storedAttachments ?? 0) > 0 || (s?.pendingAttachments ?? 0) === 0;
          },
          { timeout: 5 * 60_000, intervals: [2_000] },
        )
        .toBe(true);
      result.firstDownloadMs = Date.now() - started;
      const s = (await summary())!;
      Object.assign(result, {
        messages: s.count,
        storedMedia: s.storedAttachments,
        pendingMedia: s.pendingAttachments,
        unavailableMedia: s.unavailableAttachments,
        failedMedia: s.failedAttachments,
        history: s.history,
        directChats: n("SELECT count(*) n FROM whatsapp_chats WHERE account_id=? AND kind='direct'", account),
        groupChats: n("SELECT count(*) n FROM whatsapp_chats WHERE account_id=? AND kind='group'", account),
        deleted: n('SELECT count(*) n FROM whatsapp_messages WHERE account_id=? AND deleted_at IS NOT NULL', account),
        edited: n('SELECT count(*) n FROM whatsapp_messages WHERE account_id=? AND edited_at IS NOT NULL', account),
        failedBodies: n(
          "SELECT count(*) n FROM whatsapp_messages WHERE account_id=? AND body_status='failed'",
          account,
        ),
        reactions: n(
          'SELECT count(*) n FROM whatsapp_reactions r JOIN whatsapp_messages m ON m.record_id=r.record_id WHERE m.account_id=?',
          account,
        ),
        lidParties: n(
          "SELECT count(DISTINCT p.value) n FROM whatsapp_message_participants p JOIN whatsapp_messages m ON m.record_id=p.record_id WHERE m.account_id=? AND p.kind='handle'",
          account,
        ),
        phoneParties: n(
          "SELECT count(DISTINCT p.value) n FROM whatsapp_message_participants p JOIN whatsapp_messages m ON m.record_id=p.record_id WHERE m.account_id=? AND p.kind='phone' AND p.is_self=0",
          account,
        ),
        contacts: n('SELECT count(*) n FROM contacts'),
      });
      expect(s.count).toBeGreaterThan(0);
      // Deleted messages carry no text anywhere Brief stores it.
      expect(
        n(
          "SELECT count(*) n FROM whatsapp_messages WHERE deleted_at IS NOT NULL AND (body<>'' OR normalized_body<>'')",
        ),
      ).toBe(0);
      expect(stores()).toHaveLength(1);

      // Opt-in live preference observation: the user changes then restores a
      // native chat mute and an exact message star. Connected WhatsApp checks
      // run automatically every five minutes; wait for a committed check.
      if (process.env.BRIEF_SOURCE_OBSERVATION_DIR) {
        const read = whatsappPreferenceObservation(join(dir, 'brief.db'), account);
        const sync = () =>
          page.evaluate(
            async (id) =>
              (await window.brief.listSourceSyncStatus()).find(
                (row) => row.source === 'whatsapp' && row.accountId === id,
              ),
            account,
          );
        await observeSourceChanges(read, async () => {
          const lastSuccess = (await sync())?.lastSuccessAt ?? 0;
          await expect
            .poll(async () => (await sync())?.lastSuccessAt ?? 0, { timeout: 10 * 60_000, intervals: [5_000] })
            .toBeGreaterThan(lastSuccess);
        });
        result.preferenceChangeRestored = true;
      }

      await page.evaluate(
        (id) => window.brief.disconnectConnector('whatsapp', { retention: 'delete', accountId: id }),
        account,
      );
      await expect.poll(() => n('SELECT count(*) n FROM whatsapp_messages'), { timeout: 5 * 60_000 }).toBe(0);
      expect(stores()).toEqual([]);
      const statuses = await page.evaluate(() => window.brief.listConnectorStatus());
      result.unlinkConfirmed = !statuses.find((x) => x.id === 'whatsapp')?.accounts?.some((a) => a.message);
      result.totalMs = Date.now() - started;
      console.log('[qa-whatsapp] result', JSON.stringify(result));
      if (process.env.BRIEF_WHATSAPP_QA_RESULT)
        writeFileSync(process.env.BRIEF_WHATSAPP_QA_RESULT, JSON.stringify(result, null, 2));
      console.log('[qa-whatsapp] Check your phone: Brief should no longer be listed under Linked devices.');
      completed = true;
    } finally {
      await app?.close();
      if (!completed && process.env.BRIEF_SOURCE_OBSERVATION_DIR) {
        // Human checkpoints can outlive this run. Keep its explicitly owned
        // profile and linked device so the same baseline can be resumed.
        // Successful completion still unlinks through Delete Disconnect above.
        console.log(`[qa-whatsapp] interrupted observation; owned profile retained at ${dir}`);
        console.log('[qa-whatsapp] The test device remains linked until validation cleanup.');
      } else {
        // Never leave a device linked on the phone: unlink every store this run made.
        for (const store of stores()) {
          const out = spawnSync(
            join(process.cwd(), 'resources', 'wacli', 'wacli'),
            ['--store', join(dir, 'whatsapp', 'stores', store), '--json', '--timeout', '20s', 'auth', 'logout'],
            {
              env: { PATH: '/usr/bin:/bin', HOME: join(dir, 'whatsapp', 'stores', store, '.home') },
              encoding: 'utf8',
              timeout: 30_000,
            },
          );
          console.log(
            `[qa-whatsapp] cleanup unlink ${out.status === 0 ? 'confirmed' : 'not confirmed: remove Brief from Linked devices on the phone'}`,
          );
        }
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});
