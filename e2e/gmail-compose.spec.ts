/**
 * Gmail compose end to end (add-gmail-compose 7.1, 7.2) over the fixture Gmail web app and the Apple Mail fixture on
 * owned temporary profiles (add-browser-session-sources task 17.1): Reply and Send from the Inbox reader to Inbox ›
 * Sent and the thread, Undo keeping the draft for Inbox › Drafts, Forward with a picked file, Edit draft updating that
 * same draft, Discard removing it, a draft deleted in Gmail while open, New message from the Inbox title, Apple Mail's
 * shared actions, compose before a busy first import, a quit during Undo, and a draft that Brief cannot keep whole.
 *
 * Gmail goes through the browser session: the writer uses Gmail's own compose form in the fixture page, and each
 * Gmail check reads the same fixture mailbox, so what the composer writes reaches the Inbox at the next Gmail check; a
 * send asks for that check at once, otherwise the account's cadence runs it. `BRIEF_GMAIL_FIXTURE_STATE` keeps the
 * fixture's Gmail in the profile's state file, where the spec reads its drafts and its send count, also after a quit.
 * A change made in Gmail outside Brief goes through `globalThis.__briefBrowserFixture.gmail` in main. The file picker
 * is main's `dialog.showOpenDialog`, replaced from main with `app.evaluate`.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UNDO_SEND_MS } from '../src/shared/web/gmailCompose';
import {
  closeEmailFixture,
  drawHistoryMessage,
  expectQuitAnnounced,
  gmailFixtureDrafts as fixtureDrafts,
  gmailFixtureSendCalls as fixtureSendCalls,
  gmailFixtureState as readFixtureState,
  gmailFixtureStateEnv,
  installComposeStatusDiagnostics,
  readerReplyBox as readerBox,
  addRecipient,
  recipientChips,
  reportComposeStatusFailure,
  toolbarReply,
} from './helpers/emailComposeFixture';
import Database from 'better-sqlite3';
import { APPLE_FIXTURE_EMAIL, connectAppleFixture, holdAppleCalendarBack } from './helpers/appleBrowserFixture';
import { connectGoogleFixture, GOOGLE_FIXTURE_EMAIL, reconnectGoogleFixture } from './helpers/googleBrowserFixture';
import { expectEmailText } from './helpers/inbox';

/** The fixture's Gmail as main's fixture control changes it (dev-only, fixture mode only). */
type GmailControl = {
  removeDraft(draftId: string): boolean;
  reviseDraft(draftId: string, change: { text: string; html?: string }): boolean;
  addDraft(input: {
    draftSync: string;
    threadSync: string;
    messageId: string;
    to: string[];
    subject: string;
    text: string;
    html: string;
  }): { draftId: string };
};
/** `globalThis.__briefBrowserFixture` in main. A function given to `app.evaluate` names it itself: it runs in main. */
type Control = {
  gmail: GmailControl;
  addGmailMessage(email: string, o: { id: string; subject: string; minutesAgo?: number }): void;
};

async function launch(
  name: string,
  env: Record<string, string>,
  existing?: string,
): Promise<{ app: ElectronApplication; page: Page; profile: string; logs: string[] }> {
  const profile = existing ?? realpathSync(mkdtempSync(join(tmpdir(), `brief-${name}-`)));
  const logs: string[] = [];
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    env: {
      ...process.env,
      ...gmailFixtureStateEnv(profile),
      ...env,
    },
  });
  app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
  app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  if (process.platform === 'win32') page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await installComposeStatusDiagnostics(page);
  return { app, page, profile, logs };
}

async function importComplete(page: Page, source: 'gmail' | 'apple-mail'): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          async (s) =>
            (await window.brief.inspectionSummaries()).find((row) => row.source === s && row.accountId)?.phase,
          source,
        ),
      { timeout: 60_000 },
    )
    .toBe('complete');
}

/**
 * The Apple Account usable for compose (add-browser-session-sources task 17.9). Apple Calendar has no fixture (D10): its
 * first run moves the Apple Account to needs-update, and the compose writer then refuses the account. So this holds the
 * Calendar check back with a block of its own cause (Check again runs the read of the source that stopped the account,
 * D7) and does the user's Check again on Apple Mail until the Apple Account is connected. Connect itself waits for the
 * first Calendar run with `holdAppleCalendarBack`.
 */
async function appleAccountConnected(page: Page, profile: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const db = new Database(join(profile, 'brief.db'));
        let state: string | undefined, account: string | undefined;
        try {
          db.prepare(
            "UPDATE source_sync_schedule SET blocked_reason='unavailable',error_code='held-by-test',next_eligible_at=? WHERE account_id IN (SELECT id FROM source_accounts WHERE source='apple-calendar')",
          ).run(Date.now() + 86_400_000);
          state = db
            .prepare("SELECT state FROM browser_accounts WHERE provider='apple' AND account_key=?")
            .pluck()
            .get(APPLE_FIXTURE_EMAIL) as string | undefined;
          account = db.prepare("SELECT id FROM source_accounts WHERE source='apple-mail'").pluck().get() as
            string | undefined;
        } finally {
          db.close();
        }
        if (state !== 'connected' && account)
          await page.evaluate((id) => window.brief.checkBrowserAccount('apple-mail', id), account);
        return state;
      },
      { timeout: CHECK_MS, intervals: [5_000] },
    )
    .toBe('connected');
}

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);

/** Opens the newest conversation of `source` in the Inbox reader, or the one whose row holds `text`. */
async function openFirstConversation(page: Page, source: 'gmail' | 'apple-mail', text?: string): Promise<void> {
  await go(page, `/inbox?source=${source}&mode=standard`);
  const rows = page.getByTestId('inbox-row');
  await (text === undefined ? rows.first() : rows.filter({ hasText: text })).click();
  await expect(page.getByTestId('inbox-email-history')).toBeVisible();
}

const composer = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });
/**
 * In Inbox, Reply, Reply all and Forward live in the reader's reply box (improve-inbox-reply-composers D4); its
 * composer is the region named for its choice ('Reply', 'Forward', or 'Edit draft' for a reopened draft).
 */
const selectedEmail = (page: Page) =>
  page.locator('[data-inbox-email]').filter({ has: page.getByTestId('inbox-attention-marker') });
/** The toolbar Reply on the selected email: it makes that email the box's target, with Reply, and focuses the box. */
const replyFromToolbar = (page: Page): Promise<void> => toolbarReply(page, selectedEmail(page));
/** Chooses Reply, Reply all or Forward on the box's chip. */
async function chooseInBox(page: Page, choice: 'Reply' | 'Reply all' | 'Forward'): Promise<void> {
  await readerBox(page)
    .getByRole('button', { name: /\. Choose Reply, Reply all or Forward$/ })
    .click();
  await page.getByRole('menuitemradio', { name: choice, exact: true }).click();
  await expect(
    readerBox(page).getByRole('button', { name: `${choice}. Choose Reply, Reply all or Forward` }),
  ).toBeVisible();
}
const status = (region: ReturnType<typeof composer>) => region.locator('.mail-composer__status [role="status"]');

/** A save through Gmail's compose form: the form, then Gmail's own reads of the saved draft, paced at 1 s. */
const SAVE_MS = 30_000;

/** Types into the rich editor and waits for autosave to reach Gmail. */
async function writeAndSave(
  page: Page,
  region: ReturnType<typeof composer>,
  text: string,
  profile: string,
  replaceText?: string,
): Promise<void> {
  const editor = region.getByRole('textbox', { name: 'editable markdown' });
  if (replaceText) {
    await editor.getByText(replaceText, { exact: true }).click();
    await editor.press(process.platform === 'win32' ? 'Home' : 'Meta+ArrowLeft');
    await editor.press(process.platform === 'win32' ? 'Shift+End' : 'Meta+Shift+ArrowRight');
  } else {
    await editor.click();
    await editor.press(process.platform === 'win32' ? 'Control+Home' : 'Meta+ArrowUp');
  }
  await page.keyboard.insertText(text);
  await expect(editor).toContainText(text);
  if (replaceText) await expect(editor).not.toContainText(replaceText);
  try {
    // The previous revision can still say "Saved to Gmail" immediately after typing. Confirm this revision's
    // actual provider draft before the test sends or changes it again.
    await expect
      .poll(() => fixtureDrafts(profile).some((draft) => draft.body.includes(text)), { timeout: SAVE_MS })
      .toBe(true);
    await expect(status(region)).toHaveText('Saved to Gmail', { timeout: SAVE_MS });
  } catch (error) {
    await reportComposeStatusFailure(page, 'gmail');
    throw error;
  }
}

/**
 * Send past Undo and wait for the exact sent evidence to close the composer. A reader box composer stays (it starts
 * afresh once sent), so for one `sent` names the text that leaves its editor instead.
 */
async function sendPastUndo(page: Page, region: ReturnType<typeof composer>, sent?: string): Promise<void> {
  await region.getByRole('button', { name: 'Send', exact: true }).click();
  try {
    await expect(region.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
  } catch (error) {
    await reportComposeStatusFailure(page, 'gmail');
    console.error(
      `[compose-send-diagnostic] ${JSON.stringify({
        status: await status(region)
          .textContent()
          .catch(() => null),
        notice: await region
          .locator('.mail-composer__notice')
          .allTextContents()
          .catch(() => []),
      })}`,
    );
    throw error;
  }
  if (sent === undefined) await expect(region).toHaveCount(0, { timeout: CHECK_MS });
  else
    await expect(region.getByRole('textbox', { name: 'editable markdown' })).not.toContainText(sent, {
      timeout: CHECK_MS,
    });
}

/** A Gmail check's wait: the one a send requests, or the account's next one at its 60 s cadence. */
const CHECK_MS = 120_000;

/** Rows of Inbox › Drafts or Sent whose text holds `text`. */
const outboxRows = (page: Page, text: string) =>
  page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: text });

/** Opens Inbox › Drafts or Sent (the saved Gmail choice applies). */
async function openOutbox(page: Page, tab: 'drafts' | 'sent'): Promise<void> {
  await go(page, `/inbox/${tab}`);
  await expect(page).toHaveURL(new RegExp(`#/inbox/${tab}`));
  await expect(page.getByTestId('inbox-outbox-list')).toBeVisible();
}

/* The fixture's Gmail, as main keeps it in the profile's state file, is read through helpers/emailComposeFixture
 * (gmailFixtureState and the readers built on it). */

/** Connect Gmail: the user signs in to Google in the visible window, and the first import completes. */
async function connectGmail(app: ElectronApplication, page: Page, profile: string): Promise<void> {
  await connectGoogleFixture(app, page, profile);
  await importComplete(page, 'gmail');
}

/**
 * A normal Quit (Command-Q's `app.quit()`), twice: the second, during the send drain, is ignored (REV-32). It waits for
 * main's drain to announce the quit on the pending Send (an `undo` status with `quitting`), not for the quitting note,
 * which shows only while the countdown runs and so can already be gone under load; outcomes are pinned by the
 * fixture's counters after the quit.
 */
async function quitDuringUndo(app: ElectronApplication, page: Page): Promise<{ closed: Promise<void> }> {
  const closed = app.waitForEvent('close', { timeout: 90_000 }).then(() => undefined);
  await app.evaluate(({ app: electronApp }) => {
    setTimeout(() => electronApp.quit(), 0);
  });
  await expectQuitAnnounced(page);
  await app
    .evaluate(({ app: electronApp }) => {
      setTimeout(() => electronApp.quit(), 0);
    })
    .catch(() => {});
  // Wrapped: an async function's returned promise would be awaited with it.
  return { closed };
}

/** Deletes, in the fixture's Gmail, the one draft whose text holds `text`, as another device would. */
async function deleteFixtureDraft(app: ElectronApplication, profile: string, text: string): Promise<void> {
  const gone = fixtureDrafts(profile).filter((d) => d.body.includes(text));
  expect(gone).toHaveLength(1);
  expect(
    await app.evaluate(
      (_electron, id) =>
        (globalThis as unknown as { __briefBrowserFixture: Control }).__briefBrowserFixture.gmail.removeDraft(id),
      gone[0]!.draftId,
    ),
  ).toBe(true);
}

test('Gmail compose: reply to Sent and the thread, Undo to Drafts, Forward with a file, Edit draft, Discard, a draft gone while open, New message; Apple Mail shares actions', async () => {
  test.setTimeout(600_000);
  const { app, page, profile, logs } = await launch('gmail-compose', {
    BRIEF_GMAIL_FIXTURE: '1',
    BRIEF_APPLE_MAIL_FIXTURE: '1',
  });
  // Every text this test writes: none may reach the log.
  const T = {
    reply: 'Thursday works for the launch sync.',
    kept: 'On second thought, let me check first.',
    edited: 'Checked the calendar: Thursday 10:00 holds.',
    gone: 'Drafting a reply the phone will delete.',
    goneMore: ' Adding a line after it went.',
    forward: 'Forwarding the agenda.',
    agenda: 'Agenda: launch sync, Thursday 10:00.',
    fresh: 'Are we still on for the offsite?',
    subject: 'Offsite logistics for Zephyr',
    apple: 'An Apple Mail reply to discard.',
  };
  try {
    await connectGmail(app, page, profile);
    if (process.platform === 'win32')
      await expect(page.evaluate(() => window.brief.connectConnector('apple-mail'))).rejects.toThrow(
        'source-platform-unsupported',
      );
    else {
      // Apple Mail reads the fixture iCloud (add-browser-session-sources task 17.10).
      const apple = await connectAppleFixture(app, page, profile);
      expect(apple.status, apple.error).toBe('connected');
      await holdAppleCalendarBack(page, profile);
      await importComplete(page, 'apple-mail');
    }

    // 1. Reply from the reader's reply box (the toolbar Reply targets it): recipients and subject filled, autosave,
    // Send past Undo. The send asks for the account's check, which brings the sent reply into Inbox › Sent; it opens
    // in its thread. "Weekly digest" is a read thread: a reply in a thread with unread mail marks that thread read
    // (accepted on 2026-12-08), so the newest conversation, "Friday" (unread), is not used.
    await openFirstConversation(page, 'gmail', 'Weekly digest');
    await replyFromToolbar(page);
    const reply = readerBox(page).getByRole('region', { name: 'Reply', exact: true });
    await expect(reply).toBeVisible();
    await expect(reply.getByRole('textbox', { name: 'editable markdown' })).toBeFocused();
    await expect
      .poll(() =>
        reply.getByRole('textbox', { name: 'editable markdown' }).evaluate((editable) => {
          const anchor = window.getSelection()?.anchorNode;
          const element = anchor instanceof Element ? anchor : anchor?.parentElement;
          return !!anchor && editable.contains(anchor) && !element?.closest('blockquote');
        }),
      )
      .toBe(true);
    await writeAndSave(page, reply, T.reply, profile);
    // From and To show as chips at once. The Inbox inline reply shows its Subject line with the recipients
    // (dock-assistant-beside-search: "the scoped form inline with its To and Subject lines").
    await expect(recipientChips(reply, 'To')).not.toHaveCount(0);
    await expect(reply.getByLabel('Subject', { exact: true })).toHaveValue(/^Re: /);
    await sendPastUndo(page, reply, T.reply);
    await openOutbox(page, 'sent');
    await expect(outboxRows(page, T.reply)).toHaveCount(1, { timeout: CHECK_MS });
    await outboxRows(page, T.reply).click();
    const thread = page.getByTestId('inbox-email-history');
    await expectEmailText(thread, T.reply);
    // The thread holds the original too: the reply joined it rather than starting its own. The history is virtualized
    // and shares the reader with the reply box, so the original may be drawn only once it is scrolled to.
    await drawHistoryMessage(page, page.locator('[data-inbox-email]').filter({ hasNotText: T.reply }));

    // 2. Undo within the 5 s window keeps the draft: the composer is back to its saved text and nothing is sent.
    await openFirstConversation(page, 'gmail', 'Weekly digest');
    await replyFromToolbar(page);
    const undone = readerBox(page).getByRole('region', { name: 'Reply', exact: true });
    await writeAndSave(page, undone, T.kept, profile);
    await undone.getByRole('button', { name: 'Send', exact: true }).click();
    await undone.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(status(undone)).toHaveText('Saved to Gmail');
    await expect(undone.getByRole('textbox', { name: 'editable markdown' })).toContainText(T.kept);
    // Past the Undo window (UNDO_SEND_MS) with a second to spare: an undone send never goes out.
    await page.waitForTimeout(UNDO_SEND_MS + 1_000);
    expect(fixtureDrafts(profile).filter((draft) => draft.body.includes(T.kept))).toHaveLength(1);
    await expect(status(undone)).toHaveText('Saved to Gmail');
    // The reader's box has no Close: its draft stays under the thread until Send or Discard.
    await expect(undone.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);

    // 3. Forward with a picked file: main's file picker answers with a file of this profile. Its send's check also
    // brings the kept draft into Inbox › Drafts.
    const file = join(profile, 'agenda.txt');
    writeFileSync(file, `${T.agenda}\n`);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as typeof dialog.showOpenDialog;
    }, file);
    // The box's chip: the Reply draft stays with its own target and choice, and Forward opens its own.
    await chooseInBox(page, 'Forward');
    const forward = readerBox(page).getByRole('region', { name: 'Forward', exact: true });
    await expect(forward.getByLabel('Subject', { exact: true })).toHaveValue(/^Fwd: /);
    await addRecipient(forward, 'To', 'carol@example.com');
    await forward.getByRole('button', { name: 'Attach files', exact: true }).click();
    await expect(
      forward.getByRole('list', { name: 'Attachments' }).getByText('agenda.txt', { exact: true }),
    ).toBeVisible({ timeout: SAVE_MS });
    await writeAndSave(page, forward, T.forward, profile);
    await sendPastUndo(page, forward, T.forward);
    await openOutbox(page, 'drafts');
    await expect(outboxRows(page, T.kept)).toHaveCount(1, { timeout: CHECK_MS });

    // 4. Edit draft opens the composer on that draft, and its save updates that same Gmail draft: no second one. The
    // next check (asked for by the reply sent in step 5) brings the edited text into Drafts.
    const [kept] = fixtureDrafts(profile);
    expect(fixtureDrafts(profile)).toHaveLength(1);
    expect(kept?.body).toContain(T.kept);
    await outboxRows(page, T.kept).click();
    await expect(page).toHaveURL(/#\/inbox\/compose\?(?:source=gmail&)?resume=/);
    const edit = composer(page, 'Edit draft');
    // The draft's text as Gmail holds it: what was written, then the reply's quoted original.
    await expect(edit.getByRole('textbox', { name: 'editable markdown' })).toContainText(T.kept);
    await expect(edit.getByLabel('Subject', { exact: true })).toHaveValue(/^Re: /);
    await writeAndSave(page, edit, T.edited, profile, T.kept);
    expect(fixtureDrafts(profile)).toHaveLength(1);
    expect(fixtureDrafts(profile)[0]?.draftId).toBe(kept?.draftId);
    expect(fixtureDrafts(profile)[0]?.body).toContain(T.edited);
    await edit.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(edit).toHaveCount(0);

    // 5. A draft deleted in Gmail while open: the next save says so and offers Keep as new draft, which writes the
    // text as a new draft that can then be sent. Another conversation: a Reply to the first one would resume the
    // draft step 4 edited (one draft per reply target). "Quarterly report" is a read thread.
    await openFirstConversation(page, 'gmail', 'Quarterly report');
    await replyFromToolbar(page);
    const orphan = readerBox(page).getByRole('region', { name: 'Reply', exact: true });
    await writeAndSave(page, orphan, T.gone, profile);
    const deleted = fixtureDrafts(profile).find((draft) => draft.body.includes(T.gone));
    expect(deleted).toBeDefined();
    await deleteFixtureDraft(app, profile, T.gone);
    const orphanEditor = orphan.getByRole('textbox', { name: 'editable markdown' });
    await orphanEditor.getByText(T.gone, { exact: true }).click();
    await orphanEditor.press(process.platform === 'win32' ? 'End' : 'Meta+ArrowRight');
    await page.keyboard.insertText(T.goneMore);
    await expect(orphanEditor).toContainText(T.gone + T.goneMore);
    await expect(orphan.getByRole('alert')).toContainText('This draft is no longer at the provider.', {
      timeout: SAVE_MS,
    });
    await orphan.getByRole('button', { name: 'Keep as separate draft', exact: true }).click();
    await expect(status(orphan)).toHaveText('Saved to Gmail', { timeout: SAVE_MS });
    const recovered = fixtureDrafts(profile).filter((draft) => draft.body.startsWith(T.gone));
    expect(recovered).toHaveLength(1);
    expect(recovered[0]?.body).toContain(T.goneMore);
    expect(recovered[0]?.draftId).not.toBe(deleted?.draftId);
    await sendPastUndo(page, orphan, T.gone);
    await openOutbox(page, 'drafts');
    await expect(outboxRows(page, T.edited)).toHaveCount(1, { timeout: CHECK_MS });
    // The replaced revision's row leaves Drafts: the check hears Gmail's messagesDeleted for it (R69).
    await expect(outboxRows(page, T.kept)).toHaveCount(0, { timeout: CHECK_MS });
    await openOutbox(page, 'sent');
    await expect(outboxRows(page, T.gone)).toHaveCount(1, { timeout: CHECK_MS });

    // 6. Discard from Edit draft deletes that draft in Gmail; its row leaves Drafts at the next check (step 7's send).
    await openOutbox(page, 'drafts');
    await outboxRows(page, T.edited).click();
    await expect(page).toHaveURL(/#\/inbox\/compose\?(?:source=gmail&)?resume=/);
    const discarding = composer(page, 'Edit draft');
    await expect(discarding.getByRole('textbox', { name: 'editable markdown' })).toContainText(T.edited);
    await discarding.getByRole('button', { name: 'Discard', exact: true }).click();
    // Discard reads the draft and deletes it through Gmail's page, which takes seconds on the browser path.
    await expect(discarding).toHaveCount(0, { timeout: SAVE_MS });
    expect(fixtureDrafts(profile)).toEqual([]);

    // 7. New message from the Inbox title: the composer fills the reader pane with To focused, and a
    // subject is needed before it saves.
    await page.locator('aside.sidebar').getByRole('link', { name: 'New message', exact: true }).click();
    // The address keeps the Inbox's saved source choice (Gmail, from step 1).
    await expect(page).toHaveURL(/#\/chat\/new\?compose=message$/);
    const fresh = composer(page, 'New message');
    await expect(fresh.getByLabel('To', { exact: true })).toBeFocused();
    await addRecipient(fresh, 'To', 'dana@example.com');
    await fresh.getByRole('textbox', { name: 'editable markdown' }).fill(T.fresh);
    await expect(status(fresh)).toContainText('Saved locally', { timeout: SAVE_MS });
    await fresh.getByLabel('Subject', { exact: true }).fill(T.subject);
    await page.locator('aside.sidebar').getByRole('link', { name: 'New message', exact: true }).click();
    await expect(fresh.getByLabel('Subject', { exact: true })).toHaveValue(T.subject);
    await expect(page.getByRole('region', { name: 'New message', exact: true })).toHaveCount(1);
    await expect(status(fresh)).toHaveText('Saved to Gmail', { timeout: SAVE_MS });
    await sendPastUndo(page, fresh);
    await openOutbox(page, 'sent');
    await expect(outboxRows(page, T.subject)).toHaveCount(1, { timeout: CHECK_MS });
    // The draft step 6 discarded has left Drafts: that check heard its messagesDeleted (R69).
    await openOutbox(page, 'drafts');
    await expect(outboxRows(page, T.edited)).toHaveCount(0, { timeout: CHECK_MS });

    if (process.platform === 'darwin') {
      // 8. Apple Mail uses the shared composer under its own account.
      await appleAccountConnected(page, profile);
      await openFirstConversation(page, 'apple-mail');
      await page.locator('[data-selected-email-actions]').hover();
      await expect(
        page.locator('[data-selected-email-actions]').getByRole('button', { name: 'Reply', exact: true }).first(),
      ).not.toHaveAttribute('aria-disabled');
      await replyFromToolbar(page);
      const apple = readerBox(page).getByRole('region', { name: 'Reply', exact: true });
      await expect(apple.getByRole('textbox', { name: 'editable markdown' })).toBeFocused();
      await page.keyboard.insertText(T.apple);
      await expect(status(apple)).toContainText('Saved', { timeout: 20_000 });
      await expect(apple).toContainText('Apple Mail');
      // The Inbox inline editor keeps Discard with its formatting and sender options (dock-assistant-beside-search).
      await apple.getByRole('button', { name: 'Formatting and sender options', exact: true }).click();
      await apple.getByRole('button', { name: 'Discard', exact: true }).click();
      await expect(apple.getByRole('textbox', { name: 'editable markdown' })).not.toContainText(T.apple);
    }

    // Nothing of what was written reaches the log: no subject, body or file name.
    const log = logs.join('');
    for (const secret of [...Object.values(T), 'agenda.txt']) expect(log).not.toContain(secret.trim());
  } finally {
    await closeEmailFixture({ app, page });
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Gmail deleted draft can become a separate owned draft', async () => {
  test.setTimeout(180_000);
  const { app, page, profile } = await launch('gmail-keep-separate', { BRIEF_GMAIL_FIXTURE: '1' });
  let completed = false;
  const text = 'A fixture reply to keep separately.';
  try {
    await connectGmail(app, page, profile);
    await openFirstConversation(page, 'gmail', 'Quarterly report');
    await replyFromToolbar(page);
    const reply = readerBox(page).getByRole('region', { name: 'Reply', exact: true });
    await writeAndSave(page, reply, text, profile);
    await page.evaluate(() => {
      const owner = window as typeof window & {
        __briefKeepSeparateProbe?: { composeId: string; revision: number; state: string };
      };
      window.brief.onComposeStatus((status) => {
        owner.__briefKeepSeparateProbe = {
          composeId: status.composeId,
          revision: status.revision,
          state: status.state,
        };
      });
    });
    const deleted = fixtureDrafts(profile).find((draft) => draft.body.includes(text));
    expect(deleted).toBeDefined();
    await deleteFixtureDraft(app, profile, text);
    const edited = `${text} Edited after deletion.`;
    await reply.getByRole('textbox', { name: 'editable markdown' }).fill(edited);
    await expect(reply.getByRole('alert')).toContainText('This draft is no longer at the provider.', {
      timeout: SAVE_MS,
    });
    const old = await page.evaluate(() => {
      const owner = window as typeof window & {
        __briefKeepSeparateProbe?: { composeId: string; revision: number; state: string };
      };
      return owner.__briefKeepSeparateProbe;
    });
    expect(old?.state).toBe('draft-gone');
    await reply.getByRole('button', { name: 'Keep as separate draft', exact: true }).click();
    await expect(reply).toBeVisible();
    await expect(reply.getByRole('alert')).toHaveCount(0);
    const copied = await page.evaluate(() => {
      const owner = window as typeof window & {
        __briefKeepSeparateProbe?: { composeId: string; revision: number; state: string };
      };
      return owner.__briefKeepSeparateProbe;
    });
    expect(copied?.composeId).not.toBe(old?.composeId);
    expect(copied?.state).toBe('local');
    await expect(reply.getByRole('textbox', { name: 'editable markdown' })).toContainText(edited);
    await expect(status(reply)).toHaveText('Saved to Gmail', { timeout: SAVE_MS });
    await expect.poll(() => fixtureDrafts(profile).filter((draft) => draft.body.includes(edited))).toHaveLength(1);
    expect(fixtureDrafts(profile).find((draft) => draft.body.includes(edited))?.draftId).not.toBe(deleted?.draftId);
    completed = true;
  } finally {
    await closeEmailFixture({ app, page });
    if (completed) rmSync(profile, { recursive: true, force: true });
    else console.error(`[keep-separate-fixture-profile] ${profile}`);
  }
});

// D10: the composer holds the account's acquisition. The first import is busy: the fixture's Gmail holds 60 more
// messages before the sign-in completes, and Google reads are paced at 1 s. The held import ends as yielded at its next
// read, so the save and the send get the account's Gmail page; the import resumes once the composer ends.
test('Compose takes precedence over acquisition: a New message saves and sends while the first import is busy', async () => {
  test.setTimeout(300_000);
  const { app, page, profile, logs } = await launch('gmail-compose-hold', { BRIEF_GMAIL_FIXTURE: '1' });
  const subject = 'Busy import, quiet compose';
  const body = 'Sent while the first import was still reading.';
  const gmailPhase = () =>
    page.evaluate(
      async () => (await window.brief.inspectionSummaries()).find((r) => r.source === 'gmail' && r.accountId)?.phase,
    );
  try {
    await connectGoogleFixture(app, page, profile, GOOGLE_FIXTURE_EMAIL, {
      beforeSignIn: () =>
        app.evaluate((_electron, email) => {
          const fixture = (globalThis as unknown as { __briefBrowserFixture: Control }).__briefBrowserFixture;
          for (let i = 1; i <= 60; i++)
            fixture.addGmailMessage(email, {
              id: `18f00000000000${i.toString(16).padStart(2, '0')}`,
              subject: `Archive item ${i}`,
              minutesAgo: 200 + i,
            });
        }, GOOGLE_FIXTURE_EMAIL),
    });
    expect(await gmailPhase()).not.toBe('complete');
    await go(page, '/inbox/compose?source=gmail');
    const fresh = composer(page, 'New message');
    await expect(fresh.getByLabel('To', { exact: true })).toBeFocused();
    await addRecipient(fresh, 'To', 'dana@example.com');
    await fresh.getByLabel('Subject', { exact: true }).fill(subject);
    await writeAndSave(page, fresh, body, profile);
    // The import is still under way: without the hold it would keep the account's page from this save and the send.
    expect(await gmailPhase()).not.toBe('complete');
    await sendPastUndo(page, fresh);
    // Exact acquired Sent evidence may complete the resumed import before the composer closes.
    const log = logs.join('');
    expect(log).not.toContain('[compose] save failed');
    expect(log).not.toContain('[compose] send failed');
    expect(log).not.toContain(body);
    // The held import ended as yielded, never as a failure (D10: a held run ends and resumes).
    expect(log).not.toContain('[gmail] failure');
    expect(log).not.toContain('gmail-read-held');
    // Lifted when the composer ended: the scheduler runs the import again from its checkpoint, and it finishes.
    await importComplete(page, 'gmail');
    expect(logs.join('')).not.toContain('gmail-read-held');
  } finally {
    await closeEmailFixture({ app, page });
    rmSync(profile, { recursive: true, force: true });
  }
});

// REV-32 (complete-uat-ws08-compose-sending D4): a normal Quit during the Undo countdown keeps the composer open with
// Undo and the quitting note, lets the countdown finish, dispatches once and quits once the result is in. The fixture
// Gmail's send count, kept in the profile's state file, proves the one dispatch; after the relaunch the user reconnects
// (a new start has no signed-in fixture session), the import finds the message in Inbox › Sent, and nothing more is
// sent.
test('normal Quit during Undo sends once, then quits; relaunch shows the outcome', async () => {
  test.setTimeout(300_000);
  const subject = 'Sent while quitting';
  const body = 'Quit came during Undo; this still went out once.';
  let launched: Awaited<ReturnType<typeof launch>> | null = await launch('gmail-compose-quit', {
    BRIEF_GMAIL_FIXTURE: '1',
  });
  const { profile } = launched;
  try {
    const { app, page } = launched;
    await connectGmail(app, page, profile);
    await go(page, '/inbox/compose?source=gmail');
    const fresh = composer(page, 'New message');
    await addRecipient(fresh, 'To', 'dana@example.com');
    await fresh.getByLabel('Subject', { exact: true }).fill(subject);
    await writeAndSave(page, fresh, body, profile);
    await fresh.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(fresh.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    const { closed } = await quitDuringUndo(app, page);
    await closed;
    launched = null;
    expect(fixtureSendCalls(profile)).toBe(1);

    launched = await launch('gmail-compose-quit', { BRIEF_GMAIL_FIXTURE: '1' }, profile);
    await reconnectGoogleFixture(launched.app, launched.page, profile);
    await openOutbox(launched.page, 'sent');
    await expect(outboxRows(launched.page, subject)).toHaveCount(1, { timeout: CHECK_MS });
    expect(fixtureSendCalls(profile)).toBe(1);
    expect(launched.logs.join('')).not.toContain(body);
  } finally {
    if (launched) await closeEmailFixture(launched);
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Undo while quitting sends nothing and the app quits', async () => {
  test.setTimeout(240_000);
  const subject = 'Undone while quitting';
  const body = 'Quit came during Undo, and Undo kept this unsent.';
  let launched: Awaited<ReturnType<typeof launch>> | null = await launch('gmail-compose-quit-undo', {
    BRIEF_GMAIL_FIXTURE: '1',
  });
  const { profile } = launched;
  try {
    const { app, page } = launched;
    await connectGmail(app, page, profile);
    await go(page, '/inbox/compose?source=gmail');
    const fresh = composer(page, 'New message');
    await addRecipient(fresh, 'To', 'dana@example.com');
    await fresh.getByLabel('Subject', { exact: true }).fill(subject);
    await writeAndSave(page, fresh, body, profile);
    await fresh.getByRole('button', { name: 'Send', exact: true }).click();
    // Quit as soon as the countdown shows, so the drain and this Undo both fall well inside its 5 s.
    await expect(fresh.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
    const { closed } = await quitDuringUndo(app, page);
    // While the countdown runs, the composer stays open with Undo and the quitting note.
    await expect(fresh.getByText('Brief will quit after this message is sent.')).toBeVisible();
    await fresh.getByRole('button', { name: 'Undo', exact: true }).click();
    await closed;
    launched = null;
    // Nothing reached Gmail's send, and the provider draft is still there, saved.
    expect(fixtureSendCalls(profile)).toBe(0);
    expect(fixtureDrafts(profile).filter((draft) => draft.body.includes(body))).toHaveLength(1);
  } finally {
    if (launched) await closeEmailFixture(launched);
    rmSync(profile, { recursive: true, force: true });
  }
});

// ─── REV-08 (complete-uat-ws08-compose-sending 2.4, D5): a provider draft whose formatting cannot round-trip ─────────

/**
 * A draft made in Gmail outside Brief with a remote image, a table and custom styling, which Brief cannot keep whole.
 * The fixture's Gmail holds it before the first import. Its draft id stays through each save; its message id changes.
 */
const LOSSY_DRAFT = {
  draftSync: 'msg-a:r900001',
  threadSync: 'thread-a:r900002',
  messageId: '18d00000000f0001',
  to: ['priya@example.com'],
  subject: 'Offsite plan',
  text: 'Here is the offsite plan.\n\nDay 1: Workshops\nDay 2: Hike',
  html:
    '<p>Here is the offsite plan.</p><img alt="Venue" src="https://images.example.com/venue.png">' +
    '<table style="width:100%"><tr><td>Day 1</td><td>Workshops</td></tr><tr><td>Day 2</td><td>Hike</td></tr></table>',
};
const LOSSY_DRAFT_ID = 'r900001_ar900002';
const LOSSY_MESSAGE_ID = LOSSY_DRAFT.messageId;
const lossyFixtureDraft = (profile: string) => {
  const draft = Object.values(readFixtureState(profile).mailboxes)
    .flatMap((box) => box.drafts)
    .find((d) => d.draftId === LOSSY_DRAFT_ID);
  return draft && { ...draft, body: draft.text };
};
/** Connect Gmail with the lossy draft in the fixture's Gmail before the first import. */
async function connectWithLossyDraft(app: ElectronApplication, page: Page, profile: string): Promise<void> {
  await connectGoogleFixture(app, page, profile, GOOGLE_FIXTURE_EMAIL, {
    beforeSignIn: () =>
      app.evaluate(
        (_electron, draft) =>
          (globalThis as unknown as { __briefBrowserFixture: Control }).__briefBrowserFixture.gmail.addDraft(draft),
        LOSSY_DRAFT,
      ),
  });
  await importComplete(page, 'gmail');
}
const allDraftIds = (profile: string): string[] =>
  Object.values(readFixtureState(profile).mailboxes)
    .flatMap((box) => box.drafts.map((draft) => draft.draftId))
    .sort();

/** Opens the lossy Gmail draft from Inbox › Drafts through Edit draft, and returns its composer. */
async function openLossyDraft(page: Page): Promise<ReturnType<typeof composer>> {
  await openOutbox(page, 'drafts');
  await outboxRows(page, 'Offsite plan').click({ timeout: CHECK_MS });
  await page.getByTestId('inbox-edit-draft').click();
  const edit = composer(page, 'Edit draft');
  // Opening reads the draft from Gmail through the account's page.
  await expect(edit.getByLabel('Subject', { exact: true })).toHaveValue('Offsite plan', { timeout: SAVE_MS });
  return edit;
}
const lossyPanel = (region: ReturnType<typeof composer>) =>
  region.getByRole('group', { name: 'Draft formatting', exact: true });

/** Types `text` at the top of the composer body, without waiting for any save. */
async function typeAtTop(page: Page, region: ReturnType<typeof composer>, text: string): Promise<void> {
  const editor = region.getByRole('textbox', { name: 'editable markdown' });
  await editor.click();
  await editor.press(process.platform === 'win32' ? 'Control+Home' : 'Meta+ArrowUp');
  await page.keyboard.insertText(text);
  await expect(editor).toContainText(text);
}

test('lossy draft waits past autosave without a provider write, then Convert replaces only that draft', async () => {
  test.setTimeout(300_000);
  const typed = 'Bring hiking boots. ';
  const { app, page, profile } = await launch('gmail-compose-lossy', { BRIEF_GMAIL_FIXTURE: '1' });
  try {
    await connectWithLossyDraft(app, page, profile);
    const ids = allDraftIds(profile);
    expect(lossyFixtureDraft(profile)?.messageId).toBe(LOSSY_MESSAGE_ID);
    const edit = await openLossyDraft(page);
    const panel = lossyPanel(edit);
    await expect(panel).toContainText(
      "Brief can't keep everything in this draft: remote images, tables and custom styling.",
    );
    for (const name of ['Convert this draft', 'Edit a separate copy', 'Continue in Gmail'])
      await expect(panel.getByRole('button', { name, exact: true })).toBeVisible();
    await expect(edit.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();

    // Typing and waiting well past the 2 s autosave: the edit is saved on this Mac only, and Gmail is unchanged.
    await typeAtTop(page, edit, typed);
    await expect(status(edit)).toHaveText('Saved locally · Not saved to Gmail', { timeout: SAVE_MS });
    await page.waitForTimeout(6_000);
    expect(lossyFixtureDraft(profile)?.messageId).toBe(LOSSY_MESSAGE_ID);
    expect(lossyFixtureDraft(profile)?.body).not.toContain(typed.trim());
    expect(allDraftIds(profile)).toEqual(ids);
    await expect(panel).toBeVisible();
    await expect(edit.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();

    // Convert replaces exactly that Gmail draft with Brief's version; no other draft is created or changed.
    await panel.getByRole('button', { name: 'Convert this draft', exact: true }).click();
    try {
      await expect(status(edit)).toHaveText('Saved to Gmail', { timeout: SAVE_MS });
    } catch (error) {
      await reportComposeStatusFailure(page, 'gmail');
      throw error;
    }
    await expect(panel).toHaveCount(0);
    expect(allDraftIds(profile)).toEqual(ids);
    const converted = lossyFixtureDraft(profile);
    expect(converted?.messageId).not.toBe(LOSSY_MESSAGE_ID);
    expect(converted?.body).toContain(typed.trim());
    expect(fixtureSendCalls(profile)).toBe(0);
    // Autosave and Send resume.
    await expect(edit.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
  } finally {
    await closeEmailFixture({ app, page });
    rmSync(profile, { recursive: true, force: true });
  }
});

test('Convert after an external edit shows the conflict', async () => {
  test.setTimeout(300_000);
  const typed = 'Brief-side note. ';
  const { app, page, profile } = await launch('gmail-compose-lossy-changed', { BRIEF_GMAIL_FIXTURE: '1' });
  try {
    await connectWithLossyDraft(app, page, profile);
    const ids = allDraftIds(profile);
    const edit = await openLossyDraft(page);
    const panel = lossyPanel(edit);
    await expect(panel).toBeVisible();
    // The draft is revised in Gmail after the composer's read, as an edit on another device would.
    expect(
      await app.evaluate(
        (_electron, [id, html]) =>
          (globalThis as unknown as { __briefBrowserFixture: Control }).__briefBrowserFixture.gmail.reviseDraft(id, {
            text: 'Here is the offsite plan.\n\nEdited in Gmail.',
            html: `${html}<p>Edited in Gmail.</p>`,
          }),
        [LOSSY_DRAFT_ID, LOSSY_DRAFT.html] as const,
      ),
    ).toBe(true);
    await expect.poll(() => lossyFixtureDraft(profile)?.messageId).not.toBe(LOSSY_MESSAGE_ID);
    const external = lossyFixtureDraft(profile);
    expect(external?.body).toContain('Edited in Gmail.');
    await typeAtTop(page, edit, typed);
    await expect(status(edit)).toHaveText('Saved locally · Not saved to Gmail', { timeout: SAVE_MS });

    await panel.getByRole('button', { name: 'Convert this draft', exact: true }).click();
    const conflict = edit.getByRole('alert', { name: 'Draft changed outside Brief', exact: true });
    await expect(conflict).toBeVisible({ timeout: SAVE_MS });
    await expect(conflict.getByRole('button', { name: 'Load provider version', exact: true })).toBeVisible();
    await expect(conflict.getByRole('button', { name: 'Keep Brief as separate draft', exact: true })).toBeVisible();
    // Nothing was replaced: Gmail keeps the external revision, and Brief keeps its private text.
    expect(lossyFixtureDraft(profile)).toEqual(external);
    expect(allDraftIds(profile)).toEqual(ids);
    await expect(edit.getByRole('textbox', { name: 'editable markdown' })).toContainText(typed.trim());
    await expect(edit.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  } finally {
    await closeEmailFixture({ app, page });
    rmSync(profile, { recursive: true, force: true });
  }
});
