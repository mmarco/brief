/**
 * Shared authoring and private Drafts recovery across the three isolated mail fixtures. Gmail goes through the browser
 * session and the fixture Gmail web app (add-browser-session-sources task 17.1): the user signs in to Google in the
 * visible window, and `BRIEF_GMAIL_FIXTURE_STATE` keeps the fixture's Gmail in the profile's state file, where the spec
 * reads its drafts and its send count. A new start has no signed-in fixture session: the user reconnects before Gmail
 * writes.
 */
import { addComposerLink, guideURL } from './helpers/composerLink';
import { test, expect } from '@playwright/test';
import {
  composeRegion,
  closeEmailFixture,
  connectFixtureMail,
  mailFixtureProviders,
  fillComposeBody,
  fixtureProfile,
  launchEmailFixture,
  navigateMail,
  removeFixtureProfile,
  reportComposeStatusFailure,
  drawHistoryMessage,
  gmailFixtureDrafts,
  gmailFixtureSendCalls,
  readerReplyBox,
  toolbarReply,
  addRecipient,
  recipientAddresses,
  recipientChips,
  recipientInput,
} from './helpers/emailComposeFixture';
import { holdRequest } from './helpers/heldRequest';
import { connectGoogleFixture, GOOGLE_FIXTURE_EMAIL, reconnectGoogleFixture } from './helpers/googleBrowserFixture';
import { OUTLOOK_PERSONAL, restoreMicrosoftSessions } from './helpers/outlookBrowserFixture';
import { APPLE_FIXTURE_EMAIL, connectAppleFixture, waitForAppleCalendarPause } from './helpers/appleBrowserFixture';
import { closeSenderCard, emailTargetPlaced, openSenderCard, readerBody, settledInboxFixtures } from './helpers/inbox';
import { readonlyCount, readonlyRows } from './helpers/readonlySql';
import type { MailProvider } from '../src/shared/web/emailCompose';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const label: Record<MailProvider, string> = {
  gmail: 'Gmail',
  'apple-mail': 'Apple Mail',
  'outlook-mail': 'Outlook',
};

test(
  process.platform === 'darwin'
    ? 'Gmail, Apple Mail and Outlook keep one formatted composer and reopen exact private drafts'
    : 'Gmail and Outlook keep one formatted composer and reopen exact private drafts',
  async () => {
    test.setTimeout(300_000);
    const profile = fixtureProfile('email-compose');
    let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
    try {
      launched = await launchEmailFixture(profile);
      const { page, app } = launched;
      const accounts = await connectFixtureMail(page, app, profile);
      for (const provider of mailFixtureProviders) {
        const account = accounts[provider]!;
        const subject = `Fixture ${label[provider]} private draft`;
        const body = `A formatted note for ${label[provider]}.`;
        await navigateMail(page, `/inbox/compose?source=${provider}&account=${encodeURIComponent(account.accountId)}`);
        const composer = composeRegion(page);
        await expect(composer).toBeVisible();
        await expect(composer).toContainText(account.address);
        await addRecipient(composer, 'To', 'ana@example.test');
        await composer.getByLabel('Subject', { exact: true }).fill(subject);
        await fillComposeBody(page, body);
        await addComposerLink(
          page,
          composer,
          composer.getByRole('textbox', { name: 'editable markdown' }),
          'formatted',
          true,
        );
        try {
          await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved in Brief', {
            timeout: 20_000,
          });
        } catch (error) {
          await reportComposeStatusFailure(page, provider);
          throw error;
        }
        await composer.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(page.locator('.mail-composer')).toHaveCount(0);
        await expect(page).not.toHaveURL(/#\/inbox\/compose(?:\?|$)/);

        await navigateMail(page, `/inbox/drafts?source=${provider}&account=${encodeURIComponent(account.accountId)}`);
        const row = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: subject });
        await expect(row).toHaveCount(1);
        // The draft's place is in the sender card's header (compact-inbox-density-and-controls D1).
        await expect((await openSenderCard(page, row)).getByTestId('inbox-sender-card-head')).toContainText(
          'Saved in Brief',
        );
        await closeSenderCard(page);
        await row.click();
        await expect(page).toHaveURL(/#\/inbox\/compose\?.*resume=/);
        const resumed = composeRegion(page, 'Edit draft');
        await expect(resumed.getByLabel('Subject', { exact: true })).toHaveValue(subject);
        await expect(resumed.getByRole('textbox', { name: 'editable markdown' })).toContainText(body);
        await expect(resumed.getByRole('link', { name: 'formatted' })).toHaveAttribute('href', guideURL);
        await resumed.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(page.locator('.mail-composer')).toHaveCount(0);
        await expect(page).not.toHaveURL(/#\/inbox\/compose(?:\?|$)/);
      }
    } finally {
      if (launched) await closeEmailFixture(launched);
      removeFixtureProfile(profile);
    }
  },
);

test('New message sends one formatted iCloud email with an attachment through the saved HTML wrapper', async () => {
  test.skip(process.platform !== 'darwin', 'Uses the Apple Mail fixture on macOS');
  test.setTimeout(300_000);
  const profile = fixtureProfile('icloud-new-message');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const { page, app } = launched;
    const connected = await connectAppleFixture(app, page, profile);
    expect(connected.status, connected.error).toBe('connected');
    await waitForAppleCalendarPause(page);
    const account = await page.evaluate(async () =>
      (await window.brief.composeAccounts()).find((item) => item.provider === 'apple-mail'),
    );
    expect(account?.address).toBe(APPLE_FIXTURE_EMAIL);
    await page.getByRole('link', { name: 'New message' }).click();
    const sender = page.getByLabel('Send via');
    await expect(sender).toBeEnabled();
    if ((await sender.inputValue()) !== account!.accountId) await sender.selectOption(account!.accountId);
    await expect(sender).toHaveValue(account!.accountId);
    const composer = composeRegion(page);
    await addRecipient(composer, 'To', 'ana@example.test');
    await composer.getByLabel('Subject', { exact: true }).fill('iCloud wrapper');
    await fillComposeBody(page, 'Read the guide.');
    await addComposerLink(page, composer, composer.getByRole('textbox', { name: 'editable markdown' }), 'guide', true);
    const path = join(realpathSync(profile), 'guide.txt');
    writeFileSync(path, 'Fixture attachment');
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, path);
    await composer.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(composer).toContainText('guide.txt');
    await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText('Saved in Brief');
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    await expect
      .poll(
        () =>
          readonlyCount(
            join(profile, 'brief.db'),
            "SELECT count(*) n FROM email_compose_attempts WHERE state='sent-confirmed'",
          ),
        { timeout: 120_000 },
      )
      .toBe(1);
    const writes = await app.evaluate(() => {
      const fixture = (globalThis as unknown as { __briefBrowserFixture: { icloud: { mail: { writes(): string[] } } } })
        .__briefBrowserFixture;
      return fixture.icloud.mail.writes();
    });
    expect(writes.filter((path) => path === 'draft/send')).toHaveLength(1);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

test('Apple Mail Inbox reply, reply all and forward use the selected message beside Assistant', async () => {
  test.skip(process.platform !== 'darwin', 'Apple Mail composition requires macOS');
  test.setTimeout(120_000);
  const profile = fixtureProfile('apple-inline-reply');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const { page, app } = launched;
    // The fixture iCloud's read message comes from eve@example.com to the fixture Apple Account.
    const connected = await connectAppleFixture(app, page, profile);
    expect(connected.status, connected.error).toBe('connected');
    await waitForAppleCalendarPause(page);
    const target = () =>
      page.evaluate(
        async () =>
          (await window.brief.listInboxConversations({ source: 'apple-mail', limit: 50 })).rows.find(
            (row) => row.representative.title === 'Fixture read note',
          )?.targetId ?? null,
      );
    await expect.poll(target, { timeout: 30_000 }).not.toBeNull();
    await navigateMail(page, '/inbox?mode=standard&source=apple-mail&record=' + encodeURIComponent((await target())!));
    const email = page.getByTestId('inbox-row').filter({ hasText: 'Fixture read note' }).first();
    const item = email.locator('..');
    const sender = item.getByTestId('inbox-row-sender');
    const slot = email.locator('.inbox-row__sender-slot');
    const nameBox = (await slot.boundingBox())!;
    const triggerBox = (await sender.boundingBox())!;
    expect(Math.abs(nameBox.width - triggerBox.width)).toBeLessThan(1);
    for (const sibling of [email.locator('.inbox-row__mark'), email.locator('.inbox-row__subject')]) {
      await sibling.hover();
      expect(await sender.evaluate((node) => node.matches(':hover'))).toBe(false);
    }
    await sender.hover();
    await expect(sender).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    const inline = page.locator('.inline-mail-reply');
    const actions = inline.locator('.inline-mail-actions');
    const box = inline.locator('.mail-composer');
    for (const mode of ['Reply', 'Reply all', 'Forward'] as const) {
      await actions.getByRole('button', { name: mode, exact: true }).click();
      await expect(box).toHaveAccessibleName(mode);
      await expect(box.getByLabel('Subject', { exact: true })).toHaveValue(
        mode === 'Forward' ? /^Fw(d)?: Fixture read note$/i : 'Re: Fixture read note',
      );
      await expect
        .poll(() => recipientAddresses(box, 'To'))
        .toEqual(
          mode === 'Forward'
            ? []
            : mode === 'Reply'
              ? ['eve@example.com']
              : expect.arrayContaining(['eve@example.com']),
        );
      if (mode === 'Reply all') {
        // Reply all leaves out the account's own address.
        await expect
          .poll(async () => [...(await recipientAddresses(box, 'To')), ...(await recipientAddresses(box, 'Cc'))])
          .not.toContain(APPLE_FIXTURE_EMAIL);
      }
      await inline.getByRole('button', { name: 'Collapse reply' }).click();
    }
    await actions.getByRole('button', { name: 'Reply', exact: true }).click();
    const body = box.getByRole('textbox', { name: 'editable markdown' });
    const shortHeight = (await body.boundingBox())!.height;
    const long = Array.from({ length: 40 }, (_, i) => 'Apple Mail draft paragraph ' + (i + 1)).join('\n\n');
    await body.fill(long);
    await expect.poll(() => body.evaluate((el) => el.clientHeight)).toBeGreaterThan(shortHeight);
    await expect.poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await expect(box.locator('.mail-composer__send')).toBeEnabled();
    await box.getByRole('button', { name: 'Write for me' }).click();
    const assistant = page.getByRole('complementary', { name: 'Assistant' });
    await expect(assistant.getByRole('button', { name: 'Remove Fixture read note' })).toBeVisible();
    await expect(assistant.getByRole('textbox', { name: 'Question for Assistant' })).toHaveValue(
      'Help me draft a reply to this email.',
    );
    await page.getByRole('button', { name: 'Collapse Assistant', exact: true }).click();
    await expect(body).toContainText('Apple Mail draft paragraph 40');
    await expect.poll(() => recipientAddresses(box, 'To')).toEqual(['eve@example.com']);
    await body.fill('Brief follow-up');
    await expect.poll(() => body.evaluate((el) => el.clientHeight)).toBeLessThanOrEqual(shortHeight + 1);
    // iCloud Mail saves through the leased page, which takes longer than a local write.
    await expect(box.locator('.mail-composer__status')).toContainText('Saved to Apple Mail', { timeout: 60_000 });
    await box.getByRole('button', { name: 'Send', exact: true }).click();
    // The fixture iCloud confirms the send from its Sent Messages.
    await expect
      .poll(
        () =>
          readonlyCount(
            join(profile, 'brief.db'),
            "SELECT count(*) AS n FROM email_compose_attempts WHERE state IN ('accepted','sent-confirmed')",
          ),
        { timeout: 60_000 },
      )
      .toBe(1);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

// improve-inbox-reply-composers D4: the reply box under an Inbox email thread. Fixture writes only: the Gmail fixture's
// draft model in the owned profile answers every save and send.
test('the reader reply box of a Gmail thread: Send without a countdown, toolbar Reply targets, and a draft after a restart', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('reader-reply-box');
  const db = join(profile, 'brief.db');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  const T = { sent: 'Thanks, the reader box sends this.', kept: 'Kept as the reply to the newest message.' };
  const fixtureBodies = (): string[] => gmailFixtureDrafts(profile).map((draft) => draft.body);
  try {
    launched = await launchEmailFixture(profile);
    let page = launched.page;
    const { app } = launched;
    // "Q3 launch sync", in the fixture's Gmail before the first import: Anna's newest message, and the user's own
    // older reply.
    await connectGoogleFixture(app, page, profile, GOOGLE_FIXTURE_EMAIL, {
      beforeSignIn: () =>
        app.evaluate((_electron, email) => {
          const fixture = (
            globalThis as unknown as {
              __briefBrowserFixture: {
                addGmailMessage(
                  email: string,
                  o: {
                    id: string;
                    threadId: string;
                    subject: string;
                    from: string;
                    to: string;
                    text: string;
                    minutesAgo: number;
                  },
                ): void;
              };
            }
          ).__briefBrowserFixture;
          fixture.addGmailMessage(email, {
            id: '18c00000000000b1',
            threadId: '18c00000000000b1',
            subject: 'Re: Q3 launch sync',
            from: `Me <${email}>`,
            to: 'Anna Lopez <anna@example.com>',
            text: "Thursday works 'great'. I'll move the invite and re-send.",
            minutesAgo: 2,
          });
          fixture.addGmailMessage(email, {
            id: '18c00000000000b2',
            threadId: '18c00000000000b1',
            subject: 'Q3 launch sync',
            from: 'Anna Lopez <anna@example.com>',
            to: email,
            text: 'Can we move the Q3 launch sync to Thursday?',
            minutesAgo: 1,
          });
        }, GOOGLE_FIXTURE_EMAIL),
    });
    await expect
      .poll(
        () =>
          page.evaluate(
            async () =>
              (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail' && s.accountId)?.phase,
          ),
        { timeout: 60_000 },
      )
      .toBe('complete');
    // The fixture's "Q3 launch sync" thread: Anna's newest message, and the user's own older reply.
    const conversations = await page.evaluate(() =>
      window.brief.listInboxConversations({ source: 'gmail', limit: 50 }),
    );
    const thread = conversations.rows.find((row) => row.messageCount >= 2);
    expect(thread, 'a Gmail thread with two Inbox messages').toBeTruthy();
    const newestId = thread!.representative.id;
    const openThread = async (): Promise<void> => {
      await navigateMail(page, `/inbox?source=gmail&record=${encodeURIComponent(thread!.targetId)}`);
      await expect(page.getByTestId('inbox-email-history')).toBeVisible();
      await expect(page.locator('[data-inbox-email]').first()).toBeAttached();
    };
    const box = () => readerReplyBox(page);
    const editor = () => box().getByRole('textbox', { name: 'editable markdown' });
    const saved = () => box().locator('.mail-composer__status [role="status"]');
    const label = () => box().locator('.reader-reply__label');
    const replyChip = () => box().getByRole('button', { name: 'Reply. Choose Reply, Reply all or Forward' });
    const email = (id: string) => page.locator(`[data-inbox-email="${id}"]`);
    const typeAndSave = async (text: string): Promise<void> => {
      await editor().click();
      await page.keyboard.insertText(text);
      await expect(editor()).toContainText(text);
      try {
        await expect.poll(() => fixtureBodies().some((body) => body.includes(text)), { timeout: 20_000 }).toBe(true);
        await expect(saved()).toHaveText('Saved to Gmail', { timeout: 20_000 });
      } catch (error) {
        await reportComposeStatusFailure(page, 'gmail');
        throw error;
      }
    };
    await test.step('target stays in the viewport after its body loads', async () => {
      // The row's target is the thread's newest email, below the older one. Its body read is held in main until the
      // reader has drawn the thread, so the body loads after the first draw, as the spec's scenario says. The reader
      // keeps the target at the top of the reading area (or as high as the history allows) while the body loads,
      // and it stays there with no input.
      const bodies = await holdRequest(launched!.app, 'brief:inspectInboxContext');
      await openThread();
      const target = email(thread!.targetId);
      // The thread is drawn (the reader may keep rows hidden until the target's first layout).
      await expect(page.locator(`[data-selected-email-actions="${thread!.targetId}"]`)).toBeAttached();
      await expect.poll(() => bodies.calls()).toBeGreaterThan(0);
      await page.waitForTimeout(500);
      await expect(readerBody(target)).toHaveCount(0);
      await bodies.release();
      await expect(readerBody(target)).toBeVisible();
      await expect.poll(() => emailTargetPlaced(target)).toBe(true);
      await page.waitForTimeout(1_000);
      expect(await emailTargetPlaced(target)).toBe(true);
    });
    // The thread's other held message, once the virtualized history draws it (the scroll ends the opening pin).
    const other = page.locator(`[data-inbox-email]:not([data-inbox-email="${newestId}"])`).first();
    await drawHistoryMessage(page, other);
    const olderId = (await other.getAttribute('data-inbox-email'))!;
    expect(olderId, 'an older held message in the thread').toBeTruthy();

    await test.step('an untouched reader box creates nothing', async () => {
      await page.locator('.inline-mail-actions').getByRole('button', { name: 'Reply', exact: true }).click();
      await expect(box()).toBeVisible();
      await expect(replyChip()).toBeVisible();
      await expect(label()).toHaveText(/^Reply to .+ · .+/);
      await expect(editor()).toBeFocused();
      // The mail composer's controls are bundled icons.
      await expect(box().getByRole('button', { name: 'Attach files', exact: true }).locator('.brief-icon')).toHaveText(
        'attach_file',
      );
      await page.waitForTimeout(1_000);
      expect(readonlyCount(db, 'SELECT count(*) n FROM email_compose_drafts')).toBe(0);
      expect(fixtureBodies()).toEqual([]);
    });

    await test.step('Send dispatches one Gmail reply without a countdown', async () => {
      await typeAndSave(T.sent);
      await box().getByRole('button', { name: 'Send', exact: true }).click();
      await expect(box().getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
      await expect.poll(() => gmailFixtureSendCalls(profile), { timeout: 30_000 }).toBe(1);
      // Sent: the box starts afresh under the thread, with no draft.
      await expect(editor()).not.toContainText(T.sent, { timeout: 120_000 });
      await expect(box()).toBeVisible();
    });

    await test.step('toolbar Reply targets an older email', async () => {
      // The newest message is the box's target, with Reply.
      await toolbarReply(page, email(newestId));
      await typeAndSave(T.kept);
      const newestLabel = await label().textContent();
      await toolbarReply(page, email(olderId));
      // The label names the older message: the user's own reply in the fixture thread.
      await expect(label()).not.toHaveText(newestLabel!);
      await expect(label()).toHaveText(/^Reply to Me · /);
      // Its reply is empty and focused, and the newest one keeps its text.
      await expect(editor()).not.toContainText(T.kept);
      await expect(editor()).toBeFocused();
      await expect(replyChip()).toBeVisible();
      // Untouched, the older target has no draft in Brief or at Gmail.
      await page.waitForTimeout(1_000);
      expect(readonlyCount(db, 'SELECT count(*) n FROM email_compose_drafts WHERE parent_record_id=?', olderId)).toBe(
        0,
      );
      expect(fixtureBodies()).toHaveLength(1);
      expect(fixtureBodies()[0]).toContain(T.kept);
      await toolbarReply(page, email(newestId));
      await expect(label()).toHaveText(newestLabel!);
      await expect(editor()).toContainText(T.kept, { timeout: 15_000 });
    });

    await test.step('a reply draft returns in the box after an app restart', async () => {
      await closeEmailFixture(launched!);
      launched = null;
      launched = await launchEmailFixture(profile);
      page = launched.page;
      await openThread();
      await expect(page.locator('.inline-mail-actions')).toBeVisible();
      await page.locator('.inline-mail-actions').getByRole('button', { name: 'Reply', exact: true }).click();
      await expect(editor()).toContainText(T.kept, { timeout: 30_000 });
      await expect(replyChip()).toBeVisible();
      // The same draft: no second one at Gmail or in Brief. As the box's own read (threadReplyDrafts), a draft whose
      // send was confirmed is not a reply draft any more.
      expect(fixtureBodies().filter((body) => body.includes(T.kept))).toHaveLength(1);
      const active = readonlyRows<{ kind: string; parent: string; kept: number }>(
        db,
        "SELECT d.kind, d.parent_record_id parent, instr(d.fields_json, ?) > 0 kept FROM email_compose_drafts d WHERE d.state='active' AND NOT EXISTS (SELECT 1 FROM email_compose_attempts t WHERE t.draft_id=d.id AND t.state='sent-confirmed')",
        T.kept,
      );
      expect(active).toEqual([{ kind: 'reply', parent: newestId, kept: 1 }]);
    });
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

// edit-email-recipients: To, Cc and Bcc are chip fields in every mail composer, and the reader's reply box shows its
// real recipients (the reply preview, a local read) before any draft exists. "Contract draft", which the fixture's
// Gmail holds before the first import, is from Carol to the user and Anna, with Bob in Cc. Fixture writes only.
test('editable email recipients: the reply preview, chip edits, a pasted list and keyboard suggestions', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('edit-email-recipients');
  const db = join(profile, 'brief.db');
  const own = 'fixture-user@gmail.com';
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    const { page, app } = launched;
    await connectGoogleFixture(app, page, profile, GOOGLE_FIXTURE_EMAIL, {
      beforeSignIn: () =>
        app.evaluate(
          (_electron, email) =>
            (
              globalThis as unknown as {
                __briefBrowserFixture: {
                  addGmailMessage(
                    email: string,
                    o: {
                      id: string;
                      subject: string;
                      from: string;
                      to: string;
                      cc: string;
                      text: string;
                      minutesAgo: number;
                    },
                  ): void;
                };
              }
            ).__briefBrowserFixture.addGmailMessage(email, {
              id: '18c00000000000c1',
              subject: 'Contract draft',
              from: 'Carol Diaz <carol@partner.example>',
              to: `${email}, Anna Lopez <anna@example.com>`,
              cc: 'bob@icloud.com',
              text: 'Please review section 4 of the contract draft.',
              minutesAgo: 45,
            }),
          GOOGLE_FIXTURE_EMAIL,
        ),
    });
    await expect
      .poll(
        () =>
          page.evaluate(
            async () =>
              (await window.brief.inspectionSummaries()).find((s) => s.source === 'gmail' && s.accountId)?.phase,
          ),
        { timeout: 60_000 },
      )
      .toBe('complete');
    await navigateMail(page, '/inbox?source=gmail&mode=standard');
    await page.getByTestId('inbox-row').filter({ hasText: 'Contract draft' }).click();
    await expect(page.getByTestId('inbox-email-history')).toBeVisible();
    await page.locator('.inline-mail-actions').getByRole('button', { name: 'Reply', exact: true }).click();
    const box = readerReplyBox(page);
    const choose = async (choice: 'Reply all' | 'Forward'): Promise<void> => {
      await box.getByRole('button', { name: /\. Choose Reply, Reply all or Forward$/ }).click();
      await page.getByRole('menuitemradio', { name: choice, exact: true }).click();
      await expect(box.getByRole('button', { name: `${choice}. Choose Reply, Reply all or Forward` })).toBeVisible();
    };
    const saved = (region: typeof box) => region.locator('.mail-composer__status [role="status"]');
    const writeBody = async (region: typeof box, text: string, status = 'Saved to Gmail'): Promise<void> => {
      await region.getByRole('textbox', { name: 'editable markdown' }).click();
      await page.keyboard.insertText(text);
      await expect(saved(region)).toHaveText(status, { timeout: 20_000 });
    };
    /** The active draft of `kind`, its To and Cc as saved in Brief. */
    const draftAddressing = (kind: string) =>
      readonlyRows<{ to: string; cc: string }>(
        db,
        "SELECT json_extract(fields_json, '$.to') AS \"to\", json_extract(fields_json, '$.cc') AS cc FROM email_compose_drafts WHERE state='active' AND kind=?",
        kind,
      );

    const replyAll = box.getByRole('region', { name: 'Reply all', exact: true });
    await test.step('Reply all box shows To and Cc chips before typing and creates no draft', async () => {
      await choose('Reply all');
      await expect
        .poll(() => recipientAddresses(replyAll, 'To'))
        .toEqual(['carol@partner.example', 'anna@example.com']);
      await expect.poll(() => recipientAddresses(replyAll, 'Cc')).toEqual(['bob@icloud.com']);
      // The preview's names show on the chips, and the account's own address is no recipient.
      await expect(replyAll.getByRole('button', { name: 'Remove Carol Diaz (carol@partner.example)' })).toBeVisible();
      await expect(replyAll.getByRole('button', { name: new RegExp(own.replace(/[.@]/g, '\\$&')) })).toHaveCount(0);
      // The inline reply exposes its subject alongside the recipient controls.
      await expect(replyAll).toContainText(own);
      await expect(replyAll.getByRole('button', { name: /^To / })).toHaveCount(0);
      await expect(replyAll.getByRole('button', { name: 'Bcc', exact: true })).toBeVisible();
      await expect(replyAll.getByLabel('Subject', { exact: true })).toHaveValue('Re: Contract draft');
      await page.waitForTimeout(1_000);
      expect(readonlyCount(db, 'SELECT count(*) n FROM email_compose_drafts')).toBe(0);
      expect(gmailFixtureDrafts(profile)).toEqual([]);
    });

    await test.step('removing a chip then typing saves the shorter To', async () => {
      await replyAll.getByRole('button', { name: /^Remove (Anna Lopez \()?anna@example\.com\)?$/ }).click();
      await expect.poll(() => recipientAddresses(replyAll, 'To')).toEqual(['carol@partner.example']);
      await writeBody(replyAll, 'Section 4 reads well.');
      await expect
        .poll(() => draftAddressing('reply-all'))
        .toEqual([{ to: 'carol@partner.example', cc: 'bob@icloud.com' }]);
      // The draft's computed fields arrived after the removal, and Anna stays removed.
      await page.waitForTimeout(1_000);
      expect(await recipientAddresses(replyAll, 'To')).toEqual(['carol@partner.example']);
      expect(gmailFixtureDrafts(profile).some((draft) => draft.body.includes('Section 4 reads well.'))).toBe(true);
    });

    await test.step('Forward To accepts a pasted list', async () => {
      await choose('Forward');
      const forward = box.getByRole('region', { name: 'Forward', exact: true });
      const to = recipientInput(forward, 'To');
      await expect(to).toBeEditable();
      expect(await recipientAddresses(forward, 'To')).toEqual([]);
      await to.click();
      await to.evaluate((input, text) => {
        const data = new DataTransfer();
        data.setData('text/plain', text);
        input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      }, 'Ana Ruiz <ana@northwind.example>, ben@y.example; not-an-address');
      await expect
        .poll(() => recipientAddresses(forward, 'To'))
        .toEqual(['ana@northwind.example', 'ben@y.example', 'not-an-address']);
      await expect(to).toHaveValue('');
      await expect(forward.getByRole('button', { name: 'Remove Ana Ruiz (ana@northwind.example)' })).toBeVisible();
      const invalid = forward.getByRole('button', { name: 'Remove not-an-address', exact: true });
      await expect(invalid).toHaveAccessibleDescription('Not an email address');
      // An invalid recipient keeps the draft on this Mac until it is removed or fixed.
      await writeBody(forward, 'Forwarding the redlines.', 'Saved locally · Not saved to Gmail');
      const send = forward.getByRole('button', { name: 'Send', exact: true });
      await expect(send).toBeDisabled();
      await invalid.click();
      await expect(recipientChips(forward, 'To')).toHaveCount(2);
      await expect(send).toBeEnabled();
      await expect(saved(forward)).toHaveText('Saved to Gmail', { timeout: 60_000 });
      await expect
        .poll(() => draftAddressing('forward').map((row) => row.to))
        .toEqual([expect.stringMatching(/^"?Ana Ruiz"? <ana@northwind\.example>, ben@y\.example$/)]);
    });

    await test.step('a suggestion picked by keyboard becomes a chip', async () => {
      await navigateMail(page, '/inbox/compose?source=gmail');
      const fresh = composeRegion(page);
      const to = recipientInput(fresh, 'To');
      await expect(to).toBeFocused();
      await to.pressSequentially('ann');
      const option = fresh.getByRole('listbox', { name: 'To suggestions' }).getByRole('option');
      await expect(option.first()).toHaveText('Anna Lopez · anna@example.com');
      await to.press('ArrowDown');
      await expect(option.first()).toHaveAttribute('aria-selected', 'true');
      await to.press('Enter');
      await expect(fresh.getByRole('button', { name: 'Remove Anna Lopez (anna@example.com)' })).toBeVisible();
      await expect(to).toHaveValue('');
      await expect(fresh.getByRole('listbox', { name: 'To suggestions' })).toHaveCount(0);
      await fresh.getByLabel('Subject', { exact: true }).fill('Contract follow-up');
      await writeBody(fresh, 'A note from the suggestion test.', 'Saved in Brief');
      expect(gmailFixtureDrafts(profile).some((draft) => draft.body.includes('A note from the suggestion test.'))).toBe(
        false,
      );
      await expect
        .poll(() => draftAddressing('new').map((row) => row.to))
        .toEqual([expect.stringContaining('anna@example.com')]);
    });
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

for (const provider of ['gmail', 'outlook-mail'] as const) {
  test(`quoted reply placeholders for ${provider}`, async () => {
    test.setTimeout(300_000);
    const profile = fixtureProfile(`quoted-${provider}`);
    let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
    const original =
      'Before the image.\n\n![Company logo](https://quote-resource.invalid/logo.png)\n\nAfter the image.\n\n> Nested **quote**\n\n| A | B |\n| --- | --- |\n| One | Two |';
    try {
      launched = await launchEmailFixture(profile);
      const accounts = await connectFixtureMail(launched.page, launched.app, profile);
      await settledInboxFixtures(launched.page, [provider]);
      const account = accounts[provider]!;
      const rows = await launched.page.evaluate(
        async (source) => (await window.brief.listInboxConversations({ source, limit: 50 })).rows,
        provider,
      );
      // Gmail: a read thread. A reply in a thread with unread mail marks that thread read (accepted on 2026-12-08),
      // so the spec leaves the newest Gmail conversation, "Friday" (unread), untouched.
      const recordId = (
        provider === 'gmail' ? rows.find((row) => row.representative.title === 'Weekly digest') : rows[0]
      )!.targetId;
      /**
       * After a restart: the user reconnects Gmail before Gmail writes. The fixture holds the Outlook session in main's
       * memory, so it is signed in again at once (task 17.3). The fixture Outlook mailbox is in main's memory too, so the
       * first Outlook check after a restart imports its messages again and replaces the test body of the parent. This
       * waits for that check and puts the test body back.
       */
      const reconnect = async (): Promise<void> => {
        if (provider === 'gmail') {
          await reconnectGoogleFixture(launched!.app, launched!.page, profile);
          return;
        }
        const relaunchedAt = Date.now();
        await restoreMicrosoftSessions(launched!.app, [OUTLOOK_PERSONAL]);
        await expect
          .poll(
            () =>
              launched!.page.evaluate(
                async (id) =>
                  (await window.brief.listSourceSyncStatus()).find((row) => row.accountId === id)?.lastSuccessAt ?? 0,
                account.accountId,
              ),
            { timeout: 60_000 },
          )
          .toBeGreaterThanOrEqual(relaunchedAt);
        const writer = new Database(join(profile, 'brief.db'));
        try {
          writer
            .prepare("UPDATE outlook_mail_messages SET normalized_body=?,normalized_status='ok' WHERE record_id=?")
            .run(original, recordId);
        } finally {
          writer.close();
        }
      };
      await closeEmailFixture(launched);
      launched = null;
      const db = new Database(join(profile, 'brief.db'));
      try {
        const table = provider === 'gmail' ? 'gmail_messages' : 'outlook_mail_messages';
        expect(
          db
            .prepare(`UPDATE ${table} SET normalized_body=?,normalized_status='ok' WHERE record_id=?`)
            .run(original, recordId).changes,
        ).toBe(1);
        const at = Date.now();
        db.prepare(
          "INSERT INTO chats(id,title,created_at,last_active_at,head_message_id) VALUES('quoted-reader','Quoted reader',?,?,'quote-answer')",
        ).run(at, at);
        db.prepare(
          "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('quote-question','quoted-reader',NULL,0,'user','Read this email','complete',?,?)",
        ).run(at, at);
        db.prepare(
          "INSERT INTO chat_messages(id,chat_id,parent_id,depth,role,content,status,created_at,updated_at) VALUES('quote-answer','quoted-reader','quote-question',1,'assistant',?,'complete',?,?)",
        ).run(`Email {{cite:content:${recordId}}}`, at, at);
        const entry = JSON.stringify({
          timestampMissing: true,
          threadId: null,
          bodyStatus: 'ok',
          deepLink: null,
          participants: [],
          metadataLines: [],
          topics: [],
        });
        db.prepare(
          "INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,title,content_timestamp,entry_json,body_snapshot,origin,attached_at,reference_kind,source_account_id,source_record_id,source_revision,sent_as) VALUES('quote-copy','quoted-reader','quote-answer',?,?,'work','Frozen quote',0,?,?,'retrieval',?,'source',?,?,1,'whole')",
        ).run(recordId, provider, entry, original, at, account.accountId, recordId);
      } finally {
        db.close();
      }
      launched = await launchEmailFixture(profile);
      const { page } = launched;
      await reconnect();
      const resourceRequests: string[] = [];
      page.on('request', (request) => {
        if (request.url().includes('quote-resource.invalid')) resourceRequests.push(request.url());
      });
      await navigateMail(page, `/inbox?source=${provider}&account=${account.accountId}&record=${recordId}`);
      await page.locator('.inline-mail-actions').getByRole('button', { name: 'Reply', exact: true }).click();
      const box = readerReplyBox(page);
      await expect(box).toBeVisible();
      await toolbarReply(page, page.locator(`[data-inbox-email="${recordId}"]`));
      await box.getByRole('textbox', { name: 'editable markdown' }).click();
      await page.keyboard.insertText('My editable reply.');
      const editor = box.getByRole('textbox', { name: 'editable markdown' });
      await expect(editor).toContainText('Image omitted: Company logo');
      await expect(editor).toContainText('Before the image.');
      await expect(editor).toContainText('After the image.');
      await expect(editor).toContainText('My editable reply.');
      await expect(editor.locator('blockquote blockquote')).toContainText('Nested quote');
      await expect(editor.locator('table')).toContainText('One');
      expect(resourceRequests).toEqual([]);
      try {
        await expect(box.locator('.mail-composer__status [role="status"]')).toHaveText(`Saved to ${label[provider]}`, {
          timeout: 60_000,
        });
      } catch (error) {
        await reportComposeStatusFailure(page, provider);
        console.error(
          launched.launchLog
            .filter((line) => /compose|outlook/i.test(line))
            .slice(-25)
            .join('\n'),
        );
        throw error;
      }
      if (provider === 'gmail') expect(gmailFixtureSendCalls(profile)).toBe(0);
      const table = provider === 'gmail' ? 'gmail_messages' : 'outlook_mail_messages';
      expect(
        readonlyRows<{ body: string }>(
          join(profile, 'brief.db'),
          `SELECT normalized_body body FROM ${table} WHERE record_id=?`,
          recordId,
        )[0]!.body,
      ).toBe(original);
      const saved = readonlyRows<{ id: string; markdown: string }>(
        join(profile, 'brief.db'),
        "SELECT id,json_extract(fields_json,'$.markdown') markdown FROM email_compose_drafts WHERE parent_record_id=? AND state='active'",
        recordId,
      )[0]!;
      expect(saved.markdown).toContain('Image omitted: Company logo');
      expect(saved.markdown).not.toContain('quote-resource.invalid');
      const edited = saved.markdown.replace('Image omitted: Company logo', 'Logo removed by author');
      await box.getByRole('button', { name: 'Formatting and sender options' }).click();
      await box.locator('[aria-label="Source mode"]').click();
      await box.locator('.cm-content').fill(edited);
      await box.locator('[aria-label="Rich text"]').click();
      await expect(editor).toContainText('Logo removed by author');
      const savedMarkdown = () =>
        readonlyRows<{ markdown: string }>(
          join(profile, 'brief.db'),
          "SELECT json_extract(fields_json,'$.markdown') markdown FROM email_compose_drafts WHERE id=?",
          saved.id,
        )[0]?.markdown;
      await expect.poll(savedMarkdown).toBe(edited);
      const providerSnapshot = () =>
        readonlyRows<{ snapshot: string }>(
          join(profile, 'brief.db'),
          "SELECT snapshot_json snapshot FROM email_compose_provider_revisions WHERE draft_id=? AND stage='committed' ORDER BY local_revision DESC LIMIT 1",
          saved.id,
        )[0]?.snapshot;
      await expect.poll(() => providerSnapshot()?.includes('Logo removed by author'), { timeout: 60_000 }).toBe(true);
      const assertRendered = (snapshot: string) => {
        const message = (JSON.parse(snapshot) as { message: { html: string; text: string } }).message;
        for (const body of [message.html, message.text]) {
          expect(body.match(/Logo removed by author/g)).toHaveLength(1);
          expect(body).toContain('Before the image.');
          expect(body).toContain('After the image.');
          expect(body).not.toMatch(/<img|<script|quote-resource\.invalid/i);
        }
      };
      assertRendered(providerSnapshot()!);
      await box.getByRole('button', { name: /\. Choose Reply, Reply all or Forward$/ }).click();
      await page.getByRole('menuitemradio', { name: 'Reply all', exact: true }).click();
      await box.getByRole('textbox', { name: 'editable markdown' }).click();
      await page.keyboard.insertText('Reply all with a visible quote.');
      await expect(box).toContainText('Image omitted: Company logo');
      await expect(box).toContainText('Before the image.');
      await expect(box).toContainText('After the image.');
      await expect(box.locator('.mail-composer__status [role="status"]')).toHaveText(`Saved to ${label[provider]}`, {
        timeout: 60_000,
      });
      await closeEmailFixture(launched);
      launched = await launchEmailFixture(profile);
      await reconnect();
      // Reopen through the original source target, rather than only the Drafts route.
      await navigateMail(launched.page, `/inbox?source=${provider}&account=${account.accountId}&record=${recordId}`);
      await toolbarReply(launched.page, launched.page.locator(`[data-inbox-email="${recordId}"]`));
      await expect(readerReplyBox(launched.page)).toContainText('Logo removed by author');
      expect(savedMarkdown()).toBe(edited);
      const reopenedBox = readerReplyBox(launched.page);
      await reopenedBox.getByRole('button', { name: /\. Choose Reply, Reply all or Forward$/ }).click();
      await launched.page.getByRole('menuitemradio', { name: 'Reply all', exact: true }).click();
      await expect(reopenedBox).toContainText('Reply all with a visible quote.');
      await expect(reopenedBox).toContainText('Image omitted: Company logo');
      await navigateMail(launched.page, `/content/${encodeURIComponent(recordId)}`);
      await launched.page.getByTestId('content-detail').locator('.mail-reader__envelope').hover();
      await launched.page
        .getByTestId('content-detail')
        .locator('.mail-message-actions')
        .getByRole('button', { name: 'Reply', exact: true })
        .first()
        .click();
      await expect(
        launched.page.getByTestId('content-detail').getByRole('region', { name: 'Reply', exact: true }),
      ).toContainText('Logo removed by author');
      await launched.page.getByTestId('content-detail').getByRole('button', { name: 'Reply all', exact: true }).click();
      await expect(
        launched.page.getByTestId('content-detail').getByRole('region', { name: 'Reply all', exact: true }),
      ).toContainText('Reply all with a visible quote.');
      await expect(
        launched.page.getByTestId('content-detail').getByRole('region', { name: 'Reply all', exact: true }),
      ).toContainText('Image omitted: Company logo');
      await navigateMail(launched.page, '/ask/quoted-reader');
      await launched.page.getByTestId('ask-answer-quote-answer').locator('a.citation-chip').click();
      await expect(launched.page.getByTestId('ask-thread-pane')).toBeVisible();
      await toolbarReply(launched.page, launched.page.locator(`[data-inbox-email="${recordId}"]`));
      await expect(readerReplyBox(launched.page)).toContainText('Logo removed by author');
      expect(savedMarkdown()).toBe(edited);
      const askBox = readerReplyBox(launched.page);
      await askBox.getByRole('button', { name: /\. Choose Reply, Reply all or Forward$/ }).click();
      await launched.page.getByRole('menuitemradio', { name: 'Reply all', exact: true }).click();
      await expect(askBox).toContainText('Reply all with a visible quote.');
      await expect(askBox).toContainText('Image omitted: Company logo');
      await navigateMail(launched.page, `/inbox/compose?resume=${saved.id}`);
      const resumed = composeRegion(launched.page, 'Edit draft');
      await expect(resumed.getByRole('textbox', { name: 'editable markdown' })).toContainText('Logo removed by author');
      await expect(resumed.getByRole('textbox', { name: 'editable markdown' })).toContainText('My editable reply.');
      if (provider === 'gmail') {
        await resumed.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => gmailFixtureSendCalls(profile), { timeout: 60_000 }).toBe(1);
        const attempt = () =>
          readonlyRows<{ snapshot: string }>(
            join(profile, 'brief.db'),
            "SELECT snapshot_json snapshot FROM email_compose_attempts WHERE draft_id=? AND state IN ('sent-confirmed','accepted')",
            saved.id,
          )[0]?.snapshot;
        await expect.poll(attempt, { timeout: 60_000 }).toBeTruthy();
        assertRendered(attempt()!);
      }
    } finally {
      if (launched) await closeEmailFixture(launched);
      removeFixtureProfile(profile);
    }
  });
}
