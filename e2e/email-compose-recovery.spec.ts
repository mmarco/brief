/**
 * Relaunch recovers private local preparation without a provider save or a send (REV-06), and a lost Gmail send keeps
 * Outcome unknown with a read-only Check again (REV-07). The Gmail rows force main's fake through
 * `BRIEF_GMAIL_FIXTURE_COMPOSE` (complete-uat-ws08-compose-sending D8); the fake's shared draft model in the profile's
 * gog home (`gmail-fixture-drafts.json`) is the dispatch counter: its `seq.sendCalls` (every `drafts send` that reached
 * the fake, whether or not its draft still existed) and its written Sent messages.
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
  expectQuitAnnounced,
  mailFixtureProviders,
  fillComposeBody,
  fixtureProfile,
  launchEmailFixture,
  navigateMail,
  removeFixtureProfile,
  reportComposeStatusFailure,
  addRecipient,
  recipientAddresses,
} from './helpers/emailComposeFixture';

test('a blank-subject private draft survives restart for every fixture mail account', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('email-compose-recovery');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const accounts = await connectFixtureMail(launched.page);
    for (const provider of mailFixtureProviders) {
      const account = accounts[provider]!;
      await navigateMail(
        launched.page,
        `/inbox/compose?source=${provider}&account=${encodeURIComponent(account.accountId)}`,
      );
      if (provider === 'outlook-mail') {
        const grant = launched.page.getByRole('dialog', { name: 'Enable sending' });
        await expect(grant).toBeVisible();
        await grant.getByRole('button', { name: 'Enable sending' }).click();
        await expect(grant).toHaveCount(0);
      }
      const composer = composeRegion(launched.page);
      await expect(composer).toBeVisible();
      await addRecipient(composer, 'To', 'ana@example.test');
      await fillComposeBody(launched.page, `Private recovery for ${provider}`);
      await expect(composer.locator('.mail-composer__status [role="status"]')).toContainText('Saved locally', {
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

/** The fixture's Gmail draft model: what main's fake reads and writes before and after each gog command. */
type FixtureGmailState = {
  seq: { draft: number; revision: number; sent: number; sendCalls?: number };
  mailboxes: Record<string, { drafts: { draftId: string; body: string }[]; messages: { id: string }[] }>;
};
const fixtureState = (profile: string): FixtureGmailState | null => {
  try {
    return JSON.parse(
      readFileSync(join(profile, 'gog-home', 'gmail-fixture-drafts.json'), 'utf8'),
    ) as FixtureGmailState;
  } catch (error) {
    // The fixture creates this owned file on its first provider draft write.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
};
/**
 * How many `drafts send` reached Gmail's fake (`seq.sendCalls`, counted even when the draft was already gone, so a
 * re-dispatch after a lost send moves it), and the Sent messages it holds.
 */
const fixtureSends = (profile: string) => {
  const state = fixtureState(profile);
  return {
    calls: state?.seq.sendCalls ?? 0,
    sent: Object.values(state?.mailboxes ?? {}).flatMap((box) => box.messages.filter((m) => m.id.startsWith('fxs'))),
  };
};
const fixtureDraftsHolding = (profile: string, text: string) =>
  Object.values(fixtureState(profile)?.mailboxes ?? {}).flatMap((box) =>
    box.drafts.filter((draft) => draft.body.includes(text)),
  );

async function connectGmail(page: Page): Promise<ComposeAccount> {
  await page.evaluate(() => window.brief.connectConnector('gmail'));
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

/** A new Gmail message saved to Gmail's fake, ready to send. */
async function writeGmailMessage(page: Page, account: ComposeAccount, subject: string, body: string) {
  await navigateMail(page, `/inbox/compose?source=gmail&account=${encodeURIComponent(account.accountId)}`);
  const composer = composeRegion(page);
  await expect(composer).toBeVisible();
  await addRecipient(composer, 'To', 'ana@example.test');
  await composer.getByLabel('Subject', { exact: true }).fill(subject);
  await fillComposeBody(page, body);
  try {
    await expect(composeStatus(composer)).toHaveText('Saved to Gmail', { timeout: 20_000 });
  } catch (error) {
    await reportComposeStatusFailure(page, 'gmail');
    throw error;
  }
  return composer;
}

/** Send past Undo; the fake loses the reply, so the composer stays on Outcome unknown. */
async function sendIntoUnknown(page: Page, composer: ReturnType<typeof composeRegion>): Promise<void> {
  await composer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  try {
    await expect(outcomeUnknown(composer)).toBeVisible({ timeout: 20_000 });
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
    goneSubject: 'Lost reply, draft gone',
    gone: 'The draft vanished and nothing reached Sent.',
    lostSubject: 'Lost reply, message sent',
    lost: 'Gmail sent this, but the reply never came back.',
    openSubject: 'Lost reply, composer kept open',
    open: 'Gmail sent this too; the composer stayed open until Check again confirmed it.',
  };
  const sentRow = (page: Page, subject: string) =>
    page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: subject });
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    // 1. send-lost-gone: the reply is lost, the draft is gone and nothing is in Sent.
    launched = await launchEmailFixture(profile, { BRIEF_GMAIL_FIXTURE_COMPOSE: 'send-lost-gone' });
    const account = await connectGmail(launched.page);
    const gone = await writeGmailMessage(launched.page, account, T.goneSubject, T.gone);
    expect(fixtureDraftsHolding(profile, T.gone)).toHaveLength(1);
    await sendIntoUnknown(launched.page, gone);
    expect(fixtureDraftsHolding(profile, T.gone)).toHaveLength(0);
    // The one dispatch reached the fake; it sent nothing.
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

    // 2. Relaunch (now under send-lost): the attempt is still Outcome unknown; Check again reads and never sends.
    launched = await launchEmailFixture(profile, { BRIEF_GMAIL_FIXTURE_COMPOSE: 'send-lost' });
    const resumed = await openPrivateDraft(launched.page, account, T.gone);
    await expect(outcomeUnknown(resumed)).toBeVisible();
    await expect(resumed.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await outcomeUnknown(resumed).getByRole('button', { name: 'Check again', exact: true }).click();
    await expect(outcomeUnknown(resumed)).toBeVisible();
    await expect(outcomeUnknown(resumed).getByRole('button', { name: 'Check again', exact: true })).toBeEnabled();
    expect(fixtureSends(profile)).toEqual({ calls: 1, sent: [] });
    await resumed.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(launched.page.locator('.mail-composer')).toHaveCount(0);

    // 3. send-lost with the composer kept open: Gmail sends, the reply is lost. The frozen composer holds no Gmail
    // reads, so acquisition brings in the exact Sent message (it carries the dispatched draft's RFC Message-ID) and
    // Check again (a read) confirms it without a Close (G05-e, BUG-016). The fake's counter proves the one send.
    const open = await writeGmailMessage(launched.page, account, T.openSubject, T.open);
    await sendIntoUnknown(launched.page, open);
    expect(fixtureSends(profile).calls).toBe(2);
    expect(fixtureSends(profile).sent).toHaveLength(1);
    try {
      await expect(async () => {
        await outcomeUnknown(open).getByRole('button', { name: 'Check again', exact: true }).click({ timeout: 2_000 });
        // Sent confirmed ends the composer.
        await expect(open).toHaveCount(0, { timeout: 3_000 });
      }).toPass({ timeout: CHECK_MS, intervals: [2_000] });
    } catch (error) {
      await reportComposeStatusFailure(launched.page, 'gmail');
      throw error;
    }
    expect(fixtureSends(profile).calls).toBe(2);
    expect(fixtureSends(profile).sent).toHaveLength(1);
    await navigateMail(launched.page, `/inbox/sent?source=gmail&account=${encodeURIComponent(account.accountId)}`);
    await expect(sentRow(launched.page, T.openSubject)).toHaveCount(1);

    // 4. send-lost, closed first: Close releases the session; once the Sent message is acquired, the reopened draft's
    // Check again confirms it.
    const lost = await writeGmailMessage(launched.page, account, T.lostSubject, T.lost);
    await sendIntoUnknown(launched.page, lost);
    expect(fixtureSends(profile).calls).toBe(3);
    expect(fixtureSends(profile).sent).toHaveLength(2);
    await lost.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(launched.page.locator('.mail-composer')).toHaveCount(0);
    await navigateMail(launched.page, `/inbox/sent?source=gmail&account=${encodeURIComponent(account.accountId)}`);
    await expect(sentRow(launched.page, T.lostSubject)).toHaveCount(1, { timeout: CHECK_MS });
    const checking = await openPrivateDraft(launched.page, account, T.lost);
    await expect(outcomeUnknown(checking)).toBeVisible();
    await outcomeUnknown(checking).getByRole('button', { name: 'Check again', exact: true }).click();
    try {
      // Sent confirmed ends the composer.
      await expect(checking).toHaveCount(0, { timeout: 20_000 });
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

test('failed provider save keeps private text, warns on leave and recovers after relaunch without sending', async () => {
  test.setTimeout(240_000);
  const profile = fixtureProfile('email-compose-save-fail');
  const subject = 'Provider save refused';
  const body = 'Kept privately while Gmail refused the save.';
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile, { BRIEF_GMAIL_FIXTURE_COMPOSE: 'save-fail' });
    const account = await connectGmail(launched.page);
    await navigateMail(launched.page, `/inbox/compose?source=gmail&account=${encodeURIComponent(account.accountId)}`);
    const composer = composeRegion(launched.page);
    await expect(composer).toBeVisible();
    await addRecipient(composer, 'To', 'ana@example.test');
    await composer.getByLabel('Subject', { exact: true }).fill(subject);
    await fillComposeBody(launched.page, body);
    // The provider save was attempted and refused (the fake wrote nothing); the text is held on this Mac.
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
        { timeout: 20_000 },
      )
      .toBe(true);
    await expect(composeStatus(composer)).toHaveText('Saved locally · Not saved to Gmail');
    expect(fixtureDraftsHolding(profile, body)).toHaveLength(0);
    // Close warns: the last changes are not at the provider.
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
    const leave = launched.page.getByRole('alertdialog');
    await expect(leave).toContainText('Your last changes are not saved');
    await leave.getByRole('button', { name: 'Leave anyway', exact: true }).click();
    await expect(launched.page.locator('.mail-composer')).toHaveCount(0);
    await closeEmailFixture(launched);
    launched = null;

    launched = await launchEmailFixture(profile, { BRIEF_GMAIL_FIXTURE_COMPOSE: 'save-fail' });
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
    await expect.poll(() => recipientAddresses(resumed, 'To')).toEqual(['ana@example.test']);
    expect(fixtureDraftsHolding(profile, body)).toHaveLength(0);
    expect(fixtureSends(profile)).toEqual({ calls: 0, sent: [] });
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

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

type FixtureApp = Awaited<ReturnType<typeof launchEmailFixture>>['app'];

/**
 * A normal Quit (Command-Q's `app.quit()`) during Undo (REV-32, D4). It waits for main's drain to announce the quit on
 * the pending Send (an `undo` status with `quitting`), not for the quitting note: the note shows only while the
 * countdown runs, so under load it can already be gone, and the outcome is pinned by the counters after the quit.
 * The note's rendering is MailComposer.test.ts's. Returns a promise that settles once the process has gone.
 */
async function quitDuringUndo(app: FixtureApp, page: Page): Promise<{ closed: Promise<void> }> {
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
  await expectQuitAnnounced(page);
  // Wrapped: an async function's returned promise would be awaited with it.
  return { closed };
}

// REV-32 (D4) for Outlook: the dispatch at quit goes through main's Graph fake once. The fake's call ledger lives in
// main's memory, so main writes it into the owned profile as it quits (`will-quit`), and the spec counts its sends.
test('Outlook normal Quit during Undo sends once', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('email-compose-outlook-quit');
  const ledger = join(profile, 'outlook-calls-at-quit.json');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const accounts = await connectFixtureMail(launched.page);
    const account = accounts['outlook-mail']!;
    await navigateMail(
      launched.page,
      `/inbox/compose?source=outlook-mail&account=${encodeURIComponent(account.accountId)}`,
    );
    const grant = launched.page.getByRole('dialog', { name: 'Enable sending' });
    await expect(grant).toBeVisible();
    await grant.getByRole('button', { name: 'Enable sending' }).click();
    await expect(grant).toHaveCount(0);
    const composer = composeRegion(launched.page);
    await expect(composer).toBeVisible();
    await addRecipient(composer, 'To', 'ana@example.test');
    await composer.getByLabel('Subject', { exact: true }).fill('Outlook sent while quitting');
    await fillComposeBody(launched.page, 'Quit came during Undo; Outlook still got this once.');
    try {
      await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved to Outlook', {
        timeout: 30_000,
      });
    } catch (error) {
      await reportComposeStatusFailure(launched.page, 'outlook-mail');
      throw error;
    }
    await launched.app.evaluate(({ app }, file) => {
      app.once('will-quit', () => {
        const fs = process.getBuiltinModule('node:fs');
        const hook = (globalThis as typeof globalThis & { __briefOutlookFixture: { calls(): string[] } })
          .__briefOutlookFixture;
        fs.writeFileSync(file, JSON.stringify(hook.calls()), { mode: 0o600 });
      });
    }, ledger);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    const { closed } = await quitDuringUndo(launched.app, launched.page);
    await closed;
    launched = null;
    const calls = JSON.parse(readFileSync(ledger, 'utf8')) as string[];
    // One assertion, so a failure shows the attempt's state beside the send count.
    expect({
      sends: calls.filter((call) => /^POST \/v1\.0\/me\/messages\/[^/]+\/send$/.test(call)).length,
      attempts: attemptStates(profile),
    }).toEqual({ sends: 1, attempts: [expect.stringMatching(/^(accepted|sent-confirmed)$/)] });
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

// REV-32 (D4) "Slow result at quit": under send-hang the dispatch made at quit never answers. The quit bound
// (QUIT_SEND_SETTLE_MS, 30 s from the dispatch) aborts it, Outcome unknown is recorded and Brief quits; the relaunch
// shows Outcome unknown with Check again only, and nothing is sent again.
test('send-hang at quit records Outcome unknown and relaunch offers only Check again', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('email-compose-quit-hang');
  const subject = 'Hung send at quit';
  const body = 'Gmail never answered this send while Brief quit.';
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile, { BRIEF_GMAIL_FIXTURE_COMPOSE: 'send-hang' });
    const account = await connectGmail(launched.page);
    const composer = await writeGmailMessage(launched.page, account, subject, body);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    const started = Date.now();
    const { closed } = await quitDuringUndo(launched.app, launched.page);
    await closed;
    launched = null;
    // The countdown (5 s) and the bound (30 s) both ran before Brief quit.
    expect(Date.now() - started).toBeGreaterThanOrEqual(30_000);
    expect(fixtureSends(profile)).toEqual({ calls: 1, sent: [] });
    expect(attemptStates(profile)).toEqual(['unknown']);

    launched = await launchEmailFixture(profile, { BRIEF_GMAIL_FIXTURE_COMPOSE: 'send-hang' });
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
    const accounts = await connectFixtureMail(launched.page);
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
