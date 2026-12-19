/**
 * Opt-in, read-only real-store smoke for iMessage source storage (task 9.4 of
 * openspec/changes/archive/2026-09-19-imessage-source-storage). Runs only with BRIEF_IMESSAGE_QA=1.
 *
 *   npm run build:test && BRIEF_IMESSAGE_QA=1 npx playwright test e2e/qa-real-imessage.spec.ts
 *
 * An isolated temp profile, launched through the shared Brief-Dev.app with the
 * LaunchServices wrapper so its Full Disk Access applies: a 90-day import,
 * sampled rows compared with the UI, a bounded sample of attachment copies,
 * then keep-Disconnect, relaunch and reconnect. The profile is deleted at the
 * end. Originals are only read: sampled originals' size and mtime are compared
 * with a listing taken before launch, and the bundle CDHash must not change.
 *
 * Nothing here prints message text, handles, chat names or file names: every
 * comparison is asserted as a boolean, and only counts, timings and booleans
 * are logged (and written to BRIEF_IMESSAGE_QA_RESULT when set).
 */
import { test, expect, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { launchServices } from './helpers/launchServices';

const ENABLED = process.env.BRIEF_IMESSAGE_QA === '1';
const BUNDLE = join(homedir(), 'Library', 'Application Support', 'Brief-Dev', 'Brief-Dev.app');
const ATTACHMENTS = join(homedir(), 'Library', 'Messages', 'Attachments');
const DAYS = 90;
const COPY_SAMPLE = 10;
const COPY_BUDGET_MS = 120_000;
const SAMPLE_ROWS = 8;

function cdhash(): string {
  const out = spawnSync('codesign', ['-dvvv', BUNDLE], { encoding: 'utf8' });
  return /CDHash=([0-9a-f]+)/.exec(`${out.stdout}${out.stderr}`)?.[1] ?? '';
}
/** Size and mtime of every original, keyed by path. Metadata only. */
function listOriginals(): Map<string, { size: number; mtimeMs: number }> {
  const map = new Map<string, { size: number; mtimeMs: number }>();
  if (!existsSync(ATTACHMENTS)) return map;
  for (const entry of readdirSync(ATTACHMENTS, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    try {
      const s = statSync(path);
      map.set(path, { size: s.size, mtimeMs: s.mtimeMs });
    } catch {
      /* vanished */
    }
  }
  return map;
}
const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

test.describe('iMessage source storage against the real Messages store', () => {
  test.skip(!ENABLED, 'Opt-in: set BRIEF_IMESSAGE_QA=1 (reads the real Messages store, read-only)');
  test.skip(process.platform !== 'darwin', 'macOS only');

  test('90-day import, UI sample, copies, keep-disconnect, relaunch and reconnect', async () => {
    test.setTimeout(30 * 60_000);
    expect(existsSync(join(BUNDLE, 'Contents', 'MacOS', 'Brief-Dev'))).toBe(true);
    const bundleBefore = cdhash();
    const originalsBefore = listOriginals();
    const dir = mkdtempSync(join(tmpdir(), 'brief-qa-imessage-'));
    const result: Record<string, unknown> = { days: DAYS, originalsListed: originalsBefore.size };
    let app: Awaited<ReturnType<typeof launchServices>> | undefined;
    const query = <T>(sql: string, ...params: unknown[]): T => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return db.prepare(sql).get(...params) as T;
      } finally {
        db.close();
      }
    };
    const all = <T>(sql: string, ...params: unknown[]): T[] => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return db.prepare(sql).all(...params) as T[];
      } finally {
        db.close();
      }
    };
    const n = (sql: string, ...params: unknown[]) => query<{ n: number }>(sql, ...params).n;
    const open = async (): Promise<Page> => {
      app = await launchServices(dir);
      const page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief, null, { timeout: 30_000 });
      return page;
    };
    const summary = (page: Page) =>
      page.evaluate(async () => (await window.brief.inspectionSummaries()).find((s) => s.source === 'imessage'));
    const status = (page: Page) =>
      page.evaluate(async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'imessage'));
    try {
      let page = await open();

      // Import: Connect returns once the message walk is committed.
      let t = Date.now();
      const connected = await page.evaluate(
        (days) => window.brief.connectConnector('imessage', { backfillDays: days }),
        DAYS,
      );
      result.importMs = Date.now() - t;
      result.connectStatus = connected.status;
      expect(connected.status).toBe('connected');
      const first = await summary(page);
      expect(first?.phase).toBe('complete');
      result.messages = first?.count;
      result.chats = n('SELECT count(*) n FROM imessage_chats');
      result.groupChats = n('SELECT count(*) n FROM imessage_chats WHERE is_group=1');
      result.outgoing = n("SELECT count(*) n FROM imessage_messages WHERE direction='outgoing'");
      const parties = (where: string) => n(`SELECT count(*) n FROM imessage_messages m WHERE ${where}`);
      // The user is the sender of every outgoing message and a recipient of every incoming one, exactly once.
      result.outgoingNotSentBySelf = parties(
        "direction='outgoing' AND NOT EXISTS (SELECT 1 FROM imessage_message_participants p WHERE p.record_id=m.record_id AND p.role='sender' AND p.is_self=1)",
      );
      result.incomingNotToSelf = parties(
        "direction='incoming' AND NOT EXISTS (SELECT 1 FROM imessage_message_participants p WHERE p.record_id=m.record_id AND p.role='to' AND p.is_self=1)",
      );
      result.incomingWithoutSender = parties(
        "direction='incoming' AND NOT EXISTS (SELECT 1 FROM imessage_message_participants p WHERE p.record_id=m.record_id AND p.role='sender')",
      );
      result.withoutRecipient = parties(
        "NOT EXISTS (SELECT 1 FROM imessage_message_participants p WHERE p.record_id=m.record_id AND p.role='to' AND p.is_self=0)",
      );
      result.selfWithoutReceivingHandle = n(
        'SELECT count(*) n FROM imessage_message_participants WHERE is_self=1 AND handle IS NULL',
      );
      result.recipientRows = n("SELECT count(*) n FROM imessage_message_participants WHERE role='to'");
      result.sourceEmptyBodies = n("SELECT count(*) n FROM imessage_messages WHERE body_status='source-empty'");
      result.reactions = n('SELECT count(*) n FROM imessage_reactions');
      result.attachments = n('SELECT count(*) n FROM imessage_attachments');
      result.attachmentsMissingOriginal = n('SELECT count(*) n FROM imessage_attachments WHERE original_missing=1');
      result.outOfWindow = n(
        'SELECT count(*) n FROM imessage_messages WHERE timestamp < ?',
        Date.now() - DAYS * 86_400_000 - 86_400_000,
      );
      // Since v1.22 every message participant is a Contact (consolidated
      // people), so Contacts do appear; what must not happen is the import
      // reading the Address Book: no card is associated with any Contact.
      result.participantContacts = n('SELECT count(*) n FROM contacts');
      result.cardAssociations = n('SELECT count(*) n FROM contact_source_cards');
      expect(result.outgoingNotSentBySelf).toBe(0);
      expect(result.incomingNotToSelf).toBe(0);
      expect(result.cardAssociations).toBe(0);

      // Sampled rows: the stored row, the IPC detail and the rendered page agree.
      const sample = all<{
        record_id: string;
        normalized_body: string;
        direction: string;
        chat_guid: string;
        attachments: number;
        reactions: number;
      }>(
        `SELECT m.record_id, m.normalized_body, m.direction, m.chat_guid,
          (SELECT count(*) FROM imessage_attachments a WHERE a.record_id=m.record_id) attachments,
          (SELECT count(*) FROM imessage_reactions r WHERE r.record_id=m.record_id) reactions
         FROM imessage_messages m ORDER BY m.timestamp DESC LIMIT ?`,
        SAMPLE_ROWS,
      );
      let uiMatches = 0;
      for (const row of sample) {
        const detail = await page.evaluate((id) => window.brief.inspectContent(id), row.record_id);
        const chat = query<{ display_name: string; identifier: string }>(
          'SELECT display_name, identifier FROM imessage_chats WHERE chat_guid=?',
          row.chat_guid,
        );
        const ipcOk =
          !!detail &&
          detail.bodyMd === row.normalized_body &&
          detail.direction === row.direction &&
          detail.attachments.length === row.attachments &&
          detail.reactions.length === row.reactions &&
          detail.chat?.identifier === chat.identifier;
        await page.evaluate((id) => {
          location.hash = `#/content/${encodeURIComponent(id)}`;
        }, row.record_id);
        await page.getByTestId('content-detail').waitFor({ timeout: 15_000 });
        const chatLine = await page.getByTestId('message-chat').innerText();
        const uiOk = chatLine.includes(chat.display_name || chat.identifier);
        if (ipcOk && uiOk) uiMatches++;
      }
      result.sampledRows = sample.length;
      result.sampledRowsMatchingUi = uiMatches;
      expect(uiMatches).toBe(sample.length);

      // Copies run after the import, one at a time; take a bounded sample.
      t = Date.now();
      await expect
        .poll(
          async () => {
            const s = await summary(page);
            return (
              (s?.storedAttachments ?? 0) >= COPY_SAMPLE ||
              (s?.pendingAttachments ?? 0) === 0 ||
              Date.now() - t > COPY_BUDGET_MS
            );
          },
          { timeout: COPY_BUDGET_MS + 30_000, intervals: [1_000] },
        )
        .toBe(true);
      result.copyWaitMs = Date.now() - t;
      const copies = all<{ original_path: string; relative_path: string; byte_count: number; digest: string }>(
        `SELECT a.original_path, c.relative_path, c.byte_count, c.digest FROM imessage_attachment_copies c
         JOIN imessage_attachments a ON a.id=c.attachment_id WHERE c.state='copied' ORDER BY c.updated_at LIMIT ?`,
        COPY_SAMPLE,
      );
      let copiesVerified = 0;
      for (const c of copies) {
        const copy = join(dir, 'source-files', 'imessage', c.relative_path);
        if (
          existsSync(copy) &&
          statSync(copy).size === c.byte_count &&
          sha256(copy) === c.digest &&
          (statSync(copy).mode & 0o777) === 0o600
        )
          copiesVerified++;
      }
      result.copiesSampled = copies.length;
      result.copiesVerified = copiesVerified;
      expect(copiesVerified).toBe(copies.length);

      // Keep-Disconnect through the Settings dialog, deletion left off.
      await page.evaluate(() => {
        location.hash = '#/settings/apple';
      });
      // Disconnect… is the Messages account block's own action (clarify-source-connection-settings D3).
      await page
        .getByTestId('settings-apple-mac')
        .getByRole('button', { name: /^Account actions for / })
        .click();
      await page.locator('[data-testid^="disconnect-account-"]').click();
      await expect(page.getByTestId('delete-imported-data')).not.toBeChecked();
      t = Date.now();
      await page.getByTestId('confirm-disconnect').click();
      await expect(page.getByTestId('retained-imessage')).toBeVisible({ timeout: 30_000 });
      result.keepDisconnectMs = Date.now() - t;
      const kept = await summary(page);
      expect(kept).toMatchObject({ enabled: false, count: first?.count });
      const ids = all<{ record_id: string }>('SELECT record_id FROM imessage_messages ORDER BY record_id').map(
        (r) => r.record_id,
      );
      const storedAfterKeep = (await summary(page))?.storedAttachments ?? 0;
      result.storedAttachmentsAtDisconnect = storedAfterKeep;

      // Relaunch: still disconnected, nothing re-acquired, nothing lost.
      await app!.close();
      page = await open();
      await page.waitForTimeout(5_000);
      expect((await status(page))?.status).toBe('not-connected');
      expect(await summary(page)).toMatchObject({
        enabled: false,
        count: first?.count,
        storedAttachments: storedAfterKeep,
      });

      // Reconnect: every kept identity is reused; only new or changed messages add revisions.
      t = Date.now();
      const again = await page.evaluate(
        (days) => window.brief.connectConnector('imessage', { backfillDays: days }),
        DAYS,
      );
      result.reconnectMs = Date.now() - t;
      expect(again.status).toBe('connected');
      const after = new Set(
        all<{ record_id: string }>('SELECT record_id FROM imessage_messages').map((r) => r.record_id),
      );
      result.identitiesKept = ids.every((id) => after.has(id));
      result.messagesAfterReconnect = after.size;
      result.revisedOnReconnect = n(
        "SELECT count(*) n FROM source_records r JOIN source_accounts a ON a.id=r.account_id WHERE a.source='imessage' AND r.revision>1",
      );
      expect(result.identitiesKept).toBe(true);
      await app!.close();
      app = undefined;

      // Originals were only read: sampled ones keep the size and mtime listed before launch.
      let originalsUnchanged = 0,
        originalsCompared = 0;
      for (const c of copies) {
        const before = originalsBefore.get(c.original_path);
        if (!before) continue;
        originalsCompared++;
        const now = statSync(c.original_path);
        if (now.size === before.size && now.mtimeMs === before.mtimeMs) originalsUnchanged++;
      }
      result.originalsCompared = originalsCompared;
      result.originalsUnchanged = originalsUnchanged;
      expect(originalsUnchanged).toBe(originalsCompared);
      result.bundleCdhashUnchanged = cdhash() === bundleBefore && bundleBefore !== '';
      expect(result.bundleCdhashUnchanged).toBe(true);
    } finally {
      await app?.close().catch(() => {});
      console.log(JSON.stringify({ imessageRealSmoke: result }));
      const out = process.env.BRIEF_IMESSAGE_QA_RESULT;
      if (out) writeFileSync(out, JSON.stringify(result, null, 2), { mode: 0o600 });
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
