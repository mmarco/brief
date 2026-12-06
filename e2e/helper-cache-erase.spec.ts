/**
 * erase-helper-cached-records end to end against the spawned helper fixture stubs: Delete from Brief of one WhatsApp
 * message completes while the account stays linked, the helper's own store no longer holds it, and the next
 * launch's sync stores it neither in the helper store nor in Brief. Owned temporary profile; the dev bundle is not
 * involved.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';

const ANCHOR = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);

test('WhatsApp: Delete from Brief erases the message from the linked helper store and it stays gone', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-helper-erase-e2e-'));
  let app: ElectronApplication | undefined;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_WHATSAPP_FIXTURE: '1',
        WACLI_STUB_NOW: ANCHOR,
        WACLI_STUB_QR_MS: '400',
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const q = <T>(file: string, sql: string, ...args: unknown[]): T => {
    const db = new Database(file, { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T;
    } finally {
      db.close();
    }
  };
  const helperDb = (): string => {
    const root = join(dir, 'whatsapp', 'stores');
    return join(root, readdirSync(root)[0]!, 'wacli.db');
  };
  try {
    let page = await launch();
    await openSettings(page, 'whatsapp');
    await page.getByTestId('add-whatsapp-account').click();
    const dialog = page.getByTestId('whatsapp-pair-dialog');
    await expect(dialog.getByTestId('whatsapp-linked')).toBeVisible({ timeout: 30_000 });
    await dialog.getByTestId('whatsapp-pair-close').click();
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.brief.inspectionSummaries())).find((s) => s.source === 'whatsapp')?.count ??
          0,
        { timeout: 60_000 },
      )
      .toBeGreaterThan(100);

    // One plain imported text message of the linked account.
    const target = q<{ id: string; native_key: string }>(
      join(dir, 'brief.db'),
      `SELECT r.id,r.native_key FROM source_records r JOIN whatsapp_messages m ON m.record_id=r.id
       WHERE r.kind='whatsapp' AND r.state='live' AND m.body IS NOT NULL AND length(m.body)>0 ORDER BY r.id LIMIT 1`,
    );
    const [chatJid, messageId] = JSON.parse(target.native_key) as [string, string];
    expect(
      q<{ n: number }>(
        helperDb(),
        'SELECT count(*) n FROM messages WHERE chat_jid=? AND msg_id=? AND text<>?',
        chatJid,
        messageId,
        '',
      ).n,
    ).toBe(1);

    const preview = await page.evaluate((recordId) => window.brief.sourceRecordDeletePreview({ recordId }), target.id);
    expect(preview).not.toBeNull();
    await page.evaluate((p) => window.brief.sourceRecordDelete({ recordId: p.recordId, token: p.token }), preview!);
    await expect
      .poll(
        async () =>
          (await page.evaluate((recordId) => window.brief.sourceRecordPurgeProgress({ recordId }), target.id))?.status,
        { timeout: 60_000 },
      )
      .toBe('complete');
    // Still linked, and the helper store no longer holds the message's content; its identity is suppressed.
    expect(
      q<{ n: number }>(join(dir, 'brief.db'), "SELECT count(*) n FROM whatsapp_stores WHERE link_state='linked'").n,
    ).toBe(1);
    expect(
      q<{ n: number }>(
        helperDb(),
        'SELECT count(*) n FROM messages WHERE chat_jid=? AND msg_id=? AND text<>?',
        chatJid,
        messageId,
        '',
      ).n,
    ).toBe(0);
    expect(
      q<{ n: number }>(
        helperDb(),
        'SELECT count(*) n FROM message_payload_purges WHERE chat_jid=? AND msg_id=?',
        chatJid,
        messageId,
      ).n,
    ).toBe(1);

    // The next launch syncs again: nothing of it comes back, in the helper store or in Brief.
    await app?.close();
    page = await launch();
    await expect
      .poll(
        async () =>
          (await page.evaluate((recordId) => window.brief.sourceRecordPurgeProgress({ recordId }), target.id))?.status,
        { timeout: 60_000 },
      )
      .toBe('complete');
    expect(
      q<{ n: number }>(
        helperDb(),
        'SELECT count(*) n FROM messages WHERE chat_jid=? AND msg_id=? AND text<>?',
        chatJid,
        messageId,
        '',
      ).n,
    ).toBe(0);
    expect(
      q<{ n: number }>(join(dir, 'brief.db'), 'SELECT count(*) n FROM whatsapp_messages WHERE record_id=?', target.id)
        .n,
    ).toBe(0);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Slack: Delete from Brief erases the message from the connected workspace store and it stays gone', async () => {
  test.setTimeout(180_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-helper-erase-slack-e2e-'));
  let app: ElectronApplication | undefined;
  const launch = async (): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_NOW: ANCHOR,
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const brief = join(dir, 'brief.db');
  const n = (file: string, sql: string, ...args: unknown[]): number => {
    const db = new Database(file, { readonly: true });
    try {
      return (db.prepare(sql).get(...args) as { n: number }).n;
    } finally {
      db.close();
    }
  };
  const helperDb = (): string => {
    const root = join(dir, 'slack', 'stores');
    return join(root, readdirSync(root)[0]!, 'slacrawl.db');
  };
  try {
    let page = await launch();
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    const dialog = page.getByTestId('slack-sign-in-dialog');
    await dialog.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    const picker = page.getByTestId('slack-picker');
    await expect(picker).toBeVisible({ timeout: 30_000 });
    await picker.getByTestId('slack-picker-save').click();
    await expect(picker).toHaveCount(0);
    await expect
      .poll(() => n(brief, "SELECT count(*) n FROM slack_messages WHERE conversation_id='D1ANA'"), {
        timeout: 60_000,
      })
      .toBeGreaterThan(0);

    const target = (() => {
      const db = new Database(brief, { readonly: true });
      try {
        return db
          .prepare(
            `SELECT r.id,r.native_key FROM source_records r JOIN slack_messages m ON m.record_id=r.id
             WHERE r.kind='slack' AND r.state='live' AND m.conversation_id='D1ANA' ORDER BY r.id LIMIT 1`,
          )
          .get() as { id: string; native_key: string };
      } finally {
        db.close();
      }
    })();
    const [, channel, ts] = target.native_key.split(':') as [string, string, string];
    expect(n(helperDb(), 'SELECT count(*) n FROM messages WHERE channel_id=? AND ts=?', channel, ts)).toBe(1);

    const preview = await page.evaluate((recordId) => window.brief.sourceRecordDeletePreview({ recordId }), target.id);
    expect(preview).not.toBeNull();
    await page.evaluate((p) => window.brief.sourceRecordDelete({ recordId: p.recordId, token: p.token }), preview!);
    await expect
      .poll(
        async () =>
          (await page.evaluate((recordId) => window.brief.sourceRecordPurgeProgress({ recordId }), target.id))?.status,
        { timeout: 60_000 },
      )
      .toBe('complete');
    expect(n(brief, 'SELECT count(*) n FROM slack_accounts')).toBe(1);
    expect(n(helperDb(), 'SELECT count(*) n FROM messages WHERE channel_id=? AND ts=?', channel, ts)).toBe(0);
    expect(n(helperDb(), 'SELECT count(*) n FROM brief_erasures WHERE channel_id=? AND ts=?', channel, ts)).toBe(1);

    // The next launch checks the workspace again: nothing of it comes back.
    await app?.close();
    page = await launch();
    await expect
      .poll(
        async () =>
          (await page.evaluate((recordId) => window.brief.sourceRecordPurgeProgress({ recordId }), target.id))?.status,
      )
      .toBe('complete');
    await page.waitForTimeout(3_000);
    expect(n(helperDb(), 'SELECT count(*) n FROM messages WHERE channel_id=? AND ts=?', channel, ts)).toBe(0);
    expect(n(brief, 'SELECT count(*) n FROM slack_messages WHERE record_id=?', target.id)).toBe(0);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
