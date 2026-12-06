/**
 * /qa real-Outlook message stars (complete-uat-ws03-chat-threads-stars 5.5): one message the account sent to itself is
 * starred and unstarred from Brief through a real Microsoft account, and Outlook's own flag is read back.
 *
 * Opt-in: runs only with BRIEF_OUTLOOK_MAIL_STAR_QA=1 and a BRIEF_MICROSOFT_CLIENT_ID (shell or .env), the owner's
 * go-ahead under task 7.7's write manifest, and Brief's Entra app registration (TODOS.md) listing Mail.ReadWrite.
 * Run `npm run build:test` first. A person completes Microsoft's sign-in and consent in the browser that opens: Add
 * Microsoft account (mail reading), then Allow star sync (Mail.ReadWrite); each waits up to 5 minutes.
 *
 * On an isolated temporary profile launched through the LaunchServices wrapper (as qa-real-outlook-mail.spec.ts), it:
 * - adds the account with a 90-day window and waits (10 min, a check every 2 min) for a held Sent Items message the
 *   account wrote to itself only, failing before any write if none appears;
 * - allows star sync for the account and checks the grant;
 * - stars that message (write 1), waits for Synced, asks for a check and asserts the check read the flag on it;
 * - unstars it (write 2, which also restores the mailbox), waits for Synced, asks for a check and asserts the flag is
 *   gone;
 * - reads the dev request log (BRIEF_QA_REQUEST_LOG: time, source, host, method and status, never a URL) and asserts
 *   Graph saw GET and at most two PATCH requests, nothing else.
 *
 * At most two writes, both on that one message; a write that does not reach Synced fails the run and is never sent
 * again (Retry is not pressed). After a red run, check the message's flag in Outlook by hand and clear it if it is
 * left. Logging is aggregates only: states and booleans, never an address, subject, body or id.
 */
import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { ConnectorState } from '../src/shared/web/types.js';
import { launchServices } from './helpers/launchServices';
import { resolveDotenvFile } from '../src/main/dotenv';

/** BRIEF_MICROSOFT_CLIENT_ID as the app resolves it: the shell's value, else the checkout's .env (that key only). */
function microsoftClientId(): string {
  const shell = process.env.BRIEF_MICROSOFT_CLIENT_ID?.trim() ?? '';
  if (shell !== '') return shell;
  const file = resolveDotenvFile(process.cwd());
  if (!file) return '';
  const line = /^\s*BRIEF_MICROSOFT_CLIENT_ID\s*=\s*(.*)$/m.exec(readFileSync(file.path, 'utf-8'));
  return (line?.[1] ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');
}

const ENABLED = process.env.BRIEF_OUTLOOK_MAIL_STAR_QA === '1' && microsoftClientId() !== '';
const TAG = '[qa-real-outlook-mail-stars]';
const IMPORT_DAYS = 90;

function query<T>(dbPath: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

/** A held, unflagged Sent Items message the account wrote to itself only, newest first. */
function selfOnlySent(dbPath: string): string | undefined {
  return query<{ recordId: string }>(
    dbPath,
    `SELECT m.record_id AS recordId FROM outlook_mail_messages m
       JOIN source_accounts a ON a.id = m.account_id
       JOIN microsoft_accounts ma ON ma.account_key = a.account_key
       JOIN source_records r ON r.id = m.record_id AND r.state = 'live'
      WHERE a.source = 'outlook-mail' AND m.held = 1 AND m.provider_sent = 1 AND m.provider_draft = 0
        AND m.provider_starred = 0
        AND EXISTS (SELECT 1 FROM outlook_mail_message_participants p WHERE p.record_id = m.record_id AND p.role = 'to')
        AND NOT EXISTS (SELECT 1 FROM outlook_mail_message_participants p WHERE p.record_id = m.record_id
                          AND p.role IN ('to', 'cc', 'bcc')
                          AND (p.kind <> 'email' OR lower(p.value) <> lower(ma.address)))
      ORDER BY m.timestamp DESC LIMIT 1`,
  )[0]?.recordId;
}
/** Whether the last Outlook check read the flag on the record. */
const flagged = (dbPath: string, recordId: string): boolean =>
  query(dbPath, 'SELECT 1 AS x FROM outlook_mail_messages WHERE record_id = ? AND provider_starred = 1', recordId)
    .length > 0;

test.use({ actionTimeout: 30_000 });

test.describe('Outlook message stars against a real Microsoft account (opt-in)', () => {
  // At most two real writes per run: a retry would write again.
  test.describe.configure({ retries: 0 });
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  let page: Page;
  let dir: string;
  let requestLog: string;

  test.beforeAll(async () => {
    test.setTimeout(2 * 60_000);
    test.skip(
      !ENABLED,
      'set BRIEF_OUTLOOK_MAIL_STAR_QA=1 and BRIEF_MICROSOFT_CLIENT_ID (with the write manifest, the Entra registration and the owner present) to run',
    );
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-qa-outlook-stars-')));
    requestLog = join(dir, 'provider-requests.log');
    app = await launchServices(dir, { BRIEF_QA_REQUEST_LOG: requestLog });
    page = await app.firstWindow();
    page.setDefaultTimeout(30_000);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
      timeout: 15_000,
    });
  });
  test.afterAll(async () => {
    test.setTimeout(3 * 60_000);
    await app?.close();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  });

  test('Add → Allow star sync → star a self-sent message → flag read back → unstar → flag gone', async () => {
    test.setTimeout(45 * 60_000);
    const dbPath = join(dir, 'brief.db');

    console.log(`${TAG} Complete the Microsoft sign-in and consent in the browser that just opened (5 min budget)…`);
    const state = await page.evaluate(
      (days) =>
        (
          window as unknown as { brief: { connectConnector(id: string, o?: unknown): Promise<ConnectorState> } }
        ).brief.connectConnector('outlook-mail', { backfillDays: days }),
      IMPORT_DAYS,
    );
    expect(state.status, state.error ?? '').toBe('connected');
    const [account] = query<{ id: string; key: string }>(
      dbPath,
      "SELECT id, account_key AS key FROM source_accounts WHERE source = 'outlook-mail'",
    );
    expect(account, 'one Outlook account').toBeDefined();
    const requestCheck = () =>
      page.evaluate((key) => window.brief.connectConnector('outlook-mail', { accountKey: key }), account!.key);

    // A self-addressed sent message, as soon as the import holds one; none: stop before any write.
    let recordId = selfOnlySent(dbPath);
    for (let round = 0; !recordId && round < 5; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2 * 60_000));
      await requestCheck();
      recordId = selfOnlySent(dbPath);
    }
    console.log(`${TAG} self-addressed sent message found: ${recordId !== undefined}`);
    expect(recordId, 'a message the account sent to itself only; nothing was written').toBeDefined();

    console.log(`${TAG} Allow star sync: complete the second Microsoft consent (Mail.ReadWrite)…`);
    const allowed = await page.evaluate((id) => window.brief.allowStarSync({ accountId: id }), account!.id);
    console.log(`${TAG} star sync allowed: ${allowed.allowed}`);
    expect(allowed.allowed, 'the consent granted Mail.ReadWrite; nothing was written').toBe(true);

    const syncedTo = async (starred: boolean): Promise<void> => {
      const result = await page.evaluate(([id, on]) => window.brief.setMessageStar(id, on), [
        recordId!,
        starred,
      ] as const);
      console.log(`${TAG} ${starred ? 'star' : 'unstar'} committed: ${result.sync}`);
      await expect
        .poll(async () => (await page.evaluate((id) => window.brief.messageStarStates([id]), recordId!))[0]?.sync, {
          timeout: 2 * 60_000,
        })
        .not.toBe('saving');
      const [after] = await page.evaluate((id) => window.brief.messageStarStates([id]), recordId!);
      console.log(`${TAG} ${starred ? 'star' : 'unstar'} write: ${after?.sync} ${after?.failure ?? ''}`);
      // Never retried here: a Not synced write fails the run (check Outlook by hand).
      expect(after?.sync, 'the write reached Outlook').toBe('synced');
      // A check started after the write reads Outlook's own flag.
      await expect
        .poll(
          async () => {
            await requestCheck();
            await new Promise((resolve) => setTimeout(resolve, 20_000));
            return flagged(dbPath, recordId!);
          },
          { timeout: 10 * 60_000, intervals: [1_000] },
        )
        .toBe(starred);
      console.log(`${TAG} Outlook reads flagged=${starred}`);
    };
    await syncedTo(true);
    await syncedTo(false);

    // Graph saw reads and the two flag writes, nothing else (the log names no URL).
    const graph = (existsSync(requestLog) ? readFileSync(requestLog, 'utf8').trim().split('\n') : [])
      .map((line) => line.split(' '))
      .filter(([, source, host]) => source === 'outlook-mail' && host === 'graph.microsoft.com');
    const byMethod: Record<string, number> = {};
    for (const [, , , method] of graph) byMethod[method ?? '?'] = (byMethod[method ?? '?'] ?? 0) + 1;
    console.log(`${TAG} Graph requests by method: ${JSON.stringify(byMethod)}`);
    expect(Object.keys(byMethod).sort()).toEqual(['GET', 'PATCH']);
    expect(byMethod.PATCH).toBeLessThanOrEqual(2);
  });
});
