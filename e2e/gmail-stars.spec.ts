import { emailActions, openInboxFilter, setInboxFilter } from './helpers/inbox';
/**
 * Gmail message stars end to end (complete-uat-ws03-chat-threads-stars 4.7) over the fixture Gmail web app on owned
 * temporary profiles (add-browser-session-sources task 17.1). The star writer runs for real through the account's
 * Gmail page: it presses Gmail's own star, and the fixture page makes the label change. The spec reads and changes the
 * fixture's Gmail through `globalThis.__briefBrowserFixture.gmail` in main: `labelChanges` is each label change that
 * reached Gmail, `changeLabels` is a change made in Gmail outside Brief. A check is asked for by connecting the
 * connected account again, which starts its run without a window. `BRIEF_GMAIL_FIXTURE_STATE` keeps the fixture's Gmail
 * through a restart; a new start has no signed-in fixture session, so the user reconnects.
 *
 * Covered: star → Synced with STARRED in the fixture; a later check adopting it; an external unstar after Synced
 * adopted with no write back; rapid toggles ending starred; Gmail out of reach during a write, an external change while
 * Not synced keeping the local choice, a restart sending nothing and Retry sending once; and a write that Gmail never
 * confirms, with a quit mid-write coming back Not synced (interrupted) with nothing more sent; the conversation star of
 * a thread row (unify-inbox-stars 5.2): Remove star unstars each starred message, Star stars the latest message only.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
import { connectGoogleFixture, GOOGLE_FIXTURE_EMAIL, reconnectGoogleFixture } from './helpers/googleBrowserFixture';
import { gmailFixtureStateEnv } from './helpers/emailComposeFixture';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const ME = GOOGLE_FIXTURE_EMAIL;
/** Ana's "Friday": the unread message of its own thread, unstarred in the fixture. */
const MESSAGE = '18c0000000000001';

type FixtureApplication = Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'>;

interface Session {
  app: FixtureApplication;
  page: Page;
}

function sql<T>(profile: string, query: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(query).all(...args) as T[];
  } finally {
    db.close();
  }
}

async function launch(profile: string, logs: string[]): Promise<Session> {
  const env = {
    ...process.env,
    BRIEF_GMAIL_FIXTURE: '1',
    ...gmailFixtureStateEnv(profile),
  };
  const app =
    process.platform === 'win32'
      ? await launchServices(profile, env)
      : await electron.launch({ args: ['.', '--user-data-dir=' + profile], env });
  try {
    if ('process' in app) {
      app.process().stdout?.on('data', (b: Buffer) => logs.push(b.toString()));
      app.process().stderr?.on('data', (b: Buffer) => logs.push(b.toString()));
    }
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await page.setViewportSize({ width: 1600, height: 1000 });
    return { app, page };
  } catch (error) {
    await app.close();
    throw error;
  }
}

async function importComplete(page: Page): Promise<void> {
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

/** Connect: the user signs in to Google in the visible window; the first import completes. */
async function connect(session: Session, profile: string): Promise<void> {
  await connectGoogleFixture(session.app, session.page, profile);
  await importComplete(session.page);
}

type GmailControl = {
  labels(id: string): string[];
  labelChanges(): string[];
  changeLabels(id: string, add: string[], remove: string[]): boolean;
  setFailure(status: number | null): void;
  ignoreNextLabelChange(): void;
};
type Control = {
  gmail: GmailControl;
  addGmailMessage(
    email: string,
    o: { id: string; subject: string; from: string; text: string; threadId?: string; minutesAgo: number },
  ): void;
};

/**
 * The star writes that reached the fixture's Gmail, as `add <id>` and `remove <id>` ([] before the fixture exists).
 * The fixture's Gmail is kept through a restart, and so is this list.
 */
async function starWrites(app: FixtureApplication): Promise<string[]> {
  const changes = await app.evaluate(
    () =>
      (globalThis as unknown as { __briefBrowserFixture?: Control }).__briefBrowserFixture?.gmail.labelChanges() ?? [],
  );
  return changes.flatMap((change) => {
    const m = /^([+-])STARRED (\S+)$/.exec(change);
    return m ? [`${m[1] === '+' ? 'add' : 'remove'} ${m[2]}`] : [];
  });
}
/** An external star change in the fixture's Gmail (the next check reads it). */
const setStarred = (app: FixtureApplication, on: boolean, id: string = MESSAGE): Promise<boolean> =>
  app.evaluate(
    (_electron, [message, value]) =>
      (globalThis as unknown as { __briefBrowserFixture?: Control }).__briefBrowserFixture!.gmail.changeLabels(
        message as string,
        value ? ['STARRED'] : [],
        value ? [] : ['STARRED'],
      ),
    [id, on] as const,
  );
/** The message's labels in the fixture's Gmail. */
const labelIds = (app: FixtureApplication, id: string = MESSAGE): Promise<string[]> =>
  app.evaluate(
    (_electron, message) =>
      (globalThis as unknown as { __briefBrowserFixture?: Control }).__briefBrowserFixture!.gmail.labels(message),
    id,
  );
/** Gmail out of reach (every data call answers 503), or back (null). */
const setGmailFailure = (app: FixtureApplication, status: number | null): Promise<void> =>
  app.evaluate(
    (_electron, value) =>
      (globalThis as unknown as { __briefBrowserFixture?: Control }).__briefBrowserFixture!.gmail.setFailure(value),
    status,
  );

const recordOf = (profile: string, message: string = MESSAGE): string =>
  sql<{ id: string }>(profile, 'SELECT record_id id FROM gmail_messages WHERE message_id=?', message)[0]!.id;
const providerStarred = (profile: string, record: string): boolean =>
  sql(profile, "SELECT 1 FROM gmail_message_labels WHERE record_id=? AND label='STARRED'", record).length > 0;
const starRow = (profile: string, record: string) =>
  sql<{ sync: string; starred: number; failure: string | null }>(
    profile,
    'SELECT sync,starred,failure FROM message_stars WHERE record_id=?',
    record,
  )[0] ?? null;

/** Ask for a Gmail check and wait until `done` holds, asking again while a check already running ends. */
async function checkUntil(page: Page, done: () => boolean): Promise<void> {
  await expect
    .poll(
      async () => {
        if (done()) return true;
        await page.evaluate((key) => window.brief.connectConnector('gmail', { accountKey: key }), ME);
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        return done();
      },
      { timeout: 60_000, intervals: [500] },
    )
    .toBe(true);
}

/** The message's Star in the Inbox reader, its toolbar revealed. */
async function starOf(page: Page, record: string) {
  await page.evaluate((id) => {
    location.hash = `/inbox?source=gmail&record=${encodeURIComponent(id)}`;
  }, record);
  const message = emailActions(page, record);
  const star = message.getByRole('button', { name: 'Star', exact: true });
  await expect(star).toBeEnabled({ timeout: 30_000 });
  await message.hover();
  return { message, star };
}

async function withProfile(
  name: string,
  info: { attach(name: string, options: { body: string; contentType: string }): Promise<void> },
  run: (profile: string, logs: string[]) => Promise<void>,
): Promise<void> {
  const ownedProfile = createTestProfile();
  const profile = ownedProfile.profileDir;
  const logs: string[] = [];
  let completed = false;
  try {
    await run(profile, logs);
    completed = true;
  } finally {
    try {
      await info.attach(`gmail-stars-${name}-main-log`, {
        body: logs.join('').slice(-40_000),
        contentType: 'text/plain',
      });
    } finally {
      // A failed run may include an unsettled direct-launch close; preserve its profile.
      if (completed) ownedProfile.cleanup();
    }
  }
}

test('star syncs to STARRED, a later check adopts external changes, and rapid toggles end starred', async ({}, info) => {
  test.setTimeout(240_000);
  await withProfile('synced', info, async (profile, logs) => {
    const session = await launch(profile, logs);
    const { app, page } = session;
    try {
      await connect(session, profile);
      const record = recordOf(profile);
      const { star } = await starOf(page, record);
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 40_000 });
      expect(starRow(profile, record)).toMatchObject({ sync: 'synced', starred: 1 });
      // The fixture's mailbox holds STARRED on that message only; the message stays unread.
      expect(await labelIds(app)).toEqual(['INBOX', 'UNREAD', 'STARRED']);
      expect(await starWrites(app)).toEqual([`add ${MESSAGE}`]);
      // The next check reads STARRED: the provider is the truth again, and it is starred.
      await checkUntil(page, () => providerStarred(profile, record) && starRow(profile, record) === null);
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced');

      // Unstarred in Gmail after Synced: the next check adopts it and nothing is written back.
      expect(await setStarred(app, false)).toBe(true);
      await checkUntil(page, () => !providerStarred(profile, record));
      await expect(star).toHaveAttribute('aria-pressed', 'false', { timeout: 20_000 });
      expect(starRow(profile, record)).toBeNull();
      expect(await starWrites(app)).toEqual([`add ${MESSAGE}`]);

      // Star, unstar, star again quickly: one write at a time, the newest choice last, ending starred and Synced.
      await star.click();
      await star.click();
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 60_000 });
      const writes = (await starWrites(app)).slice(1);
      expect(writes.length).toBeGreaterThan(0);
      expect(writes.length).toBeLessThanOrEqual(3);
      expect(writes.at(-1)).toBe(`add ${MESSAGE}`);
      expect(await labelIds(app)).toEqual(['INBOX', 'UNREAD', 'STARRED']);
      expect(starRow(profile, record)).toMatchObject({ sync: 'synced', starred: 1 });
    } finally {
      await app.close();
    }
  });
});

// Value: protects=the conversation star of a Gmail thread row (unify-inbox-stars inbox-filters "Remove a Gmail star
// from the row", "Star on a conversation that is not starred"); fails_when=Remove star sends other than one unstar per
// starred message, or Star writes a message other than the latest held one; why_new=unify-inbox-stars 5.2
test('row star: Remove star unstars both starred messages of a thread, Star stars its latest message', async ({}, info) => {
  test.setTimeout(300_000);
  await withProfile('row-star', info, async (profile, logs) => {
    const session = await launch(profile, logs);
    const { app, page } = session;
    try {
      // "Launch sync": Anna's message and Bob's later reply (the latest message), both read, both in the Inbox, both
      // starred in Gmail. They are recent: a check on the browser path reads the label changes of the last hour's mail
      // only (D5a; Gmail's own sync cursor is proven in task 15.2).
      const [latest, earlier] = ['18c00000000000a2', '18c00000000000a1'] as const;
      await connectGoogleFixture(session.app, page, profile, ME, {
        beforeSignIn: () =>
          app.evaluate(
            (_electron, [email, first, reply]) => {
              const fixture = (globalThis as unknown as { __briefBrowserFixture: Control }).__briefBrowserFixture;
              fixture.addGmailMessage(email, {
                id: first,
                subject: 'Launch sync',
                from: 'Anna Lopez <anna@example.com>',
                text: 'Can we meet on Thursday for the launch sync?',
                minutesAgo: 20,
              });
              fixture.addGmailMessage(email, {
                id: reply,
                threadId: first,
                subject: 'Re: Launch sync',
                from: 'Bob <bob@icloud.com>',
                text: 'Thursday works for me.',
                minutesAgo: 10,
              });
            },
            [ME, earlier, latest] as const,
          ),
      });
      await importComplete(page);
      const records = [recordOf(profile, latest), recordOf(profile, earlier)];
      for (const id of [latest, earlier]) expect(await setStarred(app, true, id)).toBe(true);
      await checkUntil(page, () => records.every((record) => providerStarred(profile, record)));
      expect(await starWrites(app)).toEqual([]);

      await page.evaluate(() => {
        location.hash = '/inbox?source=gmail&mode=standard';
      });
      await openInboxFilter(page, 'Starred');
      const starredRow = page
        .getByTestId('inbox-starred-list')
        .locator('.brief-inbox__item')
        .filter({ hasText: 'Launch sync' });
      await expect(starredRow).toHaveCount(1, { timeout: 30_000 });
      await expect(starredRow).toContainText('2 starred messages');
      // A set star stays visible at rest; Remove star is the row's one control.
      const setStar = starredRow.getByTestId('inbox-row-star');
      await expect(setStar).toBeVisible();
      await expect(setStar).toHaveAttribute('aria-pressed', 'true');
      await starredRow.hover();
      await setStar.click();
      // One unstar write per starred message, and the thread leaves Starred.
      await expect
        .poll(async () => (await starWrites(app)).sort(), { timeout: 90_000 })
        .toEqual([`remove ${earlier}`, `remove ${latest}`]);
      await expect(starredRow).toHaveCount(0, { timeout: 30_000 });
      for (const id of [latest, earlier]) expect(await labelIds(app, id)).not.toContain('STARRED');
      // The next Gmail check finds neither message starred.
      await checkUntil(page, () => records.every((record) => !providerStarred(profile, record)));
      expect(await starWrites(app)).toHaveLength(2);

      // Star on the unstarred row stars the thread's latest held message only.
      await setInboxFilter(page, 'Starred', false);
      const row = page.getByTestId('inbox-list').locator('.brief-inbox__item').filter({ hasText: 'Launch sync' });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await row.hover();
      const star = row.getByTestId('inbox-row-star');
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => (await starWrites(app)).slice(2), { timeout: 60_000 }).toEqual([`add ${latest}`]);
      expect(await labelIds(app, latest)).toContain('STARRED');
      expect(await labelIds(app, earlier)).not.toContain('STARRED');
      await expect
        .poll(() => starRow(profile, records[0]!), { timeout: 60_000 })
        .toMatchObject({
          sync: 'synced',
          starred: 1,
        });
      // No other message is changed: the earlier message keeps no local star.
      expect(starRow(profile, records[1]!)?.starred ?? 0).toBe(0);
      expect(await starWrites(app)).toHaveLength(3);
    } finally {
      await app.close();
    }
  });
});

test('offline: the local choice stays through an external change and a restart; Retry sends it once', async ({}, info) => {
  test.setTimeout(360_000);
  await withProfile('offline', info, async (profile, logs) => {
    let session = await launch(profile, logs);
    let record = '';
    try {
      await connect(session, profile);
      record = recordOf(profile);
      // Starred in Gmail first; the check brings it in as the message's own star.
      expect(await setStarred(session.app, true)).toBe(true);
      await checkUntil(session.page, () => providerStarred(profile, record));
      const { star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      // Unstar in Brief while Gmail cannot be reached: the choice stays local and Not synced, and nothing reaches Gmail.
      await setGmailFailure(session.app, 503);
      await star.click();
      await expect(star).toHaveAttribute('title', "Star (S) · Couldn't reach Gmail", { timeout: 40_000 });
      await setGmailFailure(session.app, null);
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 0, failure: 'network' });
      // An external change while Not synced: the checks observe it, and the local unstar is kept.
      expect(await setStarred(session.app, false)).toBe(true);
      await checkUntil(session.page, () => !providerStarred(profile, record));
      expect(await setStarred(session.app, true)).toBe(true);
      await checkUntil(session.page, () => providerStarred(profile, record));
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 0, failure: 'network' });
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      expect(await starWrites(session.app)).toEqual([]);
    } finally {
      await session.app.close();
    }
    // Restart: the star is still Not synced, and after the user reconnects nothing is sent by itself.
    session = await launch(profile, logs);
    try {
      await reconnectGoogleFixture(session.app, session.page, profile);
      await importComplete(session.page);
      const { message, star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('title', "Star (S) · Couldn't reach Gmail");
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      expect(await starWrites(session.app)).toEqual([]);
      expect(await labelIds(session.app)).toContain('STARRED');
      // Retry sends the kept choice once.
      await message.hover();
      await message.getByRole('button', { name: "Couldn't reach Gmail" }).click();
      await expect(star).toHaveAttribute('title', 'Star (S) · Synced', { timeout: 40_000 });
      await expect.poll(() => starWrites(session.app)).toEqual([`remove ${MESSAGE}`]);
      expect(await labelIds(session.app)).toEqual(['INBOX', 'UNREAD']);
      await expect(star).toHaveAttribute('aria-pressed', 'false');
    } finally {
      await session.app.close();
    }
  });
});

test('unconfirmed: a quit mid-write comes back Not synced (interrupted), and nothing is sent until Retry', async ({}, info) => {
  test.setTimeout(240_000);
  await withProfile('unconfirmed', info, async (profile, logs) => {
    let session = await launch(profile, logs);
    let record = '';
    try {
      await connect(session, profile);
      record = recordOf(profile);
      // Gmail takes the next label change and never applies it: the writer waits for its confirmation.
      await session.app.evaluate(() =>
        (
          globalThis as unknown as { __briefBrowserFixture?: Control }
        ).__briefBrowserFixture!.gmail.ignoreNextLabelChange(),
      );
      const { star } = await starOf(session.page, record);
      await star.click();
      await expect(star).toHaveAttribute('title', 'Starred (S) · Saving…', { timeout: 20_000 });
      // The writer presses Gmail's star in the account's page; Gmail confirms nothing for 30 s.
      await expect.poll(() => starWrites(session.app), { timeout: 20_000 }).toEqual([`add ${MESSAGE}`]);
      expect(starRow(profile, record)).toMatchObject({ sync: 'saving', starred: 1 });
    } finally {
      // Quit while the write waits for its confirmation.
      await session.app.close();
    }
    session = await launch(profile, logs);
    try {
      const { star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('title', 'Starred (S) · Not synced · Retry');
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 1, failure: 'interrupted' });
      // The start's check finds the lost session (the fixture's Gmail is up); nothing more is sent.
      await expect
        .poll(
          async () =>
            (
              await session.page.evaluate(async () =>
                (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail'),
              )
            )?.accounts?.map((a) => a.state),
          { timeout: 60_000 },
        )
        .toEqual(['sign-in-needed']);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(await starWrites(session.app)).toEqual([`add ${MESSAGE}`]);
      expect(await labelIds(session.app)).not.toContain('STARRED');
      expect(providerStarred(profile, record)).toBe(false);
    } finally {
      await session.app.close();
    }
  });
});
