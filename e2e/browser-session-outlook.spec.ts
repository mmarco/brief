/**
 * Outlook Mail through the browser session (add-browser-session-sources task 7.7), end to end with fixtures: the test
 * Chromium, the fixture sign-in page and the fixture Outlook web app on loopback hosts. No Microsoft, no MSAL and no
 * Graph.
 *
 *   - BRIEF_OUTLOOK_MAIL_FIXTURE=1 selects fixture mode: main starts the test Chromium and the fixture page server.
 *   - Outlook Mail, its compose writer and its star writer use the browser path by default (task 17.3).
 *
 * 2 Microsoft accounts connect through the visible window and import. A send goes and Sent Items confirms
 * it, and a star sets the Outlook flag. Then the Outlook page of 1 account changes: that account reads "Brief needs an
 * update" with no import action, and the other keeps importing. The test plays the user through
 * `globalThis.__briefBrowserFixture` in main. Spec: microsoft-accounts scenario "One account needs an update".
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { createTestProfile } from './helpers/profileOwnership';
import { expectFeaturePages, signInInWindow } from './helpers/browserSessionWindow';
import { addRecipient } from './helpers/emailComposeFixture';
import { emailActions } from './helpers/inbox';
import { OUTLOOK_READ_ACTIONS } from '../src/connectors/outlook-mail/browser/client';
import { MICROSOFT_CONSUMER_TENANT } from '../src/source/accountKeys';

const PERSONAL = 'fixture-user@outlook.com';
const WORK = 'fixture-work@contoso.example';
const WORK_TENANT = '11111111-1111-1111-1111-111111111111';
const CHECK_MS = 120_000;

interface FixtureControl {
  complete(provider: string, who: { email: string; tenant?: string; name?: string }): void;
  signInPagesServed(provider: string): number;
  requests(): Array<{ provider: string | null; app: string | null; method: string; path: string }>;
  outlook: {
    actionsOf(email: string): string[];
    sendCalls(email: string): number;
    sent(email: string): Array<{ id: string; subject: string | null }>;
    stateChanges(): number;
    flagOf(email: string, id: string): string | null;
    isRead(email: string, id: string): boolean | null;
    setMalformed(kind: string | null, email?: string): void;
    add(email: string, o: { id: string; folder: string; subject: string }): void;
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
      BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  await page.setViewportSize({ width: 1600, height: 1000 });
  return { app, page };
}

const rows = (page: Page) =>
  page.evaluate(async () =>
    ((await window.brief.listConnectorStatus()).find((s) => s.id === 'outlook-mail')?.accounts ?? []).map((a) => ({
      id: a.id,
      key: a.key,
      label: a.label,
      state: a.state,
      count: a.count,
    })),
  );
const rowOf = async (page: Page, address: string) => (await rows(page)).find((row) => row.label === address);
const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);
const composer = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });
const status = (region: ReturnType<typeof composer>) => region.locator('.mail-composer__status [role="status"]');

/**
 * Add Microsoft account as `who`. The user signs in in the visible window after it opened, then
 * closes the window: the visible Chrome has no DevTools endpoint.
 */
async function addAccount(
  app: ElectronApplication,
  page: Page,
  who: { email: string; tenant: string },
  profileDir: string,
) {
  const complete = () =>
    app.evaluate((_electron, w) => globalThis.__briefBrowserFixture!.complete('microsoft', w), who);
  const connected = page.evaluate(() => window.brief.connectConnector('outlook-mail'));
  // The user signs in in the visible window, then closes it.
  await signInInWindow(profileDir, complete);
  const state = await connected;
  expect(state.error).toBeUndefined();
}

test('2 Outlook accounts connect, import, send and flag; 1 needs an update while the other imports', async () => {
  test.setTimeout(420_000);
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile.profileDir));
    const running = app;

    // 1. Connect: 2 Microsoft accounts sign in through the visible window, each identified by address and tenant.
    await addAccount(running, page, { email: PERSONAL, tenant: MICROSOFT_CONSUMER_TENANT }, profile.profileDir);
    await addAccount(running, page, { email: WORK, tenant: WORK_TENANT }, profile.profileDir);
    await expect
      .poll(async () => Object.fromEntries((await rows(page)).map((r) => [r.label, [r.state, r.count]])), {
        timeout: CHECK_MS,
      })
      .toEqual({ [PERSONAL]: ['connected', 6], [WORK]: ['connected', 1] });
    expect((await rowOf(page, WORK))?.key).toBe(`${WORK_TENANT}:${WORK}`);

    await expectFeaturePages(profile.profileDir, 6);
    // Files must keep moving through both shape paths while the account stays connected.
    await expect
      .poll(
        () => {
          const read = new Database(join(profile.profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
          try {
            return read
              .prepare(
                `SELECT a.kind FROM outlook_mail_attachment_downloads j
          JOIN outlook_mail_attachments a ON j.attachment_id=a.id
          WHERE a.attachment_key IN ('fx-att-notes','fx-att-deck') AND j.state='downloaded' ORDER BY a.kind`,
              )
              .pluck()
              .all();
          } finally {
            read.close();
          }
        },
        { timeout: CHECK_MS },
      )
      .toEqual(['file', 'item']);
    // 2. Import is read-only: the unread message stays unread, nothing changed at Outlook, every service call was a
    // read action, and every request went to the fixture Outlook hosts.
    const control = await running.evaluate(() => ({
      unread: globalThis.__briefBrowserFixture!.outlook.isRead('fixture-user@outlook.com', 'fx-p-in-1'),
      changes: globalThis.__briefBrowserFixture!.outlook.stateChanges(),
      actions: [
        ...globalThis.__briefBrowserFixture!.outlook.actionsOf('fixture-user@outlook.com'),
        ...globalThis.__briefBrowserFixture!.outlook.actionsOf('fixture-work@contoso.example'),
      ],
      providers: [...new Set(globalThis.__briefBrowserFixture!.requests().map((r) => r.provider))],
    }));
    expect(control.unread).toBe(false);
    expect(control.changes).toBe(0);
    for (const action of control.actions) expect(OUTLOOK_READ_ACTIONS).toContain(action);
    expect(control.providers).toEqual(['microsoft']);

    // 3. Send: a new message from the personal account,, confirmed from Sent Items.
    const personal = (await rowOf(page, PERSONAL))!;
    const subject = 'Offsite logistics';
    await go(page, `/inbox/compose?source=outlook-mail&account=${encodeURIComponent(personal.id)}`);
    const fresh = composer(page, 'New message');
    await expect(fresh).toBeVisible({ timeout: 30_000 });
    await addRecipient(fresh, 'To', 'dana@example.com');
    await fresh.getByLabel('Subject', { exact: true }).fill(subject);
    const editor = fresh.getByRole('textbox', { name: 'editable markdown' });
    await editor.click();
    await page.keyboard.insertText('Are we still on for the offsite?');
    await expect(status(fresh)).toHaveText('Saved in Brief', { timeout: 30_000 });
    expect(await running.evaluate(() => globalThis.__briefBrowserFixture!.outlook.stateChanges())).toBe(0);
    await fresh.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(fresh.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
    await expect(fresh).toHaveCount(0, { timeout: CHECK_MS });
    expect(
      await running.evaluate((_e, email) => globalThis.__briefBrowserFixture!.outlook.sendCalls(email), PERSONAL),
    ).toBe(1);
    await expect
      .poll(async () =>
        (await running.evaluate((_e, email) => globalThis.__briefBrowserFixture!.outlook.sent(email), PERSONAL)).map(
          (m) => m.subject,
        ),
      )
      .toEqual([subject]);

    // 4. Flag: a star sets the Outlook flag of that exact message, confirmed from Outlook.
    const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
    const record = (
      db.prepare("SELECT record_id id FROM outlook_mail_messages WHERE message_id='fx-p-in-2'").get() as { id: string }
    ).id;
    db.close();
    await go(page, `/inbox?source=outlook-mail&record=${encodeURIComponent(record)}`);
    const actions = emailActions(page, record);
    const star = actions.getByRole('button', { name: 'Star', exact: true });
    await expect(star).toBeEnabled({ timeout: 30_000 });
    await actions.hover();
    await star.click();
    await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 30_000 });
    expect(
      await running.evaluate(
        (_e, email) => globalThis.__briefBrowserFixture!.outlook.flagOf(email, 'fx-p-in-2'),
        PERSONAL,
      ),
    ).toBe('flagged');

    // A changed conversation list pauses the work mailbox. The personal mailbox keeps importing.
    const work = (await rowOf(page, WORK))!;
    await running.evaluate(
      (_e, email) => globalThis.__briefBrowserFixture!.outlook.setMalformed('conversations', email),
      WORK,
    );
    await page.evaluate((key) => window.brief.connectConnector('outlook-mail', { accountKey: key }), work.key);
    const workFailure = () =>
      page.evaluate(
        async (id) => (await window.brief.listSourceSyncStatus()).find((row) => row.accountId === id)?.errorCode,
        work.id,
      );
    await expect.poll(workFailure, { timeout: CHECK_MS }).toBe('source-needs-update');
    expect((await rowOf(page, WORK))?.count).toBe(1);
    await running.evaluate(
      (_e, email) =>
        globalThis.__briefBrowserFixture!.outlook.add(email, { id: 'fx-p-new-1', folder: 'inbox', subject: 'Agenda' }),
      PERSONAL,
    );
    await page.evaluate((key) => window.brief.connectConnector('outlook-mail', { accountKey: key }), personal.key);
    const imported = () => {
      const read = new Database(join(profile.profileDir, 'brief.db'), { readonly: true, fileMustExist: true });
      try {
        return read.prepare("SELECT count(*) FROM outlook_mail_messages WHERE message_id='fx-p-new-1'").pluck().get();
      } finally {
        read.close();
      }
    };
    await expect.poll(imported, { timeout: CHECK_MS }).toBe(1);
    await expect.poll(async () => (await rowOf(page, PERSONAL))?.state, { timeout: CHECK_MS }).toBe('connected');
    expect(await workFailure()).toBe('source-needs-update');
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
