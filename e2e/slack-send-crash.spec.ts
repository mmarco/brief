/**
 * Slack send recovery on the browser path with fixture pages (add-browser-session-sources task 17.5). The fixture
 * Slack web client answers the next post as the test sets it (`setPostOutcome`): `lost` applies the post and answers
 * nothing, `lost-hidden` also keeps it out of every read, `ratelimited` answers 429. The spec counts the posts that
 * reached the fixture. The fixture keeps its Slack state in main's memory: after a relaunch it holds no earlier post
 * and no signed-in workspace.
 */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { conversationHref } from '../src/shared/web/chat';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';
import {
  SLACK_ACME,
  SLACK_OTHER,
  chooseSlackConversations,
  connectSlackFixture,
  slackFixture,
  launchSlackFixture,
  slackAccountId,
  slackKeyOf,
  type SlackFixtureWho,
} from './helpers/slackBrowserFixture';

const CHECK_MS = 120_000;
const KEY = slackKeyOf(SLACK_ACME);

function query<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

/** The posts that reached the fixture Slack of `team` in this launch. */
const postCount = async (app: ElectronApplication, team = 'T0001'): Promise<number> =>
  (await slackFixture(app).posts(team)).length;

const setPostOutcome = (app: ElectronApplication, outcome: 'lost' | 'lost-hidden' | 'ratelimited'): Promise<void> =>
  slackFixture(app).setPostOutcome(outcome);

/** Connects `who` with no channel chosen and waits for its first import. Returns the account id. */
async function signIn(
  app: ElectronApplication,
  page: Page,
  profile: string,
  who: SlackFixtureWho = SLACK_ACME,
): Promise<string> {
  await connectSlackFixture(app, page, profile, who);
  const id = slackAccountId(profile, who);
  await chooseSlackConversations(page, id, []);
  await expect
    .poll(
      () =>
        query<{ id: string }>(
          profile,
          'SELECT account_id id FROM slack_accounts WHERE account_id=? AND first_import_done_at IS NOT NULL',
          id,
        ).length,
      { timeout: CHECK_MS },
    )
    .toBe(1);
  return id;
}

async function openDm(page: Page, accountId: string, nativeConversationId = 'D1001'): Promise<void> {
  await page.evaluate(
    (href) => {
      location.hash = href;
    },
    conversationHref({ source: 'slack', accountId, nativeConversationId }),
  );
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
}

async function send(page: Page, body: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(body);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

interface AttemptRow {
  id: string;
  account_id: string;
  draft_id: string;
  state: string;
  error: string | null;
  retry_after: number | null;
  client_message_id: string;
  receipt_json: string | null;
  provider_message_json: string | null;
}
function attempts(profile: string, body: string): AttemptRow[] {
  return query<AttemptRow>(
    profile,
    'SELECT id,account_id,draft_id,state,error,retry_after,client_message_id,receipt_json,provider_message_json FROM slack_send_attempts WHERE body=? ORDER BY created_at,id',
    body,
  );
}
function authorizations(profile: string, attemptId: string): Array<{ state: string; dispatched_at: number | null }> {
  return query(
    profile,
    'SELECT state,dispatched_at FROM slack_send_authorizations WHERE attempt_id=? ORDER BY ordinal',
    attemptId,
  );
}

/** The send in the conversation, shown at its place with its state under it until the import (messaging-polish D4). */
const pendingSend = (page: Page, body: string) =>
  page.getByTestId('chat-history').locator('[data-chat-send]').filter({ hasText: body });

/** Clicks a delivery action under the send in the conversation and waits until its controls are enabled again. */
async function deliveryAction(page: Page, body: string, name: string): Promise<void> {
  const button = pendingSend(page, body).getByRole('button', { name, exact: true });
  await button.click();
  await expect
    .poll(async () => (await button.count()) === 0 || (await button.isEnabled()), { timeout: 60_000 })
    .toBe(true);
}

/** The same explicit action through the window's bridge, awaited to its settled result (or refusal code). */
async function bridgeAction(
  page: Page,
  action: { action: 'check'; attemptId: string } | { action: 'retry'; attemptId: string; requestId: string },
): Promise<string> {
  return page.evaluate(
    (request) =>
      window.brief.slackSendAction(request).then(
        (attempt) => attempt.state,
        (error: unknown) => `refused:${error instanceof Error ? error.message : String(error)}`,
      ),
    action,
  );
}

/**
 * SIGKILL the verified owned main process and await its settlement, then end the processes that the killed main left
 * on this owned profile (its Brief-owned Chrome), and only those.
 */
async function crash(app: ElectronApplication, profile: string): Promise<void> {
  const child = app.process();
  const target = await app.evaluate(({ app: electronApp }) => ({
    pid: process.pid,
    profile: electronApp.getPath('userData'),
  }));
  expect(realpathSync(target.profile)).toBe(realpathSync(profile));
  if (process.platform !== 'win32') expect(child.pid).toBe(target.pid);
  const stopped = new Promise<void>((resolve) => child.once('close', () => resolve()));
  if (process.platform === 'win32')
    await app.evaluate(() => process.kill(process.pid, 'SIGKILL')).catch(() => undefined);
  else child.kill('SIGKILL');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      stopped,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error('Owned crashed app has not settled')), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  if (process.platform === 'win32') return;
  const roots = [profile, realpathSync(profile)];
  const owned = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => !!match)
    .filter(([, , command]) => roots.some((root) => command!.includes(root)))
    .map(([, pid]) => Number(pid));
  for (const pid of owned) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

test('a lost Slack acknowledgement survives process interruption and recovery never reposts', async () => {
  test.setTimeout(420_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launchSlackFixture(profile);
    app = first.app;
    const accountId = await signIn(app, first.page, profile);
    await openDm(first.page, accountId);
    await setPostOutcome(app, 'lost-hidden');
    await send(first.page, 'E2E lost acknowledgement');
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(() => attempts(profile, 'E2E lost acknowledgement')[0]?.state, { timeout: CHECK_MS })
      .toBe('uncertain');
    await crash(app, profile);
    app = undefined;

    // Boot sends nothing: the attempt stays uncertain, and no post reaches Slack.
    const second = await launchSlackFixture(profile);
    app = second.app;
    await openDm(second.page, accountId);
    const history = pendingSend(second.page, 'E2E lost acknowledgement');
    await expect(history).toContainText('Not confirmed by Slack');
    expect(await postCount(app)).toBe(0);
    expect(attempts(profile, 'E2E lost acknowledgement')[0]?.state).toBe('uncertain');

    // Sign in again; Check finds no such message: still uncertain, nothing posts.
    await connectSlackFixture(app, second.page, profile, SLACK_ACME, { accountKey: KEY });
    await openDm(second.page, accountId);
    await deliveryAction(second.page, 'E2E lost acknowledgement', 'Check delivery');
    await expect(history).toContainText('Not confirmed by Slack');
    expect(await postCount(app)).toBe(0);
    expect(attempts(profile, 'E2E lost acknowledgement')[0]?.state).toBe('uncertain');

    // Send again only after the user confirms the duplicate risk, once.
    await history.getByRole('button', { name: 'Send again…' }).click();
    const risk = second.page.getByRole('alertdialog', { name: 'Confirm duplicate risk' });
    // The confirmation shows the exact text that Send again sends: the conversation's saved draft.
    await expect(risk).toContainText('E2E lost acknowledgement');
    await risk
      .getByRole('button', { name: 'Send again despite duplicate risk' })
      .evaluate((button: HTMLButtonElement) => {
        button.click();
        button.click();
      });
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(1);
    await expect.poll(() => attempts(profile, 'E2E lost acknowledgement').length, { timeout: 30_000 }).toBe(2);
    // The new attempt is confirmed from Slack; the first stays uncertain.
    await expect
      .poll(() => attempts(profile, 'E2E lost acknowledgement').map((attempt) => attempt.state), { timeout: CHECK_MS })
      .toEqual(['uncertain', 'acknowledged']);

    // Keep Disconnect keeps the uncertain attempt; Delete removes it.
    await openSettings(second.page, 'slack');
    await second.page.getByTestId(`account-slack-${KEY}-menu`).click();
    await second.page.getByTestId(`disconnect-slack-${KEY}`).click();
    await second.page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect(second.page.getByTestId(`account-slack-${KEY}-status`)).toContainText('Disconnected', {
      timeout: 60_000,
    });
    expect(
      attempts(profile, 'E2E lost acknowledgement').filter((attempt) => attempt.state === 'uncertain'),
    ).toHaveLength(1);
    await second.page.getByTestId(`account-slack-${KEY}-menu`).click();
    await second.page.getByTestId(`delete-slack-${KEY}`).click();
    await second.page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect.poll(() => attempts(profile, 'E2E lost acknowledgement').length, { timeout: 60_000 }).toBe(0);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('Check finds the exact client message and marks Sent without repost', async () => {
  test.setTimeout(300_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launchSlackFixture(profile);
    app = first.app;
    const accountId = await signIn(app, first.page, profile);
    await openDm(first.page, accountId);
    await setPostOutcome(app, 'lost');
    await send(first.page, 'E2E exact check');
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(1);
    await expect.poll(() => attempts(profile, 'E2E exact check')[0]?.state, { timeout: CHECK_MS }).toBe('uncertain');
    const history = pendingSend(first.page, 'E2E exact check');
    await expect(history).toContainText('Not confirmed by Slack');

    await history.getByRole('button', { name: 'Check delivery', exact: true }).click();
    await expect.poll(() => attempts(profile, 'E2E exact check')[0]?.state, { timeout: CHECK_MS }).toBe('acknowledged');
    await expect(first.page.locator('.chat-composer__status')).toHaveText('Sent', { timeout: 30_000 });
    await expect(history.getByRole('button', { name: 'Send again…' })).toHaveCount(0);
    const [attempt] = attempts(profile, 'E2E exact check');
    expect(attempts(profile, 'E2E exact check')).toHaveLength(1);
    expect(JSON.parse(attempt!.receipt_json!)).toMatchObject({
      teamId: 'T0001',
      selfId: 'U0001',
      conversationId: 'D1001',
      threadTs: null,
      clientMessageId: attempt!.client_message_id,
    });
    expect(authorizations(profile, attempt!.id)).toHaveLength(1);
    await expect
      .poll(
        () =>
          query<{ n: number }>(
            profile,
            "SELECT count(*) n FROM slack_messages WHERE account_id=? AND conversation_id='D1001' AND body='E2E exact check'",
            accountId,
          )[0]?.n,
        { timeout: 30_000 },
      )
      .toBe(1);
    // The imported message replaces the send in the conversation.
    await expect(history).toHaveCount(0, { timeout: 30_000 });
    expect(await postCount(app)).toBe(1);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('an unconfirmed post stays uncertain', async () => {
  test.setTimeout(300_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launchSlackFixture(profile);
    app = first.app;
    const accountId = await signIn(app, first.page, profile);
    await openDm(first.page, accountId);
    await setPostOutcome(app, 'lost-hidden');
    await send(first.page, 'E2E ambiguous error');
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(() => attempts(profile, 'E2E ambiguous error')[0]?.state, { timeout: CHECK_MS })
      .toBe('uncertain');
    const history = pendingSend(first.page, 'E2E ambiguous error');
    await expect(history).toContainText('Not confirmed by Slack');
    // No automatic retry: the attempt and its one authorization stay as they were.
    await first.page.waitForTimeout(3_000);
    expect(await postCount(app)).toBe(1);
    await deliveryAction(first.page, 'E2E ambiguous error', 'Check delivery');
    await expect(history).toContainText('Not confirmed by Slack');
    const checkedId = attempts(profile, 'E2E ambiguous error')[0]!.id;
    expect(await bridgeAction(first.page, { action: 'check', attemptId: checkedId })).toBe('uncertain');
    const held = attempts(profile, 'E2E ambiguous error');
    expect(held).toHaveLength(1);
    expect(held[0]?.state).toBe('uncertain');
    expect(authorizations(profile, held[0]!.id)).toHaveLength(1);
    // Recovery stays explicit: Send again is offered, never taken.
    await expect(history.getByRole('button', { name: 'Send again…', exact: true })).toBeVisible();
    expect(await postCount(app)).toBe(1);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('rejected send needs explicit Retry after retry-after', async () => {
  test.setTimeout(240_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launchSlackFixture(profile);
    app = first.app;
    const page = first.page;
    const accountId = await signIn(app, page, profile);
    await openDm(page, accountId);
    await setPostOutcome(app, 'ratelimited');
    await send(page, 'E2E rejected send');
    await expect.poll(() => attempts(profile, 'E2E rejected send')[0]?.state, { timeout: CHECK_MS }).toBe('rejected');
    const [rejected] = attempts(profile, 'E2E rejected send');
    expect(rejected!.retry_after).not.toBeNull();
    // Slack posted nothing.
    expect(await postCount(app)).toBe(0);
    const history = pendingSend(page, 'E2E rejected send');
    await expect(history).toContainText('Not sent');

    // Before retry-after, an explicit Retry is refused before dispatch.
    expect(Date.now()).toBeLessThan(rejected!.retry_after!);
    expect(
      await bridgeAction(page, { action: 'retry', attemptId: rejected!.id, requestId: crypto.randomUUID() }),
    ).toMatch(/^refused:.*slack-send-retry-later/);
    expect(attempts(profile, 'E2E rejected send')[0]?.state).toBe('rejected');
    expect(authorizations(profile, rejected!.id)).toHaveLength(1);
    expect(await postCount(app)).toBe(0);

    // Only this owned main process's clock moves. The stored provider deadline stays intact.
    await app.evaluate((_electron, now) => {
      Date.now = () => now;
    }, rejected!.retry_after!);
    await history.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect
      .poll(() => attempts(profile, 'E2E rejected send')[0]?.state, { timeout: CHECK_MS })
      .toBe('acknowledged');
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(1);
    const retried = attempts(profile, 'E2E rejected send');
    expect(retried).toHaveLength(1);
    expect(retried[0]?.client_message_id).toBe(rejected!.client_message_id);
    expect(authorizations(profile, rejected!.id).map((row) => row.state)).toEqual(['rejected', 'acknowledged']);
    await expect(page.locator('.chat-composer__status')).toHaveText('Sent');
    // The send shows Sent until the imported message replaces it; it never shows Not sent again.
    await expect(history.filter({ hasText: 'Not sent' })).toHaveCount(0);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('discard while uncertain keeps the attempt', async () => {
  test.setTimeout(300_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launchSlackFixture(profile);
    app = first.app;
    const page = first.page;
    const accountId = await signIn(app, page, profile);
    await openDm(page, accountId);
    await setPostOutcome(app, 'lost-hidden');
    await send(page, 'E2E discard uncertain');
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(() => attempts(profile, 'E2E discard uncertain')[0]?.state, { timeout: CHECK_MS })
      .toBe('uncertain');
    const [attempt] = attempts(profile, 'E2E discard uncertain');
    expect(query(profile, 'SELECT id FROM chat_drafts WHERE id=?', attempt!.draft_id)).toHaveLength(1);

    await page.evaluate((id) => {
      location.hash = `/chat/draft/${encodeURIComponent(id)}`;
    }, attempt!.draft_id);
    await page.getByRole('button', { name: 'Discard', exact: true }).click();
    await page.getByRole('button', { name: 'Discard draft', exact: true }).click();
    await expect(page.getByText('This local draft was discarded.')).toBeVisible();
    expect(query(profile, 'SELECT id FROM chat_drafts WHERE id=?', attempt!.draft_id)).toHaveLength(0);
    // Right after the discard: the conversation keeps the send with Check delivery, Send again is not offered without
    // a draft, and nothing posts.
    await openDm(page, accountId);
    const history = pendingSend(page, 'E2E discard uncertain');
    await expect(history).toContainText('Not confirmed by Slack');
    await expect(history.getByRole('button', { name: 'Check delivery', exact: true })).toBeVisible();
    await expect(history.getByRole('button', { name: 'Send again…' })).toHaveCount(0);
    expect(await postCount(app)).toBe(1);
    expect(attempts(profile, 'E2E discard uncertain')).toEqual([
      expect.objectContaining({ id: attempt!.id, draft_id: attempt!.draft_id, state: 'uncertain' }),
    ]);
    await deliveryAction(page, 'E2E discard uncertain', 'Check delivery');
    await expect(history).toContainText('Not confirmed by Slack');
    expect(await bridgeAction(page, { action: 'check', attemptId: attempt!.id })).toBe('uncertain');
    expect(attempts(profile, 'E2E discard uncertain')[0]?.state).toBe('uncertain');
    expect(await postCount(app)).toBe(1);

    // The discarded draft does not come back with its attempt: the conversation's composer is empty.
    await openDm(page, accountId);
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveText('');
    await expect(history).toContainText('Not confirmed by Slack');
    await expect(history.getByRole('button', { name: 'Send again…' })).toHaveCount(0);
    expect(query(profile, "SELECT id FROM chat_drafts WHERE source='slack'")).toHaveLength(0);

    // Send again is offered only after the user restores the local draft, and nothing posts until they confirm.
    await page.evaluate((id) => {
      location.hash = `/chat/draft/${encodeURIComponent(id)}`;
    }, attempt!.draft_id);
    await page.getByRole('button', { name: 'Restore local draft', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Restore local draft', exact: true })).toHaveCount(0);
    // The restored draft is the conversation's draft again: Send again shows under the send there.
    await openDm(page, accountId);
    const restored = pendingSend(page, 'E2E discard uncertain');
    await expect(restored.getByRole('button', { name: 'Send again…', exact: true })).toBeVisible();
    expect(await postCount(app)).toBe(1);
    await restored.getByRole('button', { name: 'Send again…', exact: true }).click();
    const risk = page.getByRole('alertdialog', { name: 'Confirm duplicate risk' });
    await expect(risk).toContainText('E2E discard uncertain');
    await page.waitForTimeout(1_000);
    expect(attempts(profile, 'E2E discard uncertain')).toHaveLength(1);
    expect(authorizations(profile, attempt!.id)).toHaveLength(1);
    expect(await postCount(app)).toBe(1);
    await risk.getByRole('button', { name: 'Send again despite duplicate risk' }).click();
    await expect.poll(() => postCount(app!), { timeout: 30_000 }).toBe(2);
    await expect.poll(() => attempts(profile, 'E2E discard uncertain').length, { timeout: 30_000 }).toBe(2);
    expect(attempts(profile, 'E2E discard uncertain')[0]).toMatchObject({ id: attempt!.id, state: 'uncertain' });
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test('Keep keeps the sent receipt readable', async () => {
  test.setTimeout(240_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launchSlackFixture(profile);
    app = first.app;
    const page = first.page;
    const accountId = await signIn(app, page, profile);
    await openDm(page, accountId);
    await send(page, 'E2E kept receipt');
    await expect
      .poll(() => attempts(profile, 'E2E kept receipt')[0]?.state, { timeout: CHECK_MS })
      .toBe('acknowledged');
    const [attempt] = attempts(profile, 'E2E kept receipt');
    // Keep after discard: the draft is gone before the account is disconnected.
    const draft = query<{ revision: number }>(
      profile,
      'SELECT revision FROM chat_drafts WHERE id=?',
      attempt!.draft_id,
    );
    if (draft[0])
      await page.evaluate(([id, revision]) => window.brief.discardChatDraft(id, revision), [
        attempt!.draft_id,
        draft[0].revision,
      ] as const);
    expect(query(profile, 'SELECT id FROM chat_drafts WHERE id=?', attempt!.draft_id)).toHaveLength(0);

    await openSettings(page, 'slack');
    await page.getByTestId(`account-slack-${KEY}-menu`).click();
    await page.getByTestId(`disconnect-slack-${KEY}`).click();
    await page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect(page.getByTestId(`account-slack-${KEY}-status`)).toContainText('Disconnected', {
      timeout: 60_000,
    });

    const kept = attempts(profile, 'E2E kept receipt');
    expect(kept).toHaveLength(1);
    expect(kept[0]?.state).toBe('acknowledged');
    expect(JSON.parse(kept[0]!.receipt_json!)).toMatchObject({
      teamId: 'T0001',
      selfId: 'U0001',
      conversationId: 'D1001',
      threadTs: null,
      clientMessageId: attempt!.client_message_id,
    });
    expect(JSON.parse(kept[0]!.provider_message_json!)).toMatchObject({
      client_msg_id: attempt!.client_message_id,
      user: 'U0001',
      text: 'E2E kept receipt',
    });
    // Readable through the window without reconnecting; the discarded draft does not reappear.
    const read = await page.evaluate((id) => window.brief.slackSendAttempts({ accountId: id, limit: 50 }), accountId);
    expect(read.items).toEqual([
      expect.objectContaining({
        id: attempt!.id,
        state: 'acknowledged',
        receipt: expect.objectContaining({ clientMessageId: attempt!.client_message_id }),
      }),
    ]);
    expect(query(profile, "SELECT id FROM chat_drafts WHERE source='slack'")).toHaveLength(0);

    // Delete later removes the kept attempt with the account's other local work.
    await page.getByTestId(`account-slack-${KEY}-menu`).click();
    await page.getByTestId(`delete-slack-${KEY}`).click();
    await page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect.poll(() => attempts(profile, 'E2E kept receipt').length, { timeout: 60_000 }).toBe(0);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});

test("Delete removes only the second workspace's attempts", async () => {
  test.setTimeout(300_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launchSlackFixture(profile);
    app = first.app;
    const page = first.page;
    const firstId = await signIn(app, page, profile);
    await openDm(page, firstId);
    await send(page, 'E2E first workspace send');
    await expect
      .poll(() => attempts(profile, 'E2E first workspace send')[0]?.state, { timeout: CHECK_MS })
      .toBe('acknowledged');
    expect(await postCount(app, 'T0001')).toBe(1);

    const secondId = await signIn(app, page, profile, SLACK_OTHER);
    await openDm(page, secondId, 'C2001');
    await send(page, 'E2E second workspace send');
    await expect
      .poll(() => attempts(profile, 'E2E second workspace send')[0]?.state, { timeout: CHECK_MS })
      .toBe('acknowledged');
    expect(attempts(profile, 'E2E second workspace send')[0]?.account_id).toBe(secondId);
    expect(await postCount(app, 'T0002')).toBe(1);
    expect(await postCount(app, 'T0001')).toBe(1);

    const deleted = await page.evaluate(
      (id) => window.brief.disconnectConnector('slack', { retention: 'delete', accountId: id }),
      secondId,
    );
    expect(deleted.status).toBe('connected');
    await expect
      .poll(
        () =>
          query<{ n: number }>(profile, 'SELECT count(*) n FROM slack_send_attempts WHERE account_id=?', secondId)[0]
            ?.n,
        { timeout: 60_000 },
      )
      .toBe(0);
    expect(attempts(profile, 'E2E second workspace send')).toHaveLength(0);
    expect(
      query(
        profile,
        'SELECT a.id FROM slack_send_authorizations a LEFT JOIN slack_send_attempts t ON t.id=a.attempt_id WHERE t.id IS NULL',
      ),
    ).toHaveLength(0);
    const kept = attempts(profile, 'E2E first workspace send');
    expect(kept).toEqual([expect.objectContaining({ account_id: firstId, state: 'acknowledged' })]);
    expect(JSON.parse(kept[0]!.receipt_json!)).toHaveProperty('teamId', 'T0001');
    expect(
      query<{ n: number }>(
        profile,
        'SELECT count(*) n FROM slack_send_authorizations WHERE attempt_id=?',
        kept[0]!.id,
      )[0]?.n,
    ).toBe(1);
    expect(await postCount(app, 'T0001')).toBe(1);
  } finally {
    await app?.close();
    owned.cleanup();
  }
});
