import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { conversationHref } from '../src/shared/web/chat';
import { createTestProfile } from './helpers/profileOwnership';
import { openSettings } from './helpers/settings';

/*
 * The stub stamps a post's native ts from SLACRAWL_STUB_NOW, while Brief's dispatch time is the real clock, and
 * `send-status` accepts a reply-lost message only when its ts lies within -60 s/+300 s of that dispatch. So the
 * anchor decides whether an exact-ID lookup can confirm. ANCHOR is fixed one hour before this file loaded: every
 * corpus message is in the past and a lookup always misses (the lost-acknowledgement test's premise), where a
 * UTC-midnight anchor confirmed instead for a send made just after midnight. `nearAnchor()` is fixed per test at
 * its first launch, one minute ahead, so a send made within two minutes of that launch can be confirmed.
 */
const ANCHOR = String(Date.now() - 3_600_000);
const nearAnchor = (aheadMs = 60_000): string => String(Date.now() + aheadMs);

function query<T>(profile: string, sql: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true });
  try {
    return db.prepare(sql).all(...args) as T[];
  } finally {
    db.close();
  }
}

function postCount(profile: string): number {
  const root = join(profile, 'slack', 'stores');
  if (!existsSync(root)) return 0;
  return readdirSync(root).reduce((sum, name) => {
    const file = join(root, name, '.fixture-state.json');
    return sum + (existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as { posts?: number }).posts ?? 0) : 0);
  }, 0);
}

async function launch(
  profile: string,
  extra: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profile}`],
    env: {
      ...process.env,
      BRIEF_SLACK_FIXTURE: '1',
      SLACRAWL_STUB_NOW: ANCHOR,
      BRIEF_NOTESTORE_PATH: join(profile, 'absent'),
      ...extra,
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page };
}

test('a lost Slack acknowledgement survives process interruption and recovery never reposts', async ({}, info) => {
  test.setTimeout(90_000);
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  let app: ElectronApplication | undefined;
  let bodyFailed = false;
  try {
    const first = await launch(profile, { SLACRAWL_STUB_SEND_STOP: 'after-acceptance' });
    app = first.app;
    await openSettings(first.page, 'slack');
    await first.page.getByTestId('add-slack-workspace').click();
    await first.page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await first.page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(first.page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await first.page.getByTestId('slack-picker-save').click();
    await expect
      .poll(
        () =>
          query<{ id: string }>(
            profile,
            "SELECT a.account_id id FROM slack_accounts a JOIN source_accounts s ON s.id=a.account_id WHERE s.account_key='slack:T0FIXTURE:U0ME' AND a.first_import_done_at IS NOT NULL",
          ).length,
        { timeout: 60_000 },
      )
      .toBe(1);
    const accountId = query<{ id: string }>(
      profile,
      "SELECT id FROM source_accounts WHERE account_key='slack:T0FIXTURE:U0ME'",
    )[0]!.id;
    await first.page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'slack', accountId, nativeConversationId: 'D1ANA' }),
    );
    await first.page.getByRole('textbox', { name: 'Message', exact: true }).fill('E2E lost acknowledgement');
    await first.page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(
        () =>
          query<{ state: string }>(
            profile,
            "SELECT state FROM slack_send_attempts WHERE body='E2E lost acknowledgement'",
          )[0]?.state,
        { timeout: 30_000 },
      )
      .toBe('uncertain');

    const crashChild = app.process();
    const target = await app.evaluate(({ app: electronApp }) => ({
      pid: process.pid,
      profile: electronApp.getPath('userData'),
    }));
    const actualPid = target.pid;
    expect(realpathSync(target.profile)).toBe(realpathSync(profile));
    await info.attach('owned-crash-process', {
      body: JSON.stringify({ launcherPid: crashChild.pid, mainPid: actualPid }),
      contentType: 'application/json',
    });
    if (process.platform !== 'win32') expect(crashChild.pid).toBe(actualPid);
    // Native Windows uses a separate launcher PID. Crash the verified owned
    // main process, then await launcher/stdio settlement before reopening.
    const stopped = new Promise<void>((resolve) => crashChild.once('close', () => resolve()));
    if (process.platform === 'win32')
      await app.evaluate(() => process.kill(process.pid, 'SIGKILL')).catch(() => undefined);
    else crashChild.kill('SIGKILL');
    let stopTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        stopped,
        new Promise<never>((_, reject) => {
          stopTimer = setTimeout(() => reject(Error('Owned crashed app has not settled')), 10000);
        }),
      ]);
    } finally {
      clearTimeout(stopTimer);
    }
    app = undefined;

    const second = await launch(profile);
    app = second.app;
    await second.page.evaluate(
      (href) => {
        location.hash = href;
      },
      conversationHref({ source: 'slack', accountId, nativeConversationId: 'D1ANA' }),
    );
    await expect(second.page.getByLabel('Slack delivery history')).toContainText('Delivery uncertain');
    expect(postCount(profile)).toBe(1);
    expect(
      query<{ state: string }>(
        profile,
        "SELECT state FROM slack_send_attempts WHERE body='E2E lost acknowledgement'",
      )[0]?.state,
    ).toBe('uncertain');
    await second.page.getByRole('button', { name: 'Check delivery' }).click();
    await expect(second.page.getByLabel('Slack delivery history')).toContainText('Delivery uncertain');
    await second.page.getByRole('button', { name: 'Check delivery' }).click();
    await expect(second.page.getByLabel('Slack delivery history')).toContainText('Delivery uncertain');
    expect(postCount(profile)).toBe(1);
    expect(
      query<{ state: string }>(
        profile,
        "SELECT state FROM slack_send_attempts WHERE body='E2E lost acknowledgement'",
      )[0]?.state,
    ).toBe('uncertain');

    await second.page.getByRole('button', { name: 'Send again' }).click();
    const risk = second.page.getByRole('group', { name: 'Confirm duplicate risk' });
    await expect(risk).toContainText('Workspace T0FIXTURE · Conversation D1ANA');
    await expect(risk).toContainText('E2E lost acknowledgement');
    await risk.getByRole('checkbox', { name: 'I understand this may send a duplicate.' }).check();
    await risk.getByRole('button', { name: 'Confirm send again' }).evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(2);
    await expect
      .poll(
        () =>
          query<{ n: number }>(
            profile,
            "SELECT count(*) n FROM slack_send_attempts WHERE body='E2E lost acknowledgement'",
          )[0]?.n,
        { timeout: 30_000 },
      )
      .toBe(2);

    await openSettings(second.page, 'slack');
    await second.page.getByTestId('disconnect-slack-slack:T0FIXTURE:U0ME').click();
    await second.page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect(second.page.getByTestId('account-slack-slack:T0FIXTURE:U0ME')).toContainText(
      'Disconnected; imported messages kept',
      { timeout: 60_000 },
    );
    expect(
      query<{ n: number }>(
        profile,
        "SELECT count(*) n FROM slack_send_attempts WHERE body='E2E lost acknowledgement' AND state='uncertain'",
      )[0]?.n,
    ).toBe(1);
    await second.page.getByTestId('delete-slack-slack:T0FIXTURE:U0ME').click();
    await second.page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect
      .poll(
        () =>
          query<{ n: number }>(
            profile,
            "SELECT count(*) n FROM slack_send_attempts WHERE body='E2E lost acknowledgement'",
          )[0]?.n,
        { timeout: 60_000 },
      )
      .toBe(0);
  } catch (error) {
    bodyFailed = true;
    await info.attach('slack-crash-primary-error', { body: String(error), contentType: 'text/plain' });
    throw error;
  } finally {
    const child = app?.process();
    const stopped = child ? new Promise<void>((resolve) => child.once('close', () => resolve())) : Promise.resolve();
    await app?.close().catch(async () => {
      if (child && child.exitCode === null) {
        const stopped = new Promise<void>((resolve) => child.once('close', () => resolve()));
        child.kill();
        await stopped;
      }
    });
    await stopped;
    try {
      ownedProfile.cleanup();
    } catch (error) {
      await info.attach('slack-crash-cleanup-error', { body: String(error), contentType: 'text/plain' });
      if (!bodyFailed) throw error;
    }
  }
});

const DEFAULT_KEY = 'slack:T0FIXTURE:U0ME';
const SECOND_KEY = 'slack:T0SECOND:U0ME2';

/** Signs the launch in to its fixture workspace and waits for that account's first import. */
async function signIn(page: Page, profile: string, key = DEFAULT_KEY, selected: string[] = []): Promise<string> {
  await openSettings(page, 'slack');
  await page.getByTestId('add-slack-workspace').click();
  await page.getByTestId('slack-sign-in-start').click();
  // The picker opens when the user chooses it (show-import-progress D7).
  await page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
  await expect(page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
  for (const nativeId of selected) await page.getByTestId(`slack-picker-${nativeId}`).check();
  await page.getByTestId('slack-picker-save').click();
  await expect
    .poll(
      () =>
        query<{ id: string }>(
          profile,
          'SELECT a.account_id id FROM slack_accounts a JOIN source_accounts s ON s.id=a.account_id WHERE s.account_key=? AND a.first_import_done_at IS NOT NULL',
          key,
        ).length,
      { timeout: 60_000 },
    )
    .toBe(1);
  return query<{ id: string }>(profile, 'SELECT id FROM source_accounts WHERE account_key=?', key)[0]!.id;
}

async function openDm(page: Page, accountId: string, nativeConversationId = 'D1ANA'): Promise<void> {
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
/** One account's helper store dispatch counter (the stub's send ledger), or null once its store is released. */
function postsFor(profile: string, accountId: string): number | null {
  const store = query<{ store_id: string }>(
    profile,
    'SELECT store_id FROM slack_accounts WHERE account_id=?',
    accountId,
  )[0];
  if (!store) return null;
  const file = join(profile, 'slack', 'stores', store.store_id, '.fixture-state.json');
  return existsSync(file) ? ((JSON.parse(readFileSync(file, 'utf8')) as { posts?: number }).posts ?? 0) : 0;
}

/** Owned teardown: close, or kill a process that does not close, then remove the profile. */
async function stop(app: ElectronApplication | undefined): Promise<void> {
  if (!app) return;
  const child = app.process();
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  await app.close().catch(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  await closed;
}

/** SIGKILL the verified owned main process (as the lost-acknowledgement test does) and await its settlement. */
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
}

/**
 * A SIGKILLed main leaves its stalled helper stub running (a timer keeps it alive until Brief would have killed it).
 * End the stub processes that name this owned profile, and only those, before the relaunch.
 */
function killOrphanedHelpers(profile: string): number {
  if (process.platform === 'win32') return 0;
  const roots = [profile, realpathSync(profile)];
  const owned = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => !!match)
    .filter(([, , command]) => command!.includes('slacrawl-stub') && roots.some((root) => command!.includes(root)))
    .map(([, pid]) => Number(pid));
  for (const pid of owned) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  return owned.length;
}

/** Clicks a delivery action and waits until the composer's delivery controls are enabled again. */
async function deliveryAction(page: Page, name: string): Promise<void> {
  const button = page.getByLabel('Slack delivery history').getByRole('button', { name, exact: true });
  await button.click();
  await expect
    .poll(async () => (await button.count()) === 0 || (await button.isEnabled()), { timeout: 30_000 })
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

test('Check finds the exact client message and marks Sent without repost', async () => {
  test.setTimeout(120_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launch(profile, {
      SLACRAWL_STUB_NOW: nearAnchor(),
      SLACRAWL_STUB_SEND_STOP: 'after-acceptance',
    });
    app = first.app;
    const accountId = await signIn(first.page, profile);
    await openDm(first.page, accountId);
    await send(first.page, 'E2E exact check');
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(1);
    await expect.poll(() => attempts(profile, 'E2E exact check')[0]?.state, { timeout: 30_000 }).toBe('uncertain');
    const history = first.page.getByLabel('Slack delivery history');
    await expect(history).toContainText('Delivery uncertain');

    await history.getByRole('button', { name: 'Check delivery', exact: true }).click();
    await expect.poll(() => attempts(profile, 'E2E exact check')[0]?.state, { timeout: 30_000 }).toBe('acknowledged');
    await expect(history.getByRole('status')).toHaveText('Sent', { timeout: 30_000 });
    await expect(history.getByRole('button', { name: 'Send again' })).toHaveCount(0);
    const [attempt] = attempts(profile, 'E2E exact check');
    expect(attempts(profile, 'E2E exact check')).toHaveLength(1);
    expect(JSON.parse(attempt!.receipt_json!)).toMatchObject({
      teamId: 'T0FIXTURE',
      selfId: 'U0ME',
      conversationId: 'D1ANA',
      threadTs: null,
      clientMessageId: attempt!.client_message_id,
    });
    expect(authorizations(profile, attempt!.id)).toHaveLength(1);
    await expect
      .poll(
        () =>
          query<{ n: number }>(
            profile,
            "SELECT count(*) n FROM slack_messages WHERE account_id=? AND conversation_id='D1ANA' AND body='E2E exact check'",
            accountId,
          )[0]?.n,
        { timeout: 30_000 },
      )
      .toBe(1);
    expect(postCount(profile)).toBe(1);
  } finally {
    await stop(app);
    owned.cleanup();
  }
});

test('ambiguous server error stays uncertain', async () => {
  test.setTimeout(120_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launch(profile, { SLACRAWL_STUB_SEND_RESULT: 'uncertain' });
    app = first.app;
    const accountId = await signIn(first.page, profile);
    await openDm(first.page, accountId);
    await send(first.page, 'E2E ambiguous error');
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(1);
    await expect.poll(() => attempts(profile, 'E2E ambiguous error')[0]?.state, { timeout: 30_000 }).toBe('uncertain');
    const history = first.page.getByLabel('Slack delivery history');
    await expect(history.getByRole('status')).toHaveText('Delivery uncertain');
    expect(attempts(profile, 'E2E ambiguous error')[0]?.error).toBe('server-unknown');
    // No automatic retry: the attempt and its one authorization stay as they were.
    await first.page.waitForTimeout(3_000);
    expect(postCount(profile)).toBe(1);
    await deliveryAction(first.page, 'Check delivery');
    await expect(history.getByRole('status')).toHaveText('Delivery uncertain');
    const checkedId = attempts(profile, 'E2E ambiguous error')[0]!.id;
    expect(await bridgeAction(first.page, { action: 'check', attemptId: checkedId })).toBe('uncertain');
    const held = attempts(profile, 'E2E ambiguous error');
    expect(held).toHaveLength(1);
    expect(held[0]?.state).toBe('uncertain');
    expect(authorizations(profile, held[0]!.id)).toHaveLength(1);
    // Recovery stays explicit: Send again is offered, never taken.
    await expect(history.getByRole('button', { name: 'Send again', exact: true })).toBeVisible();
    expect(postCount(profile)).toBe(1);
  } finally {
    await stop(app);
    owned.cleanup();
  }
});

test('rejected send needs explicit Retry after retry-after', async () => {
  test.setTimeout(60_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    // The stub's retry-after is its own clock plus 2 s: 150 s ahead leaves room to try Retry before it.
    const anchor = nearAnchor(150_000);
    const first = await launch(profile, { SLACRAWL_STUB_NOW: anchor, SLACRAWL_STUB_SEND_RESULT: 'rejected' });
    app = first.app;
    const accountId = await signIn(first.page, profile);
    await openDm(first.page, accountId);
    await send(first.page, 'E2E rejected send');
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(1);
    await expect.poll(() => attempts(profile, 'E2E rejected send')[0]?.state, { timeout: 30_000 }).toBe('rejected');
    const [rejected] = attempts(profile, 'E2E rejected send');
    expect(rejected).toMatchObject({ error: 'rate-paused', retry_after: Number(anchor) + 2000 });
    const history = first.page.getByLabel('Slack delivery history');
    await expect(history.getByRole('status')).toHaveText('Not sent · rate paused');

    // Before retry-after, an explicit Retry is refused before dispatch.
    expect(Date.now()).toBeLessThan(rejected!.retry_after!);
    await deliveryAction(first.page, 'Retry send');
    expect(
      await bridgeAction(first.page, { action: 'retry', attemptId: rejected!.id, requestId: crypto.randomUUID() }),
    ).toMatch(/^refused:.*slack-send-retry-later/);
    expect(Date.now()).toBeLessThan(rejected!.retry_after!);
    expect(attempts(profile, 'E2E rejected send')[0]?.state).toBe('rejected');
    expect(authorizations(profile, rejected!.id)).toHaveLength(1);
    expect(postCount(profile)).toBe(1);

    await stop(app);
    app = undefined;
    const second = await launch(profile, { SLACRAWL_STUB_NOW: anchor });
    app = second.app;
    await openDm(second.page, accountId);
    const relaunched = second.page.getByLabel('Slack delivery history');
    await expect(relaunched.getByRole('status')).toHaveText('Not sent · rate paused');
    // Restart sends nothing by itself.
    await second.page.waitForTimeout(3_000);
    expect(postCount(profile)).toBe(1);
    expect(authorizations(profile, rejected!.id)).toHaveLength(1);

    // Only this owned main process's clock moves. The stored provider deadline stays intact,
    // and Retry still crosses the real IPC and authorization owner on both sides of the boundary.
    await app.evaluate((_electron, now) => {
      Date.now = () => now;
    }, rejected!.retry_after! - 1);
    expect(
      await bridgeAction(second.page, { action: 'retry', attemptId: rejected!.id, requestId: crypto.randomUUID() }),
    ).toMatch(/^refused:.*slack-send-retry-later/);
    expect(attempts(profile, 'E2E rejected send')[0]?.retry_after).toBe(rejected!.retry_after);
    expect(postCount(profile)).toBe(1);
    await app.evaluate((_electron, now) => {
      Date.now = () => now;
    }, rejected!.retry_after!);
    expect(Date.now()).toBeLessThan(rejected!.retry_after!); // The test runner/system clock did not move.

    await relaunched.getByRole('button', { name: 'Retry send', exact: true }).click();
    await expect.poll(() => attempts(profile, 'E2E rejected send')[0]?.state, { timeout: 30_000 }).toBe('acknowledged');
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(2);
    const retried = attempts(profile, 'E2E rejected send');
    expect(retried).toHaveLength(1);
    expect(retried[0]?.client_message_id).toBe(rejected!.client_message_id);
    expect(authorizations(profile, rejected!.id).map((row) => row.state)).toEqual(['rejected', 'acknowledged']);
    await expect(relaunched.getByRole('status')).toHaveText(/^Sent/);
    expect(postCount(profile)).toBe(2);
  } finally {
    await stop(app);
    owned.cleanup();
  }
});

test('crash before dispatch reports Not sent and sends nothing at boot', async () => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    // #eng's first walk goes silent after two pages and holds the workspace's helper turn, so a send waits.
    const first = await launch(profile, { SLACRAWL_STUB_SCENARIO: 'long-channel-stall' });
    app = first.app;
    await openSettings(first.page, 'slack');
    await first.page.getByTestId('add-slack-workspace').click();
    await first.page.getByTestId('slack-sign-in-start').click();
    // The picker opens when the user chooses it (show-import-progress D7).
    await first.page.getByTestId('slack-sign-in-choose').click({ timeout: 30_000 });
    await expect(first.page.getByTestId('slack-picker')).toBeVisible({ timeout: 30_000 });
    await first.page.getByTestId('slack-picker-C3ENG').check();
    await first.page.getByTestId('slack-picker-save').click();
    // The walk has committed #eng's two pages to the helper store and gone silent; the DM is held.
    await expect
      .poll(
        () => {
          const store = query<{ store_id: string }>(
            profile,
            'SELECT a.store_id FROM slack_accounts a JOIN source_accounts s ON s.id=a.account_id WHERE s.account_key=?',
            DEFAULT_KEY,
          )[0];
          const file = store && join(profile, 'slack', 'stores', store.store_id, 'slacrawl.db');
          if (!file || !existsSync(file)) return 0;
          const helper = new Database(file, { readonly: true, fileMustExist: true });
          try {
            return (helper.prepare("SELECT count(*) n FROM messages WHERE channel_id='C3ENG'").get() as { n: number })
              .n;
          } catch {
            return 0;
          } finally {
            helper.close();
          }
        },
        { timeout: 60_000 },
      )
      .toBeGreaterThanOrEqual(400);
    await expect
      .poll(
        () =>
          query(
            profile,
            "SELECT 1 FROM slack_conversations c JOIN source_accounts s ON s.id=c.account_id WHERE s.account_key=? AND c.conversation_id='D1ANA'",
            DEFAULT_KEY,
          ).length,
        { timeout: 30_000 },
      )
      .toBe(1);
    const accountId = query<{ id: string }>(
      profile,
      'SELECT id FROM source_accounts WHERE account_key=?',
      DEFAULT_KEY,
    )[0]!.id;
    await openDm(first.page, accountId);
    await send(first.page, 'E2E quit before dispatch');
    await expect
      .poll(() => attempts(profile, 'E2E quit before dispatch')[0]?.state, { timeout: 30_000 })
      .toMatch(/^(prepared|waiting)$/);
    await first.page.waitForTimeout(1_000);
    const [held] = attempts(profile, 'E2E quit before dispatch');
    expect(held?.state).toMatch(/^(prepared|waiting)$/);
    expect(authorizations(profile, held!.id)).toEqual([{ state: 'prepared', dispatched_at: null }]);
    expect(postCount(profile)).toBe(0);
    await crash(app, profile);
    app = undefined;
    killOrphanedHelpers(profile);

    const second = await launch(profile);
    app = second.app;
    await openDm(second.page, accountId);
    const history = second.page.getByLabel('Slack delivery history');
    await expect(history.getByRole('status')).toHaveText(/^Not sent/, { timeout: 30_000 });
    await expect(history.getByRole('button', { name: 'Retry send', exact: true })).toBeVisible();
    await second.page.waitForTimeout(3_000);
    const after = attempts(profile, 'E2E quit before dispatch');
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ state: 'rejected', error: 'slack-send-interrupted' });
    expect(authorizations(profile, held!.id).map((row) => row.dispatched_at)).toEqual([null]);
    expect(postCount(profile)).toBe(0);
  } finally {
    await stop(app);
    owned.cleanup();
  }
});

test('discard while uncertain keeps the attempt', async () => {
  test.setTimeout(120_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launch(profile, { SLACRAWL_STUB_SEND_RESULT: 'uncertain' });
    app = first.app;
    const page = first.page;
    const accountId = await signIn(page, profile);
    await openDm(page, accountId);
    await send(page, 'E2E discard uncertain');
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(1);
    await expect
      .poll(() => attempts(profile, 'E2E discard uncertain')[0]?.state, { timeout: 30_000 })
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
    const history = page.getByLabel('Slack delivery history');
    await expect(history.getByRole('status')).toHaveText('Delivery uncertain');
    // Right after the discard: Check delivery stays, Send again is not offered without a draft, and nothing posts.
    await expect(history.getByRole('button', { name: 'Check delivery', exact: true })).toBeVisible();
    await expect(history.getByRole('button', { name: 'Send again' })).toHaveCount(0);
    expect(postCount(profile)).toBe(1);
    expect(attempts(profile, 'E2E discard uncertain')).toEqual([
      expect.objectContaining({ id: attempt!.id, draft_id: attempt!.draft_id, state: 'uncertain' }),
    ]);
    await deliveryAction(page, 'Check delivery');
    await expect(history.getByRole('status')).toHaveText('Delivery uncertain');
    expect(await bridgeAction(page, { action: 'check', attemptId: attempt!.id })).toBe('uncertain');
    expect(attempts(profile, 'E2E discard uncertain')[0]?.state).toBe('uncertain');
    expect(postCount(profile)).toBe(1);

    // The discarded draft does not come back with its attempt: the conversation's composer is empty.
    await openDm(page, accountId);
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
    await expect(page.getByLabel('Slack delivery history').getByRole('status')).toHaveText('Delivery uncertain');
    await expect(
      page.getByLabel('Slack delivery history').getByRole('button', { name: 'Check delivery', exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel('Slack delivery history').getByRole('button', { name: 'Send again' })).toHaveCount(0);
    expect(query(profile, "SELECT id FROM chat_drafts WHERE source='slack'")).toHaveLength(0);
    expect(postCount(profile)).toBe(1);

    // Send again is offered only after the user restores the local draft, and nothing posts until they confirm.
    await page.evaluate((id) => {
      location.hash = `/chat/draft/${encodeURIComponent(id)}`;
    }, attempt!.draft_id);
    await expect(page.getByLabel('Slack delivery history').getByRole('button', { name: 'Send again' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Restore local draft', exact: true }).click();
    const restored = page.getByLabel('Slack delivery history');
    await expect(restored.getByRole('button', { name: 'Send again', exact: true })).toBeVisible();
    expect(postCount(profile)).toBe(1);
    await restored.getByRole('button', { name: 'Send again', exact: true }).click();
    const risk = page.getByRole('group', { name: 'Confirm duplicate risk' });
    await expect(risk).toContainText('E2E discard uncertain');
    await page.waitForTimeout(1_000);
    expect(attempts(profile, 'E2E discard uncertain')).toHaveLength(1);
    expect(authorizations(profile, attempt!.id)).toHaveLength(1);
    expect(postCount(profile)).toBe(1);
    await risk.getByRole('checkbox', { name: 'I understand this may send a duplicate.' }).check();
    await risk.getByRole('button', { name: 'Confirm send again' }).click();
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(2);
    await expect.poll(() => attempts(profile, 'E2E discard uncertain').length, { timeout: 30_000 }).toBe(2);
    expect(attempts(profile, 'E2E discard uncertain')[0]).toMatchObject({ id: attempt!.id, state: 'uncertain' });
  } finally {
    await stop(app);
    owned.cleanup();
  }
});

test('Keep keeps the mirrored receipt readable', async () => {
  test.setTimeout(150_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launch(profile, { SLACRAWL_STUB_SEND_STOP: 'after-receipt' });
    app = first.app;
    const page = first.page;
    const accountId = await signIn(page, profile);
    const storeId = query<{ store_id: string }>(
      profile,
      'SELECT store_id FROM slack_accounts WHERE account_id=?',
      accountId,
    )[0]!.store_id;
    await openDm(page, accountId);
    await send(page, 'E2E kept receipt');
    await expect.poll(() => postCount(profile), { timeout: 30_000 }).toBe(1);
    // The helper exited after durably recording the receipt, before reporting it.
    await expect.poll(() => attempts(profile, 'E2E kept receipt')[0]?.state, { timeout: 30_000 }).toBe('uncertain');
    const [attempt] = attempts(profile, 'E2E kept receipt');
    expect(attempt?.receipt_json).toBeNull();
    // Keep after discard: the draft is gone before the account is disconnected.
    const draft = query<{ revision: number }>(
      profile,
      'SELECT revision FROM chat_drafts WHERE id=?',
      attempt!.draft_id,
    )[0]!;
    await page.evaluate(([id, revision]) => window.brief.discardChatDraft(id, revision), [
      attempt!.draft_id,
      draft.revision,
    ] as const);
    expect(query(profile, 'SELECT id FROM chat_drafts WHERE id=?', attempt!.draft_id)).toHaveLength(0);
    expect(postCount(profile)).toBe(1);

    await openSettings(page, 'slack');
    await page.getByTestId(`disconnect-slack-${DEFAULT_KEY}`).click();
    await page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect(page.getByTestId(`account-slack-${DEFAULT_KEY}`)).toContainText(
      'Disconnected; imported messages kept',
      {
        timeout: 60_000,
      },
    );
    await expect.poll(() => existsSync(join(profile, 'slack', 'stores', storeId)), { timeout: 30_000 }).toBe(false);

    const kept = attempts(profile, 'E2E kept receipt');
    expect(kept).toHaveLength(1);
    expect(kept[0]?.state).toBe('acknowledged');
    expect(JSON.parse(kept[0]!.receipt_json!)).toMatchObject({
      teamId: 'T0FIXTURE',
      selfId: 'U0ME',
      conversationId: 'D1ANA',
      threadTs: null,
      clientMessageId: attempt!.client_message_id,
    });
    expect(JSON.parse(kept[0]!.provider_message_json!)).toMatchObject({
      client_msg_id: attempt!.client_message_id,
      user: 'U0ME',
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
    await page.getByTestId(`delete-slack-${DEFAULT_KEY}`).click();
    await page.getByTestId('disconnect-dialog-slack').getByTestId('confirm-disconnect').click();
    await expect.poll(() => attempts(profile, 'E2E kept receipt').length, { timeout: 60_000 }).toBe(0);
  } finally {
    await stop(app);
    owned.cleanup();
  }
});

test("Delete removes only the second workspace's attempts", async () => {
  test.setTimeout(180_000);
  const owned = createTestProfile();
  const profile = owned.profileDir;
  let app: ElectronApplication | undefined;
  try {
    const first = await launch(profile);
    app = first.app;
    const firstId = await signIn(first.page, profile);
    await openDm(first.page, firstId);
    await send(first.page, 'E2E first workspace send');
    await expect
      .poll(() => attempts(profile, 'E2E first workspace send')[0]?.state, { timeout: 30_000 })
      .toBe('acknowledged');
    expect(postsFor(profile, firstId)).toBe(1);
    await stop(app);
    app = undefined;

    const second = await launch(profile, { SLACRAWL_STUB_ACCOUNT: 'second' });
    app = second.app;
    const secondId = await signIn(second.page, profile, SECOND_KEY);
    await openDm(second.page, secondId);
    await send(second.page, 'E2E second workspace send');
    await expect
      .poll(() => attempts(profile, 'E2E second workspace send')[0]?.state, { timeout: 30_000 })
      .toBe('acknowledged');
    expect(attempts(profile, 'E2E second workspace send')[0]?.account_id).toBe(secondId);
    expect(postsFor(profile, secondId)).toBe(1);
    expect(postsFor(profile, firstId)).toBe(1);

    const deleted = await second.page.evaluate(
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
    expect(JSON.parse(kept[0]!.receipt_json!)).toHaveProperty('teamId', 'T0FIXTURE');
    expect(
      query<{ n: number }>(
        profile,
        'SELECT count(*) n FROM slack_send_authorizations WHERE attempt_id=?',
        kept[0]!.id,
      )[0]?.n,
    ).toBe(1);
    expect(postsFor(profile, firstId)).toBe(1);
  } finally {
    await stop(app);
    owned.cleanup();
  }
});
