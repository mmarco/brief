/**
 * complete-uat-ws10-navigation-recovery PR2 characterization (tasks 2.1–2.3, 2.5): Back and Forward replay no
 * effect. A Send waiting for Undo is neither repeated nor cancelled by traversal, an uncertain or partial chat send
 * dispatches nothing when its conversation is left and reopened, and a Contact merge Undo is not repeated. Every
 * provider is a dev fixture or stub in an owned temporary profile; dispatches are counted at the stub.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { cpSync, existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { conversationHref } from '../src/shared/web/chat';
import type { ComposeAccount, MailProvider } from '../src/shared/web/emailCompose';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';
import {
  closeEmailFixture,
  composeRegion,
  connectFixtureMail,
  fillComposeBody,
  fixtureProfile,
  launchEmailFixture,
  navigateMail,
  removeFixtureProfile,
  reportComposeStatusFailure,
  addRecipient,
} from './helpers/emailComposeFixture';
import { openContactDetails } from './helpers/contactDetails';

const history = (page: Page) => {
  const row = page.getByTestId('navigation-history');
  return {
    back: row.getByRole('button', { name: /^Back/ }),
    forward: row.getByRole('button', { name: /^Forward/ }),
  };
};

/** How many `drafts send` reached Gmail's fake (its shared draft model in the profile's gog home). */
const gmailSendCalls = (profile: string): number => {
  try {
    const state = JSON.parse(readFileSync(join(profile, 'gog-home', 'gmail-fixture-drafts.json'), 'utf8')) as {
      seq: { sendCalls?: number };
    };
    return state.seq.sendCalls ?? 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
};

/** How many message sends reached main's Outlook Graph fake (its in-memory call ledger). */
const outlookSendCalls = (app: Pick<ElectronApplication, 'evaluate'>): Promise<number> =>
  app.evaluate(
    () =>
      (globalThis as typeof globalThis & { __briefOutlookFixture: { calls(): string[] } }).__briefOutlookFixture
        .calls()
        .filter((call) => /^POST \/v1\.0\/me\/messages\/[^/]+\/send$/.test(call)).length,
  );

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

const PROVIDER_WORD: Record<'gmail' | 'outlook-mail', string> = { gmail: 'Gmail', 'outlook-mail': 'Outlook' };

/** A new message saved at the provider's fake, then closed: it waits in Drafts. */
async function saveDraft(page: Page, provider: 'gmail' | 'outlook-mail', account: ComposeAccount, text: string) {
  await navigateMail(page, `/inbox/compose?source=${provider}&account=${encodeURIComponent(account.accountId)}`);
  const composer = composeRegion(page);
  if (provider === 'outlook-mail') {
    // The first Outlook composer asks for the send grant; later ones open directly.
    const grant = page.getByRole('dialog', { name: 'Enable sending' });
    await expect(grant.or(composer.getByLabel('To', { exact: true }))).toBeVisible({ timeout: 30_000 });
    if (await grant.isVisible()) {
      await grant.getByRole('button', { name: 'Enable sending' }).click();
      await expect(grant).toHaveCount(0);
    }
  }
  await expect(composer).toBeVisible();
  await addRecipient(composer, 'To', 'ana@example.test');
  await composer.getByLabel('Subject', { exact: true }).fill(text);
  await fillComposeBody(page, `${text} body`);
  try {
    await expect(composer.locator('.mail-composer__status [role="status"]')).toHaveText(
      `Saved to ${PROVIDER_WORD[provider]}`,
      { timeout: 30_000 },
    );
  } catch (error) {
    await reportComposeStatusFailure(page, provider);
    throw error;
  }
  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('.mail-composer')).toHaveCount(0);
}

/** Drafts (a new trail), then the draft's row: Edit draft opens as a drill-down, so Back returns to Drafts. */
async function openDraftFromDrafts(page: Page, provider: MailProvider, account: ComposeAccount, text: string) {
  await navigateMail(page, `/inbox/drafts?source=${provider}&account=${encodeURIComponent(account.accountId)}`);
  const row = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row').filter({ hasText: text });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await row.click();
  const composer = composeRegion(page, 'Edit draft');
  await expect(composer.getByLabel('Subject', { exact: true })).toHaveValue(text);
  await expect(history(page).back).toBeEnabled();
  return composer;
}

test('Gmail and Outlook Send waiting for Undo: Back/Forward neither repeats nor cancels it', async () => {
  test.setTimeout(420_000);
  const profile = fixtureProfile('navigation-no-replay-mail');
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile, {
      BRIEF_GMAIL_FIXTURE_COMPOSE: 'send-hang',
      BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE: 'send-hang',
    });
    const { page, app } = launched;
    const accounts = await connectFixtureMail(page);
    const sendCalls = async (provider: 'gmail' | 'outlook-mail'): Promise<number> =>
      provider === 'gmail' ? gmailSendCalls(profile) : outlookSendCalls(app);
    const { back, forward } = history(page);

    for (const provider of ['gmail', 'outlook-mail'] as const) {
      const account = accounts[provider]!;
      const sent = `Traversal keeps the ${provider} send`;
      const undone = `Traversal keeps the ${provider} Undo`;
      await saveDraft(page, provider, account, sent);
      await saveDraft(page, provider, account, undone);
      const before = await sendCalls(provider);

      // 1. Send, then Back and Forward while Undo is offered: the Send is dispatched once when Undo ends.
      let composer = await openDraftFromDrafts(page, provider, account, sent);
      await composer.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
      await back.click();
      await expect(page.locator('.mail-composer')).toHaveCount(0);
      await expect(forward).toBeEnabled();
      await forward.click();
      await expect(page.locator('.mail-composer')).toHaveCount(1);
      await expect.poll(() => sendCalls(provider), { timeout: 30_000 }).toBe(before + 1);
      // More traversal after the dispatch: nothing is sent again.
      for (let i = 0; i < 2; i++) {
        await back.click();
        await expect(page.locator('.mail-composer')).toHaveCount(0);
        await forward.click();
        await expect(page.locator('.mail-composer')).toHaveCount(1);
      }
      await page.waitForTimeout(7_000);
      expect(await sendCalls(provider)).toBe(before + 1);

      // 2. Send, Back and Forward, then Undo inside its window: Undo still works and nothing is sent.
      composer = await openDraftFromDrafts(page, provider, account, undone);
      await composer.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toBeVisible();
      await back.click();
      await expect(page.locator('.mail-composer')).toHaveCount(0);
      await forward.click();
      composer = composeRegion(page, 'Edit draft');
      await composer.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect(composer.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
      await page.waitForTimeout(7_000);
      expect(await sendCalls(provider)).toBe(before + 1);
      await back.click();
      await forward.click();
      await page.waitForTimeout(2_000);
      expect(await sendCalls(provider)).toBe(before + 1);
    }
    // One attempt per Send click that was not undone; none for the undone ones.
    expect(attemptStates(profile).filter((state) => state !== 'cancelled')).toHaveLength(2);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});

function rows<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

/** The helper stubs' send ledgers in one owned profile: `posts` (slacrawl), `briefSends` (wacli). */
function stubLedger(profile: string, helper: 'slack' | 'whatsapp', field: 'posts' | 'briefSends'): number {
  const root = join(profile, helper, 'stores');
  if (!existsSync(root)) return 0;
  return readdirSync(root).reduce((sum, name) => {
    const file = join(root, name, '.fixture-state.json');
    return (
      sum + (existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as Record<string, number>)[field] ?? 0) : 0)
    );
  }, 0);
}
/** The imsg stub's native send history: one entry per dispatched part. */
const imessageSends = (file: string): number =>
  existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { sends: unknown[] }).sends.length : 0;

const go = (page: Page, href: string): Promise<void> =>
  page.evaluate((next) => {
    location.hash = next;
  }, href);

/**
 * Leave a screen and come back every way the window offers: another screen and the address again, the window's
 * native Back and Forward, and the ⌘← / ⌘→ shortcuts. `ready` waits for the screen to be shown again.
 */
async function leaveAndReturn(page: Page, href: string, ready: () => Promise<void>): Promise<void> {
  await go(page, '/');
  await expect(page.getByTestId('app-shell')).toBeVisible();
  await go(page, href);
  await ready();
  await page.goBack();
  await page.goForward();
  await ready();
  await page.locator('body').click({ position: { x: 700, y: 70 } });
  await page.keyboard.press('Meta+ArrowLeft');
  await page.keyboard.press('Meta+ArrowRight');
  await go(page, href);
  await ready();
}

test('uncertain Slack/WhatsApp and partial Messages sends dispatch nothing on navigation', async () => {
  test.skip(process.platform !== 'darwin', 'Messages sending and the stubs run on macOS');
  test.setTimeout(420_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  const nativeHistory = join(profile, 'native-history.json');
  const attachments = join(profile, 'Attachments');
  cpSync(resolve('seeds/imsg-fixture/attachments'), attachments, { recursive: true });
  const dayAnchor = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
        BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
        // Slack: Slack accepts the post but its answer is ambiguous (Delivery uncertain).
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_NOW: String(Date.now() - 3_600_000),
        SLACRAWL_STUB_SEND_RESULT: 'uncertain',
        // WhatsApp: the send is dispatched and its acknowledgement never becomes durable.
        BRIEF_WHATSAPP_FIXTURE: '1',
        WACLI_STUB_NOW: dayAnchor,
        WACLI_STUB_QR_MS: '100',
        WACLI_STUB_BARRIER: 'after-dispatch',
        // Messages: the text is accepted, the first file's outcome is lost, the last file is never attempted.
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: dayAnchor,
        IMSG_STUB_ATTACHMENTS_ROOT: attachments,
        IMSG_STUB_SEND_STATE: nativeHistory,
        IMSG_STUB_SEND_SEQUENCE: 'accept,post-native-exit',
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    const message = page.getByRole('textbox', { name: 'Message', exact: true });

    // Slack: one uncertain post.
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('slack-picker-save').click();
    await expect
      .poll(
        () =>
          rows<{ id: string }>(
            profile,
            'SELECT account_id id FROM slack_accounts WHERE first_import_done_at IS NOT NULL',
          ).length,
        { timeout: 60_000 },
      )
      .toBe(1);
    const slackAccount = rows<{ id: string }>(profile, 'SELECT account_id id FROM slack_accounts')[0]!.id;
    const slackHref = conversationHref({ source: 'slack', accountId: slackAccount, nativeConversationId: 'D1ANA' });
    await go(page, slackHref);
    await expect(message).toBeVisible();
    await message.fill('WS-10 uncertain Slack send');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => stubLedger(profile, 'slack', 'posts'), { timeout: 30_000 }).toBe(1);
    const slackAttempts = () =>
      rows<{ id: string; state: string; draft_id: string }>(
        profile,
        "SELECT id,state,draft_id FROM slack_send_attempts WHERE body='WS-10 uncertain Slack send'",
      );
    await expect.poll(() => slackAttempts()[0]?.state, { timeout: 30_000 }).toBe('uncertain');
    const slackReady = async () => {
      await expect(page.getByLabel('Slack delivery history').getByRole('status')).toHaveText('Delivery uncertain');
    };
    await slackReady();
    await leaveAndReturn(page, slackHref, slackReady);
    await leaveAndReturn(page, `/chat/draft/${encodeURIComponent(slackAttempts()[0]!.draft_id)}`, slackReady);
    // The duplicate-risk action is still offered, and nothing was posted again.
    await expect(
      page.getByLabel('Slack delivery history').getByRole('button', { name: 'Check delivery', exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(3_000);
    expect(stubLedger(profile, 'slack', 'posts')).toBe(1);
    expect(slackAttempts().map((a) => a.state)).toEqual(['uncertain']);

    // WhatsApp: one dispatched send without a durable acknowledgement.
    await openSettings(page, 'whatsapp');
    await page.getByTestId('add-whatsapp-account').click();
    await expect(page.getByTestId('whatsapp-linked')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('whatsapp-pair-close').click();
    const whatsappAccounts = () =>
      rows<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='whatsapp'").map((r) => r.id);
    await expect.poll(() => whatsappAccounts().length, { timeout: 30_000 }).toBe(1);
    const whatsappAccount = whatsappAccounts()[0]!;
    await expect
      .poll(
        () =>
          rows<{ n: number }>(
            profile,
            'SELECT COUNT(*) n FROM whatsapp_messages WHERE account_id=?',
            whatsappAccount,
          )[0]?.n ?? 0,
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
    const whatsappHref = conversationHref({
      source: 'whatsapp',
      accountId: whatsappAccount,
      nativeConversationId: '14155551234@s.whatsapp.net',
    });
    await go(page, whatsappHref);
    await expect(message).toBeVisible();
    await message.fill('WS-10 uncertain WhatsApp send');
    await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => stubLedger(profile, 'whatsapp', 'briefSends'), { timeout: 30_000 }).toBe(1);
    const whatsappOperations = () =>
      rows<{ state: string }>(profile, 'SELECT state FROM whatsapp_send_operations ORDER BY created_at').map(
        (o) => o.state,
      );
    await expect.poll(whatsappOperations, { timeout: 30_000 }).toEqual(['uncertain']);
    await leaveAndReturn(page, whatsappHref, async () => {
      await expect(message).toBeVisible();
    });
    await page.waitForTimeout(3_000);
    expect(stubLedger(profile, 'whatsapp', 'briefSends')).toBe(1);
    expect(whatsappOperations()).toEqual(['uncertain']);

    // Messages: text accepted, the first file uncertain, the photo never attempted.
    const messagesAccounts = () =>
      rows<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='imessage'").map((r) => r.id);
    if (!messagesAccounts().length)
      expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
    await expect.poll(() => messagesAccounts().length).toBe(1);
    await go(page, '/chat/new');
    await page.getByLabel('Source account').selectOption(messagesAccounts()[0]!);
    await page.getByRole('textbox', { name: 'New Messages address' }).fill('+14155550198');
    await page.getByRole('combobox', { name: 'Messages service' }).selectOption('imessage');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(message).toBeVisible();
    const notes = join(realpathSync(profile), 'notes.txt');
    const photo = join(realpathSync(profile), 'photo.jpg');
    writeFileSync(notes, 'WS-10 partial batch notes\n');
    cpSync(resolve('seeds/imsg-fixture/attachments/aa/01/FX-ATT-1/photo.jpg'), photo);
    await app.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths });
      },
      [notes, photo],
    );
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    const preview = page.getByRole('region', { name: 'Messages send preview' });
    await expect(preview).toContainText('photo.jpg · separate message', { timeout: 30_000 });
    await message.fill('WS-10 partial Messages send');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled({ timeout: 30_000 });
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const parts = (): string[] =>
      rows<{ kind: string; state: string }>(
        profile,
        'SELECT kind,state FROM imessage_send_parts ORDER BY part_index',
      ).map((part) => `${part.kind}:${part.state}`);
    const partial = [expect.stringMatching(/^text:(accepted|observed)$/), 'file:uncertain', 'file:prepared'];
    await expect.poll(parts, { timeout: 30_000 }).toEqual(partial);
    expect(imessageSends(nativeHistory)).toBe(2);
    const draft = rows<{ draft_id: string }>(profile, 'SELECT draft_id FROM imessage_send_batches LIMIT 1')[0]!
      .draft_id;
    const status = page.getByRole('region', { name: 'Messages delivery status' });
    await leaveAndReturn(page, `/chat/draft/${draft}`, async () => {
      await expect(status).toContainText('photo.jpg · Waiting');
      await expect(status).toContainText('notes.txt · Delivery uncertain');
    });
    // Send remaining is offered, and only an explicit click would dispatch the photo.
    await expect(status.getByRole('button', { name: 'Send remaining', exact: true })).toBeVisible();
    await page.waitForTimeout(3_000);
    expect(imessageSends(nativeHistory)).toBe(2);
    expect(parts()).toEqual(partial);

    // Nothing moved on any ledger after all of it.
    expect(stubLedger(profile, 'slack', 'posts')).toBe(1);
    expect(stubLedger(profile, 'whatsapp', 'briefSends')).toBe(1);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('Contact merge Undo is not repeated by Back/Forward', async () => {
  test.setTimeout(240_000);
  const BOB = 'bob@icloud.com';
  const CAROL = 'carol@partner.example';
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  const holderOf = (value: string): string | null =>
    rows<{ contact_id: string }>(profile, 'SELECT contact_id FROM contact_identities WHERE identity_value=?', value)[0]
      ?.contact_id ?? null;
  const together = (): boolean => !!holderOf(BOB) && holderOf(BOB) === holderOf(CAROL);
  /** The decisions and the Contacts' identities: what an Undo replay would change. */
  const snapshot = () => ({
    decisions: rows<{ decision: string; a_value: string; b_value: string }>(
      profile,
      'SELECT decision,a_value,b_value FROM contact_decisions ORDER BY decision,a_value,b_value',
    ),
    identities: rows<{ contact_id: string; identity_value: string }>(
      profile,
      'SELECT contact_id,identity_value FROM contact_identities ORDER BY identity_value,contact_id',
    ),
  });
  try {
    // The Gmail fixture's Bob Chen and Carol Diaz carry source records; no Contacts store is read.
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
        BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 900 });
    expect((await page.evaluate(() => window.brief.connectConnector('gmail'))).status).toBe('connected');
    await expect.poll(() => [holderOf(BOB), holderOf(CAROL)].every(Boolean), { timeout: 90_000 }).toBe(true);
    expect(together()).toBe(false);
    const { back, forward } = history(page);
    const bobPage = async (): Promise<void> => {
      await expect(page.getByTestId('people-detail-page')).toBeVisible();
      // The identities and corrections are in the Contact details pane, behind the header's Edit (D144).
      await openContactDetails(page);
      await expect(page.getByTestId(`identity-email-${BOB}`)).toBeVisible();
    };

    // People (a new trail), then Bob's page as a drill-down. Navigation starts as the icon rail; the People link is
    // in the wide sidebar (dock-assistant-beside-search).
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page
      .getByRole('link', { name: /^People\b/ })
      .first()
      .click();
    // All contacts lists the people the user knows; a search also finds an Unknown sender (restructure-people-three-tabs).
    await page.getByRole('tab', { name: 'All contacts', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search People' }).fill('Bob');
    const bob = holderOf(BOB)!;
    await page.locator(`.contact-list__link[href$="/contact/${encodeURIComponent(bob)}"]`).click();
    await bobPage();
    await expect(back).toBeEnabled();

    // Merge with… through its confirmation, then Undo of the merge.
    await page.getByRole('button', { name: 'Merge with…' }).last().click();
    await page.getByPlaceholder('Search Contacts').fill('carol@partner');
    await page.getByRole('button', { name: CAROL, exact: true }).click();
    const dialog = page.getByTestId('merge-contact-dialog');
    await expect(dialog).toContainText(`Merge ${BOB} and ${CAROL}?`);
    await page.getByTestId('merge-contact-confirm').click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(together, { timeout: 30_000 }).toBe(true);
    const corrections = page.getByTestId('contact-identities').locator('.contact-identities__decisions > li');
    const merged = corrections.filter({ hasText: 'are the same person' });
    await expect(merged).toHaveCount(1, { timeout: 30_000 });
    await merged.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(together, { timeout: 30_000 }).toBe(false);
    await expect(page.getByTestId('contact-decision-pending')).toHaveCount(0);
    await expect(corrections).toHaveCount(0);
    await expect.poll(() => snapshot().decisions.length, { timeout: 30_000 }).toBe(0);
    const after = snapshot();

    // Back and Forward, by the buttons and the shortcuts: nothing is undone or merged again.
    for (let i = 0; i < 2; i++) {
      await back.click();
      await expect(page.getByTestId('people-detail-page')).toHaveCount(0);
      await forward.click();
      await expect(page.getByTestId('people-detail-page')).toBeVisible();
    }
    await page.locator('body').click({ position: { x: 700, y: 70 } });
    await page.keyboard.press(process.platform === 'win32' ? 'Alt+ArrowLeft' : 'Meta+ArrowLeft');
    await expect(page.getByTestId('people-detail-page')).toHaveCount(0);
    await page.keyboard.press(process.platform === 'win32' ? 'Alt+ArrowRight' : 'Meta+ArrowRight');
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    await page.waitForTimeout(3_000);
    expect(snapshot()).toEqual(after);
    expect(together()).toBe(false);
    await expect(corrections).toHaveCount(0);
    await expect(page.getByTestId('contact-decision-error')).toHaveCount(0);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('resize during a long held conversation keeps actions on the exact record', async () => {
  test.skip(process.platform !== 'darwin', 'The iMessage stub runs on macOS');
  test.setTimeout(180_000);
  const CHAT = 'iMessage;-;long@example.com';
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  /** The long chat's records, oldest first, with their text. */
  const records = () =>
    rows<{ record_id: string; body: string }>(
      profile,
      'SELECT record_id, body FROM imessage_messages WHERE chat_guid=? ORDER BY timestamp',
      CHAT,
    );
  /** Read-only audit: each of the chat's records and whether it is read now (null: no stored choice). */
  const readState = (): Record<string, number | null> =>
    Object.fromEntries(
      rows<{ record_id: string; read: number | null }>(
        profile,
        `SELECT m.record_id, s.read FROM imessage_messages m LEFT JOIN record_read_state s ON s.record_id=m.record_id
         WHERE m.chat_guid=? ORDER BY m.timestamp`,
        CHAT,
      ).map((row) => [row.record_id, row.read]),
    );
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${profile}`],
      env: {
        ...process.env,
        BRIEF_IMESSAGE_FIXTURE: '1',
        BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
        BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
        BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
      },
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const setSize = (width: number, height: number) =>
      app!.evaluate(
        ({ BrowserWindow }, [w, h]) => {
          BrowserWindow.getAllWindows()
            .find((win) => !win.isDestroyed())!
            .setSize(w!, h!);
        },
        [width, height],
      );
    await setSize(1440, 900);
    expect((await page.evaluate(() => window.brief.connectConnector('imessage'))).status).toBe('connected');
    await expect.poll(() => records().length, { timeout: 60_000 }).toBe(12);
    const bodyOf = new Map(records().map((r) => [r.record_id, r.body]));
    const accountId = rows<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='imessage'")[0]!.id;
    await go(page, conversationHref({ source: 'imessage', accountId, nativeConversationId: CHAT }));
    const list = page.locator('.chat-history__list');
    await expect(list.locator('[data-chat-record]').first()).toBeVisible({ timeout: 30_000 });

    // Every mounted row shows its own record's text.
    const rowsMatchRecords = async (): Promise<void> => {
      const mounted = await list.locator('[data-chat-record]').evaluateAll((elements) =>
        elements.map((element) => ({
          id: (element as HTMLElement).dataset.chatRecord ?? '',
          text: (element as HTMLElement).innerText,
        })),
      );
      expect(mounted.length).toBeGreaterThan(0);
      for (const row of mounted) expect(row.text).toContain(bodyOf.get(row.id) ?? '<unknown record>');
      test.info().annotations.push({ type: 'mounted-rows', description: String(mounted.length) });
    };
    await rowsMatchRecords();

    // Resize while the long conversation is held: a short window mounts fewer rows and reuses them as it scrolls.
    for (const [width, height] of [
      [900, 420],
      [700, 360],
      [1200, 520],
      [760, 380],
      // Last, the first size again: under the conversation header (#282) the short sizes show no whole row with a margin.
      [1440, 900],
    ] as const) {
      await setSize(width, height);
      await expect.poll(() => page.evaluate(() => innerHeight), { timeout: 10_000 }).toBeLessThan(height + 1);
      await list.evaluate((element) => {
        element.scrollTop = 0;
      });
      await page.waitForTimeout(300);
      await list.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await page.waitForTimeout(300);
      await rowsMatchRecords();
    }

    // Mark unread on a row that is fully in view after the resizes and scrolling.
    let target = '';
    await expect
      .poll(async () => {
        target = await list.evaluate((element) => {
          const viewport = element.getBoundingClientRect();
          const rows = [...element.querySelectorAll<HTMLElement>('[data-chat-record]')].filter((row) => {
            const box = row.getBoundingClientRect();
            return box.top >= viewport.top + 12 && box.bottom <= viewport.bottom - 12;
          });
          return rows[0]?.dataset.chatRecord ?? '';
        });
        return target;
      })
      .not.toBe('');
    await page.waitForTimeout(2_000);
    const before = readState();
    const row = list.locator(`[data-chat-record="${target}"]`);
    await expect(row).toContainText(bodyOf.get(target)!);
    await row.hover();
    await row.getByRole('button', { name: 'Mark unread', exact: true }).click();
    await expect.poll(() => readState()[target], { timeout: 10_000 }).toBe(0);
    await page.waitForTimeout(1_000);
    // Exactly that record changed; no other record of the chat moved.
    expect(readState()).toEqual({ ...before, [target]: 0 });
    // Growing the window shows more rows, which may be marked read on display; the explicit unread stays on its
    // record and no other record becomes unread.
    await setSize(1440, 900);
    await page.waitForTimeout(1_000);
    const after = readState();
    const unread = (state: Record<string, number | null>): string[] =>
      Object.keys(state)
        .filter((id) => state[id] === 0)
        .sort();
    expect(unread(after)).toEqual([...new Set([...unread(before), target])].sort());
    for (const id of Object.keys(before)) if (id !== target && before[id] === 1) expect(after[id]).toBe(1);
    await rowsMatchRecords();
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

/**
 * How many draft writes reached Gmail's fake: every create or update writes a new DRAFT message revision
 * (`seq.revision` in the fake's draft model in the profile's gog home).
 */
const gmailDraftWrites = (profile: string): number => {
  try {
    const state = JSON.parse(readFileSync(join(profile, 'gog-home', 'gmail-fixture-drafts.json'), 'utf8')) as {
      seq: { revision?: number };
    };
    return state.seq.revision ?? 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
};

test('reopening a Gmail Edit draft without edits makes no provider save', async () => {
  test.setTimeout(300_000);
  const profile = fixtureProfile('navigation-no-replay-draft');
  const subject = 'Reopened without edits';
  let launched: Awaited<ReturnType<typeof launchEmailFixture>> | null = null;
  try {
    launched = await launchEmailFixture(profile);
    let page = launched.page;
    await page.evaluate(() => window.brief.connectConnector('gmail'));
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
    const account = (await page.evaluate(() => window.brief.composeAccounts())).find((a) => a.provider === 'gmail')!;
    await saveDraft(page, 'gmail', account, subject);
    const saved = gmailDraftWrites(profile);
    expect(saved).toBeGreaterThan(0);

    // Reopen from Drafts, leave by Back, return by Forward, and leave by address and come back: no save.
    let composer = await openDraftFromDrafts(page, 'gmail', account, subject);
    await expect(composer.getByRole('textbox', { name: 'editable markdown' })).toContainText(`${subject} body`);
    const { back, forward } = history(page);
    await page.waitForTimeout(3_000);
    expect(gmailDraftWrites(profile)).toBe(saved);
    await back.click();
    await expect(page.locator('.mail-composer')).toHaveCount(0);
    await forward.click();
    composer = composeRegion(page, 'Edit draft');
    await expect(composer.getByLabel('Subject', { exact: true })).toHaveValue(subject);
    await page.waitForTimeout(3_000);
    expect(gmailDraftWrites(profile)).toBe(saved);
    await navigateMail(page, '/');
    await expect(page.locator('.mail-composer')).toHaveCount(0);
    composer = await openDraftFromDrafts(page, 'gmail', account, subject);
    await page.waitForTimeout(3_000);
    expect(gmailDraftWrites(profile)).toBe(saved);
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('.mail-composer')).toHaveCount(0);
    await page.waitForTimeout(2_000);
    expect(gmailDraftWrites(profile)).toBe(saved);
    await closeEmailFixture(launched);
    launched = null;

    // Relaunch and resume from Drafts: still no save without an edit.
    launched = await launchEmailFixture(profile);
    page = launched.page;
    composer = await openDraftFromDrafts(page, 'gmail', account, subject);
    await expect(composer.getByRole('textbox', { name: 'editable markdown' })).toContainText(`${subject} body`);
    await page.waitForTimeout(3_000);
    expect(gmailDraftWrites(profile)).toBe(saved);
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('.mail-composer')).toHaveCount(0);
    await page.waitForTimeout(2_000);
    expect(gmailDraftWrites(profile)).toBe(saved);
    expect(gmailSendCalls(profile)).toBe(0);
  } finally {
    if (launched) await closeEmailFixture(launched);
    removeFixtureProfile(profile);
  }
});
