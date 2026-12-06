import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
/**
 * Slack end to end (add-slack-source task 11.1) against the spawned slacrawl
 * fixture stub (BRIEF_SLACK_FIXTURE=1, seeds/slacrawl-fixture/, the corpus in
 * src/connectors/slack/fixture-core.mjs). The fake sign-in (devFixtures
 * slackSession) stands in for Slack's sign-in window, so the dialog goes
 * straight from Continue to verifying. Covers: sign in from Settings, the
 * channel picker, the first import, Inbox membership and unread, a Content
 * detail with its thread, Search under Messages, Anna consolidated with the
 * Gmail and iMessage fixtures, relaunch (records and selection survive, the
 * next check brings a new message), a lost session, a wrong user and Sign in
 * again, a pause by Slack's rate limit, Free up space, a second workspace
 * deleted on its own, keep Disconnect, a relaunch, and deleting the kept data.
 *
 * Owned temporary profile on the stock Electron; the dev bundle is not
 * involved (slacrawl needs no TCC grant, D115).
 *
 * Free up space needs a copy older than 3 months that nobody opened for 30
 * days, 100 MB or more in all. The fixture files are small. The test sets
 * the old copy's viewed and requested dates to 31 days ago and its recorded
 * size to 150 MB in the owned profile before checking Free up space.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';
import { openInboxSources, chooseInboxSource, stableInboxRead } from './helpers/inbox';
import { openContactDetails } from './helpers/contactDetails';
import { ENG_TOTAL } from '../src/connectors/slack/fixture-core.mjs';

const ANCHOR = String(Math.floor(Date.now() / 86_400_000) * 86_400_000);
const KEY = 'slack:T0FIXTURE:U0ME';
const SECOND_KEY = 'slack:T0SECOND:U0ME2';
/**
 * The corpus: 2 DM, 2 group DM, 7 #design, 3 #random and every #eng message,
 * plus the two late replies in 400-day-old threads that the thread catch-up
 * brings (a followed one in #design, an unfollowed one in #random).
 */
const FIRST_IMPORT = 2 + 2 + 7 + 3 + ENG_TOTAL + 2;
/**
 * DM (1), group DM (2), #design (starred: all 6 received, plus the late reply
 * in its followed old thread), the mentions in #random and #eng, and the 3
 * replies of the thread followed in #eng. #random's late reply stays out: muted.
 */
const INBOX_FIRST = 1 + 2 + 6 + 1 + 1 + 1 + 3;
const SESSION = ['xoxc-fixture', 'xoxd-fixture'];

test('Slack: sign in, picker, import, Inbox, Content, Search, Contacts, relaunch, Sign in again, pause, Free up space and Disconnect', async ({}, testInfo) => {
  test.setTimeout(300_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(dir, { imessage: true, now: Number(ANCHOR) });
  let app: ElectronApplication | undefined;
  const output: string[] = [];
  const launch = async (env: Record<string, string> = {}): Promise<Page> => {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_NOW: ANCHOR,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        IMSG_STUB_NOW: ANCHOR,
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
        ...env,
      },
    });
    app.process().stdout?.on('data', (b: Buffer) => output.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => output.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const relaunch = async (env: Record<string, string> = {}): Promise<Page> => {
    await app?.close();
    return launch(env);
  };
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const one = <T>(sql: string, ...args: unknown[]): T => all<T>(sql, ...args)[0]!;
  const n = (sql: string, ...args: unknown[]): number => one<{ n: number }>(sql, ...args).n;
  const rec = (body: string): string =>
    one<{ id: string }>('SELECT record_id id FROM slack_messages WHERE body LIKE ?', `%${body}%`).id;
  const accountOf = (key: string): string =>
    one<{ id: string }>('SELECT id FROM source_accounts WHERE account_key=?', key).id;
  const summary = (page: Page, accountId: string) =>
    page.evaluate(
      async (id) => (await window.brief.inspectionSummaries()).find((s) => s.source === 'slack' && s.accountId === id),
      accountId,
    );
  const inInbox = (page: Page, id: string) =>
    page.evaluate(async (r) => (await window.brief.inspectInboxContent(r)).state, id);
  /** One record's Inbox row, paging through the workspace's Inbox. */
  const inboxRow = async (page: Page, accountId: string, id: string) => {
    let cursor: string | undefined;
    for (;;) {
      const p = await page.evaluate(
        (r) =>
          window.brief.listInboxSource({
            source: 'slack',
            accountId: r.accountId,
            limit: 50,
            ...(r.cursor ? { cursor: r.cursor } : {}),
          }),
        { accountId, cursor },
      );
      const row = p.rows.find((x) => x.id === id);
      if (row || !p.nextCursor) return row;
      cursor = p.nextCursor;
    }
  };
  const unread = async (page: Page, accountId: string, id: string): Promise<boolean | undefined> =>
    (await inboxRow(page, accountId, id))?.unread;
  const storeDirs = (): string[] => {
    const root = join(dir, 'slack', 'stores');
    return existsSync(root) ? readdirSync(root).filter((name) => !name.startsWith('.')) : [];
  };
  const credentials = (): string[] => {
    const root = join(dir, 'connector-state', 'slack-accounts');
    return existsSync(root) ? readdirSync(root) : [];
  };
  const row = (page: Page, key = KEY) => page.getByTestId(`account-slack-${key}`);
  /** Settings › Slack: open the sign-in dialog with `button`, read the disclosure, continue; returns the dialog. */
  const signIn = async (page: Page, button: string) => {
    await openSettings(page, 'slack');
    await page.getByTestId(button).click();
    const dialog = page.getByTestId('slack-sign-in-dialog');
    await expect(dialog.getByTestId('slack-disclosure')).toContainText('signs in as you');
    await dialog.getByTestId('slack-sign-in-start').click();
    return dialog;
  };
  try {
    let page = await launch();

    // ── Sign in from Settings: disclosure, then the picker before any history ──
    const signInDialog = await signIn(page, 'add-slack-workspace');
    // The catalog read's steps, with the helper's counts (show-import-progress D7): nothing imported yet.
    const steps = signInDialog.getByTestId('slack-catalog-steps').locator('li');
    await expect(steps.nth(0)).toContainText('Signed in to Fixture Co', { timeout: 30_000 });
    await expect(steps.nth(1)).toContainText('Finding your conversations4 channels · 2 direct messages', {
      timeout: 30_000,
    });
    await expect(steps.nth(2)).toContainText('Checking what’s new2 with unread messages');
    await expect(steps.nth(3)).toContainText('4 suggested conversations');
    await expect(signInDialog.locator('.explainer-modal__primary')).toHaveText(['Choose conversations']);
    expect(n('SELECT count(*) n FROM slack_messages')).toBe(0);
    // The picker opens when the user chooses it.
    await signInDialog.getByTestId('slack-sign-in-choose').click();
    const picker = page.getByTestId('slack-picker');
    await expect(picker).toBeVisible({ timeout: 30_000 });
    expect(n('SELECT count(*) n FROM slack_messages')).toBe(0);
    await expect(picker.getByTestId('slack-picker-dms')).toContainText(
      'Every direct message (1) and group DM (1) is included',
    );
    await expect(picker.getByTestId('slack-picker-C1DESIGN')).toBeChecked();
    await expect(picker.locator('label', { has: page.getByTestId('slack-picker-C1DESIGN') })).toContainText('Starred');
    for (const id of ['C2RANDOM', 'C3ENG', 'C4ANNOUNCE'])
      await expect(picker.getByTestId(`slack-picker-${id}`)).not.toBeChecked();
    await expect(picker.getByTestId('slack-picker-D1ANA')).toHaveCount(0);
    await expect(picker.getByTestId('slack-picker-count')).toContainText('1 of 4 channels chosen');
    await picker.getByTestId('slack-picker-C2RANDOM').check();
    await picker.getByTestId('slack-picker-C3ENG').check();
    await picker.getByTestId('slack-picker-save').click();
    await expect(picker).toHaveCount(0);

    // ── First import: DMs and the chosen channels, never #announcements; files ──
    const account = accountOf(KEY);
    await expect.poll(async () => (await summary(page, account))?.count, { timeout: 60_000 }).toBe(FIRST_IMPORT);
    expect(n("SELECT count(*) n FROM slack_messages WHERE conversation_id='C4ANNOUNCE'")).toBe(0);
    await expect
      .poll(
        async () => {
          const s = await summary(page, account);
          return [s?.storedAttachments, s?.unavailableAttachments, s?.onDemandAttachments];
        },
        { timeout: 60_000 },
      )
      .toEqual([2, 2, 0]);
    await expect(row(page)).toContainText(`Signed in · ${FIRST_IMPORT.toLocaleString('en-US')} messages`, {
      timeout: 30_000,
    });
    expect(storeDirs()).toHaveLength(1);
    expect(credentials()).toHaveLength(1);

    // ── Inbox: DMs, starred, mentions and followed threads in; channel noise out ──
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.brief.inboxAccountCounts())).find((c) => c.accountId === account)?.count,
        { timeout: 30_000 },
      )
      .toBe(INBOX_FIRST);
    for (const body of [
      'Lunch on Thursday?',
      'Shipping the beta tomorrow',
      'New onboarding flow',
      'Agreed, ship it',
      'Mockup attached',
      'are you joining standup?',
    ])
      expect(await inInbox(page, rec(body)), body).toBe('available');
    // Muted #random: only the direct mention; @channel and a VIP's message stay out.
    for (const body of ['office closed Friday', 'Roadmap review moved'])
      expect(await inInbox(page, rec(body)), body).toBe('outside');
    // Busy #eng: the mention and the replies in the followed thread are in; Content keeps every message.
    for (const body of [
      'can you review the migration?',
      'Index the new column first',
      'Good call, adding it',
      'Partner API is ready for it',
    ])
      expect(await inInbox(page, rec(body)), body).toBe('available');
    for (const body of [
      'Build log 0',
      'Build log 1199',
      'Migration plan for v2',
      'Deploy finished',
      'has joined the channel',
    ])
      expect(await inInbox(page, rec(body)), body).toBe('outside');
    expect(n("SELECT count(*) n FROM slack_messages WHERE conversation_id='C3ENG'")).toBe(ENG_TOTAL);
    // The user's own messages are never Inbox items.
    for (const body of ['Love the second screen', 'noon']) expect(await inInbox(page, rec(body)), body).toBe('outside');
    // Attention rules expand already-held broadcasts, then preserve Content on mode changes.
    const heldBroadcast = rec('office closed Friday');
    const standardBefore = (await page.evaluate(() => window.brief.inboxAccountCounts())).find(
      (c) => c.accountId === account,
    )!.count;
    await page.evaluate(() => window.brief.setMessageAttention('broadcasts', 'slack', 'always'));
    expect(
      (await page.evaluate((id) => window.brief.inspectInboxContent(id, 'prioritized'), heldBroadcast)).state,
    ).toBe('available');
    expect(await inInbox(page, heldBroadcast)).toBe('outside');
    expect(
      (await page.evaluate(() => window.brief.inboxAccountCounts())).find((c) => c.accountId === account)!.count,
    ).toBe(standardBefore);
    // Owned-profile fault injection: three generation refusals with a relevant
    // commit notification during the first read must recover without clicking Retry.
    await app!.evaluate(({ ipcMain }, recordId) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })
        ._invokeHandlers;
      const channel = 'brief:inboxChatHistory';
      const original = handlers.get(channel)!;
      let open!: () => void;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const state = { calls: 0, failures: 0, release: open, restore: () => handlers.set(channel, original) };
      Object.assign(globalThis, { inboxInitialRecovery: state });
      handlers.set(channel, async (...args: unknown[]) => {
        const transport = args[1] as { recordId?: string; __briefRead?: { args: { recordId?: string }[] } };
        const request = transport.__briefRead ? transport.__briefRead.args[0]! : transport;
        if (request.recordId === recordId) {
          const attempt = ++state.calls;
          if (attempt === 1) await gate;
          if (attempt <= 3) {
            state.failures++;
            throw Error('inbox-conversations-changed');
          }
        }
        return original(...args);
      });
    }, heldBroadcast);
    await page.evaluate(
      ({ account, id }) => {
        location.hash =
          '/inbox?source=slack&account=' +
          encodeURIComponent(account) +
          '&mode=prioritized&record=' +
          encodeURIComponent(id);
      },
      { account, id: heldBroadcast },
    );
    await expect
      .poll(() =>
        app!.evaluate(
          () => (globalThis as unknown as { inboxInitialRecovery: { calls: number } }).inboxInitialRecovery.calls,
        ),
      )
      .toBe(1);
    // Use the real attention owner to announce a Contacts commit; keep the chosen policy.
    await page.evaluate(() => window.brief.setMessageAttention('broadcasts', 'slack', 'always'));
    await app!.evaluate(() =>
      (globalThis as unknown as { inboxInitialRecovery: { release(): void } }).inboxInitialRecovery.release(),
    );
    await expect(page.getByTestId('inbox-toggle-read')).toHaveCount(0);
    await expect(
      page.locator(`[data-chat-record="${heldBroadcast}"]`).getByRole('group', { name: 'Message actions' }),
    ).toBeVisible();
    const recovery = await app!.evaluate(() => {
      const { calls, failures } = (
        globalThis as unknown as {
          inboxInitialRecovery: { calls: number; failures: number };
        }
      ).inboxInitialRecovery;
      return { calls, failures };
    });
    expect(recovery.failures).toBe(3);
    expect(recovery.calls).toBeGreaterThanOrEqual(4);
    await app!.evaluate(() =>
      (globalThis as unknown as { inboxInitialRecovery: { restore(): void } }).inboxInitialRecovery.restore(),
    );
    // The selected-record U shortcut keeps its read choice even when this broadcast is outside Standard Inbox.
    const previousReadChoice = all<{ read: number }>(
      'SELECT read FROM record_read_state WHERE record_id=?',
      heldBroadcast,
    )[0]?.read;
    await page.keyboard.press('u');
    await expect
      .poll(() => all<{ read: number }>('SELECT read FROM record_read_state WHERE record_id=?', heldBroadcast)[0]?.read)
      .not.toBe(previousReadChoice);
    await page.getByRole('tab', { name: 'Standard', exact: true }).click();
    await expect(page.getByText(/This item is outside the selected Inbox view/)).toBeVisible();
    await page.getByRole('link', { name: 'Open Content', exact: true }).click();
    await expect(page.getByTestId('content-body')).toContainText('office closed Friday');
    await page.evaluate(() => window.brief.setMessageAttention('broadcasts', 'slack', null));

    // Unread follows Slack's read points: the reply after the thread's last read is unread, the DM question is not.
    const reply = rec('Agreed, ship it');
    expect(await unread(page, account, reply)).toBe(true);
    expect(await unread(page, account, rec('Lunch on Thursday?'))).toBe(false);
    await page.evaluate(() => {
      location.hash = '/inbox?mode=standard';
    });
    await chooseInboxSource(page, /^Slack/);
    const groups = await stableInboxRead(() =>
      page.evaluate(
        (accountId) => window.brief.listInboxConversations({ source: 'slack', accountId, limit: 50 }),
        account,
      ),
    );
    expect(groups.messageCount).toBe(INBOX_FIRST);
    await expect(page.getByTestId('page-label')).toContainText(`of ${groups.conversationCount} conversations`);
    const replyGroup = await stableInboxRead(() =>
      page.evaluate(
        (id) => window.brief.resolveInboxConversationTarget({ scope: { source: 'slack' }, recordId: id }),
        reply,
      ),
    );
    expect(replyGroup).toBeTruthy();
    const replyKey = await page.evaluate((key) => CSS.escape(key), replyGroup!.key);
    const replyRow = page.locator(`[data-inbox-record="${replyKey}"]`);
    await expect(replyRow).toHaveAttribute('data-unread', 'true');
    await replyRow.click();
    await page.evaluate((id) => {
      location.hash = '/inbox?source=slack&record=' + encodeURIComponent(id);
    }, reply);
    await expect(page.getByTestId('inbox-toggle-read')).toHaveCount(0);
    await expect.poll(() => unread(page, account, reply)).toBe(false);
    const selectedReply = page.locator(`[data-chat-record="${reply}"]`);
    await selectedReply.hover();
    await selectedReply
      .getByRole('group', { name: 'Message actions' })
      .getByRole('button', { name: 'Mark unread' })
      .click();
    await expect(replyRow).toHaveAttribute('data-unread', 'true');
    // All sources merges Slack in.
    expect(
      (await page.evaluate(() => window.brief.listInboxFeed({ limit: 50 }))).rows.some((r) => r.id === reply),
    ).toBe(true);

    // ── Content: a thread parent with its replies, reactions and the conversation ──
    const parent = rec('New onboarding flow');
    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, parent);
    const thread = page.getByTestId('slack-thread');
    await expect(thread).toBeVisible({ timeout: 30_000 });
    await expect(thread.locator('li')).toHaveCount(3);
    await expect(page.getByTestId(`slack-thread-${parent}`)).toContainText('Started the thread');
    await expect(thread).toContainText('Love the second screen');
    await expect(page.getByTestId('slack-conversation')).toContainText('#design');
    const eyes = page.getByTestId('slack-reactions').getByRole('button', { name: '2 reactions with :eyes:' });
    await expect(eyes).toHaveText('👀 2');
    await eyes.hover();
    await expect(page.getByRole('tooltip')).toContainText('You and devp');
    await thread.getByRole('button', { name: 'Agreed, ship it' }).click();
    await expect(page.getByTestId(`slack-thread-${reply}`)).toHaveAttribute('aria-current', 'true');
    // An old small file downloads during import, before its message opens.
    const old = rec('Old moodboard');
    const oldState = () =>
      one<{ s: string }>(
        'SELECT d.state s FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.record_id=?',
        old,
      ).s;
    await expect.poll(oldState).toBe('downloaded');
    await page.evaluate((id) => {
      location.hash = `/content/${encodeURIComponent(id)}`;
    }, old);
    await expect(
      page
        .getByTestId('slack-files')
        .getByRole('button', { name: process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder' }),
    ).toBeVisible({
      timeout: 30_000,
    });
    expect(oldState()).toBe('downloaded');

    // ── Search: Slack messages under the Messages tab ──────────────────────
    await expect
      .poll(async () => (await page.evaluate(() => window.brief.searchCounts('onboarding'))).counts.messages, {
        timeout: 60_000,
      })
      .toBeGreaterThan(0);
    await page.evaluate(() => {
      location.hash = '/search?q=onboarding&in=messages';
    });
    await expect(page.getByTestId('search-tab-messages')).toHaveAttribute('aria-selected', 'true');
    const hit = page.locator(`.search-panel--full .search-row[data-source="slack"]`).first();
    await expect(hit).toBeVisible({ timeout: 30_000 });
    await expect(hit).toContainText('onboarding');

    // ── Contacts: Anna's Slack profile, Gmail address and iMessage number are one person ──
    for (const source of (process.platform === 'win32' ? ['gmail'] : ['gmail', 'imessage']) as (
      'gmail' | 'imessage'
    )[]) {
      const state = await page.evaluate((id) => window.brief.connectConnector(id), source);
      expect(state.status, `${source}: ${state.error ?? ''}`).toBe('connected');
    }
    // Identities are stored normalized: a Slack handle in lower case.
    const anna = ['slack:t0fixture:u1ana', 'anna@example.com', '+14155551234'];
    const annaContacts = () =>
      n(
        `SELECT count(DISTINCT contact_id) n FROM contact_identities WHERE identity_value IN (${anna.map(() => '?').join(',')})`,
        ...anna,
      );
    await expect
      .poll(
        () =>
          n(
            `SELECT count(*) n FROM contact_identities WHERE identity_value IN (${anna.map(() => '?').join(',')})`,
            ...anna,
          ),
        { timeout: 90_000 },
      )
      .toBe(3);
    await expect.poll(annaContacts, { timeout: 90_000 }).toBe(1);
    const annaId = one<{ id: string }>(
      "SELECT contact_id id FROM contact_identities WHERE identity_value='slack:t0fixture:u1ana'",
    ).id;
    expect(await page.evaluate((id) => window.brief.getContact(id), annaId)).toMatchObject({
      displayName: 'Anna Lopez',
    });
    // The identity's own supplied name leads; its exact correction ID stays readable.
    await page.evaluate(() => {
      location.hash = '/settings/general';
    });
    await page.getByTestId('appearance-system').click();
    await page.evaluate((id) => {
      location.hash = `/contact/${encodeURIComponent(id)}`;
    }, annaId);
    // The identities are in the Contact details pane, behind the header's Edit (add-contact-ask-and-reply D144).
    await openContactDetails(page, annaId);
    const slackIdentity = page.getByTestId('identity-handle-slack:t0fixture:u1ana');
    await expect(slackIdentity.locator('.contact-identities__slack-primary')).toHaveText('Anna Lopez');
    await expect(slackIdentity.locator('.contact-identities__slack-secondary')).toHaveText(
      'Slack ID: slack:t0fixture:u1ana',
    );
    const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    for (const width of [1440, 640]) {
      await page.setViewportSize({ width, height: 900 });
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await expect(page.getByTestId('app-shell')).toHaveAttribute('data-theme', colorScheme);
        await slackIdentity.scrollIntoViewIfNeeded();
        const layout = await slackIdentity.evaluate((row) => {
          const primary = row.querySelector<HTMLElement>('.contact-identities__slack-primary')!;
          const secondary = row.querySelector<HTMLElement>('.contact-identities__slack-secondary')!;
          const p = getComputedStyle(primary),
            s = getComputedStyle(secondary);
          const text = getComputedStyle(primary.parentElement!);
          return {
            primarySize: parseFloat(p.fontSize),
            secondarySize: parseFloat(s.fontSize),
            distinctColors: p.color !== s.color,
            below: secondary.getBoundingClientRect().top >= primary.getBoundingClientRect().bottom,
            selectable: text.userSelect,
            wrapping: text.overflowWrap,
            overflow: row.scrollWidth > row.clientWidth,
            pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
          };
        });
        expect(layout).toMatchObject({
          primarySize: 15,
          distinctColors: true,
          below: true,
          selectable: 'text',
          wrapping: 'anywhere',
          overflow: false,
          pageOverflow: false,
        });
        expect(layout.secondarySize).toBeLessThan(layout.primarySize);
        await slackIdentity.screenshot({ path: testInfo.outputPath(`slack-identity-${width}-${colorScheme}.png`) });
      }
    }
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    // Her history holds the Slack messages beside the mail and the texts.
    await expect
      .poll(
        async () => Object.keys(await page.evaluate((id) => window.brief.getContactSourceCounts(id), annaId)).sort(),
        { timeout: 30_000 },
      )
      .toEqual(expect.arrayContaining(['gmail', 'imessage', 'slack']));
    // Her verified name now labels her DM in Inbox, in place of the handle.
    await expect
      .poll(async () => (await inboxRow(page, account, rec('Lunch on Thursday?')))?.who?.name, { timeout: 30_000 })
      .toBe('Anna Lopez');
    // The user's own profile is never a Contact.
    expect(n("SELECT count(*) n FROM contact_identities WHERE identity_value='slack:t0fixture:u0me'")).toBe(0);

    // ── Free up space: an old copy not opened for 30 days goes; its message stays ──
    {
      const db = new Database(join(dir, 'brief.db'));
      try {
        db.pragma('busy_timeout = 5000');
        const monthAgo = Date.now() - 31 * 86_400_000;
        db.prepare(
          'UPDATE slack_attachment_downloads SET requested_at=?, last_viewed_at=?, byte_count=? WHERE attachment_id=(SELECT id FROM slack_attachments WHERE record_id=?)',
        ).run(monthAgo, monthAgo, 150 * 1024 * 1024, old);
      } finally {
        db.close();
      }
    }
    const oldPath = one<{ p: string }>(
      'SELECT d.relative_path p FROM slack_attachment_downloads d JOIN slack_attachments a ON a.id=d.attachment_id WHERE a.record_id=?',
      old,
    ).p;
    await openSettings(page, 'slack');
    await expect(page.getByTestId(`slack-reclaim-${KEY}`)).toContainText('150 MB in 1 file older than 3 months', {
      timeout: 30_000,
    });
    await page.getByTestId(`free-space-slack-${KEY}`).click();
    await expect(page.getByTestId('slack-free-space-question')).toContainText(
      'Delete the copies of 1 file (150 MB) from Fixture Co?',
    );
    await page.getByTestId('slack-free-space-confirm').click();
    await expect(page.getByTestId('slack-notice')).toContainText('Deleted 1 file copy from Fixture Co');
    expect(oldState()).toBe('on-demand');
    await expect.poll(() => n('SELECT count(*) n FROM slack_file_cleanup'), { timeout: 30_000 }).toBe(0);
    expect(existsSync(join(dir, 'source-files', 'slack', oldPath))).toBe(false);
    expect(n('SELECT count(*) n FROM slack_messages WHERE record_id=?', old)).toBe(1);

    // ── Relaunch: records, selection and session survive; the next check brings a new message ──
    page = await relaunch();
    await expect
      .poll(() => n("SELECT count(*) n FROM slack_messages WHERE body LIKE '%send the deck%'"), { timeout: 60_000 })
      .toBe(1);
    expect(n('SELECT count(*) n FROM slack_messages')).toBe(FIRST_IMPORT + 1);
    expect(
      n(
        'SELECT count(*) n FROM (SELECT account_id,conversation_id,ts FROM slack_messages GROUP BY 1,2,3 HAVING count(*)>1)',
      ),
    ).toBe(0);
    expect(await unread(page, account, rec('send the deck'))).toBe(true);
    await openSettings(page, 'slack');
    await expect(row(page)).toContainText(`Signed in · ${(FIRST_IMPORT + 1).toLocaleString('en-US')} messages`, {
      timeout: 30_000,
    });

    // ── Slack ends the session: Sign in again needed, records kept ─────────
    page = await relaunch({ SLACRAWL_STUB_SCENARIO: 'invalid-auth' });
    await openSettings(page, 'slack');
    await expect(row(page)).toContainText('Sign in again needed', { timeout: 30_000 });
    await expect(page.getByTestId(`account-note-slack-${KEY}`)).toContainText('Slack ended Brief’s session');
    expect(n('SELECT count(*) n FROM slack_messages')).toBe(FIRST_IMPORT + 1);
    await page.evaluate((id) => {
      location.hash = `/contact/${encodeURIComponent(id)}`;
    }, annaId);
    const offlineIdentity = page.getByTestId('identity-handle-slack:t0fixture:u1ana');
    await expect(offlineIdentity.locator('.contact-identities__slack-primary')).toHaveText('Anna Lopez');
    await expect(offlineIdentity.locator('.contact-identities__slack-secondary')).toHaveText(
      'Slack ID: slack:t0fixture:u1ana',
    );

    // ── Sign in again as someone else: refused, nothing saved ──────────────
    page = await relaunch({ SLACRAWL_STUB_SCENARIO: 'wrong-user' });
    let dialog = await signIn(page, `sign-in-slack-${KEY}`);
    await expect(dialog.getByTestId('slack-sign-in-error')).toContainText('Expected: Fixture Co', { timeout: 30_000 });
    await dialog.getByTestId('slack-sign-in-close').click();
    await expect(row(page)).toContainText('Sign in again needed', { timeout: 30_000 });

    // ── Sign in again: the same workspace resumes, no duplicates ──────────
    page = await relaunch();
    dialog = await signIn(page, `sign-in-slack-${KEY}`);
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('slack-picker-close').click();
    await expect(row(page)).toContainText('Signed in', { timeout: 30_000 });
    expect(n("SELECT count(*) n FROM source_accounts WHERE source='slack'")).toBe(1);
    expect(credentials()).toHaveLength(1);
    expect(
      n(
        'SELECT count(*) n FROM (SELECT account_id,conversation_id,ts FROM slack_messages GROUP BY 1,2,3 HAVING count(*)>1)',
      ),
    ).toBe(0);

    // ── Slack's rate limit pauses the workspace ────────────────────────────
    // Nothing changed in Slack since the last check, so the launch's check reads
    // nothing; a wider import window walks every conversation back again.
    const beforePauseBoot = one<{ operation: string | null }>(
      'SELECT ingestion_operation_id operation FROM source_connections WHERE account_id=?',
      account,
    ).operation;
    page = await relaunch({ SLACRAWL_STUB_SCENARIO: 'rate-paused' });
    await openSettings(page, 'slack');
    await expect(row(page)).toContainText('Signed in', { timeout: 30_000 });
    // A window change joins a check already running for this account. Wait for
    // the launch's actual committed check to finish, rather than matching the
    // persisted Signed in label before that check starts and widening mid-plan.
    await expect
      .poll(
        async () => {
          const connection = one<{ operation: string | null; status: string | null }>(
            'SELECT ingestion_operation_id operation,ingestion_status status FROM source_connections WHERE account_id=?',
            account,
          );
          const state = (await page.evaluate(() => window.brief.listConnectorStatus()))
            .find((source) => source.id === 'slack')
            ?.accounts?.find((value) => value.id === account)?.state;
          return connection.operation !== beforePauseBoot && connection.status === 'completed' && state === 'connected';
        },
        { timeout: 60_000 },
      )
      .toBe(true);
    await page.getByTestId(`slack-window-${KEY}`).selectOption({ label: '24 months' });
    await expect(row(page)).toContainText('Paused by Slack', { timeout: 30_000 });
    await expect(page.getByTestId(`account-note-slack-${KEY}`)).toContainText('Paused by Slack until');

    // ── A second workspace side by side, then deleted on its own ───────────
    // The knob answers every helper run as the second workspace; the first is
    // paused, so it makes no run of its own during this launch.
    page = await relaunch({ SLACRAWL_STUB_ACCOUNT: 'second' });
    await signIn(page, 'add-slack-workspace');
    // The picker opens when the user chooses it (show-import-progress D7).
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('slack-picker-save').click();
    const second = accountOf(SECOND_KEY);
    await expect.poll(async () => (await summary(page, second))?.count, { timeout: 60_000 }).toBeGreaterThan(0);
    expect(storeDirs()).toHaveLength(2);
    // Inbox scopes one Slack workspace at a time.
    await page.evaluate(() => {
      location.hash = '/inbox?source=slack&mode=standard';
    });
    // The owned Account menu beside the source menu (consolidate-inbox-filters): All accounts, then each workspace.
    await (await openInboxSources(page)).getByRole('button', { name: /^Slack/ }).click();
    await expect(
      page
        .locator('.inbox-menu--accounts [role="menuitemradio"] .inbox-menu__label')
        .locator('xpath=./strong | self::span[not(strong)]'),
    ).toHaveText(['All accounts', 'Fixture Co', 'Second Co']);
    await page.getByRole('menuitemradio', { name: /^Second Co/ }).click();
    expect(
      await page
        .getByTestId('inbox-row')
        .evaluateAll((rows, key) => rows.some((row) => row.getAttribute('data-inbox-record') === key), replyGroup!.key),
    ).toBe(false);
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    const firstCount = n('SELECT count(*) n FROM slack_messages WHERE account_id=?', account);
    // Custom emoji (add-slack-custom-emoji-images D7): both workspaces saved their two images in the background.
    const heldEmoji = (id: string) =>
      n("SELECT count(*) n FROM slack_emoji WHERE account_id=? AND state='held' AND url IS NOT NULL", id);
    const emojiDir = (id: string) => join(dir, 'slack-emoji', id);
    /** The natural width of a saved emoji as the window loads it through `brief-emoji:`; 0 when it does not load. */
    const emojiWidth = (target: Page, image: string) =>
      target.evaluate(
        (id) =>
          new Promise<number>((resolve) => {
            const img = new Image();
            img.onload = () => resolve(img.naturalWidth);
            img.onerror = () => resolve(0);
            img.src = `brief-emoji://e/${id}`;
          }),
        image,
      );
    for (const id of [account, second]) await expect.poll(() => heldEmoji(id), { timeout: 60_000 }).toBe(2);
    expect(readdirSync(emojiDir(second))).toHaveLength(2);
    const keptImage = one<{ id: string }>(
      "SELECT image_id id FROM slack_emoji WHERE account_id=? AND name='chef-kiss'",
      account,
    ).id;
    expect(await emojiWidth(page, keptImage)).toBeGreaterThan(0);
    const deleted = await page.evaluate(
      (id) => window.brief.disconnectConnector('slack', { retention: 'delete', accountId: id }),
      second,
    );
    expect(deleted.status).toBe('connected');
    await expect
      .poll(() => n('SELECT count(*) n FROM slack_messages WHERE account_id=?', second), { timeout: 60_000 })
      .toBe(0);
    expect(n('SELECT count(*) n FROM slack_messages WHERE account_id=?', account)).toBe(firstCount);
    expect(storeDirs()).toHaveLength(1);
    expect(credentials()).toHaveLength(1);
    // Disconnect with its data deleted: the workspace's emoji names and image files went with it.
    expect(n('SELECT count(*) n FROM slack_emoji WHERE account_id=?', second)).toBe(0);
    await expect.poll(() => existsSync(emojiDir(second)), { timeout: 30_000 }).toBe(false);
    expect(heldEmoji(account)).toBe(2);

    // ── Disconnect, keeping the messages: the session and the helper store go ──
    page = await relaunch();
    await openSettings(page, 'slack');
    await page.getByTestId(`disconnect-slack-${KEY}`).click();
    await page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect(row(page)).toContainText('Disconnected; imported messages kept', { timeout: 60_000 });
    // The disabled row can appear before the worker finishes releasing its store.
    await expect.poll(storeDirs).toEqual([]);
    expect(credentials()).toEqual([]);

    // ── Relaunch: the kept messages stay, in Content and Inbox ─────────────
    page = await relaunch();
    expect(n('SELECT count(*) n FROM slack_messages WHERE account_id=?', account)).toBe(firstCount);
    expect(await inInbox(page, rec('Lunch on Thursday?'))).toBe('available');
    await page.evaluate((id) => {
      location.hash = `/contact/${encodeURIComponent(id)}`;
    }, annaId);
    const keptIdentity = page.getByTestId('identity-handle-slack:t0fixture:u1ana');
    await expect(keptIdentity.locator('.contact-identities__slack-primary')).toHaveText('Anna Lopez');
    await expect(keptIdentity.locator('.contact-identities__slack-secondary')).toHaveText(
      'Slack ID: slack:t0fixture:u1ana',
    );
    // Disconnect with its data kept: the saved custom emoji stay and still show, with no helper store and no session.
    expect(heldEmoji(account)).toBe(2);
    expect(readdirSync(emojiDir(account))).toHaveLength(2);
    expect(await emojiWidth(page, keptImage)).toBeGreaterThan(0);
    await openSettings(page, 'slack');
    await expect(row(page)).toContainText('Disconnected; imported messages kept', { timeout: 30_000 });

    // ── Delete the kept messages ───────────────────────────────────────────
    await page.getByTestId(`delete-slack-${KEY}`).click();
    await page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect
      .poll(() => n('SELECT count(*) n FROM slack_messages WHERE account_id=?', account), { timeout: 60_000 })
      .toBe(0);
    await expect
      .poll(() => n("SELECT count(*) n FROM source_records WHERE kind='slack' AND state='live'"), { timeout: 60_000 })
      .toBe(0);
    await expect
      .poll(
        async () =>
          ((await page.evaluate(() => window.brief.search('onboarding'))).sourceHits ?? []).map((h) => h.recordId),
        { timeout: 60_000 },
      )
      .not.toContain(parent);
    // The kept emoji went with the kept messages, and the image no longer loads.
    expect(n('SELECT count(*) n FROM slack_emoji WHERE account_id=?', account)).toBe(0);
    await expect.poll(() => existsSync(emojiDir(account)), { timeout: 30_000 }).toBe(false);
    // A page keeps the images it already decoded in memory, so the check uses a fresh document: main refuses the id.
    await page.reload();
    await page.waitForFunction(() => !!window.brief);
    expect(await emojiWidth(page, keptImage)).toBe(0);

    // The session never reached the app's output.
    const log = output.join('');
    for (const secret of SESSION) expect(log.includes(secret), `output carried ${secret}`).toBe(false);
  } finally {
    try {
      if (testInfo.status !== testInfo.expectedStatus) {
        let log = output.join('').slice(-40_000);
        for (const secret of SESSION) log = log.replaceAll(secret, '[fixture-session-redacted]');
        await testInfo.attach('slack-main-log', { body: log, contentType: 'text/plain' });
      }
    } finally {
      await app?.close();
      ownedProfile.cleanup();
    }
  }
});

/**
 * Reactions (add-emoji-reactions-and-picker 7.4) on the thread parent in #design, against the fixture stub's own record
 * of Slack's reactions (`fixture_reactions`). `.fixture-state.json` counts the writes that reached Slack (`reacts`).
 */
test('Slack reactions: add, custom, remove, a refusal, and a lost answer settled after relaunch', async ({}, testInfo) => {
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  let app: ElectronApplication | undefined;
  const output: string[] = [];
  const launch = async (env: Record<string, string> = {}): Promise<Page> => {
    await app?.close();
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      timeout: 30_000,
      env: {
        ...process.env,
        BRIEF_SLACK_FIXTURE: '1',
        SLACRAWL_STUB_NOW: ANCHOR,
        BRIEF_NOTESTORE_PATH: join(dir, 'absent'),
        ...env,
      },
    });
    app.process().stdout?.on('data', (b: Buffer) => output.push(b.toString()));
    app.process().stderr?.on('data', (b: Buffer) => output.push(b.toString()));
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    return page;
  };
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const n = (sql: string, ...args: unknown[]): number => all<{ n: number }>(sql, ...args)[0]!.n;
  /** Writes that reached Slack, from the stub's own count. */
  const reacts = (): number => {
    const root = join(dir, 'slack', 'stores');
    if (!existsSync(root)) return 0;
    return readdirSync(root).reduce((sum, name) => {
      const file = join(root, name, '.fixture-state.json');
      return (
        sum + (existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as { reacts?: number }).reacts ?? 0) : 0)
      );
    }, 0);
  };
  const journal = (): number => n('SELECT count(*) n FROM message_reaction_requests');
  try {
    let page = await launch();
    await openSettings(page, 'slack');
    await page.getByTestId('add-slack-workspace').click();
    await page.getByTestId('slack-sign-in-start').click();
    await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('slack-picker-save').click();
    await expect
      .poll(() => n("SELECT count(*) n FROM slack_messages WHERE body LIKE '%New onboarding flow%'"), {
        timeout: 60_000,
      })
      .toBe(1);
    const parent = all<{ id: string }>(
      "SELECT record_id id FROM slack_messages WHERE body LIKE '%New onboarding flow%'",
    )[0]!.id;
    const open = async (): Promise<void> => {
      await page.evaluate((id) => {
        location.hash = `/content/${encodeURIComponent(id)}`;
      }, parent);
      await expect(page.getByTestId('slack-reactions')).toBeVisible({ timeout: 30_000 });
    };
    const chip = (name: string | RegExp) =>
      page.getByTestId('slack-reactions').getByRole('button', { name, exact: true });
    /** React from the record's toolbar: the picker opens, the search finds the emoji, the pick sends it. */
    const reactWith = async (search: string, name: string): Promise<void> => {
      const actions = page.locator('.source-reader-actions');
      await actions.hover();
      await actions.getByRole('button', { name: 'React', exact: true }).click();
      await page.getByRole('searchbox', { name: 'Search emoji' }).fill(search);
      await page.locator('.emoji-picker').getByRole('button', { name, exact: true }).click();
    };
    await open();
    // The custom emoji images are saved in the background; the picker shows the saved image.
    await expect
      .poll(() => n("SELECT count(*) n FROM slack_emoji WHERE name='chef-kiss' AND state='held'"), { timeout: 60_000 })
      .toBe(1);

    // ── Add 👍: the chip settles as confirmed with the count that Slack reports ──
    // The pending state is too short to assert here; the unit tests cover the pending mark.
    expect(reacts()).toBe(0);
    await reactWith('thumbs up', 'thumbs up');
    const thumbs = /^1 reaction with :(\+1|thumbsup):, you reacted$/;
    await expect(chip(thumbs)).toBeVisible({ timeout: 30_000 });
    await expect(chip(thumbs)).not.toHaveAttribute('data-request', /.+/);
    await expect(chip(thumbs)).toHaveText('👍 1');
    expect(reacts()).toBe(1);
    await expect.poll(journal).toBe(0);
    // The existing 👀 chip (the user and devp) is unchanged.
    await expect(chip('2 reactions with :eyes:, you reacted')).toHaveText('👀 2');

    // ── Add the workspace's custom chef-kiss from the row's own control: its saved image shows ──
    // The control follows the Reactions list in the same row; it is not a list item.
    await page.locator('.message-reactions-row').getByRole('button', { name: 'Add reaction' }).click();
    await page.getByRole('tab', { name: 'Custom emoji' }).click({ timeout: 30_000 });
    await page.locator('.emoji-picker').getByRole('button', { name: 'chef-kiss', exact: true }).click();
    const chef = chip('1 reaction with :chef-kiss:, you reacted');
    await expect(chef).toBeVisible({ timeout: 30_000 });
    await expect
      .poll(() => chef.locator('img.reaction-emoji').evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    expect(reacts()).toBe(2);

    // ── Remove the own 👍 from its details: the chip goes ──
    await chip(thumbs).click();
    await page.getByRole('button', { name: 'Remove your reaction' }).click();
    // The test does not assert the short pending removal. It waits until Slack confirms and no 👍 chip is left.
    await expect.poll(reacts, { timeout: 30_000 }).toBe(3);
    await expect(chip(/^\d+ reactions? with :(\+1|thumbsup):/)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(journal).toBe(0);

    // ── Slack refuses: the failure line with its reason and Dismiss; nothing reached Slack ──
    page = await launch({ SLACRAWL_STUB_REACT: 'too_many_reactions' });
    await open();
    await reactWith('party popper', 'party popper');
    const failure = page.locator('.message-reaction-note', { hasText: 'This message cannot take more reactions.' });
    await expect(failure).toBeVisible({ timeout: 30_000 });
    expect(reacts()).toBe(3);
    await failure.getByRole('button', { name: 'Dismiss' }).click();
    await expect(failure).toHaveCount(0);
    await expect.poll(journal).toBe(0);

    // ── The answer is lost and the read cannot run: not confirmed, across a relaunch ──
    page = await launch({ SLACRAWL_STUB_REACT: 'lost', SLACRAWL_STUB_REACTION_STATUS: 'unavailable' });
    await open();
    await reactWith('party popper', 'party popper');
    const unsure = chip('1 reaction with :tada:, not confirmed, you reacted');
    await expect(unsure).toBeVisible({ timeout: 60_000 });
    await expect(unsure).toHaveAttribute('data-request', 'unconfirmed');
    expect(reacts()).toBe(4);
    page = await launch();
    await open();
    // The next successful Slack work reads the message again and settles it; no second write is sent.
    await expect(chip('1 reaction with :tada:, you reacted')).toBeVisible({ timeout: 90_000 });
    await expect.poll(journal).toBe(0);
    expect(reacts()).toBe(4);
    for (const secret of SESSION) expect(output.join('').includes(secret), `output carried ${secret}`).toBe(false);
  } finally {
    try {
      if (testInfo.status !== testInfo.expectedStatus) {
        let log = output.join('').slice(-40_000);
        for (const secret of SESSION) log = log.replaceAll(secret, '[fixture-session-redacted]');
        await testInfo.attach('slack-reactions-main-log', { body: log, contentType: 'text/plain' });
      }
    } finally {
      await app?.close();
      ownedProfile.cleanup();
    }
  }
});
