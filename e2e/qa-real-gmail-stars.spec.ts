/**
 * /qa real-Gmail message stars (complete-uat-ws03-chat-threads-stars 4.8): one message the account sent to itself is
 * starred and unstarred from Brief through a real Google account, and Gmail's own STARRED label is read back.
 *
 * Opt-in: runs only with BRIEF_GMAIL_STAR_QA=1, the owner's go-ahead under task 7.7's write manifest, the dev OAuth
 * consent screen listing `gmail.modify` (task 4.1) and real BRIEF_GMAIL_OAUTH_CLIENT_ID / _SECRET in `.env`. Run
 * `npm run build:test` first. A person completes Google's consent twice in the browser that opens: Connect (read and
 * compose), then Allow star sync (`gmail.modify`); each waits up to 5 minutes.
 *
 * On an isolated temporary profile launched through the LaunchServices wrapper (as qa-real-gmail-compose.spec.ts), it:
 * - connects Gmail with a 90-day window and waits (10 min, a check every 2 min) for a held SENT message the account
 *   wrote to itself only, failing before any write if none appears;
 * - allows star sync for the account and checks the grant;
 * - stars that message (write 1), waits for Synced, asks for a check and asserts the check read STARRED on it;
 * - unstars it (write 2, which also restores the mailbox), waits for Synced, asks for a check and asserts STARRED is
 *   gone.
 *
 * At most two writes, both on that one message; a write that does not reach Synced fails the run and is never sent
 * again (Retry is not pressed). After a red run, check the message's star in Gmail by hand and remove it if it is
 * left. Logging is aggregates only: states and booleans, never an address, subject, body or id.
 */
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConnectorState } from '../src/shared/web/types.js';
import { launchServices } from './helpers/launchServices';

const ENABLED = process.env.BRIEF_GMAIL_STAR_QA === '1';
const TAG = '[qa-real-gmail-stars]';
const IMPORT_DAYS = 90;

function query<T>(dbPath: string, sql: string): T[] {
  const out = execFileSync('sqlite3', ['-readonly', '-json', dbPath, sql], { encoding: 'utf8' }).trim();
  return out === '' ? [] : (JSON.parse(out) as T[]);
}
const lit = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** A held SENT message the account wrote to itself only, newest first. */
function selfOnlySent(dbPath: string): string | undefined {
  return query<{ recordId: string }>(
    dbPath,
    `SELECT m.record_id AS recordId FROM gmail_messages m
       JOIN source_accounts a ON a.id = m.account_id
       JOIN source_records r ON r.id = m.record_id AND r.state = 'live'
      WHERE a.source = 'gmail'
        AND EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id = m.record_id AND l.label = 'SENT')
        AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id = m.record_id AND l.label IN ('DRAFT', 'STARRED'))
        AND EXISTS (SELECT 1 FROM gmail_message_participants p WHERE p.record_id = m.record_id AND p.role = 'to')
        AND NOT EXISTS (SELECT 1 FROM gmail_message_participants p WHERE p.record_id = m.record_id
                          AND (p.kind <> 'email' OR lower(p.value) <> lower(a.account_key)))
      ORDER BY m.timestamp DESC LIMIT 1`,
  )[0]?.recordId;
}
/** Whether the last Gmail check read STARRED on the record (the gog read of Gmail's own label). */
const labelledStarred = (dbPath: string, recordId: string): boolean =>
  query(dbPath, `SELECT 1 AS x FROM gmail_message_labels WHERE record_id = ${lit(recordId)} AND label = 'STARRED'`)
    .length > 0;

test.use({ actionTimeout: 30_000 });

test.describe('Gmail message stars against a real Google account (opt-in)', () => {
  // At most two real writes per run: a retry would write again.
  test.describe.configure({ retries: 0 });
  let app: Awaited<ReturnType<typeof launchServices>>;
  let page: Page;
  let userDataDir: string;

  test.beforeAll(async () => {
    test.setTimeout(2 * 60_000);
    test.skip(
      !ENABLED,
      'set BRIEF_GMAIL_STAR_QA=1 (with the write manifest, task 4.1 done and the owner present) to run',
    );
    userDataDir = mkdtempSync(join(tmpdir(), 'brief-qa-gmail-stars-'));
    app = await launchServices(userDataDir, {});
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
    if (userDataDir && existsSync(userDataDir)) rmSync(userDataDir, { recursive: true, force: true });
  });

  test('bundled Google consent → star a self-sent message → STARRED read back → unstar → STARRED gone', async () => {
    test.setTimeout(45 * 60_000);
    const dbPath = join(userDataDir, 'brief.db');

    console.log(`${TAG} Complete the Google consent in the browser that just opened (5 min budget)…`);
    const state = await page.evaluate(
      (days) =>
        (
          window as unknown as { brief: { connectConnector(id: string, o?: unknown): Promise<ConnectorState> } }
        ).brief.connectConnector('gmail', { backfillDays: days }),
      IMPORT_DAYS,
    );
    expect(state.status, state.error ?? '').toBe('connected');
    const [account] = query<{ id: string; key: string }>(
      dbPath,
      "SELECT id, account_key AS key FROM source_accounts WHERE source = 'gmail'",
    );
    expect(account, 'one Gmail account').toBeDefined();
    const requestCheck = () =>
      page.evaluate((key) => window.brief.connectConnector('gmail', { accountKey: key }), account!.key);

    // A self-addressed sent message, as soon as the import holds one; none: stop before any write.
    let recordId = selfOnlySent(dbPath);
    for (let round = 0; !recordId && round < 5; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2 * 60_000));
      await requestCheck();
      recordId = selfOnlySent(dbPath);
    }
    console.log(`${TAG} self-addressed sent message found: ${recordId !== undefined}`);
    expect(recordId, 'a message the account sent to itself only; nothing was written').toBeDefined();

    const allowed = await page.evaluate(
      async (id) =>
        (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts?.find((a) => a.id === id)
          ?.gmailStarSync,
      account!.id,
    );
    console.log(`${TAG} bundled consent allows star sync: ${allowed === 'allowed'}`);
    expect(allowed, 'the bundled consent granted gmail.modify; nothing was written').toBe('allowed');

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
      // Never retried here: a Not synced write fails the run (check Gmail by hand).
      expect(after?.sync, 'the write reached Gmail').toBe('synced');
      // A check started after the write reads Gmail's own label.
      await expect
        .poll(
          async () => {
            await requestCheck();
            await new Promise((resolve) => setTimeout(resolve, 20_000));
            return labelledStarred(dbPath, recordId!);
          },
          { timeout: 10 * 60_000, intervals: [1_000] },
        )
        .toBe(starred);
      console.log(`${TAG} Gmail reads STARRED=${starred}`);
    };
    await syncedTo(true);
    await syncedTo(false);
  });
});
