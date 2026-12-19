import { connectTeamsAccount } from '../src/db/teams/teamsSourceAccounts';
/** Option C against all three source fixture ports, on an owned temporary profile only. */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { writeFileSync, readFileSync, unlinkSync, existsSync, cpSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TeamsStore } from '../src/db/teams/store';
import type { Db } from '../src/db';
import Database from 'better-sqlite3';
import { conversationHref, type ChatSource } from '../src/shared/web/chat';
import { holdRequest } from './helpers/heldRequest';
import { chooseInboxSource, closeSenderCard, openInboxFilter, openInboxSources, openSenderCard } from './helpers/inbox';
import { acquiredMediaRecord, publishMediaFixture } from './helpers/mediaFixtures';
import { captureFinder, finderPaths } from './helpers/attachmentNames';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { launchServices } from './helpers/launchServices';
import { SLACK_ACME, SLACK_OTHER, slackAccountId, chooseSlackConversations } from './helpers/slackBrowserFixture';
import {
  addSlackConversation,
  addSlackCorpus,
  connectSlackFixtureWith,
  engCorpus,
} from './helpers/slackFixtureConversations';
import { chooseDefaultSlackCorpus, defaultSlackCorpus } from './helpers/slackFixtureDefaultCorpus';
import { ANNA_LOPEZ, annaLopezChat, connectWhatsappFixtureWith } from './helpers/whatsappFixtureChats';
type FixtureApplication = Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'>;
test.use({ actionTimeout: process.platform === 'win32' ? 15000 : 0 });
const revealLabel = process.platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder';
const discardedMessage = process.platform === 'win32' ? 'Prepared slack message' : 'Prepared imessage message';
const anchor = String(Math.floor(Date.now() / 86400000) * 86400000);
/** The three source fixture ports this file drives, on the given owned profile. */
const fixtureEnv = (profile: string, originals: string) => ({
  ...process.env,
  BRIEF_SLACK_FIXTURE: '1',
  BRIEF_WHATSAPP_FIXTURE: '1',
  BRIEF_IMESSAGE_FIXTURE: '1',
  IMSG_STUB_NOW: anchor,
  IMSG_STUB_ATTACHMENTS_ROOT: originals,
});
test('Teams saved channel messages open the original thread and return to its post', async ({}, info) => {
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: FixtureApplication | undefined;
  try {
    const originals = join(profile, 'Attachments');
    cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
    await seedRetainedAppleFixtures(profile, {
      imessage: true,
      contacts: true,
      attachmentsRoot: originals,
      now: Number(anchor),
    });
    const env = fixtureEnv(profile, originals);
    app =
      process.platform === 'win32'
        ? await launchServices(profile, env)
        : await electron.launch({ args: ['.', '--user-data-dir=' + profile], env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1440, height: 920 });
    const db = new Database(join(profile, 'brief.db'), { fileMustExist: true });
    try {
      const key = '72f988bf-86f1-41af-91ab-2d7cd011db47:alex@example.org';
      db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
        key,
        'alex@example.org',
        key.split(':')[0],
      );
      db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(key);
      const store = new TeamsStore(db as Db, key);
      const post = {
        id: 'post',
        conversation: 'design',
        author: 'mina',
        body: 'How should we organize the interview notes?',
        sentAt: Number(anchor) - 3600000,
        revision: 1,
        parent: null,
        deleted: false,
        mentions: [],
        files: [],
        reactions: [{ actor: 'alex', emoji: '👍' }],
      };
      store.commit({
        accountKey: key,
        stream: 'design',
        previous: null,
        next: '1',
        conversations: [
          { kind: 'direct', id: 'dm', name: 'Mina Torres' },
          {
            kind: 'channel',
            teamId: 'work',
            private: true,
            id: 'design',
            name: 'Product design',
            members: [
              { id: 'mina', name: 'Mina Torres' },
              { id: 'alex', name: 'Alex Rivera' },
            ],
          },
        ],
        messages: [
          { ...post, id: 'second', sentAt: post.sentAt - 1, body: 'Next steps', reactions: [] },
          post,
          {
            ...post,
            id: 'reply',
            author: 'alex',
            own: true,
            parent: 'post',
            sentAt: post.sentAt + 60000,
            body: 'Let’s group them by task.',
            reactions: [],
          },
        ],
      });
    } finally {
      db.close();
    }
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page.getByRole('button', { name: 'Manage sources', exact: true }).first().click();
    const source = page.getByRole('menuitemcheckbox', { name: 'MS Teams' });
    if ((await source.getAttribute('aria-checked')) === 'true') await source.click();
    await expect(source).not.toBeChecked();
    await expect(page.getByRole('link', { name: /Product design/, includeHidden: true })).toHaveCount(0);
    await source.click();
    await expect(source).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Microsoft Teams' })).toHaveCount(0);
    await page
      .getByRole('link', { name: /Product design/ })
      .first()
      .click();
    const history = page.getByRole('region', { name: 'Conversation messages' });
    // unify-teams-shared-surfaces task 4.5: Teams opens in the shared reader. Its header holds the conversation
    // controls and its thread pane is the shared one.
    const header = page.locator('.chat-conversation-header');
    const chatThread = page.getByRole('complementary', { name: 'Thread', exact: true });
    const summary = history.getByRole('button', { name: /Open Thread/ });
    await expect(header.getByText(/Private channel/)).toBeVisible();
    await expect(history.getByText('Let’s group them by task.')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('teams-channel.png') });
    const details = header.getByRole('button', { name: 'Conversation details' });
    await details.click();
    const people = page.getByRole('dialog', { name: 'Conversation details' });
    await expect(people).toContainText('Full roster unavailable');
    await expect(people).toContainText('Mina Torres');
    await people.getByText('Never', { exact: true }).click();
    await expect(people.getByText('Reset', { exact: true })).toBeVisible();
    await people.getByText('Reset', { exact: true }).click();
    await expect(people.getByText('No conversation rule')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(details).toBeFocused();
    await header.getByRole('button', { name: 'Add favorite' }).click();
    await expect(header.getByRole('button', { name: 'Remove favorite' })).toBeVisible();
    const postDraft = history.getByRole('textbox', { name: 'New channel post' });
    await postDraft.fill('Post draft');
    await expect(history.getByText(/Saved in Brief/)).toBeVisible();
    await summary.click();
    const replyDraft = page.getByRole('textbox', { name: 'Reply in thread' });
    await expect(replyDraft).toHaveValue('');
    await replyDraft.fill('Reply draft');
    await page.getByRole('link', { name: 'New message', exact: true }).click();
    await expect(page.getByTestId('message-compose')).toBeVisible();
    await page
      .getByRole('button', { name: /^Back to / })
      .first()
      .click();
    await expect(replyDraft).toHaveValue('Reply draft');
    await expect(chatThread.getByText(/Saved in Brief/)).toBeVisible();
    await expect(postDraft).toBeVisible();
    await expect(postDraft).toHaveValue('Post draft');
    await expect(chatThread.getByText('Let’s group them by task.')).toBeVisible();
    await expect(history).toBeVisible();
    await page.screenshot({ path: info.outputPath('teams-thread.png') });
    const other = await page.evaluate(async () =>
      (await window.brief.chatConversations({ scope: { sources: ['imessage'], accountIds: [] } })).items.find(
        (row) => row.count > 0,
      ),
    );
    await page
      .locator('a[href="#' + conversationHref(other!) + '"]')
      .first()
      .click();
    await expect(page.locator('.chat-conversation-header h1')).toHaveText(other!.label);
    await expect(chatThread).toBeHidden();
    // Rail shortcuts start a new trail. A search result is a drill-down.
    const trail = page.getByTestId('navigation-history');
    await expect(trail.getByRole('button', { name: 'Back', exact: true })).toBeDisabled();
    await page
      .getByRole('link', { name: /Product design/ })
      .first()
      .click();
    await summary.click();
    await expect(replyDraft).toHaveValue('Reply draft');
    await page.setViewportSize({ width: 860, height: 800 });
    await expect(history).toBeHidden();
    await chatThread.getByRole('button', { name: 'Close thread' }).click();
    await expect(summary).toBeFocused();
    await expect(postDraft).toHaveValue('Post draft');
    await page.setViewportSize({ width: 1440, height: 920 });
    await page.getByRole('button', { name: 'Show all conversations' }).first().click();
    await page
      .getByRole('link', { name: /Mina Torres/ })
      .first()
      .click();
    await expect(history.getByText('No imported messages in this conversation window.')).toBeVisible();
    await page.evaluate(() => {
      window.location.hash = '/search?q=group&in=messages';
    });
    // unify-teams-shared-surfaces task 5.8: Search lists the Teams message once, as a shared record row, and opens
    // the exact reply in its thread.
    const hit = page.locator('a[data-source="teams"]').filter({ hasText: 'group them by task' });
    await expect(hit).toHaveCount(1);
    await hit.click();
    await expect(replyDraft).toHaveValue('Reply draft');
    await expect(chatThread.locator('.chat-message--current')).toContainText('Let’s group them by task.');
    await trail.getByRole('button', { name: /^Back to / }).click();
    await expect(hit).toBeVisible();
    await trail.getByRole('button', { name: /^Forward to / }).click();
    await expect(replyDraft).toHaveValue('Reply draft');
    await expect(chatThread.locator('.chat-message--current')).toContainText('Let’s group them by task.');
    await expect(history.getByText('How should we organize the interview notes?')).toBeVisible();
    // The shared thread pane follows a Teams discussion as it follows a Slack one (WS-03 D3). The user replied in this
    // discussion, so Threads lists it and the pane offers Unfollow. Follow restores it for the Threads step below.
    await chatThread.getByRole('button', { name: 'Unfollow', exact: true }).click();
    await expect(chatThread.getByRole('button', { name: 'Follow', exact: true })).toBeVisible();
    await chatThread.getByRole('button', { name: 'Follow', exact: true }).click();
    await expect(chatThread.getByRole('button', { name: 'Unfollow', exact: true })).toBeVisible();
    // unify-teams-shared-surfaces 5.6: Inbox shows Teams through its shared lists and reader. Drafts lists the reply
    // draft as an ordinary local draft, which opens in the Teams composer of its thread.
    await page.evaluate(() => {
      window.location.hash = '/inbox/drafts';
    });
    const outbox = page.getByTestId('inbox-outbox-list');
    await outbox.getByTestId('inbox-row').filter({ hasText: 'Reply draft' }).click();
    const localDraft = page.getByTestId('inbox-local-draft');
    const draftReply = localDraft.getByRole('textbox', { name: 'Reply in thread' });
    await expect(draftReply).toHaveValue('Reply draft');
    await localDraft.getByRole('button', { name: 'Discard draft' }).click();
    await expect(draftReply).toHaveValue('');
    // Threads lists the discussion the user replied in as a card of the shared feed.
    await page.evaluate(() => {
      window.location.hash = '/inbox/threads';
    });
    const card = page.getByTestId('chat-thread-card').filter({ hasText: 'Product design' });
    await expect(card).toContainText('How should we organize the interview notes?');
    await page.screenshot({ path: info.outputPath('teams-inbox-thread.png') });
    // Sent lists the user's reply as an ordinary row; it opens in the shared reader, in its thread.
    await page.evaluate(() => {
      window.location.hash = '/inbox/sent';
    });
    await outbox.getByTestId('inbox-row').filter({ hasText: 'group them by task' }).click();
    const inboxThread = page.getByTestId('inbox-page').getByRole('complementary', { name: 'Thread', exact: true });
    const sentReply = inboxThread.locator('[data-chat-record]').filter({ hasText: 'Let’s group them by task.' });
    await expect(sentReply).toBeVisible();
    // The shared Star keeps a Brief star of the reply; Starred lists its conversation once.
    await sentReply.hover();
    await sentReply.getByRole('button', { name: 'Star', exact: true }).click();
    await expect(sentReply.getByRole('button', { name: 'Star', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => {
      location.hash = '/inbox/starred';
    });
    const starredRow = page.getByTestId('inbox-row').filter({ hasText: 'Product design' });
    await expect(starredRow).toHaveCount(1);
    // Mentions bring the channel's posts into the one Standard list, with one pager.
    const more = new Database(join(profile, 'brief.db'), { fileMustExist: true });
    try {
      const key = '72f988bf-86f1-41af-91ab-2d7cd011db47:alex@example.org';
      new TeamsStore(more as Db, key).commit({
        accountKey: key,
        stream: 'mentions',
        previous: null,
        next: '1',
        conversations: [],
        messages: Array.from({ length: 50 }, (_, i) => ({
          id: 'mention-' + i,
          conversation: 'design',
          author: 'mina',
          body: 'Review ' + i,
          sentAt: Number(anchor) + i,
          revision: 1,
          parent: null,
          deleted: false,
          mentionsSelf: true,
          mentions: [],
          files: [],
          reactions: [],
        })),
      });
    } finally {
      more.close();
    }
    await page.evaluate(() => {
      window.location.hash = '/inbox?mode=standard';
    });
    const standard = page.getByTestId('inbox-list');
    const teamsStandardRow = standard.getByTestId('inbox-row').filter({ hasText: 'Review 49' });
    await expect(teamsStandardRow).toBeVisible();
    await expect(page.getByTestId('teams-inbox-list')).toHaveCount(0);
    expect((await standard.boundingBox())?.height ?? 0).toBeGreaterThan(0);
    // The Teams row opens in the shared reader, and Close reader returns to the Inbox list with the row in view.
    await teamsStandardRow.click();
    const frame = page.getByTestId('conversation-reader-frame');
    await expect(frame).toBeVisible();
    await frame.getByTestId('inbox-close-reader').click();
    // The frame stays in the two-pane layout; the open conversation and its Close control go (as inbox-conversations checks).
    await expect(page.getByTestId('inbox-close-reader')).toHaveCount(0);
    await expect(teamsStandardRow).toBeVisible();
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('Teams controlled message actions stay in their original chat, post or reply', async () => {
  const owned = createTestProfile();
  let app: FixtureApplication | undefined;
  try {
    const profile = owned.profileDir;
    const env = { ...process.env, BRIEF_TEAMS_FIXTURE: profile };
    app =
      process.platform === 'win32'
        ? await launchServices(profile, env)
        : await electron.launch({ args: ['.', '--user-data-dir=' + profile], env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const db = new Database(join(profile, 'brief.db'), { fileMustExist: true });
    const account = '72f988bf-86f1-41af-91ab-2d7cd011db47:alex@example.org';
    try {
      db.prepare("INSERT INTO microsoft_accounts VALUES(?,?,?,'work',null,0,0)").run(
        account,
        'alex@example.org',
        account.split(':')[0],
      );
      db.prepare("INSERT INTO browser_accounts VALUES('microsoft',?,'connected',null,0,0)").run(account);
      connectTeamsAccount(db as Db, account);
      const post = {
        id: 'post',
        conversation: 'design',
        author: 'alex',
        body: 'Initial',
        sentAt: 1,
        revision: 1,
        parent: null,
        own: true,
        deleted: false,
        mentions: [],
        files: [],
        reactions: [],
      };
      new TeamsStore(db as Db, account).commit({
        accountKey: account,
        stream: 'design',
        previous: null,
        next: '1',
        conversations: [
          { kind: 'direct', id: 'dm', name: 'Mina' },
          { kind: 'channel', teamId: 'work', id: 'design', name: 'Product design' },
        ],
        messages: [post, { ...post, id: 'reply', parent: 'post' }, { ...post, id: 'note', conversation: 'dm' }],
      });
      const outcomes = await page.evaluate(async (account) => {
        const api = window.brief;
        const results: string[] = [];
        const perform = async (
          action: import('../src/shared/web/teamsActions').TeamsAction,
          draft?: { version: number; generation: number },
          newChat?: { id: string; revision: number },
        ) =>
          results.push(
            await api.teamsAction({
              accountKey: account,
              attempt: 'fx-' + results.length,
              action,
              ...(draft ? { draft } : {}),
              ...(newChat ? { newChat } : {}),
            }),
          );
        for (const dest of [
          { conversation: 'dm', root: null },
          { conversation: 'design', teamId: 'work', root: 'post' },
          { conversation: 'design', teamId: 'work', root: null },
        ] as const) {
          const { conversation, root } = dest;
          const fresh = await api.getTeamsDraft({ account, conversation, root });
          const { version, generation } = await api.saveTeamsDraft({ ...fresh, body: 'New message' });
          await perform(
            { kind: 'send', ...dest, body: 'New message', mentions: [], files: [] },
            { version, generation },
          );
          const message = conversation === 'dm' ? 'note' : root ? 'reply' : 'post';
          const target =
            conversation === 'dm' ? { conversation, message, revision: 1 } : { ...dest, message, revision: 1 };
          if (conversation === 'dm') {
            for (const emoji of ['👍', null])
              await perform({ kind: 'reaction', conversation, message, revision: 1, emoji });
            await perform({ kind: 'read', conversation, read: true });
          }
          await perform({ kind: 'edit', ...target, body: 'Edited message' });
          await perform({ kind: 'delete', ...target, confirmed: true });
        }
        // A new chat's first send names its saved draft (unify-teams-shared-surfaces 5.11).
        const people = (await api.getTeamsRecipients(account)).filter((p) => p.id === 'mina' || p.id === 'ada');
        const newChat = await api.saveNewTeamsChatDraft({
          account,
          id: null,
          revision: 0,
          body: 'First message',
          recipients: ['mina', 'ada'].map((id) => people.find((p) => p.id === id) ?? { id, name: id }),
        });
        await perform(
          { kind: 'start', recipients: ['mina', 'ada'], body: 'First message', mentions: [], files: [] },
          undefined,
          { id: newChat.id!, revision: newChat.revision },
        );
        return results;
      }, account);
      expect(outcomes).toEqual(Array(13).fill('confirmed'));
      expect(db.prepare("SELECT count(*) FROM teams_attempts WHERE state='confirmed'").pluck().get()).toBe(13);
    } finally {
      db.close();
    }
  } finally {
    await app?.close();
    owned.cleanup();
  }
});
test('Option C: three sources, native history, local catch-up, favorites, recipient drafts, files, relaunch and retention', async ({}, info) => {
  test.setTimeout(600_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  const logs: string[] = [];
  const originals = join(profile, 'Attachments');
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  // The earlier local Apple Contacts cards (task 17.10): Anna Lopez names the iMessage chat of +14155551234.
  await seedRetainedAppleFixtures(profile, {
    imessage: process.platform === 'win32',
    contacts: true,
    attachmentsRoot: originals,
    now: Number(anchor),
  });
  let app: FixtureApplication | undefined;
  let lastPage: Page | undefined;
  const launch = async (): Promise<Page> => {
    const launched =
      process.platform === 'win32'
        ? await launchServices(profile, fixtureEnv(profile, originals))
        : await electron.launch({ args: ['.', '--user-data-dir=' + profile], env: fixtureEnv(profile, originals) });
    if ('process' in launched) launched.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    app = launched;
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    lastPage = page;
    return page;
  };
  const all = <T>(sql: string, ...args: unknown[]): T[] => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  const n = (sql: string, ...args: unknown[]): number => all<{ n: number }>(sql, ...args)[0]!.n;
  const route = async (page: Page, href: string) => {
    await page.evaluate((href) => {
      location.hash = href;
    }, href);
  };
  try {
    let page = await launch();
    await page.setViewportSize({ width: 1920, height: 882 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    // The retired Chat Unread address opens Inbox Unread (consolidate-inbox-filters), whose coverage names the gap.
    await route(page, '/chat/unread');
    await expect(page).toHaveURL(/#\/inbox\/unread/);
    if (process.platform === 'win32') {
      // The retained Messages fixture is in the initially collapsed information section.
      await page.getByRole('button', { name: /For your information/i, expanded: false }).click();
      await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    } else await expect(page.getByText('No mail or messages source is connected.')).toBeVisible();
    await page.screenshot({
      animations: 'disabled',
      path: info.outputPath(
        process.platform === 'win32' ? 'option-c-retained-profile.png' : 'option-c-not-connected.png',
      ),
    });
    // Leave Inbox, whose coverage note links Settings too, before opening Settings from the sidebar.
    await route(page, '/');
    if (process.platform === 'darwin') await page.evaluate(() => window.brief.connectConnector('imessage'));
    else
      for (const source of ['imessage', 'apple-contacts'] as const)
        await expect(page.evaluate((id) => window.brief.connectConnector(id), source)).rejects.toThrow(
          'source-platform-unsupported',
        );
    // The fixture Slack web client (task 17.6) with the removed default corpus, #random and #eng chosen; the fixture
    // WhatsApp Web (task 17.8) with Anna Lopez's chat of the removed corpus beside its default chats.
    await connectSlackFixtureWith(app as ElectronApplication, page, profile, () =>
      addSlackCorpus(app!, SLACK_ACME.team, defaultSlackCorpus(Number(anchor))),
    );
    await chooseDefaultSlackCorpus(page, slackAccountId(profile, SLACK_ACME));
    await connectWhatsappFixtureWith(app as ElectronApplication, page, profile, [annaLopezChat(Date.now())]);
    for (const source of ['slack', 'whatsapp', 'imessage'] as const)
      await expect
        .poll(
          async () =>
            (await page.evaluate(() => window.brief.inspectionSummaries())).find(
              (s) => s.source === source && s.accountId,
            )?.count ?? 0,
          { timeout: 60000 },
        )
        .toBeGreaterThan(10);
    // Unread is a filter of All in the Filters row (move-unread-starred-to-filters); the Chat switch changes the lower
    // rail and stays on the page.
    const inboxLink = page.locator('a.sidebar__inbox-link');
    await inboxLink.click();
    await openInboxFilter(page, 'Unread');
    await expect(page).toHaveURL(/#\/inbox\/unread/);
    await expect(
      page.getByTestId('inbox-list-title-line').getByRole('heading', { name: 'Inbox', exact: true }),
    ).toBeVisible();
    await expect(inboxLink).toHaveAttribute('aria-current', 'page');
    // The filter opens Prioritized; the flat Unread list this test reads is Standard.
    await page.getByRole('tab', { name: 'Standard', exact: true }).click();

    await expect(page).toHaveURL(/#\/inbox\/unread/);
    await expect(page.getByRole('link', { name: 'New message', exact: true })).toBeVisible();
    // Value: protects=Favorites and Recent, with their source selector, sit in the People list that follows the People
    // entry, the last destination; fails_when=the rail renders outside the People list or the destination order
    // changes; why_new=add-collapsible-left-navigation 3.5.
    const peopleList = page.locator('aside.sidebar').getByTestId('people-list');
    await expect(peopleList.getByTestId('chat-favorite-list')).toBeAttached();
    await expect(peopleList.getByTestId('chat-recent-list')).toBeAttached();
    await expect(peopleList.getByRole('button', { name: 'Manage sources', exact: true })).toBeVisible();
    await expect(page.getByTestId('people-expander')).toHaveAttribute('aria-expanded', 'true');
    expect(
      await page
        .getByRole('navigation', { name: 'Shared navigation' })
        .locator('a.sidebar__link')
        .evaluateAll((links) =>
          links.map((link) => link.querySelector('.sidebar__label, .sidebar__inbox-label')?.textContent),
        ),
    ).toEqual(['Priorities', 'Inbox', 'Knowledge', 'People']);
    // The rail's source selector narrows the rail only; Inbox Unread keeps its own source choice.
    await page.getByRole('button', { name: 'Manage sources', exact: true }).first().click();
    await expect(page.getByRole('menuitemcheckbox', { name: 'MS Teams' })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Show none' }).click();
    await page.keyboard.press('Escape');
    await expect(peopleList.getByText('No recent conversations in this selection.')).toBeVisible();
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    await page.getByRole('button', { name: 'Manage sources', exact: true }).first().click();
    await page.getByRole('menuitem', { name: 'Show all' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('chat-recent-list').locator('.chat-rail-row').first()).toBeVisible();
    // Unread rows from every chat source, drawn by the one Inbox Record Row; they acquire no message media.
    await expect.poll(() => page.getByTestId('inbox-row').count(), { timeout: 10000 }).toBeGreaterThan(2);
    await expect(page.getByTestId('content-media')).toHaveCount(0);
    // Reference-size, dark, compact and zoom evidence; the top Search stays the sole Search entry.
    const shared = page.getByRole('navigation', { name: 'Shared navigation' });
    await expect(page.getByRole('button', { name: 'Assistant', exact: true })).toBeVisible();
    const picker = page.getByRole('button', { name: 'Manage sources' }).first();
    await picker.focus();
    await picker.press('Enter');
    await page.keyboard.press('Escape');
    await expect(picker).toBeFocused();
    await page.getByRole('button', { name: 'Manage sources', exact: true }).first().click();
    await expect(page.locator('.chat-source-menu')).toBeVisible();
    expect(await page.locator('.chat-source-menu').evaluate((el) => el.getBoundingClientRect().width)).toBe(200);
    expect(await page.getByRole('menuitemcheckbox').allTextContents()).toEqual([
      'Slackcheck',
      'MS Teamscheck',
      'WhatsAppcheck',
      'iMessagecheck',
    ]);
    await page.keyboard.press('Home');
    await expect(page.getByRole('menuitemcheckbox', { name: /Slack/ })).toBeFocused();
    expect(
      await page.getByRole('menuitemcheckbox', { name: /Slack/ }).evaluate((el) => {
        const style = getComputedStyle(el),
          probe = document.createElement('span');
        probe.style.backgroundColor = 'var(--brief-action-hover)';
        probe.style.color = 'var(--brief-action-hover-ink)';
        el.append(probe);
        const expected = getComputedStyle(probe),
          matches = style.backgroundColor === expected.backgroundColor && style.color === expected.color;
        probe.remove();
        return matches;
      }),
    ).toBe(true);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-selector-desktop.png') });
    await page.keyboard.press('Escape');
    // Native hover styling needs the owned Electron window active after connector setup.
    await app!.evaluate(({ app, BrowserWindow }) => {
      app.focus({ steal: true });
      const window = BrowserWindow.getAllWindows()[0]!;
      window.show();
      window.focus();
      window.webContents.focus();
    });
    // Bind the style check to the selected fixture channel. Favorites can settle
    // after a hover and change which global `.chat-rail-row:first` resolves to.
    const channelMark = page.getByTestId('chat-recent-list').locator('.chat-rail-row[data-navigation-key*="C3ENG"]'),
      logo = channelMark.locator('.chat-channel-source');
    const fullCatalog = page.getByRole('button', { name: 'Show all conversations', exact: true });
    const channelOutsideRecent = (await channelMark.count()) === 0;
    if (channelOutsideRecent) await fullCatalog.click();
    await expect(channelMark).toHaveCount(1);
    await page.getByTestId('inbox-list-title-line').getByRole('heading', { name: 'Inbox', exact: true }).hover();
    // The pointer can start over the row (the People list moved it under Manage sources), so let the fade settle.
    await expect.poll(() => logo.evaluate((el) => getComputedStyle(el).opacity)).toBe('0.5');
    await expect.poll(() => logo.evaluate((el) => getComputedStyle(el).filter)).toBe('grayscale(1)');
    await expect
      .poll(
        async () => {
          try {
            await channelMark.hover({ timeout: 1000 });
            return channelMark.evaluate((el) =>
              el.matches(':hover')
                ? getComputedStyle(el.querySelector('.chat-channel-source')!).opacity
                : 'not hovered',
            );
          } catch {
            return 'row not mounted';
          }
        },
        { timeout: 10000 },
      )
      .toBe('1');
    await page.getByTestId('inbox-list-title-line').getByRole('heading', { name: 'Inbox', exact: true }).hover();
    await channelMark.focus();
    await expect.poll(() => logo.evaluate((el) => getComputedStyle(el).filter)).toBe('none');
    if (channelOutsideRecent)
      await page.getByRole('button', { name: 'Show recent conversations', exact: true }).click();
    for (const [width, height, theme] of [
      [1920, 882, 'light'],
      [1920, 882, 'dark'],
      [1024, 700, 'light'],
      [390, 700, 'light'],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.evaluate((theme) => {
        localStorage.setItem('brief.appearance', theme);
        window.dispatchEvent(new Event('brief:appearance-change'));
      }, theme);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ animations: 'disabled', path: info.outputPath(`option-c-unread-${width}-${theme}.png`) });
    }
    await page.setViewportSize({ width: 1920, height: 882 });
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-unread-zoom200.png') });
    await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1));
    const catalog = await page.evaluate(() =>
      window.brief.chatConversations({ scope: { sources: ['slack', 'whatsapp', 'imessage'], accountIds: [] } }),
    );
    const slack = catalog.items.find((c) => c.source === 'slack' && c.nativeConversationId === 'C3ENG')!,
      wa = catalog.items.find((c) => c.source === 'whatsapp' && c.nativeConversationId === ANNA_LOPEZ)!,
      imsg = catalog.items.find((c) => c.source === 'imessage' && c.count > 0)!;
    expect(slack).toBeTruthy();
    expect(wa).toBeTruthy();
    expect(imsg).toBeTruthy();
    // WhatsApp mutes are not asserted: the browser path reads no mute state from WhatsApp Web (task 17.8).
    const namedGuid = all<{ guid: string }>(
      "SELECT chat_guid guid FROM imessage_chats WHERE identifier='+14155551234'",
    )[0]!.guid;
    const named = () =>
      page.evaluate(
        async (guid) =>
          (await window.brief.chatConversations({ scope: { sources: ['imessage'], accountIds: [] } })).items.find(
            (row) => row.nativeConversationId === guid,
          ),
        namedGuid,
      );
    await expect.poll(async () => (await named())?.label, { timeout: 30000 }).toContain('Anna');
    const namedConversation = (await named())!;
    await route(page, conversationHref(namedConversation));
    await expect(page.locator('.chat-conversation-header h1')).toHaveText(namedConversation.label);
    await expect(
      page.getByTestId('chat-recent-list').getByRole('img', { name: 'Muted', exact: true }).first(),
    ).toBeVisible();
    // A message-count checkpoint does not imply that Slack's profile card has
    // reached its Contact. Wait for the exact current card and unique member
    // identity that the group label uses before asserting its derived name.
    const devContactFacts = () =>
      all<{ profile: number; cardAny: number; card: number; contact: number; holder: number; pending: number }>(
        `SELECT
          (SELECT count(*) FROM slack_profiles p JOIN source_records r ON r.id=p.record_id
            WHERE p.account_id=? AND p.user_id='U2DEV' AND r.state='live') profile,
          (SELECT count(*) FROM slack_profiles p JOIN source_records r ON r.id=p.record_id
            JOIN contact_source_cards card ON card.record_id=p.record_id AND card.source_revision=r.revision
            WHERE p.account_id=? AND p.user_id='U2DEV' AND r.state='live') cardAny,
          (SELECT count(*) FROM slack_profiles p JOIN source_records r ON r.id=p.record_id
            JOIN contact_source_cards card ON card.record_id=p.record_id AND card.source_revision=r.revision
            WHERE p.account_id=? AND p.user_id='U2DEV' AND r.state='live'
              AND card.projected_name='Dev Patel') card,
          (SELECT count(*) FROM slack_profiles p JOIN source_records r ON r.id=p.record_id
            JOIN contact_source_cards card ON card.record_id=p.record_id AND card.source_revision=r.revision
            JOIN contacts c ON c.id=card.contact_id AND c.display_name='Dev Patel'
            WHERE p.account_id=? AND p.user_id='U2DEV' AND r.state='live'
              AND card.projected_name='Dev Patel') contact,
          (SELECT count(*) FROM slack_profiles p JOIN slack_accounts a ON a.account_id=p.account_id
            JOIN source_records r ON r.id=p.record_id
            JOIN contact_source_cards card ON card.record_id=p.record_id AND card.source_revision=r.revision
            JOIN contacts c ON c.id=card.contact_id AND c.display_name='Dev Patel'
            JOIN contact_identity_holders h ON h.contact_id=c.id AND h.identity_kind='handle'
              AND h.identity_value=lower('slack:'||a.team_id||':'||p.user_id)
            WHERE p.account_id=? AND p.user_id='U2DEV' AND r.state='live'
              AND card.projected_name='Dev Patel'
              AND (SELECT count(*) FROM contact_identity_holders other
                WHERE other.identity_kind=h.identity_kind AND other.identity_value=h.identity_value)=1) holder,
          (SELECT count(*) FROM source_projection_work WHERE target_id='contacts') pending`,
        slack.accountId,
        slack.accountId,
        slack.accountId,
        slack.accountId,
        slack.accountId,
      )[0]!;
    try {
      await expect.poll(() => devContactFacts().holder, { timeout: 60000 }).toBe(1);
    } catch (error) {
      await info.attach('dev-contact-readiness-counts', {
        body: JSON.stringify(devContactFacts()),
        contentType: 'application/json',
      });
      throw error;
    }
    const currentGroup = () =>
      page.evaluate(async () =>
        (await window.brief.chatConversations({ scope: { sources: ['slack'], accountIds: [] } })).items.find(
          (c) => c.nativeConversationId === 'G1TRIO',
        ),
      );
    await expect.poll(async () => (await currentGroup())?.label, { timeout: 30000 }).toBe('Anna, Dev');
    const group = (await currentGroup())!;
    expect(group).toBeTruthy();
    expect(
      all<{ name: string }>("SELECT name FROM slack_conversations WHERE conversation_id='G1TRIO'")[0]!.name,
    ).toMatch(/^mpdm-/);
    expect(group.label).toMatch(/anna.*dev/i);
    expect(group.label).not.toMatch(/^(mpdm|mdmm)-/i);
    await expect(page.getByTestId('chat-recent-list').locator(`a[href="#${conversationHref(group)}"]`)).toContainText(
      group.label,
    );
    const groupRecord = all<{ id: string }>(
      "SELECT record_id id FROM slack_messages WHERE conversation_id='G1TRIO' ORDER BY ts DESC LIMIT 1",
    )[0]!.id;
    await page.evaluate((id) => window.brief.setRecordRead(id, false), groupRecord);
    // Inbox Unread names the group by the same verified member names (consolidate-inbox-filters).
    await route(page, '/inbox/unread?source=slack&mode=standard');
    await expect(page.getByTestId('inbox-row').filter({ hasText: group.label }).first()).toBeVisible();
    await route(page, conversationHref(group));
    await expect(page.locator('.chat-conversation-header h1')).toContainText(group.label);
    await page.getByRole('button', { name: 'Add favorite', exact: true }).click();
    await expect(
      page.getByTestId('chat-favorite-list').locator('a.chat-rail-row').filter({ hasText: group.label }),
    ).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-group-member-names.png') }); // Exercise keyboard removal with explicit readiness and focus during parallel captures.
    const removeGroupFavorite = page.getByRole('button', { name: 'Remove favorite', exact: true });
    // A pending favorite readback can briefly disable the optimistic button
    // after the rail entry appears. Retry only keyboard preparation within the
    // existing five-second budget; the actual Enter is still dispatched once.
    await expect(async () => {
      await expect(removeGroupFavorite).toBeEnabled({ timeout: 100 });
      await removeGroupFavorite.focus();
      await expect(removeGroupFavorite).toBeFocused({ timeout: 100 });
    }).toPass({ timeout: 5000 });
    await removeGroupFavorite.press('Enter');
    await expect(page.getByRole('button', { name: 'Add favorite', exact: true })).toBeVisible();
    await expect(
      page.getByTestId('chat-favorite-list').locator('a.chat-rail-row').filter({ hasText: group.label }),
    ).toHaveCount(0);
    await route(page, conversationHref(slack));
    await expect(page.getByTestId('chat-history')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load older', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Load older', exact: true }).click();
    // Opening loads 25 and Load older 25 more (CHAT_WINDOW_SIZE, speed-inbox-and-unread).
    await expect(page.locator('.chat-history__boundary').first()).toContainText('50 of');
    // The first mounted row may be partly clipped above the viewport after a prepend.
    // Choose a fully visible message before exercising its owned toolbar.
    let actionableRecord = '';
    await expect
      .poll(async () => {
        actionableRecord = await page.locator('.chat-history__list').evaluate((el) => {
          const viewport = el.getBoundingClientRect();
          return (
            [...el.querySelectorAll<HTMLElement>('[data-chat-record]')].find((row) => {
              const box = row.getBoundingClientRect();
              return box.top >= viewport.top + 12 && box.bottom <= viewport.bottom - 12;
            })?.dataset.chatRecord ?? ''
          );
        });
        return actionableRecord;
      })
      .not.toBe('');
    const actionableMessage = page.locator(`[data-chat-record="${actionableRecord}"]`);
    await actionableMessage.hover();
    await actionableMessage.getByRole('button', { name: 'Show more', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open record', exact: true }).click();
    await expect(page.getByTestId('content-body')).toBeVisible();
    await page
      .getByTestId('navigation-history')
      .getByRole('button', { name: `Back to ${slack.label} (${process.platform === 'win32' ? 'Alt+Left' : '⌘←'})` })
      .click();
    await expect(page.locator('.chat-history__boundary').first()).toContainText('50 of');
    await page.getByRole('button', { name: 'Add favorite', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove favorite', exact: true })).toBeVisible();
    const oldId = all<{ id: string }>(
      "SELECT record_id id FROM slack_messages WHERE conversation_id='C3ENG' AND thread_ts IS NULL ORDER BY ts LIMIT 1",
    )[0]!.id;
    await route(page, conversationHref(slack, oldId));
    await expect(page.locator(`[data-chat-record="${oldId}"]`)).toBeVisible({ timeout: 15000 });
    await expect(page.locator(`[data-chat-record="${oldId}"]`)).toBeFocused();
    const visibleRow = page.locator(`[data-chat-record="${oldId}"]`),
      unreadId = oldId;
    await visibleRow.hover();
    // Slack stars are Only in Brief: starring writes a local message star, sends nothing and keeps the favorite.
    const slackStar = visibleRow.getByRole('button', { name: 'Star', exact: true });
    await expect(slackStar).toBeEnabled();
    await expect(slackStar).toHaveAttribute('title', 'Star · Only in Brief');
    await slackStar.click();
    await expect(slackStar).toHaveAttribute('aria-pressed', 'true');
    await expect(slackStar).toHaveAttribute('title', 'Starred · Only in Brief');
    await expect
      .poll(() => all<{ sync: string }>('SELECT sync FROM message_stars WHERE record_id=?', oldId)[0]?.sync)
      .toBe('local');
    await expect(page.getByRole('button', { name: 'Remove favorite', exact: true })).toBeVisible();
    await slackStar.click();
    await expect(slackStar).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => all('SELECT 1 FROM message_stars WHERE record_id=?', oldId)).toHaveLength(0);
    await visibleRow.hover();
    await visibleRow.getByRole('button', { name: 'Mark unread', exact: true }).click();
    await expect
      .poll(() => all<{ read: number }>('SELECT read FROM record_read_state WHERE record_id=?', unreadId)[0]?.read)
      .toBe(0);
    await page.waitForTimeout(250);
    expect(all<{ read: number }>('SELECT read FROM record_read_state WHERE record_id=?', unreadId)[0]?.read).toBe(0);
    const thread = (
      await page.evaluate(
        (account) => window.brief.chatThreads({ scope: { sources: ['slack'], accountIds: [account] } }),
        slack.accountId,
      )
    ).items.find((t) => t.replies > 0)!;
    await route(page, conversationHref(thread.conversation, undefined, thread.parentId));
    await expect(page.getByTestId('chat-thread-history')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Reply message' })).toBeVisible();
    const reaction = page.locator('.chat-page .message-reaction-chip').first();
    await expect(reaction).toBeVisible();
    const blue = () =>
      reaction.evaluate((el) => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--brief-action-hover)';
        el.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      });
    await expect(reaction).toHaveCSS('border-top-color', await blue());
    await page.getByRole('textbox', { name: 'Reply message' }).fill('Durable native thread reply');
    await expect(
      page.getByRole('complementary', { name: 'Thread', exact: true }).locator('.chat-composer__status'),
    ).toContainText('Saved locally');
    const attemptsBeforeReply = n('SELECT count(*) n FROM slack_send_attempts');
    // A Slack reply that its Thread shows has no Reply: the Thread field already replies in that thread
    // (refine-dock-citations-and-inbox-controls D5, v1.87). The Thread keeps the canonical thread and the saved text.
    const latestReply = page.getByTestId('chat-thread-history').locator('[data-chat-record]').last();
    await latestReply.hover();
    const actionIcons = latestReply.locator('.chat-message-actions button .brief-icon');
    await expect.poll(() => actionIcons.count()).toBeGreaterThanOrEqual(3);
    expect(
      await actionIcons.evaluateAll((nodes) => new Set(nodes.map((node) => getComputedStyle(node).fontSize)).size),
    ).toBe(1);
    await expect(latestReply.getByRole('button', { name: 'Show more', exact: true })).toBeVisible();
    await expect(latestReply.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Reply message' })).toHaveText('Durable native thread reply');
    expect(new URL(page.url()).hash).toContain(`parent=${encodeURIComponent(thread.parentId)}`);
    expect(n('SELECT count(*) n FROM slack_send_attempts')).toBe(attemptsBeforeReply);
    const providerFollowBefore = n('SELECT count(*) n FROM slack_threads WHERE subscribed=1');
    // A discussion Threads lists offers Unfollow (WS-03 D3); Unfollow hides it, and Follow is an explicit Brief
    // choice that shows it again and survives relaunch. Neither writes Slack's subscription.
    await page.getByRole('button', { name: 'Unfollow', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Follow', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Follow', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Unfollow', exact: true })).toBeVisible();
    expect(n('SELECT count(*) n FROM slack_threads WHERE subscribed=1')).toBe(providerFollowBefore);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-thread-desktop.png') });
    expect(
      await page.getByRole('textbox', { name: 'Reply message' }).evaluate((el) => getComputedStyle(el).backgroundColor),
    ).toBe('rgb(255, 255, 255)');
    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'dark');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    expect(
      await page.getByRole('textbox', { name: 'Reply message' }).evaluate((el) => getComputedStyle(el).backgroundColor),
    ).not.toBe('rgb(255, 255, 255)');
    await expect(reaction).toHaveCSS('border-top-color', await blue());
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-thread-dark.png') });
    await page.evaluate(() => {
      localStorage.setItem('brief.appearance', 'light');
      window.dispatchEvent(new Event('brief:appearance-change'));
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.setViewportSize({ width: 390, height: 700 });
    await expect(page.getByTestId('chat-history')).toBeHidden();
    await expect(page.getByTestId('chat-thread-history')).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-thread-narrow.png') });
    await page.setViewportSize({ width: 1920, height: 882 });
    // Slack's writer takes no files: its composers offer no attach control (composer-controls). Files are staged in a
    // WhatsApp conversation instead.
    await expect(page.getByRole('textbox', { name: 'Reply message' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Attach files', exact: true })).toHaveCount(0);
    await route(page, conversationHref(wa));
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    await expect
      .poll(async () => (await page.getByTestId('chat-history').boundingBox())?.width ?? 0)
      .toBeGreaterThan(1000);
    const outgoing = page.getByTestId('chat-history').locator('.chat-message--outgoing').last();
    await outgoing.hover();
    const tools = outgoing.locator('.chat-message-actions');
    await expect(tools).toHaveCSS('opacity', '1');
    const bounds = (await tools.boundingBox())!;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(
      (await outgoing.locator('.chat-message__bubble').boundingBox())!.x,
    );
    await page.screenshot({ animations: 'disabled', path: info.outputPath('expanded-whatsapp.png') });
    const stagedSource = join(profile, 'chosen-original.txt');
    writeFileSync(stagedSource, 'Actual private draft bytes\n');
    await app!.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, stagedSource);
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    // A ready chip shows the file's short size, such as "27 B" (messaging-polish D8).
    await expect(page.locator('.chat-draft-files')).toContainText(/\d (?:B|KB|MB|GB)/, { timeout: 30000 });
    const staged = all<{ path: string }>("SELECT relative_path path FROM chat_draft_files WHERE state='ready'")[0]!
      .path;
    expect(readFileSync(join(profile, 'chat-draft-files', staged), 'utf8')).toBe('Actual private draft bytes\n');
    unlinkSync(stagedSource);
    await captureFinder(app!);
    await page.locator('.chat-draft-files').getByRole('button', { name: revealLabel, exact: true }).click();
    await expect.poll(async () => (await finderPaths(app!)).length).toBeGreaterThan(0);
    expect(readFileSync((await finderPaths(app!)).at(-1)!, 'utf8')).toBe('Actual private draft bytes\n');
    await app!.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    await page.getByRole('button', { name: 'Attach files', exact: true }).click();
    expect(n('SELECT count(*) n FROM chat_draft_files')).toBe(1);
    // A Slack thread draft may still hold a file staged before Slack's attach control went away: staged through main's
    // draft file request, so retention below still covers a Slack draft's file.
    const slackSource = join(profile, 'slack-thread-original.txt');
    writeFileSync(slackSource, 'Slack draft bytes\n');
    await app!.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, slackSource);
    const slackDraftId = all<{ id: string }>(
      "SELECT id FROM chat_drafts WHERE source='slack' AND body='Durable native thread reply'",
    )[0]!.id;
    await page.evaluate((id) => window.brief.addChatDraftFiles(id), slackDraftId);
    await expect
      .poll(
        () =>
          all<{ path: string }>(
            "SELECT relative_path path FROM chat_draft_files WHERE draft_id=? AND state='ready'",
            slackDraftId,
          ).length,
        { timeout: 30000 },
      )
      .toBe(1);
    const slackStaged = all<{ path: string }>(
      "SELECT relative_path path FROM chat_draft_files WHERE draft_id=? AND state='ready'",
      slackDraftId,
    )[0]!.path;
    unlinkSync(slackSource);
    await app!.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    expect(n('SELECT count(*) n FROM chat_draft_files')).toBe(2);
    // New chat uses only the local account directory and exact participant match.
    for (const source of (process.platform === 'win32'
      ? ['slack', 'whatsapp']
      : ['slack', 'whatsapp', 'imessage']) as ChatSource[]) {
      await route(page, '/chat/new');
      const account = catalog.items.find((c) => c.source === source)!.accountId;
      await page.getByLabel('Source account').selectOption(account);
      await page.getByRole('combobox', { name: 'Add recipients' }).fill(source === 'slack' ? 'Anna' : '1415555');
      await expect(page.locator('.chat-recipient-results [role="option"]').first()).toBeVisible();
      await page.screenshot({ animations: 'disabled', path: info.outputPath(`option-c-${source}-recipients.png`) });
      await page.locator('.chat-recipient-results [role="option"]').first().click();
      if (source === 'imessage')
        await page.getByRole('combobox', { name: 'Messages service' }).selectOption('imessage');
      await page
        .getByRole('button', { name: source === 'slack' ? 'Start local draft' : 'Continue', exact: true })
        .click();
      await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
      const attemptsBefore =
        source === 'slack'
          ? n('SELECT count(*) n FROM slack_send_attempts')
          : source === 'whatsapp'
            ? n('SELECT count(*) n FROM whatsapp_send_batches')
            : n('SELECT count(*) n FROM imessage_send_batches');
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`Prepared ${source} message`);
      await expect(page.locator('.chat-composer__status')).toContainText('Saved locally');
      const outgoingBefore = n(`SELECT count(*) n FROM ${source}_messages WHERE direction='outgoing'`);
      if (source === 'slack') {
        await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
        expect(n('SELECT count(*) n FROM slack_send_attempts')).toBe(attemptsBefore);
      } else if (source === 'whatsapp') {
        await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
        expect(n('SELECT count(*) n FROM whatsapp_send_batches')).toBe(attemptsBefore);
      } else {
        await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
        expect(n('SELECT count(*) n FROM imessage_send_batches')).toBe(attemptsBefore);
      }
      expect(n(`SELECT count(*) n FROM ${source}_messages WHERE direction='outgoing'`)).toBe(outgoingBefore);
      await page.screenshot({ animations: 'disabled', path: info.outputPath(`option-c-${source}-local-draft.png`) });
    }
    const quoted = all<{ id: string; chat: string }>(
      'SELECT record_id id,chat_jid chat FROM whatsapp_messages WHERE quoted_message_id IS NOT NULL LIMIT 1',
    )[0]!;
    await route(page, conversationHref({ ...wa, nativeConversationId: quoted.chat }, quoted.id));
    await expect(page.locator(`[data-chat-record="${quoted.id}"] blockquote button`)).toBeVisible();
    await expect(page.locator(`[data-chat-record="${quoted.id}"] .reader-discussion`)).toHaveCount(0);
    // A person card opens after the pointer rests on a name and closes when it leaves. Playwright's pointer does not
    // move by itself, so move it off every name first: an open card must not cover the quote.
    await page.mouse.move(0, 0);
    await expect(page.locator('.contact-profile-card')).toHaveCount(0);
    await page.locator(`[data-chat-record="${quoted.id}"] blockquote button`).click();
    await expect.poll(() => page.evaluate(() => location.hash)).not.toContain(encodeURIComponent(quoted.id));
    const replied = all<{ id: string; chat: string; parent: string }>(
      'SELECT record_id id,chat_guid chat,reply_to_guid parent FROM imessage_messages WHERE reply_to_guid IS NOT NULL LIMIT 1',
    )[0]!;
    const original = all<{ id: string }>(
      'SELECT record_id id FROM imessage_messages WHERE guid=? LIMIT 1',
      replied.parent,
    )[0]!;
    await route(page, conversationHref({ ...imsg, nativeConversationId: replied.chat }, original.id));
    const disclosure = page.locator(`[data-chat-record="${original.id}"] .reader-discussion > button`);
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await disclosure.click();
    await expect(page.getByRole('region', { name: 'Held discussion' })).toBeVisible();
    await disclosure.click();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await route(page, conversationHref({ ...imsg, nativeConversationId: replied.chat }, replied.id, replied.parent));
    await expect(page.getByTestId('chat-thread-history')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Reply message' })).toBeVisible();
    for (const [conversation, parent] of [
      [slack, '1000000000.000001'],
      [imsg, 'NOT-IMPORTED-ROOT'],
    ] as const) {
      await route(page, conversationHref(conversation, undefined, parent));
      await expect(page.locator('.chat-missing-context')).toContainText('outside the imported history');
    }
    // Threads, and Drafts & Sent, are Inbox views under the Sources choice (consolidate-inbox-filters,
    // streamline-inbox-controls).
    await route(page, '/inbox/threads');
    // Check all connections can show its tooltip over All sources when the popover opens.
    const allSources = async () => {
      const panel = await openInboxSources(page);
      await panel.getByRole('button', { name: /^All sources/ }).press('Enter');
    };
    await allSources();
    await expect(page.locator('.chat-list-card').first()).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-threads-desktop.png') });
    await chooseInboxSource(page, /^WhatsApp/);
    await expect(page.getByText('WhatsApp replies are quotes. Read them within the conversation.')).toBeVisible();
    await allSources();
    await route(page, '/inbox/drafts');
    const outbox = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row');
    await expect(outbox.filter({ hasText: 'Durable native thread reply' })).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-drafts-desktop.png') });
    await page.getByTestId('outbox-tab-sent').click();
    await expect(page).toHaveURL(/#\/inbox\/sent/);
    // The place is in the sender card's header, not on the row (compact-inbox-density-and-controls D1).
    await expect((await openSenderCard(page, outbox.first())).getByTestId('inbox-sender-card-head')).toHaveText(
      / · Sent$/,
    );
    await closeSenderCard(page);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-sent-desktop.png') });
    await outbox.first().click();
    await expect(page.getByTestId('inbox-chat-history').or(page.getByTestId('inbox-thread-history'))).toBeVisible();
    const contactId = all<{ id: string }>('SELECT id FROM contacts ORDER BY id LIMIT 1')[0]!.id;
    await route(page, '/contact/' + encodeURIComponent(contactId));
    await page.getByRole('button', { name: 'Add favorite', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove favorite', exact: true })).toBeVisible();
    await route(page, '/search?q=fixture');
    await expect(page.locator('.top-bar .search-bar__input')).toHaveValue('fixture');
    const searchFavorite = page.locator('.search-page__tabs-row').getByTestId('favorite-toggle');
    await expect(searchFavorite).toHaveAccessibleName('Add favorite');
    await searchFavorite.click();
    try {
      await expect(searchFavorite).toHaveAccessibleName('Remove favorite');
      await expect(searchFavorite).toBeVisible();
    } catch (error) {
      await info.attach('search-favorite-failure', {
        body: JSON.stringify({
          state: await page.evaluate(() => window.brief.chatFavoriteState({ kind: 'search', query: 'fixture' })),
          rows: all('SELECT * FROM chat_favorites'),
        }),
        contentType: 'application/json',
      });
      throw error;
    }
    await route(page, '/chat/favorites');
    await expect(page.locator('.chat-page-content .chat-list-card')).toHaveCount(4);
    await expect(
      page
        .locator('.chat-page-content .chat-list-card')
        .filter({ hasText: 'Provider favorite' })
        .getByRole('button', { name: 'Remove favorite', exact: true }),
    ).toHaveCount(1);
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-favorites-desktop.png') });
    await page.locator('.chat-page-content a[href*="/search?q=fixture"]').click();
    await expect(page.locator('.top-bar .search-bar__input')).toHaveValue('fixture');
    expect(await page.evaluate(() => location.hash)).toBe('#/search?q=fixture');
    // Chat shares the actual media decoder and trusted save chooser, including native PDF isolation.
    for (const [source, name, mime] of [
      ['slack', 'clip.avi', 'video/x-msvideo'],
      ['whatsapp', 'tone.mp3', 'audio/mpeg'],
      ['imessage', 'photo.heic', 'image/heic'],
    ] as const) {
      await route(page, '/inbox/unread?mode=standard');
      await expect(page.getByTestId('content-media')).toHaveCount(0);
      await expect
        .poll(
          () => {
            try {
              return acquiredMediaRecord(profile, source).id;
            } catch {
              return '';
            }
          },
          { timeout: 30000 },
        )
        .not.toBe('');
      const record = acquiredMediaRecord(profile, source);
      publishMediaFixture(profile, source, record, 'formats/' + name, mime);
      const target = await page.evaluate((id) => window.brief.chatRecordTarget(id), record.id);
      expect(target).not.toBeNull();
      await route(page, conversationHref(target!.conversation, record.id, target!.parentId ?? undefined));
      const row = page.locator(`[data-chat-record="${record.id}"]`);
      await expect(row.getByTestId('content-media')).toBeVisible();
      expect(
        await row
          .locator('.content-inspector__attachments li')
          .first()
          .evaluate((el) => getComputedStyle(el).backgroundColor),
      ).toBe('rgba(0, 0, 0, 0)');
      // A chat row shows a compact media strip; its Preview opens the shared viewer (message-attachment-previews, v1.102).
      await row
        .getByTestId('content-media')
        .getByRole('button', { name: `Preview ${name}`, exact: true })
        .click();
      if (source === 'slack') {
        const video = row.locator('.yarl__slide_current video');
        await expect(video).toBeVisible({ timeout: 30000 });
        await expect
          .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 30000 })
          .toBeGreaterThanOrEqual(1);
        expect(await video.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true);
      } else if (source === 'whatsapp') {
        const audio = row.locator('audio');
        await expect(row.locator('.plyr__controls')).toBeVisible();
        await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.readyState)).toBeGreaterThanOrEqual(1);
        expect(await audio.evaluate((a: HTMLAudioElement) => a.paused)).toBe(true);
      } else
        await expect
          .poll(
            () =>
              page
                .getByTestId('pane-media-preview')
                .locator('.yarl__slide_current img')
                .evaluate((i: HTMLImageElement) => i.naturalWidth),
            {
              timeout: 30000,
            },
          )
          .toBe(128);
      const destination = join(profile, `export-${source}`);
      await app!.evaluate(({ dialog }, file) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
      }, destination);
      if (source === 'imessage') {
        await page.getByTestId('pane-media-preview').getByRole('button', { name: 'File actions' }).click();
        await page.getByRole('menuitem', { name: 'Save a copy', exact: true }).click();
      } else await row.getByRole('button', { name: 'Save a copy', exact: true }).first().click();
      await expect.poll(() => existsSync(destination)).toBe(true);
      expect(readFileSync(destination)).toEqual(readFileSync(join(profile, 'source-files', source, record.path)));
      await page.screenshot({ animations: 'disabled', path: info.outputPath(`option-c-${source}-media.png`) });
    }
    await route(page, '/inbox/unread?mode=standard');
    await expect(page.getByTestId('content-media')).toHaveCount(0);
    const imedia = acquiredMediaRecord(profile, 'imessage');
    publishMediaFixture(profile, 'imessage', imedia, 'formats/document.pdf', 'application/pdf');
    const pdfTarget = await page.evaluate((id) => window.brief.chatRecordTarget(id), imedia.id);
    await route(page, conversationHref(pdfTarget!.conversation, imedia.id));
    const pdfWindow = page.context().waitForEvent('page');
    await page.getByRole('button', { name: 'View PDF: document.pdf' }).click();
    const pdf = await pdfWindow;
    await pdf.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.numPages === 2, null, { timeout: 30000 });
    await expect(pdf.locator('#downloadButton')).toBeHidden();
    await route(page, '/inbox/unread?mode=standard');
    await expect.poll(() => page.context().pages().length).toBe(1);
    const providerReadBefore = all<{ id: string; last_read: string | null }>(
      'SELECT conversation_id id,last_read FROM slack_conversations ORDER BY conversation_id',
    );
    // Choosing a chat row marks its conversation read in Brief, then Mark all read takes the rest of the choice.
    await page.getByTestId('inbox-row').first().click();
    await expect
      .poll(async () => {
        const jobs = await page.evaluate(() => window.brief.chatReadJobs());
        return jobs.some((j) => j.state === 'complete');
      })
      .toBe(true);
    // The first row is Anna Lopez's WhatsApp chat, the newest held message (the removed Slack helper corpus put a Slack
    // thread reply first, whose Thread hid the reader's Close until its Back).
    await page.getByTestId('inbox-close-reader').click();
    await page.getByTestId('inbox-mark-all-read').getByRole('button', { name: 'Mark all read', exact: true }).click();
    await expect(
      page.getByText(
        'No unread messages in Inbox for this selection. Unread messages outside Inbox stay in their conversations.',
      ),
    ).toBeVisible({
      timeout: 30000,
    });
    expect(
      all<{ id: string; last_read: string | null }>(
        'SELECT conversation_id id,last_read FROM slack_conversations ORDER BY conversation_id',
      ),
    ).toEqual(providerReadBefore);
    await page.getByRole('button', { name: 'Assistant', exact: true }).click();
    await expect(page.getByRole('complementary', { name: 'Assistant' })).toBeVisible();
    await page.screenshot({ animations: 'disabled', path: info.outputPath('option-c-brief-desktop.png') });
    await expect(page.getByRole('combobox', { name: 'Search', exact: true })).toBeVisible();
    await app!.close();
    page = await launch();
    expect(
      (
        await page.evaluate((ref) => window.brief.chatDiscussionState(ref), {
          source: thread.source,
          accountId: thread.accountId,
          nativeConversationId: thread.nativeConversationId,
          parentId: thread.parentId,
        })
      ).followed,
    ).toBe(true);
    expect(
      n(
        "SELECT count(*) n FROM chat_follow_overrides WHERE source='slack' AND conversation_id=? AND parent_id=? AND followed=1",
        thread.nativeConversationId,
        thread.parentId,
      ),
    ).toBe(1);
    // A local draft resumes in the Inbox reader, from Drafts & Sent.
    await route(page, '/inbox/drafts');
    const drafts = page.getByTestId('inbox-outbox-list').getByTestId('inbox-row'),
      localDraft = page.getByTestId('inbox-local-draft');
    await drafts.filter({ hasText: 'Durable native thread reply' }).click();
    await expect(localDraft.getByRole('textbox', { name: 'Reply message' })).toHaveText('Durable native thread reply');
    // The Slack draft keeps its file across the relaunch, and so does the WhatsApp draft.
    await expect(localDraft.locator('.chat-draft-files')).toContainText('slack-thread-original.txt');
    expect(existsSync(join(profile, 'chat-draft-files', slackStaged))).toBe(true);
    expect(
      n(
        "SELECT count(*) n FROM chat_draft_files f JOIN chat_drafts d ON d.id=f.draft_id WHERE d.source='whatsapp' AND f.filename='chosen-original.txt'",
      ),
    ).toBe(1);
    expect(existsSync(join(profile, 'chat-draft-files', staged))).toBe(true);
    await route(page, '/chat/favorites');
    await expect(page.locator('.chat-page-content .chat-list-card')).toHaveCount(4);
    await page
      .locator('.chat-page-content .chat-list-card')
      .filter({ has: page.locator('a[href*="/search?q=fixture"]') })
      .getByRole('button', { name: 'Remove favorite', exact: true })
      .click();
    await expect(page.locator('.chat-page-content .chat-list-card')).toHaveCount(3);
    // Explicit Discard lives in the local draft editor (consolidate-inbox-filters), behind a confirmation.
    await route(page, '/inbox/drafts');
    const discard = drafts.filter({ hasText: discardedMessage });
    await discard.click();
    await localDraft.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByRole('button', { name: 'Keep draft', exact: true }).click();
    await expect(localDraft.getByRole('button', { name: 'Discard', exact: true })).toBeFocused();
    await expect(discard).toBeVisible();
    await localDraft.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
    await expect(localDraft.getByText('This local draft was discarded.')).toBeVisible();
    await expect(discard).toHaveCount(0);
    // Retention owns only this source account; app-wide favorites and saved Ask retain their own lifecycle.
    await page.evaluate(
      (accountId) => window.brief.disconnectConnector('slack', { accountId, retention: 'keep' }),
      slack.accountId,
    );
    await route(page, '/inbox/drafts');
    await expect(drafts.filter({ hasText: 'Durable native thread reply' })).toBeVisible();
    expect(existsSync(join(profile, 'chat-draft-files', slackStaged))).toBe(true);
    // A retained workspace and a live second workspace can hold identical native IDs/names: the fixture workspace
    // Other gets an #eng with the same id.
    await connectSlackFixtureWith(
      app as ElectronApplication,
      page,
      profile,
      () => addSlackConversation(app!, SLACK_OTHER.team, engCorpus(Number(anchor), 10, SLACK_OTHER.user)),
      SLACK_OTHER,
    );
    await chooseSlackConversations(page, slackAccountId(profile, SLACK_OTHER), ['C3ENG']);
    await expect.poll(() => n('SELECT count(DISTINCT account_id) n FROM slack_messages'), { timeout: 60000 }).toBe(2);
    const both = await page.evaluate(() =>
      window.brief.chatConversations({
        scope: { sources: ['slack'], accountIds: [] },
        kinds: ['channel', 'private'],
        order: 'alphabetical',
      }),
    );
    const identical = both.items.filter((item) => item.nativeConversationId === 'C3ENG');
    expect(identical).toHaveLength(2);
    expect(new Set(identical.map((item) => item.accountId)).size).toBe(2);
    expect(identical[0]!.label).toBe(identical[1]!.label);
    expect(n('SELECT count(*) n FROM chat_messages')).toBe(0);
    await page.evaluate((accountId) => window.brief.deleteSourceData('slack', { accountId }), slack.accountId);
    await expect.poll(() => n('SELECT count(*) n FROM chat_drafts WHERE account_id=?', slack.accountId)).toBe(0);
    expect(existsSync(join(profile, 'chat-draft-files', slackStaged))).toBe(false);
    // Deleting the Slack account's data leaves the WhatsApp draft and its staged file.
    expect(existsSync(join(profile, 'chat-draft-files', staged))).toBe(true);
    expect(n('SELECT count(*) n FROM chat_drafts WHERE source IN (?,?)', 'whatsapp', 'imessage')).toBeGreaterThan(0);
    await route(page, '/chat/favorites');
    await expect(page.getByRole('heading', { name: 'Favorites', exact: true, level: 1 })).toBeVisible();
  } catch (error) {
    const page = lastPage;
    if (page && !page.isClosed()) {
      await info.attach('chat-dom-at-failure', {
        body: await page.locator('body').innerText(),
        contentType: 'text/plain',
      });
      await page.screenshot({ animations: 'disabled', path: info.outputPath('chat-before-close.png') });
    }
    throw error;
  } finally {
    await info.attach('chat-fixture-main-log', { body: logs.join('').slice(-12000), contentType: 'text/plain' });
    await app?.close();
    ownedProfile.cleanup();
  }
});

// speed-inbox-and-unread D2, consolidate-inbox-filters: the Chat rail's Unread shortcut became the sidebar's Inbox
// Unread filter; with chat sources only, page 1 is drawn from the window's warm store for the saved source choice.
test('Inbox Unread opens warm from the sidebar with chat sources', async ({}, info) => {
  test.setTimeout(180000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  const originals = join(profile, 'Attachments');
  cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
  if (process.platform === 'win32')
    await seedRetainedAppleFixtures(profile, {
      imessage: true,
      contacts: true,
      attachmentsRoot: originals,
      now: Number(anchor),
    });
  let app: FixtureApplication | undefined;
  try {
    app =
      process.platform === 'win32'
        ? await launchServices(profile, fixtureEnv(profile, originals))
        : await electron.launch({ args: ['.', '--user-data-dir=' + profile], env: fixtureEnv(profile, originals) });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 882 });
    // Apple Contacts needs the iCloud sign-in since task 17.10; this test reads iMessage only.
    if (process.platform === 'darwin') await page.evaluate(() => window.brief.connectConnector('imessage'));
    else
      for (const source of ['imessage', 'apple-contacts'] as const)
        await expect(page.evaluate((id) => window.brief.connectConnector(id), source)).rejects.toThrow(
          'source-platform-unsupported',
        );
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.brief.inspectionSummaries())).find(
            (s) => s.source === 'imessage' && s.accountId,
          )?.count ?? 0,
        { timeout: 60000 },
      )
      .toBeGreaterThan(10);
    const inboxLink = page.locator('a.sidebar__inbox-link'),
      groups = page.getByTestId('inbox-row');
    // Unread opens from the Filters row (move-unread-starred-to-filters); its address opens the same list.
    const openUnread = () =>
      page.evaluate(() => {
        location.hash = '/inbox/unread?mode=standard';
      });
    // First load: Unread reads normally. Since v1.103 Prioritized holds only active priorities; the flat Unread list
    // this test reads is Standard, and its address names the mode.
    await inboxLink.click();
    await openInboxFilter(page, 'Unread');
    await page.getByRole('tab', { name: 'Standard', exact: true }).click();
    await expect(inboxLink).toHaveAttribute('aria-current', 'page');
    await expect(groups.first()).toBeVisible({ timeout: 10000 });
    // A committed change to an account drops its prepared pages (they re-read after it), so the warm check waits
    // until the fixture import has announced nothing for 3 s.
    await page.evaluate(() => {
      const w = window as unknown as { __lastSourceChange: number };
      w.__lastSourceChange = Date.now();
      window.brief.onSourceDataChanged(() => {
        w.__lastSourceChange = Date.now();
      });
    });
    await expect
      .poll(
        () =>
          page.evaluate(() => Date.now() - (window as unknown as { __lastSourceChange: number }).__lastSourceChange),
        { timeout: 90000, intervals: [1000] },
      )
      .toBeGreaterThan(3000);
    // Window focus is one of the warm store's re-read triggers; the re-read runs 1 s after the last trigger and
    // 2 s leaves it time to answer, so page 1 is prepared after the import settled.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(2000);
    await page.locator('.sidebar__nav a[href="#/"]').click();
    await expect(page).toHaveURL(/#\/$/);
    // Inbox reads are held in main from here, so the page drawn comes from the warm store.
    // (A wall-clock bound cannot tell: the fixture's read answers well inside 300 ms either way.)
    const held = await holdRequest(app, 'brief:listInboxConversations');
    await openUnread();
    await expect(page).toHaveURL(/#\/inbox\/unread/);
    await expect(
      page.getByTestId('inbox-list-title-line').getByRole('heading', { name: 'Inbox', exact: true }),
    ).toBeVisible();
    await expect(inboxLink).toHaveAttribute('aria-current', 'page');
    await expect(groups.first()).toBeVisible();
    const shown = await groups.count();
    // The quiet refresh of page 1 was asked for, and has not answered yet.
    const heldReads = await held.calls();
    expect(heldReads).toBeGreaterThan(0);
    await held.release();
    await expect(groups.first()).toBeVisible();
    await info.attach('warm-chat-unread', {
      body: JSON.stringify({ groups: shown, heldReads }),
      contentType: 'application/json',
    });
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});

// complete-uat-ws03-chat-threads-stars D2 (REV-19): Favorites keeps a conversation whatever its newest message's age,
// without Show more. `imsgNow` moves the iMessage fixture corpus back in time. A favorite with no imported history is
// Slack's catalog-only Catalog01 (slack-catalog-naming.spec.ts): Brief holds no iMessage chat without a message, so
// `empty@` cannot be a favorite (`chat-conversation-missing`).
async function favoriteListed(
  identifier: string,
  imsgNow: number,
  info: import('@playwright/test').TestInfo,
): Promise<{ newest: number | null; label: string | undefined; available: boolean | undefined }> {
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  const originals = join(profile, 'Attachments');
  let app: FixtureApplication | undefined;
  const one = <T>(sql: string, ...args: unknown[]): T | undefined => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T | undefined;
    } finally {
      db.close();
    }
  };
  try {
    cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
    if (process.platform === 'win32')
      await seedRetainedAppleFixtures(profile, { imessage: true, attachmentsRoot: originals, now: imsgNow });
    const env = { ...fixtureEnv(profile, originals), IMSG_STUB_NOW: String(imsgNow) };
    app =
      process.platform === 'win32'
        ? await launchServices(profile, env)
        : await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 882 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    if (process.platform !== 'win32') await page.evaluate(() => window.brief.connectConnector('imessage'));
    await expect
      .poll(() => one<{ n: number }>('SELECT count(*) n FROM imessage_messages')?.n ?? 0, { timeout: 60000 })
      .toBeGreaterThan(10);
    const accountId = one<{ id: string }>('SELECT account_id id FROM imessage_chats LIMIT 1')!.id,
      guid = `iMessage;-;${identifier}`;
    const newest =
      one<{ at: number | null }>('SELECT max(timestamp) at FROM imessage_messages WHERE chat_guid=?', guid)?.at ?? null;
    await page.evaluate(
      ({ accountId, guid }) =>
        window.brief.setChatFavorite(
          { kind: 'conversation', conversation: { source: 'imessage', accountId, nativeConversationId: guid } },
          true,
        ),
      { accountId, guid },
    );
    const favorite = (
      await page.evaluate(() => window.brief.chatFavorites({ scope: { sources: ['imessage'], accountIds: [] } }))
    ).items.find((f) => f.target.kind === 'conversation' && f.target.conversation.nativeConversationId === guid);

    const favorites = page.getByRole('region', { name: 'Favorites', exact: true });
    await expect(favorites.getByTestId('chat-favorite-list').locator('a.chat-rail-row')).toHaveCount(1, {
      timeout: 30000,
    });
    await expect(favorites.getByTestId('chat-favorite-list')).toContainText(favorite?.label ?? 'missing');
    await expect(favorites.getByRole('button', { name: 'Show more favorites', exact: true })).toHaveCount(0);
    await expect(favorites.getByRole('button', { name: 'Show fewer favorites', exact: true })).toHaveCount(0);
    const result = { newest, label: favorite?.label, available: favorite?.available };
    await info.attach(`favorite-${identifier}`, { body: JSON.stringify(result), contentType: 'application/json' });
    return result;
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
}

const DAY = 86_400_000;

test('an iMessage favorite whose newest held message is 300 days old is listed', async ({}, info) => {
  test.setTimeout(180000);
  // The fixture's 800-day-old `old@` message is outside every allowed import window (730 days at most), so the
  // corpus moves back 300 days instead: every held message is then older than the retired six-month cutoff.
  const result = await favoriteListed('alice@example.com', Number(anchor) - 300 * DAY, info);
  expect(result.newest).not.toBeNull();
  expect(result.newest!).toBeLessThan(Date.now() - 299 * DAY);
  expect(result).toMatchObject({ label: 'alice@example.com', available: true });
});

// fix-chat-hidden-accounts: Chat saves the accounts the user hid. The source selector and the account checkboxes on
// the Chat sources page always agree: clearing the last shown account of a source deselects the source, and selecting
// the source again shows its accounts. One iMessage fixture account on an owned temporary profile.
test('clearing the last shown account deselects its source, and selecting the source shows it again', async () => {
  test.setTimeout(180000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  const originals = join(profile, 'Attachments');
  let app: FixtureApplication | undefined;
  const one = <T>(sql: string): T | undefined => {
    const db = new Database(join(profile, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get() as T | undefined;
    } finally {
      db.close();
    }
  };
  try {
    cpSync(resolve('seeds/imsg-fixture/attachments'), originals, { recursive: true });
    if (process.platform === 'win32')
      await seedRetainedAppleFixtures(profile, { imessage: true, attachmentsRoot: originals, now: Number(anchor) });
    const env = fixtureEnv(profile, originals);
    app =
      process.platform === 'win32'
        ? await launchServices(profile, env)
        : await electron.launch({ args: ['.', `--user-data-dir=${profile}`], env });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1920, height: 882 });
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    if (process.platform !== 'win32') await page.evaluate(() => window.brief.connectConnector('imessage'));
    await expect
      .poll(() => one<{ n: number }>('SELECT count(*) n FROM imessage_messages')?.n ?? 0, { timeout: 60000 })
      .toBeGreaterThan(10);

    const directs = page.getByTestId('chat-recent-list');
    await expect(directs.locator('a.chat-rail-row').first()).toBeVisible({ timeout: 30000 });

    await page
      .locator('aside.sidebar')
      .getByTestId('people-list')
      .getByRole('button', { name: 'Manage sources' })
      .click();
    await page.getByRole('menuitem', { name: 'Accounts and imports', exact: true }).click();
    const account = page.locator('.chat-account-choice input[type=checkbox]');
    await expect(account).toHaveCount(1);
    await expect(account).toBeChecked();
    await account.click();
    await expect(account).not.toBeChecked();
    await expect
      .poll(() => page.evaluate(() => window.brief.chatNavigation()))
      .toMatchObject({ sources: ['slack', 'teams', 'whatsapp'], accountIds: [], hiddenAccountIds: [] });
    await expect(directs.locator('a.chat-rail-row')).toHaveCount(0);

    await page.locator('.chat-page-header').getByRole('button', { name: 'Manage sources', exact: true }).click();
    await page.getByRole('menuitemcheckbox', { name: 'iMessage' }).click();
    await page.keyboard.press('Escape');
    await expect(account).toBeChecked();
    await expect
      .poll(() => page.evaluate(() => window.brief.chatNavigation()))
      .toMatchObject({ sources: ['slack', 'teams', 'whatsapp', 'imessage'], accountIds: [], hiddenAccountIds: [] });
    await expect(directs.locator('a.chat-rail-row').first()).toBeVisible({ timeout: 30000 });
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});
