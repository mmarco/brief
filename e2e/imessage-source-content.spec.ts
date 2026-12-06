import { openContent } from './helpers/settings';
import { assertAttachmentNames } from './helpers/attachmentNames';
/**
 * iMessage source storage end to end, against the spawned imsg fixture stub:
 * a never-imported store asks for nothing but Import, a legacy cursor and the
 * legacy Markdown corpus are removed at boot, Connect imports into source
 * tables, Content lists and opens messages by conversation, attachments copy
 * into Brief's own storage, and everything survives a restart.
 */
import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, cpSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';

const IN_WINDOW = 42;
for (const fallback of [false, true])
  test(`Messages import, Content and copies survive restart (${fallback ? 'in-process' : 'utility process'})`, async () => {
    test.skip(process.platform !== 'darwin', 'Native Messages import requires macOS; retained readers run on Windows.');
    test.setTimeout(120_000);
    const dir = mkdtempSync(join(tmpdir(), 'brief-imessage-content-'));
    const attachments = join(dir, 'Attachments');
    cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
    let app: ElectronApplication | undefined;
    // One anchor for every stub spawn in this test, so a relaunch sees unchanged messages.
    const anchor = String(Date.now());
    const launch = () =>
      electron.launch({
        args: ['.', `--user-data-dir=${dir}`],
        timeout: 30_000,
        env: {
          ...process.env,
          BRIEF_IMESSAGE_FIXTURE: '1',
          IMSG_STUB_NOW: anchor,
          IMSG_STUB_ATTACHMENTS_ROOT: attachments,
          BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
          BRIEF_BACKFILL_IN_PROCESS: fallback ? '1' : '0',
        },
      });
    const count = (sql: string): number => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return (db.prepare(sql).get() as { n: number }).n;
      } finally {
        db.close();
      }
    };
    try {
      // Files an earlier version left: a legacy cursor and Markdown corpus, next
      // to the import window current code still reads.
      mkdirSync(join(dir, 'connector-state'), { recursive: true });
      writeFileSync(
        join(dir, 'connector-state', 'imessage-backfill.json'),
        JSON.stringify({ chatTips: { '1': '2026-05-10T13:01:00.000Z' } }),
      );
      writeFileSync(join(dir, 'connector-state', 'imessage-config.json'), JSON.stringify({ backfillDays: 365 }));
      mkdirSync(join(dir, 'content-md', 'imessage'), { recursive: true });
      writeFileSync(join(dir, 'content-md', 'imessage', 'old.md'), '# legacy text');
      app = await launch();
      let page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      expect(existsSync(join(dir, 'connector-state', 'imessage-backfill.json'))).toBe(false);
      expect(existsSync(join(dir, 'content-md'))).toBe(false);
      expect(JSON.parse(readFileSync(join(dir, 'connector-state', 'imessage-config.json'), 'utf8'))).toEqual({
        backfillDays: 365,
      });
      // Nothing was imported and nothing asks for a reimport.
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.brief.listConnectorStatus())).find((s) => s.id === 'imessage')?.status,
          { timeout: 20_000 },
        )
        .toBe('not-connected');
      expect(
        (await page.evaluate(() => window.brief.listConnectorStatus())).find((s) => s.id === 'imessage')?.error ?? null,
      ).toBeNull();
      expect(count("SELECT count(*) n FROM source_accounts WHERE source='imessage'")).toBe(0);
      // A never-imported source has no tab: it is named once as not connected,
      // and a deep link still opens it (polish-manuscript-red-screens).
      await openContent(page);
      await expect(page.getByTestId('content-not-connected')).toContainText('Messages');
      await expect(page.getByTestId('content-source-imessage')).toHaveCount(0);
      await page.evaluate(() => {
        location.hash = '/content?source=imessage';
      });
      await expect(page.getByTestId('content-source-imessage')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('reimport-messages')).toHaveText('Import Messages');

      const state = await page.evaluate(() => window.brief.connectConnector('imessage'));
      expect(state.status).toBe('connected');
      await expect
        .poll(
          () =>
            page.evaluate(async () => {
              const s = (await window.brief.inspectionSummaries()).find((x) => x.source === 'imessage');
              return { count: s?.count, pending: s?.pendingAttachments, copied: s?.storedAttachments };
            }),
          { timeout: 30_000 },
        )
        .toEqual({ count: IN_WINDOW, pending: 0, copied: 2 });
      expect(count('SELECT count(*) n FROM contacts')).toBe(0);
      const account = count("SELECT count(*) n FROM source_accounts WHERE source='imessage'");
      expect(account).toBe(1);
      const files = readdirSync(join(dir, 'source-files', 'imessage')).flatMap((a) =>
        readdirSync(join(dir, 'source-files', 'imessage', a)),
      );
      expect(files).toHaveLength(2);
      await assertAttachmentNames(app, page, dir, 'imessage');
      await expect(page.evaluate(() => window.brief.attachmentAction('/etc/passwd', 'reveal'))).rejects.toThrow(
        'Invalid argument for attachmentAction',
      );

      await page.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(page.getByText(`${IN_WINDOW} stored items`)).toBeVisible();
      await expect(page.getByTestId('messages-attachments')).toHaveText(
        '2 attachments copied · 0 pending · 3 not on this Mac · 0 need attention',
      );
      // Every row of the page is rendered; a source refresh can re-render it
      // between locating and clicking the row, so retry the click.
      await expect(async () => {
        // A Content row is itself the link to its record.
        await page.locator('.record-row').filter({ hasText: 'dinner at 7?' }).first().click({ timeout: 2_000 });
      }).toPass({ timeout: 20_000 });
      await expect(page.getByRole('heading', { name: 'Family', exact: true })).toBeVisible();
      await expect(page.getByTestId('message-chat')).toContainText('Group');
      // From the sender, To the user and the other members, as stored.
      const parties = page.locator('.content-inspector__participants');
      await expect(parties.locator('dt', { hasText: 'From' })).toHaveCount(1);
      await expect(parties).toContainText('bob@example.com');
      await expect(parties.locator('dt', { hasText: 'To' })).toHaveCount(1);
      const receivers = parties.locator('.content-inspector__receiver-value');
      await expect(receivers).toContainText('Me');
      const storedTo = await page.evaluate(async () => {
        const id = decodeURIComponent(location.hash.split('/content/')[1] ?? '');
        const detail = await window.brief.inspectContent(id);
        return detail?.source === 'imessage'
          ? detail.participants.filter((p) => p.role === 'to').map((p) => (p.self ? 'Me' : p.address))
          : [];
      });
      expect(storedTo).toHaveLength(4);
      await expect(receivers).toHaveText(storedTo.join(', '));
      await page.setViewportSize({ width: 320, height: 800 });
      const more = page.getByRole('button', { name: 'Show more To recipients' });
      await expect(more).toBeVisible();
      await more.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('button', { name: 'Show less To recipients' })).toHaveAttribute(
        'aria-expanded',
        'true',
      );
      await expect(receivers).toHaveText(storedTo.join(', '));
      await page.keyboard.press('Enter');
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(page.getByTestId('message-reactions')).toContainText('❤️');
      await page.getByRole('button', { name: /^Back to Content/ }).click();
      // Back returns to the same page with the opened message focused.
      await expect(page.getByTestId('page-label')).toHaveText(`Page 1 of 1 · 1–${IN_WINDOW} of ${IN_WINDOW} items`);
      await expect(page.locator('.record-row').filter({ hasText: 'dinner at 7?' }).first()).toBeFocused();
      await page.locator('.record-row').filter({ hasText: 'the video and a note' }).first().click();
      await expect(page.getByText('Not on this Mac', { exact: false })).toHaveCount(2);
      await page.getByRole('button', { name: /^Back to Content/ }).click();
      if (!fallback) await page.screenshot({ path: '/tmp/brief-messages-content.png' });

      await app.close();
      app = await launch();
      page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await assertAttachmentNames(app!, page, dir, 'imessage');
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.brief.listConnectorStatus())).find((s) => s.id === 'imessage')?.status,
          { timeout: 30_000 },
        )
        .toBe('connected');
      expect(count('SELECT count(*) n FROM imessage_messages')).toBe(IN_WINDOW);
      expect(count('SELECT count(*) n FROM source_records WHERE revision<>1')).toBe(0);
      expect(
        count("SELECT count(*) n FROM imessage_cutover_state WHERE phase='complete' AND cleanup_error IS NULL"),
      ).toBe(1);
    } finally {
      await app?.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
