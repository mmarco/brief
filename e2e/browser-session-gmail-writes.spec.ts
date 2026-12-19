/**
 * Gmail writes through the browser session (add-browser-session-sources task 5.5), end to end with fixtures: the test
 * Chromium and the fixture Gmail web app on loopback hosts. No Google and no gog.
 *
 *   - BRIEF_GMAIL_FIXTURE=1 selects fixture mode; BRIEF_GMAIL_FIXTURE_COMPOSE=1 is the compose fixture switch.
 *
 * A new message is saved in Brief, then Send uses Gmail's compose form. A reply in a thread with
 * unread mail saves (the thread becomes read), a reply in a read thread joins its thread, and a star sets the STARRED
 * label. Then the provider signs the account out: a send dispatches nothing and the composer offers Reconnect. The test plays the user through `globalThis.__briefBrowserFixture` in main.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { addRecipient, closeEmailFixture, readerReplyBox, toolbarReply } from './helpers/emailComposeFixture';
import { emailActions, expectEmailText } from './helpers/inbox';
import { signInInWindow } from './helpers/browserSessionWindow';

const EMAIL = 'fixture-user@gmail.com';
/** The fixture's unread message of its own thread. */
const MESSAGE = '18c0000000000001';
const CHECK_MS = 120_000;

interface FixtureDraft {
  draftId: string;
  text: string;
  subject: string;
}
interface FixtureMessage {
  id: string;
  threadId: string;
  labelIds: string[];
  raw: string;
}
interface FixtureControl {
  complete(provider: string, who: { email: string; name?: string }): void;
  signInPagesServed(provider: string): number;
  gmail: {
    labels(id: string): string[];
    drafts(): FixtureDraft[];
    sendCalls(): number;
    sent(): FixtureMessage[];
  };
}
declare global {
  // eslint-disable-next-line no-var -- the dev-only fixture control that main installs in fixture mode
  var __briefBrowserFixture: FixtureControl | undefined;
}

async function launch(profileDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`],
    timeout: 30_000,
    env: {
      ...process.env,
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_GMAIL_FIXTURE_COMPOSE: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  await page.setViewportSize({ width: 1600, height: 1000 });
  return { app, page };
}

const drafts = (app: ElectronApplication) => app.evaluate(() => globalThis.__briefBrowserFixture!.gmail.drafts());
const sendCalls = (app: ElectronApplication) =>
  app.evaluate(() => globalThis.__briefBrowserFixture?.gmail.sendCalls() ?? 0);
/** The Sent messages whose Subject header is `subject`. */
const sentWith = async (app: ElectronApplication, subject: string): Promise<FixtureMessage[]> =>
  (await app.evaluate(() => globalThis.__briefBrowserFixture!.gmail.sent())).filter((m) =>
    m.raw.includes(`\r\nSubject: ${subject}\r\n`),
  );

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);
const composer = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });
const status = (region: ReturnType<typeof composer>) => region.locator('.mail-composer__status [role="status"]');

/** Connect: the user signs in in the visible window and closes it. */
async function signIn(app: ElectronApplication, page: Page, profileDir: string): Promise<void> {
  const connected = page.evaluate(() => window.brief.connectConnector('gmail'));
  await signInInWindow(profileDir, () =>
    app.evaluate(
      (_electron, email) => globalThis.__briefBrowserFixture!.complete('google', { email, name: 'Fixture User' }),
      EMAIL,
    ),
  );
  await connected;
  await expect
    .poll(
      () =>
        page.evaluate(
          async () =>
            (await window.brief.inspectionSummaries()).find((r) => r.source === 'gmail' && r.accountId)?.phase,
        ),
      { timeout: 60_000 },
    )
    .toBe('complete');
}

/** Type into the editor and wait for the selected save destination. */
async function writeAndSave(
  app: ElectronApplication,
  region: ReturnType<typeof composer>,
  text: string,
  saveTo: 'brief' | 'gmail' = 'gmail',
) {
  const editor = region.getByRole('textbox', { name: 'editable markdown' });
  await editor.click();
  await editor.press(process.platform === 'win32' ? 'Control+Home' : 'Meta+ArrowUp');
  await region.page().keyboard.insertText(text);
  await expect(editor).toContainText(text);
  await expect(status(region)).toHaveText(saveTo === 'brief' ? 'Saved in Brief' : 'Saved to Gmail', {
    timeout: 20_000,
  });
  if (saveTo === 'brief') expect((await drafts(app)).some((draft) => draft.text.includes(text))).toBe(false);
  else
    await expect
      .poll(async () => (await drafts(app)).some((draft) => draft.text.includes(text)), { timeout: 20_000 })
      .toBe(true);
}

test('Gmail drafts, sends without a countdown, replies in an unread thread and in a read thread and stars through the browser session', async () => {
  test.setTimeout(420_000);
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile.profileDir));
    const running = app;
    await signIn(running, page, profile.profileDir);

    // 1. A new message stays in Brief until Send starts and uses Gmail's own compose form.
    const subject = 'Offsite logistics';
    const body = 'Are we still on for the offsite?';
    await go(page, '/inbox/compose?source=gmail');
    const fresh = composer(page, 'New message');
    await addRecipient(fresh, 'To', 'dana@example.com');
    await fresh.getByLabel('Subject', { exact: true }).fill(subject);
    await writeAndSave(running, fresh, body, 'brief');
    await fresh.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(fresh.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    await expect(fresh).toHaveCount(0, { timeout: CHECK_MS });
    await expect(page).toHaveURL(/#\/inbox\/sent\?.*record=/);
    await expectEmailText(page.getByTestId('inbox-email-history'), body, { timeout: CHECK_MS });
    expect(await sendCalls(running)).toBe(1);
    await expect.poll(async () => (await sentWith(running, subject)).length).toBe(1);

    // 2. A reply in a thread with unread mail saves to Gmail's Drafts (owner decision of 2026-12-08). Gmail's thread
    // view marks that thread read, which the owner accepted: the reply is the user's own action in that thread.
    await go(page, '/inbox?source=gmail&mode=standard');
    await page.getByTestId('inbox-row').filter({ hasText: 'Friday' }).first().click();
    await expect(page.getByTestId('inbox-email-history')).toBeVisible();
    await toolbarReply(page, page.locator('[data-inbox-email]').first());
    const unreadThread = readerReplyBox(page).getByRole('region', { name: 'Reply', exact: true });
    await expect(unreadThread).toBeVisible();
    await writeAndSave(running, unreadThread, 'Thursday works for me.');
    await expect(unreadThread).not.toContainText('unread mail');
    expect(
      await running.evaluate((_electron, id) => globalThis.__briefBrowserFixture!.gmail.labels(id), MESSAGE),
    ).not.toContain('UNREAD');
    expect(await sendCalls(running)).toBe(1);
    // The user discards the reply. A kept draft would reopen in this message's reply box after the relaunch of step 4,
    // and an open Gmail composer holds the account's reads (add-gmail-compose D10), so the import would not find the
    // lost session in time.
    // The Inbox inline editor keeps Discard with its formatting and sender options.
    await unreadThread.getByRole('button', { name: 'Formatting and sender options', exact: true }).click();
    await unreadThread.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(unreadThread.getByRole('textbox', { name: 'editable markdown' })).not.toContainText('Thursday works', {
      timeout: 30_000,
    });
    await expect
      .poll(async () => (await drafts(running)).some((d) => d.text.includes('Thursday works')), { timeout: CHECK_MS })
      .toBe(false);

    // 2b. A reply in a thread with no unread mail saves with its quotation exactly and sends into its thread.
    const reply = 'Thanks for the digest.';
    await go(page, '/inbox?source=gmail&mode=standard');
    await page.getByTestId('inbox-row').filter({ hasText: 'Weekly digest' }).first().click();
    await expect(page.getByTestId('inbox-email-history')).toBeVisible();
    await toolbarReply(page, page.locator('[data-inbox-email]').first());
    const box = readerReplyBox(page).getByRole('region', { name: 'Reply', exact: true });
    await expect(box).toBeVisible();
    await writeAndSave(running, box, reply);
    await box.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(box.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    await expect(box.getByRole('textbox', { name: 'editable markdown' })).not.toContainText(reply, {
      timeout: CHECK_MS,
    });
    expect(await sendCalls(running)).toBe(2);
    await expect
      .poll(async () => (await sentWith(running, 'Re: Weekly digest')).map((m) => m.threadId))
      .toEqual(['18c0000000000004']);

    // 3. A star sets the STARRED label of that exact message, confirmed from Gmail.
    const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
    const record = (
      db.prepare('SELECT record_id id FROM gmail_messages WHERE message_id=?').get(MESSAGE) as { id: string }
    ).id;
    db.close();
    await go(page, `/inbox?source=gmail&record=${encodeURIComponent(record)}`);
    const actions = emailActions(page, record);
    const star = actions.getByRole('button', { name: 'Star', exact: true });
    await expect(star).toBeEnabled({ timeout: 30_000 });
    await actions.hover();
    await star.click();
    await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 30_000 });
    expect(
      await running.evaluate((_electron, id) => globalThis.__briefBrowserFixture!.gmail.labels(id), MESSAGE),
    ).toContain('STARRED');

    // 4. The provider signs the account out (a new start has no signed-in fixture session). The account shows
    // "Sign-in needed"; a send dispatches nothing, the text stays, and the composer offers Reconnect.
    await closeEmailFixture({ app: running, page });
    app = undefined;
    ({ app, page } = await launch(profile.profileDir));
    const restarted = app;
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail'))
          )?.accounts?.map((a) => a.state),
        { timeout: 60_000 },
      )
      .toEqual(['sign-in-needed']);
    await go(page, '/inbox/compose?source=gmail');
    const blocked = composer(page, 'New message');
    await addRecipient(blocked, 'To', 'dana@example.com');
    await blocked.getByLabel('Subject', { exact: true }).fill('Signed out');
    const editor = blocked.getByRole('textbox', { name: 'editable markdown' });
    await editor.click();
    await page.keyboard.insertText('Kept while signed out.');
    // Brief saves the text locally while the Gmail session needs sign-in.
    await expect(status(blocked)).toHaveText('Saved in Brief', { timeout: 30_000 });
    expect((await drafts(restarted)).some((draft) => draft.text.includes('Kept while signed out.'))).toBe(false);
    await blocked.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(blocked).toContainText('Reconnect this account in Settings.', { timeout: 30_000 });
    await expect(editor).toContainText('Kept while signed out.');
    expect(await sendCalls(restarted)).toBe(0);
    // The draft remains in Brief when the fixture session ends.
    await closeEmailFixture({ app: restarted, page });
    app = undefined;
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
