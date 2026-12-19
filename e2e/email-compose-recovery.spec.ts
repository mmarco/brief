/**
 * Relaunch recovers private local preparation without a provider save or a send (REV-06), and a lost Gmail send keeps
 * Outcome unknown with a read-only Check again (REV-07). The Gmail rows drive the fixture Gmail web app through
 * `globalThis.__briefBrowserFixture.gmail` (add-browser-session-sources task 17.1): `setSendOutcome('lost')` answers a
 * send with nothing in Sent, `setSendOutcome('held')` sends but shows the Sent message only at `releaseHeldSends()`,
 * and `failNextSave()` refuses every later draft save. The fixture Gmail's state file (`BRIEF_GMAIL_FIXTURE_STATE`) is
 * the dispatch counter: its `sendCalls` (every send of the compose form) and its Sent messages.
 */
import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { closeSenderCard, openSenderCard } from './helpers/inbox';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ComposeAccount } from '../src/shared/web/emailCompose';
import {
  composeRegion,
  closeEmailFixture,
  connectFixtureMail,
  expectSendStarted,
  mailFixtureProviders,
  fillComposeBody,
  fixtureProfile,
  gmailFixtureState,
  launchEmailFixture,
  navigateMail,
  removeFixtureProfile,
  reportComposeStatusFailure,
  addRecipient,
  recipientAddresses,
  readerReplyBox,
  toolbarReply,
} from './helpers/emailComposeFixture';
import { connectGoogleFixture, reconnectGoogleFixture } from './helpers/googleBrowserFixture';
import { FIXTURE_MAILBOX_IDS } from './helpers/gmailFixtureMail';
import { OUTLOOK_PERSONAL } from './helpers/outlookBrowserFixture';

test('a blank-subject private draft survives restart for every fixture mail account', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('email-compose-recovery');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const accounts = await connectFixtureMail(launched.page, launched.app, profile);
    for (const provider of mailFixtureProviders) {
      const account = accounts[provider]!;
      await navigateMail(
        launched.page,
        `/inbox/compose?source=${provider}&account=${encodeURIComponent(account.accountId)}`,
      );
      const composer = composeRegion(launched.page);
      await expect(composer).toBeVisible();
      await addRecipient(composer, 'To', 'ana@example.test');
      await fillComposeBody(launched.page, `Private recovery for ${provider}`);
      await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved in Brief', {
        timeout: 20_000,
      });
      await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
      await composer.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(launched.page.locator('.mail-composer')).toHaveCount(0);
      await expect(launched.page).not.toHaveURL(/#\/inbox\/compose(?:\?|$)/);
    }
    await closeEmailFixture(launched);
    launched = await launchEmailFixture(profile);
    for (const provider of mailFixtureProviders) {
      const account = accounts[provider]!;
      await navigateMail(
        launched.page,
        `/inbox/drafts?source=${provider}&account=${encodeURIComponent(account.accountId)}`,
      );
      const row = launched.page
        .getByTestId('inbox-outbox-list')
        .getByTestId('inbox-row')
        .filter({ hasText: `Private recovery for ${provider}` });
      await expect(row).toHaveCount(1);
      // The draft's place is in the sender card's header (compact-inbox-density-and-controls D1).
      await expect((await openSenderCard(launched.page, row)).getByTestId('inbox-sender-card-head')).toContainText(
        'Saved in Brief',
      );
      await closeSenderCard(launched.page);
      await row.click();
      const resumed = composeRegion(launched.page, 'Edit draft');
      await expect(resumed.getByRole('textbox', { name: 'editable markdown' })).toContainText(
        `Private recovery for ${provider}`,
      );
      await expect(resumed.getByLabel('Subject', { exact: true })).toHaveValue('');
      await resumed.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(launched.page.locator('.mail-composer')).toHaveCount(0);
      await expect(launched.page).not.toHaveURL(/#\/inbox\/compose(?:\?|$)/);
    }
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

/**
 * How many sends of the compose form reached the fixture Gmail (counted also when no Sent message followed), and the
 * Sent messages it holds beside the fixture mailbox's own.
 */
const fixtureSends = (profile: string) => {
  const boxes = Object.values(gmailFixtureState(profile).mailboxes);
  return {
    calls: boxes.reduce((sum, box) => sum + box.sendCalls, 0),
    sent: boxes.flatMap((box) =>
      box.messages.filter((m) => m.labelIds.includes('SENT') && !FIXTURE_MAILBOX_IDS.includes(m.id)).map((m) => m.id),
    ),
  };
};
const fixtureDraftsHolding = (profile: string, text: string) =>
  Object.values(gmailFixtureState(profile).mailboxes).flatMap((box) =>
    box.drafts.filter((draft) => draft.text.includes(text)),
  );

type FixtureApp = Awaited<ReturnType<typeof launchEmailFixture>>['app'];

/** The compose controls of the fixture Gmail web app in main (fixture mode only); a relaunch resets them. */
type InMain = {
  __briefBrowserFixture: {
    gmail: { setSendOutcome(outcome: 'ok' | 'lost' | 'held'): void; releaseHeldSends(): number; failNextSave(): void };
  };
};
const gmailControl = (app: FixtureApp) => ({
  setSendOutcome: (outcome: 'ok' | 'lost' | 'held') =>
    app.evaluate(
      (_electron, o) => (globalThis as unknown as InMain).__briefBrowserFixture.gmail.setSendOutcome(o),
      outcome,
    ),
  releaseHeldSends: () =>
    app.evaluate(() => (globalThis as unknown as InMain).__briefBrowserFixture.gmail.releaseHeldSends()),
  failNextSave: () => app.evaluate(() => (globalThis as unknown as InMain).__briefBrowserFixture.gmail.failNextSave()),
});

/** The fixture user signs in to Google in the visible window; returns the Gmail compose account after the import. */
async function connectGmail(launched: { app: FixtureApp; page: Page }, profile: string): Promise<ComposeAccount> {
  const { app, page } = launched;
  await connectGoogleFixture(app, page, profile);
  await expect
    .poll(
      async () =>
        page.evaluate(
          async () =>
            (await window.brief.inspectionSummaries()).find((r) => r.source === 'gmail' && r.accountId)?.phase,
        ),
      { timeout: 60_000 },
    )
    .toBe('complete');
  const accounts = await page.evaluate(() => window.brief.composeAccounts());
  const gmail = accounts.find((account) => account.provider === 'gmail');
  if (!gmail) throw new Error('no-gmail-compose-account');
  return gmail;
}

const composeStatus = (region: ReturnType<typeof composeRegion>) =>
  region.locator('.mail-composer__status [role="status"]');
const outcomeUnknown = (region: ReturnType<typeof composeRegion>) =>
  region.getByRole('status', { name: 'Outcome unknown', exact: true });

/** New messages stay private until Send. */
async function writeGmailMessage(page: Page, account: ComposeAccount, subject: string, body: string) {
  await navigateMail(page, `/inbox/compose?source=gmail&account=${encodeURIComponent(account.accountId)}`);
  const composer = composeRegion(page);
  await expect(composer).toBeVisible();
  await addRecipient(composer, 'To', 'ana@example.test');
  await composer.getByLabel('Subject', { exact: true }).fill(subject);
  await fillComposeBody(page, body);
  try {
    await expect(composeStatus(composer)).toHaveText('Saved in Brief', { timeout: 20_000 });
  } catch (error) {
    await reportComposeStatusFailure(page, 'gmail');
    throw error;
  }
  return composer;
}

/** Send; no Sent message shows in time, so the composer stays on Outcome unknown. */
async function sendIntoUnknown(page: Page, composer: ReturnType<typeof composeRegion>): Promise<void> {
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
  try {
    // Provider draft creation precede the 30 s Sent search.
    await expect(outcomeUnknown(composer)).toBeVisible({ timeout: CHECK_MS });
  } catch (error) {
    await reportComposeStatusFailure(page, 'gmail');
    throw error;
  }
}

/** Opens the private draft whose row holds `text` from Inbox › Drafts. */
async function openPrivateDraft(page: Page, account: ComposeAccount, text: string) {
  await navigateMail(page, `/inbox/drafts?source=gmail&account=${encodeURIComponent(account.accountId)}`);
  const row = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: text });
  await expect(row).toHaveCount(1, { timeout: 20_000 });
  await row.click();
  const composer = composeRegion(page, 'Edit draft');
  await expect(composer.getByRole('textbox', { name: 'editable markdown' })).toContainText(text);
  return composer;
}

/**
 * A Gmail check's wait. Main asks for one check after the unknown send, and a lost send's composer holds no Gmail
 * reads (BUG-016), so this is a ceiling; the account's 60 s cadence is the fallback within it.
 */
const CHECK_MS = 120_000;

test('Gmail lost send stays Outcome unknown across relaunch and Check again never resends', async () => {
  test.setTimeout(420_000);
  const profile = fixtureProfile('email-compose-lost-send');
  const T = {
    goneSubject: 'Lost reply, nothing sent',
    gone: 'Gmail answered the send, and nothing reached Sent.',
    lostSubject: 'Lost reply, message sent',
    lost: 'Gmail sent this, but Brief did not see it in Sent in time.',
    openSubject: 'Lost reply, composer kept open',
    open: 'Gmail sent this too; the composer stayed open until Check again confirmed it.',
  };
  const sentRow = (page: Page, subject: string) =>
    page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: subject });
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    // 1. lost: Gmail answers the send, but nothing reaches Sent and its draft stays.
    launched = await launchEmailFixture(profile);
    const account = await connectGmail(launched, profile);
    await gmailControl(launched.app).setSendOutcome('lost');
    const gone = await writeGmailMessage(launched.page, account, T.goneSubject, T.gone);
    expect(fixtureDraftsHolding(profile, T.gone)).toHaveLength(0);
    expect(fixtureSends(profile)).toEqual({ calls: 0, sent: [] });
    await sendIntoUnknown(launched.page, gone);
    expect(fixtureDraftsHolding(profile, T.gone)).toHaveLength(1);
    // The one dispatch reached the fixture Gmail; it sent nothing.
    expect(fixtureSends(profile)).toEqual({ calls: 1, sent: [] });
    // Check again reads only: still unknown, nothing sent.
    await outcomeUnknown(gone).getByRole('button', { name: 'Check again', exact: true }).click();
    await expect(outcomeUnknown(gone)).toBeVisible();
    await expect(outcomeUnknown(gone).getByRole('button', { name: 'Check again', exact: true })).toBeEnabled();
    expect(fixtureSends(profile)).toEqual({ calls: 1, sent: [] });
    await gone.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(launched.page.locator('.mail-composer')).toHaveCount(0);
    await closeEmailFixture(launched);
    launched = null;

    // 2. Relaunch: the user signs in to Google again; the attempt is still Outcome unknown; Check again reads and
    // never sends.
    launched = await launchEmailFixture(profile);
    await reconnectGoogleFixture(launched.app, launched.page, profile);
    const resumed = await openPrivateDraft(launched.page, account, T.gone);
    await expect(outcomeUnknown(resumed)).toBeVisible();
    await expect(resumed.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await outcomeUnknown(resumed).getByRole('button', { name: 'Check again', exact: true }).click();
    await expect(outcomeUnknown(resumed)).toBeVisible();
    await expect(outcomeUnknown(resumed).getByRole('button', { name: 'Check again', exact: true })).toBeEnabled();
    expect(fixtureSends(profile)).toEqual({ calls: 1, sent: [] });
    await resumed.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(launched.page.locator('.mail-composer')).toHaveCount(0);

    // 3. held with the composer kept open: Gmail sends, but its Sent message shows only after the outcome is unknown.
    // The frozen composer holds no Gmail reads, so acquisition brings in the exact Sent message (it carries the
    // dispatched draft's RFC Message-ID) and Check again (a read) confirms it without a Close (G05-e, BUG-016). The
    // fixture's counter proves the one send.
    await gmailControl(launched.app).setSendOutcome('held');
    const open = await writeGmailMessage(launched.page, account, T.openSubject, T.open);
    await sendIntoUnknown(launched.page, open);
    expect(fixtureSends(profile).calls).toBe(2);
    expect(await gmailControl(launched.app).releaseHeldSends()).toBe(1);
    expect(fixtureSends(profile).sent).toHaveLength(1);
    try {
      await expect(async () => {
        if (await outcomeUnknown(open).isVisible())
          await outcomeUnknown(open)
            .getByRole('button', { name: 'Check again', exact: true })
            .click({ timeout: 2_000 });
        // The composer can stay open showing Sent after Check again confirms the attempt.
        await expect(outcomeUnknown(open)).toHaveCount(0, { timeout: 3_000 });
        expect(attemptStates(profile)).toEqual(['unknown', 'sent-confirmed']);
      }).toPass({ timeout: CHECK_MS, intervals: [2_000] });
    } catch (error) {
      await reportComposeStatusFailure(launched.page, 'gmail');
      throw error;
    }
    expect(fixtureSends(profile).calls).toBe(2);
    expect(fixtureSends(profile).sent).toHaveLength(1);
    await navigateMail(launched.page, `/inbox/sent?source=gmail&account=${encodeURIComponent(account.accountId)}`);
    await expect(sentRow(launched.page, T.openSubject)).toHaveCount(1);

    // 4. held, closed first: Close releases the session; once the Sent message is acquired, the reopened draft's
    // Check again confirms it.
    const lost = await writeGmailMessage(launched.page, account, T.lostSubject, T.lost);
    await sendIntoUnknown(launched.page, lost);
    expect(fixtureSends(profile).calls).toBe(3);
    expect(await gmailControl(launched.app).releaseHeldSends()).toBe(1);
    expect(fixtureSends(profile).sent).toHaveLength(2);
    await lost.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(launched.page.locator('.mail-composer')).toHaveCount(0);
    await navigateMail(launched.page, `/inbox/sent?source=gmail&account=${encodeURIComponent(account.accountId)}`);
    await expect(sentRow(launched.page, T.lostSubject)).toHaveCount(1, { timeout: CHECK_MS });
    const checking = await openPrivateDraft(launched.page, account, T.lost);
    await expect(outcomeUnknown(checking)).toBeVisible();
    await outcomeUnknown(checking).getByRole('button', { name: 'Check again', exact: true }).click();
    try {
      await expect(outcomeUnknown(checking)).toHaveCount(0, { timeout: 20_000 });
      expect(attemptStates(profile)).toEqual(['unknown', 'sent-confirmed', 'sent-confirmed']);
    } catch (error) {
      await reportComposeStatusFailure(launched.page, 'gmail');
      throw error;
    }
    expect(fixtureSends(profile).calls).toBe(3);
    expect(fixtureSends(profile).sent).toHaveLength(2);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

test('failed provider save keeps private text, warns on leave and recovers after relaunch without sending', async () =>
  checkFailedSave(false));
test('failed Gmail reply warns before New message', async () => checkFailedSave(true));

async function checkFailedSave(viaSidebar: boolean): Promise<void> {
  test.setTimeout(240_000);
  const profile = fixtureProfile('email-compose-save-fail');
  const subject = 'Re: Weekly digest';
  const body = 'Kept privately while Gmail refused the save.';
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const account = await connectGmail(launched, profile);
    // A reply still autosaves to Gmail. A new message would stay local until Send.
    await gmailControl(launched.app).failNextSave();
    const { page } = launched;
    const thread = await page.evaluate(async () =>
      (await window.brief.listInboxConversations({ source: 'gmail', limit: 50 })).rows.find(
        (row) => row.representative.title === 'Weekly digest',
      ),
    );
    if (!thread) throw new Error('Missing Gmail fixture thread');
    await navigateMail(page, `/inbox?source=gmail&record=${encodeURIComponent(thread.targetId)}`);
    await expect(page.getByTestId('inbox-email-history')).toBeVisible();
    await toolbarReply(page, page.locator(`[data-inbox-email="${thread.representative.id}"]`));
    const composer = readerReplyBox(page).getByRole('region', { name: 'Reply', exact: true });
    await expect(composer).toBeVisible();
    await expect(composer.getByLabel('Subject', { exact: true })).toHaveValue(subject);
    await composer.getByRole('textbox', { name: 'editable markdown' }).fill(body);
    // The provider save was attempted and refused (the fixture Gmail saved nothing); the text is held on this Mac.
    await expect
      .poll(
        () =>
          launched!.page.evaluate(() => {
            const owner = window as typeof window & {
              __briefComposeE2EDiagnostics?: { statuses: { state: string; operation?: string }[] };
            };
            return (owner.__briefComposeE2EDiagnostics?.statuses ?? []).some(
              (s) => s.state === 'save-failed' || (s.state === 'unknown' && s.operation === 'save'),
            );
          }),
        { timeout: 120_000 },
      )
      .toBe(true);
    await expect(composeStatus(composer)).toHaveText('Saved locally · Not saved to Gmail');
    expect(fixtureDraftsHolding(profile, body)).toHaveLength(0);
    const leave = page.getByRole('alertdialog');
    const link = page.getByRole('link', { name: 'New message' });
    if (viaSidebar) {
      const before = page.url();
      await link.click();
      await expect(leave).toContainText('Your last changes are not saved');
      expect(page.url()).toBe(before);
      await leave.getByRole('button', { name: 'Keep editing' }).click();
      const editor = composer.getByRole('textbox', { name: 'editable markdown' });
      await expect(editor).toContainText(body);
      await expect(composer.getByLabel('Subject', { exact: true })).toHaveValue(subject);
      // Gmail's missing save receipt leaves the outcome uncertain. Keep that existing lock.
      await expect(editor).toHaveAttribute('aria-readonly', 'true');
      await expect(composeStatus(composer)).toHaveText('Saved locally · Not saved to Gmail');
      await link.click();
    }
    const quit = viaSidebar ? null : await requestQuit(launched.app, page);
    await expect(leave).toContainText('Your last changes are not saved', { timeout: 60_000 });
    await leave.getByRole('button', { name: 'Leave anyway', exact: true }).click();
    if (quit) await quit.closed;
    else {
      await expect(page.getByTestId('message-compose')).toBeVisible();
      await closeEmailFixture(launched);
    }
    launched = null;

    // After the relaunch the Google sign-in is gone, so nothing reaches Gmail.
    launched = await launchEmailFixture(profile);
    await navigateMail(launched.page, `/inbox/drafts?source=gmail&account=${encodeURIComponent(account.accountId)}`);
    const row = launched.page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: body });
    await expect(row).toHaveCount(1, { timeout: 20_000 });
    // The draft's place is in the sender card's header (compact-inbox-density-and-controls D1).
    await expect((await openSenderCard(launched.page, row)).getByTestId('inbox-sender-card-head')).toContainText(
      'Saved in Brief',
    );
    await closeSenderCard(launched.page);
    await row.click();
    const resumed = composeRegion(launched.page, 'Edit draft');
    await expect(resumed.getByRole('textbox', { name: 'editable markdown' })).toContainText(body);
    await expect(resumed.getByLabel('Subject', { exact: true })).toHaveValue(subject);
    await expect.poll(() => recipientAddresses(resumed, 'To')).toEqual(['digest@example.net']);
    expect(fixtureDraftsHolding(profile, body)).toHaveLength(0);
    expect(fixtureSends(profile)).toEqual({ calls: 0, sent: [] });
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
}

/** The states of the profile's private send attempts, oldest first. */
const attemptStates = (profile: string): string[] => {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return (db.prepare('SELECT state FROM email_compose_attempts ORDER BY rowid').all() as { state: string }[]).map(
      (row) => row.state,
    );
  } finally {
    db.close();
  }
};

async function quitAfterSend(app: FixtureApp, page: Page): Promise<{ closed: Promise<void> }> {
  await expectSendStarted(page);
  return requestQuit(app, page);
}

async function requestQuit(app: FixtureApp, page: Page): Promise<{ closed: Promise<void> }> {
  // Windows observes the window closing first, then settles the native handle and releases its profile lease.
  const electronApp = app as Partial<ElectronApplication>;
  const closed = (
    electronApp.waitForEvent
      ? electronApp.waitForEvent('close', { timeout: 90_000 })
      : page.waitForEvent('close', { timeout: 90_000 })
  ).then(async () => {
    if (!electronApp.waitForEvent) await app.close();
  });
  await app.evaluate(({ app: electronApp }) => {
    setTimeout(() => electronApp.quit(), 0);
  });
  // Wrapped: an async function's returned promise would be awaited with it.
  return { closed };
}

// REV-32 (D4) for Outlook: the dispatch at quit goes through the fixture Outlook web app once. Its send count lives in
// main's memory, so main writes it into the owned profile as it quits (`will-quit`), and the spec reads it.
test('Outlook normal Quit after Send sends once', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('email-compose-outlook-quit');
  const ledger = join(profile, 'outlook-calls-at-quit.json');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const accounts = await connectFixtureMail(launched.page, launched.app, profile);
    const account = accounts['outlook-mail']!;
    await navigateMail(
      launched.page,
      `/inbox/compose?source=outlook-mail&account=${encodeURIComponent(account.accountId)}`,
    );
    const composer = composeRegion(launched.page);
    await expect(composer).toBeVisible();
    await addRecipient(composer, 'To', 'ana@example.test');
    await composer.getByLabel('Subject', { exact: true }).fill('Outlook sent while quitting');
    await fillComposeBody(launched.page, 'Quit came after Send; Outlook still got this once.');
    try {
      await expect(composeStatus(composer)).toHaveText('Saved in Brief', {
        timeout: 30_000,
      });
    } catch (error) {
      await reportComposeStatusFailure(launched.page, 'outlook-mail');
      throw error;
    }
    await launched.app.evaluate(
      ({ app }, o) => {
        app.once('will-quit', () => {
          const fs = process.getBuiltinModule('node:fs');
          const fixture = (
            globalThis as typeof globalThis & {
              __briefBrowserFixture: { outlook: { sendCalls(email: string): number } };
            }
          ).__briefBrowserFixture;
          fs.writeFileSync(o.file, JSON.stringify(fixture.outlook.sendCalls(o.email)), { mode: 0o600 });
        });
      },
      { file: ledger, email: OUTLOOK_PERSONAL.email },
    );
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    const { closed } = await quitAfterSend(launched.app, launched.page);
    await closed;
    launched = null;
    const sends = JSON.parse(readFileSync(ledger, 'utf8')) as number;
    // One assertion, so a failure shows the attempt's state beside the send count.
    expect({
      sends,
      attempts: attemptStates(profile),
    }).toEqual({ sends: 1, attempts: [expect.stringMatching(/^(accepted|sent-confirmed)$/)] });
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

// REV-32 (D4) "Slow result at quit": under the fixture's `lost` outcome the dispatch made at quit is never confirmed
// in Sent. The quit bound (QUIT_SEND_SETTLE_MS, 30 s from the dispatch) aborts it, Outcome unknown is recorded and
// Brief quits; the relaunch shows Outcome unknown with Check again only, and nothing is sent again.
test('send-hang at quit records Outcome unknown and relaunch offers only Check again', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('email-compose-quit-hang');
  const subject = 'Hung send at quit';
  const body = 'Gmail never answered this send while Brief quit.';
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const account = await connectGmail(launched, profile);
    await gmailControl(launched.app).setSendOutcome('lost');
    const composer = await writeGmailMessage(launched.page, account, subject, body);
    const started = Date.now();
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    const { closed } = await quitAfterSend(launched.app, launched.page);
    await closed;
    launched = null;
    // A lost result must still wait for the dispatch deadline.
    expect(Date.now() - started).toBeGreaterThanOrEqual(30_000);
    expect(fixtureSends(profile)).toEqual({ calls: 1, sent: [] });
    expect(attemptStates(profile)).toEqual(['unknown']);

    launched = await launchEmailFixture(profile);
    await reconnectGoogleFixture(launched.app, launched.page, profile);
    const resumed = await openPrivateDraft(launched.page, account, body);
    await expect(outcomeUnknown(resumed)).toBeVisible();
    await expect(outcomeUnknown(resumed).getByRole('button')).toHaveText(['Check again']);
    await expect(resumed.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await outcomeUnknown(resumed).getByRole('button', { name: 'Check again', exact: true }).click();
    await expect(outcomeUnknown(resumed)).toBeVisible();
    await expect(outcomeUnknown(resumed).getByRole('button', { name: 'Check again', exact: true })).toBeEnabled();
    expect(fixtureSends(profile)).toEqual({ calls: 1, sent: [] });
    expect(attemptStates(profile)).toEqual(['unknown']);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

test('source mode stays editable after a failed rich switch and preserves the latest reply', async () => {
  test.setTimeout(120_000);
  const profile = fixtureProfile('source-recovery');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const accounts = await connectFixtureMail(launched.page, launched.app, profile);
    const gmail = accounts.gmail!;
    const { page } = launched;
    await navigateMail(page, `/inbox/compose?source=gmail&account=${gmail.accountId}`);
    const composer = composeRegion(page);
    await addRecipient(composer, 'To', 'ana@example.test');
    await composer.getByLabel('Subject', { exact: true }).fill('Authored source recovery');
    await fillComposeBody(page, 'Latest unsaved reply.');
    await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    await composer.locator('[aria-label="Source mode"]').click();
    const source = composer.locator('.cm-content');
    const content = 'Latest unsaved reply.\n\n![Logo](https://example.invalid/logo)\n\nLast paragraph.';
    await source.fill(content);
    const saved = () => {
      const db = new Database(join(profile, 'brief.db'), { readonly: true });
      try {
        return db
          .prepare(
            "SELECT revision,json_extract(fields_json,'$.markdown') markdown FROM email_compose_drafts WHERE state='active'",
          )
          .get() as { revision: number; markdown: string };
      } finally {
        db.close();
      }
    };
    await expect.poll(() => saved()?.markdown).toBe(content);
    const revision = saved().revision;
    await composer.locator('[aria-label="Rich text"]').click();
    await expect(source).toBeVisible();
    await expect(source).toContainText('Latest unsaved reply.');
    await expect(source).toContainText('Last paragraph.');
    await expect(composer).toContainText(/Parsing|unsupported/i);
    expect(saved()).toEqual({ revision, markdown: content });
    await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await source.fill('Corrected **reply**.');
    await composer.locator('[aria-label="Rich text"]').click();
    await expect(composer.getByRole('textbox', { name: 'editable markdown' })).toContainText('Corrected reply.');
    expect(fixtureSends(profile).calls).toBe(0);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});
