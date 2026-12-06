/**
 * /qa real-Gmail compose (add-gmail-compose 7.3): one reply sent from Brief through a real Google account.
 *
 * Opt-in: runs only with BRIEF_GMAIL_COMPOSE_QA=1, the owner's go-ahead and real BRIEF_GMAIL_OAUTH_CLIENT_ID / _SECRET in
 * `.env` (loaded by main). Run `npm run build:test` first. A person completes Google's consent in the browser that opens
 * (every consent asks for gmail.compose too); the spec waits up to 5 minutes.
 *
 * On an isolated temporary profile launched through the LaunchServices wrapper (as qa-real-gmail.spec.ts), it:
 * - connects Gmail with a 90-day window (the smallest Gmail allows: ALLOWED_BACKFILL_DAYS; any other
 *   value falls back to the default) and checks that the account may send (composeAccounts); it does not wait for
 *   the import to finish;
 * - waits (10 min, asking for a check every 2 min) until the import holds a SENT message the account wrote to itself
 *   only (sender, To, Cc and Bcc all the account's own address), failing before any write if none appears, and opens
 *   it from Inbox › Sent; Brief answers such a message to the account (R71);
 * - opens Reply, writes a body with a unique marker and waits for "Saved to Gmail", pressing Retry (a minute apart, at
 *   most fifteen times) while Gmail says it is busy (the import, not awaited, fetches at Gmail's per-user rate);
 * - before each Send: fails unless the composer's To is exactly the account's address and Cc and Bcc are empty (R72;
 *   the held-draft check was dropped by the owner on 2026-10-17, since Brief holds the draft only after the first import);
 * - presses Send then Undo once (nothing is sent), checks the composer's recipients again, then Send again past the
 *   5 s Undo, pressing Send again (a minute apart, at most fifteen times) only while Gmail refuses it as busy;
 * - waits for the Gmail check (a send asks for one; one more is requested if none brought the reply in) and asserts
 *   exactly one SENT message in that thread carrying the marker, still one after a further check (R74);
 * - asserts the marker never reached main.log.
 *
 * It sends one real message, to the account itself; if Undo misses its window that first Send is the one message, and
 * the run fails. It never retries. After a red run, delete any "Brief compose QA …" draft left in Gmail by hand.
 * Logging is aggregates only: counts and booleans, never an address, subject, body, id or console text. Worst case
 * about 90 minutes; the test allows 95.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNDO_SEND_MS } from '../src/shared/web/gmailCompose';
import type { ConnectorState } from '../src/shared/web/types.js';
import { recipientAddresses, recipientChips, recipientInput, type RecipientLabel } from './helpers/emailComposeFixture';
import { launchServices } from './helpers/launchServices';

const ENABLED = process.env.BRIEF_GMAIL_COMPOSE_QA === '1';
const TAG = '[qa-real-gmail-compose]';
const DEV_LOGS = join(homedir(), 'Library', 'Logs', 'Brief-Dev');
/** The Gmail import window at Connect: enough for a recent self-addressed message, small enough for a large mailbox. */
const IMPORT_DAYS = 90;

/** Read-only query through the sqlite3 CLI (as qa-real-gmail.spec.ts), rows as JSON. */
function query<T>(dbPath: string, sql: string): T[] {
  const out = execFileSync('sqlite3', ['-readonly', '-json', dbPath, sql], { encoding: 'utf8' }).trim();
  return out === '' ? [] : (JSON.parse(out) as T[]);
}
/** A SQL string literal; the values are ids and this spec's own marker. */
const lit = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** Held SENT messages (not drafts) the account wrote to itself only, newest first. */
function selfOnlySent(dbPath: string): { recordId: string; threadId: string }[] {
  return query(
    dbPath,
    `SELECT m.record_id AS recordId, m.thread_id AS threadId
       FROM gmail_messages m
       JOIN source_accounts a ON a.id = m.account_id
       JOIN source_records r ON r.id = m.record_id AND r.state = 'live'
      WHERE a.source = 'gmail' AND m.thread_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id = m.record_id AND l.label = 'SENT')
        AND NOT EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id = m.record_id AND l.label = 'DRAFT')
        AND EXISTS (SELECT 1 FROM gmail_message_participants p WHERE p.record_id = m.record_id AND p.role = 'sender')
        AND EXISTS (SELECT 1 FROM gmail_message_participants p WHERE p.record_id = m.record_id AND p.role = 'to')
        AND NOT EXISTS (SELECT 1 FROM gmail_message_participants p WHERE p.record_id = m.record_id
                          AND (p.kind <> 'email' OR lower(p.value) <> lower(a.account_key)))
      ORDER BY m.timestamp DESC LIMIT 200`,
  );
}

/** Live SENT messages in the thread; with `marker`, only those whose body holds it. */
function sentInThread(dbPath: string, threadId: string, marker?: string): number {
  const holds =
    marker === undefined
      ? ''
      : `AND (instr(m.body, ${lit(marker)}) > 0 OR instr(m.normalized_body, ${lit(marker)}) > 0)`;
  const [row] = query<{ n: number }>(
    dbPath,
    `SELECT COUNT(*) AS n FROM gmail_messages m
       JOIN source_records r ON r.id = m.record_id AND r.state = 'live'
      WHERE m.thread_id = ${lit(threadId)}
        AND EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id = m.record_id AND l.label = 'SENT')
        ${holds}`,
  );
  return row?.n ?? -1;
}

/** Live DRAFT messages whose body holds `marker` (logged, not asserted: a sent draft's revision may linger a check). */
function draftsHolding(dbPath: string, marker: string): number {
  const [row] = query<{ n: number }>(
    dbPath,
    `SELECT COUNT(*) AS n FROM gmail_messages m
       JOIN source_records r ON r.id = m.record_id AND r.state = 'live'
      WHERE EXISTS (SELECT 1 FROM gmail_message_labels l WHERE l.record_id = m.record_id AND l.label = 'DRAFT')
        AND (instr(m.body, ${lit(marker)}) > 0 OR instr(m.normalized_body, ${lit(marker)}) > 0)`,
  );
  return row?.n ?? -1;
}

/** The first import's phase and how many live Gmail records it holds: aggregates for a run that waits on it. */
function importProgress(dbPath: string): { phase: string; records: number } {
  const [row] = query<{ phase: string | null; records: number }>(
    dbPath,
    `SELECT (SELECT c.phase FROM gmail_cutover_state c JOIN source_accounts a ON a.id = c.account_id
              WHERE a.source = 'gmail' LIMIT 1) AS phase,
            (SELECT COUNT(*) FROM gmail_messages m JOIN source_records r ON r.id = m.record_id AND r.state = 'live')
              AS records`,
  );
  return { phase: row?.phase ?? 'none', records: row?.records ?? 0 };
}

/**
 * R72's guard, called right before each Send: To is exactly the account's address and Cc and Bcc are empty, or the
 * test fails here and nothing is sent. Booleans only, so a failure prints no address.
 */
async function expectOnlyToAccount(reply: Locator, own: string): Promise<void> {
  // Cc and Bcc each show their row by their own control (edit-email-recipients); a chip or pending text counts.
  for (const label of ['Cc', 'Bcc'] as const) {
    const show = reply.getByRole('button', { name: label, exact: true });
    if (await show.isVisible()) await show.click();
  }
  const empty = async (label: RecipientLabel): Promise<boolean> =>
    (await recipientChips(reply, label).count()) === 0 && (await recipientInput(reply, label).inputValue()) === '';
  const to = await recipientAddresses(reply, 'To');
  const guard = {
    toIsAccount:
      to.length === 1 &&
      to[0]!.trim().toLowerCase() === own &&
      (await recipientInput(reply, 'To').inputValue()).trim() === '',
    ccEmpty: await empty('Cc'),
    bccEmpty: await empty('Bcc'),
  };
  console.log(`${TAG} recipient guard: ${JSON.stringify(guard)}`);
  expect(guard, 'the reply goes to the account alone; nothing was sent').toEqual({
    toIsAccount: true,
    ccEmpty: true,
    bccEmpty: true,
  });
}

type Toasts = { __composeToasts: string[] };
const sentNotices = (page: Page) =>
  page.evaluate(() => (window as unknown as Toasts).__composeToasts.filter((m) => m === 'Message sent').length);

test.use({ actionTimeout: 30_000 });

test.describe('Gmail compose against a real Google account (opt-in)', () => {
  // One real send per run: a retry would send again.
  test.describe.configure({ retries: 0 });
  let app: Awaited<ReturnType<typeof launchServices>>;
  let page: Page;
  let userDataDir: string;
  let consoleErrors = 0;

  test.beforeAll(async () => {
    // Hooks keep their own timeout (the config's 60 s) whatever the test sets: launching gets 2 minutes.
    test.setTimeout(2 * 60_000);
    test.skip(
      !ENABLED,
      'set BRIEF_GMAIL_COMPOSE_QA=1 (with real OAuth client credentials and the owner present) to run',
    );
    userDataDir = mkdtempSync(join(tmpdir(), 'brief-qa-gmail-compose-'));
    app = await launchServices(userDataDir, {});
    page = await app.firstWindow();
    // The window is reached over CDP, outside the test's own contexts, so actionTimeout is set on it too.
    page.setDefaultTimeout(30_000);
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors += 1;
    });
    page.on('pageerror', () => {
      consoleErrors += 1;
    });
    await page.waitForLoadState('domcontentloaded');
    await page.waitForFunction(() => Boolean((window as unknown as { brief?: unknown }).brief), null, {
      timeout: 15_000,
    });
    await page.setViewportSize({ width: 1600, height: 1000 });
    // Every toast from here on, so the sent notice is counted rather than caught in its 2 s.
    await page.evaluate(() => {
      const w = window as unknown as Toasts;
      w.__composeToasts = [];
      window.addEventListener('brief:toast', (e) =>
        w.__composeToasts.push((e as CustomEvent<{ message: string }>).detail.message),
      );
    });
  });
  test.afterAll(async () => {
    // Quitting mid-import can take a while; 60 s would cut the cleanup short.
    test.setTimeout(3 * 60_000);
    await app?.close();
    if (userDataDir && existsSync(userDataDir)) rmSync(userDataDir, { recursive: true, force: true });
  });

  test('Connect → reply to a self-addressed sent message → Undo once → Send → one new SENT message in the thread', async () => {
    // Worst case, about 90 min: consent 5, a candidate 10, save Retries 18, the composer's waits under 3, Send again
    // 18, the reply in the thread 30, one more check 5.
    test.setTimeout(95 * 60_000);
    const dbPath = join(userDataDir, 'brief.db');
    const marker = `Brief compose QA ${randomBytes(6).toString('hex')}`;

    // 1. A fresh consent: read and gmail.compose. A 90-day window, the smallest allowed, keeps the import small; the import is not awaited.
    console.log(`${TAG} Complete the Google consent in the browser that just opened (5 min budget)…`);
    // The window runs in the page: the constant crosses as an argument.
    const state = await page.evaluate(
      (days) =>
        (
          window as unknown as { brief: { connectConnector(id: string, o?: unknown): Promise<ConnectorState> } }
        ).brief.connectConnector('gmail', { backfillDays: days }),
      IMPORT_DAYS,
    );
    expect(state.status, state.error ?? '').toBe('connected');
    const [account] = query<{ accountKey: string }>(
      dbPath,
      "SELECT account_key AS accountKey FROM source_accounts WHERE source = 'gmail'",
    );
    expect(account, 'one Gmail account').toBeDefined();
    const own = account!.accountKey.toLowerCase();
    const senders = await page.evaluate(async () => (await window.brief.composeAccounts()).map((a) => a.address));
    const mayCompose = senders.some((a) => a.toLowerCase() === own);
    console.log(`${TAG} compose accounts: ${senders.length}, this account may send: ${mayCompose}`);
    expect(mayCompose, 'the consent granted gmail.compose').toBe(true);
    const lastSuccess = async () =>
      page.evaluate(
        async () => (await window.brief.listSourceSyncStatus()).find((s) => s.source === 'gmail')?.lastSuccessAt ?? 0,
      );
    const requestCheck = () =>
      page.evaluate((key) => window.brief.connectConnector('gmail', { accountKey: key }), account!.accountKey);

    // 2. A sent message the account wrote to itself only, as soon as the import holds one (a check is asked for every
    // 2 minutes, for 10 minutes), found on a page of Inbox › Sent so the reader can open it. None: the test stops here,
    // before any write.
    let candidates = selfOnlySent(dbPath);
    let candidateChecks = 0;
    const candidateDeadline = Date.now() + 10 * 60_000;
    let nextCheck = Date.now() + 2 * 60_000;
    while (candidates.length === 0 && Date.now() < candidateDeadline) {
      if (Date.now() >= nextCheck) {
        candidateChecks += 1;
        await requestCheck();
        nextCheck = Date.now() + 2 * 60_000;
      }
      await page.waitForTimeout(3_000);
      candidates = selfOnlySent(dbPath);
    }
    console.log(`${TAG} self-addressed sent messages held: ${candidates.length}; checks asked ${candidateChecks}`);
    expect(
      candidates.length,
      `send yourself one message from Gmail (within ${IMPORT_DAYS} days) first, then run again; nothing was written`,
    ).toBeGreaterThan(0);
    const target = await page.evaluate(
      async (ids) => {
        const wanted = new Set(ids);
        let cursor: string | undefined;
        for (let pages = 0; pages < 20; pages += 1) {
          const sent = await window.brief.inboxSent({
            choice: { kind: 'source', source: 'gmail', accountId: null },
            limit: 50,
            ...(cursor === undefined ? {} : { cursor }),
          });
          const row = sent.rows.find((r) => r.recordId !== null && r.conversation !== null && wanted.has(r.recordId));
          if (row) return { recordId: row.recordId!, conversation: JSON.stringify(row.conversation) };
          if (!sent.next) return null;
          cursor = sent.next;
        }
        return null;
      },
      candidates.map((c) => c.recordId),
    );
    expect(target, 'a self-addressed sent message listed in Inbox › Sent').not.toBeNull();
    const threadId = candidates.find((c) => c.recordId === target!.recordId)!.threadId;
    // Not waiting for the import (owner's call, 2026-10-17): it fetches at Gmail's per-user rate, so the save below may
    // be refused as busy and is retried.
    console.log(`${TAG} import done before writing: ${(await lastSuccess()) > 0}`);
    const params = new URLSearchParams({ source: 'gmail', record: target!.recordId, group: target!.conversation });
    await page.evaluate((h) => {
      location.hash = h;
    }, `/inbox/sent?${params.toString()}`);
    await expect(page.getByTestId('inbox-email-history')).toBeVisible({ timeout: 30_000 });
    const message = page.locator(`[data-inbox-email=${JSON.stringify(target!.recordId)}]`);
    await expect(message).toBeVisible({ timeout: 30_000 });
    // The selected email's existing Reply owner is in the compact shared header.
    await page.locator('[data-selected-email-actions]').getByRole('button', { name: 'Reply', exact: true }).click();

    // 3. Reply opens addressed to the account (R71). Write and wait for the autosave to reach Gmail.
    const reply = page
      .getByRole('region', { name: 'Reply box', exact: true })
      .getByRole('region', { name: 'Reply', exact: true });
    const status = reply.locator('.mail-composer__status [role="status"]');
    await reply.getByRole('textbox', { name: 'editable markdown' }).fill(marker);
    // The box shows To as chips from the reply preview; a Reply's subject shows behind Edit subject
    // (edit-email-recipients).
    await expect(recipientChips(reply, 'To')).not.toHaveCount(0, { timeout: 30_000 });
    const editSubject = reply.getByRole('button', { name: 'Edit subject', exact: true });
    if (await editSubject.isVisible()) await editSubject.click();
    // A boolean, so a failure prints no subject.
    const subject = reply.getByLabel('Subject', { exact: true });
    await expect.poll(async () => /^re:/i.test(await subject.inputValue())).toBe(true);
    // Gmail busy after main's own three retries: press Retry as a person would, a minute apart, at most fifteen times.
    let saveRetries = 0;
    for (;;) {
      await expect(status).toHaveText(/Saved to Gmail|Gmail is busy/, { timeout: 60_000 });
      if (((await status.textContent()) ?? '').includes('Saved to Gmail')) break;
      expect(saveRetries, 'Gmail stayed busy after fifteen Retry presses; nothing was sent').toBeLessThan(15);
      saveRetries += 1;
      await page.waitForTimeout(60_000);
      await reply.getByRole('button', { name: 'Retry', exact: true }).click();
    }
    console.log(`${TAG} save Retry presses: ${saveRetries}`);

    // 4. No held-draft check (owner's call, 2026-10-17): Brief holds the saved draft only after the first import, which
    // outlasts a run on a large mailbox. The composer's recipient guard runs before each Send; the probe (docs/
    // validation/gmail-compose.md) is the evidence for what gog writes as a reply's recipients.

    // 5. Send and Undo once: the draft stays and nothing goes out.
    await expect(status).toHaveText('Saved to Gmail');
    await expectOnlyToAccount(reply, own);
    // Logged only: the import may still bring older SENT messages into this thread, so no assertion rests on it.
    const sentBefore = sentInThread(dbPath, threadId);
    const noticesBefore = await sentNotices(page);
    await reply.getByRole('button', { name: 'Send', exact: true }).click();
    await reply.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(status).toHaveText('Saved to Gmail', { timeout: 15_000 });
    await page.waitForTimeout(UNDO_SEND_MS + 1_000);
    const noticesAfterUndo = (await sentNotices(page)) - noticesBefore;
    console.log(`${TAG} sent notices after Undo: ${noticesAfterUndo}`);
    expect(noticesAfterUndo).toBe(0);
    await expect(status).toHaveText('Saved to Gmail');

    // 6. Send again, past the Undo window, to the app's one sent notice. A send refused as busy (a 429: Gmail did not
    // take it) shows Not sent with Send again; press it as a person would, a minute apart, at most fifteen times (owner's
    // call, 2026-10-17: the first import holds Gmail's per-user quota). Any other outcome, an unknown one above all, is
    // never sent again: the test stops.
    let sendAgainPresses = 0;
    let sendButton = 'Send';
    for (;;) {
      await expectOnlyToAccount(reply, own);
      await reply.getByRole('button', { name: sendButton, exact: true }).click();
      await expect(status).toHaveText('Sending…');
      await expect
        .poll(
          async () =>
            (await sentNotices(page)) > noticesBefore ||
            /Not sent|could not tell|Check again/i.test((await status.textContent().catch(() => '')) ?? ''),
          { timeout: 2 * 60_000, intervals: [1_000] },
        )
        .toBe(true);
      if ((await sentNotices(page)) > noticesBefore) break;
      const text = (await status.textContent()) ?? '';
      expect(
        /Not sent/.test(text) && /Gmail is busy/.test(text),
        'a send not refused as busy is never sent again',
      ).toBe(true);
      expect(sendAgainPresses, 'Gmail stayed busy after fifteen Send again presses; nothing was sent').toBeLessThan(15);
      sendAgainPresses += 1;
      sendButton = 'Send again';
      await page.waitForTimeout(60_000);
    }
    console.log(`${TAG} Send again presses: ${sendAgainPresses}`);
    await expect.poll(() => sentNotices(page)).toBe(noticesBefore + 1);
    await expect(reply).toHaveCount(0);

    // 7. The Gmail check brings the reply into the thread, after the first import: the send asks for one; every
    // 3 minutes Connect again asks for another (as qa-real-gmail.spec.ts does), for up to 30 minutes.
    let checksRequested = 0;
    let lastAsk = Date.now();
    await expect
      .poll(
        async () => {
          if (Date.now() - lastAsk > 3 * 60_000) {
            checksRequested += 1;
            lastAsk = Date.now();
            const progress = importProgress(dbPath);
            console.log(`${TAG} import: phase ${progress.phase}, live Gmail records ${progress.records}`);
            await requestCheck();
          }
          return sentInThread(dbPath, threadId, marker);
        },
        {
          message: 'the sent reply reached Brief (it was sent: the app said Message sent; check Gmail Sent)',
          timeout: 30 * 60_000,
          intervals: [3_000],
        },
      )
      .toBeGreaterThan(0);
    // One more completed check, so a duplicate would have arrived too.
    const seenAt = await lastSuccess();
    await expect.poll(lastSuccess, { timeout: 5 * 60_000, intervals: [3_000] }).toBeGreaterThan(seenAt);
    const sentAfter = sentInThread(dbPath, threadId);
    const markerSent = sentInThread(dbPath, threadId, marker);
    console.log(
      `${TAG} SENT in thread before ${sentBefore}, after ${sentAfter}; with the marker ${markerSent}; drafts with the marker ${draftsHolding(dbPath, marker)}; checks requested ${checksRequested}`,
    );
    // R74: exactly one SENT message in the thread holds this run's marker; the thread's other SENT messages are not
    // compared, since a late import can change them.
    expect(markerSent).toBe(1);
    expect(await sentNotices(page)).toBe(noticesBefore + 1);

    // 8. The body never reached the log (main.log and its rotations; a marker is unique to this run).
    const leaks = ['main.log', 'main.1.log']
      .map((name) => join(DEV_LOGS, name))
      .filter((file) => existsSync(file))
      .filter((file) => readFileSync(file, 'utf8').includes(marker)).length;
    console.log(`${TAG} log files holding the marker: ${leaks}; console errors: ${consoleErrors}`);
    expect(leaks).toBe(0);
    expect(consoleErrors).toBe(0);
  });
});
