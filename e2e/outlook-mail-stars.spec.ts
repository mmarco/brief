import { emailActions } from './helpers/inbox';
/**
 * Outlook message stars end to end (complete-uat-ws03-chat-threads-stars 5.4) on the browser path with fixture pages
 * (add-browser-session-sources task 17.3) on owned temporary profiles. The star writer runs for real in main against
 * the fixture Outlook web app (src/connectors/outlook-mail/browser/__fixtures__/owaWeb.ts), whose `UpdateItem` flag
 * changes the message. One Microsoft sign-in gives reads and writes, so star sync is allowed from the start.
 *
 * The fixture lives in main's memory, so a relaunch starts from the corpus' default flags and with no provider session:
 * the spec signs the account in again at the fixture after each relaunch (`restoreMicrosoftSessions`). A check is asked
 * for by connecting the held account again. The dev-only hook `globalThis.__briefBrowserFixture` (src/main/devFixtures.ts)
 * counts the flag writes, sets a flag as an external change, makes the next flag write fail, holds the service calls,
 * and reads a flag.
 *
 * Covered: star → Synced with the flag set; a later check adopting it; an external unflag after Synced adopted with no
 * write back; rapid toggles ending starred; a write that Outlook fails, an external change while Not synced keeping the
 * local choice, relaunch sending nothing and Retry sending once; a quit mid-write coming back Not synced (interrupted) with
 * nothing sent; and the same star write while acquisition runs in the backfill worker.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
import {
  connectOutlookFixture,
  OUTLOOK_PERSONAL,
  outlookKey,
  restoreMicrosoftSessions,
} from './helpers/outlookBrowserFixture';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const PERSONAL = OUTLOOK_PERSONAL.email;
const PKEY = outlookKey(OUTLOOK_PERSONAL);
/** "Weekly build notes": an Inbox message of its own conversation, unflagged in the fixture. */
const MESSAGE = 'fx-p-in-2';

type FixtureApplication = Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'>;

interface Session {
  app: FixtureApplication;
  page: Page;
}
type FlagStatus = 'flagged' | 'notFlagged' | 'complete';
type Outlook = {
  actionsOf(email: string): string[];
  writes(email: string): string[];
  setFlag(email: string, id: string, status: FlagStatus): boolean;
  flagOf(email: string, id: string): FlagStatus | null;
  setFlagOutcome(outcome: 'fail' | 'offline' | 'gone' | 'ignored' | null): void;
  hold(action?: string): void;
  held(): number;
  release(): void;
};

function sql<T>(profile: string, query: string, ...args: unknown[]): T[] {
  const db = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(query).all(...args) as T[];
  } finally {
    db.close();
  }
}

async function launch(profile: string, env: Record<string, string>, logs: string[]): Promise<Session> {
  const app =
    process.platform === 'win32'
      ? await launchServices(profile, { ...process.env, ...env })
      : await electron.launch({
          args: ['.', '--user-data-dir=' + profile],
          env: { ...process.env, ...env },
        });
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

const IN_PROCESS = { BRIEF_OUTLOOK_MAIL_FIXTURE: '1', BRIEF_BACKFILL_IN_PROCESS: '1' };

/** Add Microsoft account (the personal mailbox) and wait until its import is complete. */
async function addPersonal(profile: string, session: Session): Promise<void> {
  await connectOutlookFixture(session.app, session.page, profile, OUTLOOK_PERSONAL);
  await expect
    .poll(() => sql(profile, 'SELECT 1 FROM outlook_mail_messages WHERE message_id=?', MESSAGE).length, {
      timeout: 60_000,
    })
    .toBe(1);
  await expect
    .poll(
      () =>
        session.page.evaluate(
          async () =>
            (await window.brief.inspectionSummaries()).find((r) => r.source === 'outlook-mail' && r.accountId)?.phase,
        ),
      { timeout: 60_000 },
    )
    .toBe('complete');
}

/** One call on the fixture Outlook web app in main. */
const outlook = <K extends keyof Outlook>(app: FixtureApplication, name: K, ...args: Parameters<Outlook[K]>) =>
  app.evaluate(
    (_electron, [k, a]) => {
      const o = (
        globalThis as unknown as { __briefBrowserFixture: { outlook: Record<string, (...x: unknown[]) => unknown> } }
      ).__briefBrowserFixture.outlook;
      return o[k as string]!(...(a as unknown[]));
    },
    [name, args] as const,
  ) as Promise<ReturnType<Outlook[K]>>;
/** The flag writes that reached Outlook, applied or not: each `UpdateItem` service call of the account. */
const flagCalls = async (app: FixtureApplication): Promise<number> =>
  (await outlook(app, 'actionsOf', PERSONAL)).filter((action) => action === 'UpdateItem').length;
/** The flag writes that Outlook applied to the message. */
const flagWrites = async (app: FixtureApplication): Promise<number> =>
  (await outlook(app, 'writes', PERSONAL)).filter((entry) => entry === `UpdateItem ${MESSAGE} Flag`).length;
const setFlag = (app: FixtureApplication, status: FlagStatus) => outlook(app, 'setFlag', PERSONAL, MESSAGE, status);
const flagOf = (app: FixtureApplication) => outlook(app, 'flagOf', PERSONAL, MESSAGE);

const recordOf = (profile: string): string =>
  sql<{ id: string }>(profile, 'SELECT record_id id FROM outlook_mail_messages WHERE message_id=?', MESSAGE)[0]!.id;
const providerStarred = (profile: string, record: string): boolean =>
  sql(profile, 'SELECT 1 FROM outlook_mail_messages WHERE record_id=? AND provider_starred=1', record).length > 0;
const starRow = (profile: string, record: string) =>
  sql<{ sync: string; starred: number; failure: string | null }>(
    profile,
    'SELECT sync,starred,failure FROM message_stars WHERE record_id=?',
    record,
  )[0] ?? null;

/** Ask for an Outlook check and wait until `done` holds, asking again while a check already running ends. */
async function checkUntil(page: Page, done: () => boolean): Promise<void> {
  await expect
    .poll(
      async () => {
        if (done()) return true;
        await page.evaluate((key) => window.brief.connectConnector('outlook-mail', { accountKey: key }), PKEY);
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        return done();
      },
      { timeout: 90_000, intervals: [500] },
    )
    .toBe(true);
}

/** The message's Star in the Inbox reader, its toolbar revealed. */
async function starOf(page: Page, record: string) {
  await page.evaluate((id) => {
    location.hash = `/inbox?source=outlook-mail&record=${encodeURIComponent(id)}`;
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
      await info.attach(`outlook-stars-${name}-main-log`, {
        body: logs.join('').slice(-40_000),
        contentType: 'text/plain',
      });
    } finally {
      // A failed run may include an unsettled direct-launch close; preserve its profile.
      if (completed) ownedProfile.cleanup();
    }
  }
}

test('star syncs to the flag, a later check adopts external changes, rapid toggles end starred', async ({}, info) => {
  test.setTimeout(300_000);
  await withProfile('synced', info, async (profile, logs) => {
    const session = await launch(profile, IN_PROCESS, logs);
    const { app, page } = session;
    try {
      await addPersonal(profile, session);
      const record = recordOf(profile);
      // One sign-in gives reads and writes: the account has no star-sync grant, and the first star syncs.
      const { message, star } = await starOf(page, record);
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 30_000 });
      expect(starRow(profile, record)).toMatchObject({ sync: 'synced', starred: 1 });
      expect(await flagOf(app)).toBe('flagged');
      expect(await flagWrites(app)).toBe(1);

      // The next check reads the flag: the provider is the truth again, and it is starred.
      await checkUntil(page, () => providerStarred(profile, record) && starRow(profile, record) === null);
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced');

      // Unflagged in Outlook after Synced: a later check adopts it and nothing is written back.
      expect(await setFlag(app, 'notFlagged')).toBe(true);
      await checkUntil(page, () => !providerStarred(profile, record));
      await expect(star).toHaveAttribute('aria-pressed', 'false', { timeout: 20_000 });
      expect(starRow(profile, record)).toBeNull();
      expect(await flagWrites(app)).toBe(1);

      // Star, unstar, star again quickly: one write at a time, the newest choice last, ending starred and Synced.
      // An unstarred star shows on hover only, and the check re-drew the reader.
      await message.hover();
      await star.click();
      await star.click();
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 30_000 });
      const writes = (await flagWrites(app)) - 1;
      expect(writes).toBeGreaterThan(0);
      expect(writes).toBeLessThanOrEqual(3);
      expect(await flagOf(app)).toBe('flagged');
      expect(starRow(profile, record)).toMatchObject({ sync: 'synced', starred: 1 });
    } finally {
      await app.close();
    }
  });
});

test('a failed write: the local choice stays through an external change and a relaunch; Retry sends it once', async ({}, info) => {
  test.setTimeout(300_000);
  await withProfile('offline', info, async (profile, logs) => {
    let session = await launch(profile, IN_PROCESS, logs);
    let record = '';
    try {
      await addPersonal(profile, session);
      record = recordOf(profile);
      // Flagged in Outlook first; a check brings it in as the message's own star.
      expect(await setFlag(session.app, 'flagged')).toBe(true);
      await checkUntil(session.page, () => providerStarred(profile, record));
      const { star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      // Unstar in Brief: Outlook answers the write with a server failure, which may have applied it, so the choice
      // stays local and Not synced, and the write is not sent again by itself.
      await outlook(session.app, 'setFlagOutcome', 'offline');
      const before = await flagCalls(session.app);
      await star.click();
      await expect(star).toHaveAttribute('title', 'Star (S) · Not synced · Retry', { timeout: 30_000 });
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 0, failure: 'interrupted' });
      expect((await flagCalls(session.app)) - before).toBe(1);
      // An external change while Not synced: the checks observe it, and the local unstar is kept.
      expect(await setFlag(session.app, 'notFlagged')).toBe(true);
      await checkUntil(session.page, () => !providerStarred(profile, record));
      expect(await setFlag(session.app, 'flagged')).toBe(true);
      await checkUntil(session.page, () => providerStarred(profile, record));
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 0, failure: 'interrupted' });
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      expect((await flagCalls(session.app)) - before).toBe(1);
      expect(await flagWrites(session.app)).toBe(0);
    } finally {
      await session.app.close();
    }
    // Relaunch, online: the star is still Not synced and nothing is sent by itself.
    session = await launch(profile, IN_PROCESS, logs);
    try {
      await restoreMicrosoftSessions(session.app, [OUTLOOK_PERSONAL]);
      const { message, star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('title', 'Star (S) · Not synced · Retry');
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      expect(await flagCalls(session.app)).toBe(0);
      await message.hover();
      await message.getByRole('button', { name: 'Not synced · Retry' }).click();
      await expect(star).toHaveAttribute('title', 'Star (S) · Synced', { timeout: 30_000 });
      await expect.poll(() => flagCalls(session.app)).toBe(1);
      expect(await flagOf(session.app)).toBe('notFlagged');
      await expect(star).toHaveAttribute('aria-pressed', 'false');
    } finally {
      await session.app.close();
    }
  });
});

test('hang: a quit mid-write comes back Not synced (interrupted), and nothing is sent until Retry', async ({}, info) => {
  test.setTimeout(240_000);
  await withProfile('hang', info, async (profile, logs) => {
    let session = await launch(profile, IN_PROCESS, logs);
    let record = '';
    try {
      await addPersonal(profile, session);
      record = recordOf(profile);
      const { star } = await starOf(session.page, record);
      // Outlook never answers the flag change: the fixture holds the write's `UpdateItem`.
      await outlook(session.app, 'hold', 'UpdateItem');
      await star.click();
      await expect(star).toHaveAttribute('title', 'Starred (S) · Saving…', { timeout: 20_000 });
      // The flag change reached Outlook, which holds it.
      await expect.poll(() => outlook(session.app, 'held'), { timeout: 30_000 }).toBe(1);
      expect(starRow(profile, record)).toMatchObject({ sync: 'saving', starred: 1 });
    } finally {
      // Quit while the write hangs.
      await session.app.close();
    }
    session = await launch(profile, IN_PROCESS, logs);
    try {
      await restoreMicrosoftSessions(session.app, [OUTLOOK_PERSONAL]);
      const { star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('title', 'Starred (S) · Not synced · Retry');
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 1, failure: 'interrupted' });
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(await flagCalls(session.app)).toBe(0);
      expect(providerStarred(profile, record)).toBe(false);
    } finally {
      await session.app.close();
    }
  });
});

test('worker mode: the star write runs in main while acquisition runs in the backfill worker', async ({}, info) => {
  test.setTimeout(180_000);
  await withProfile('worker', info, async (profile, logs) => {
    const session = await launch(profile, { BRIEF_OUTLOOK_MAIL_FIXTURE: '1' }, logs);
    const { app, page } = session;
    try {
      await addPersonal(profile, session);
      const record = recordOf(profile);
      const { star } = await starOf(page, record);
      await star.click();
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 30_000 });
      expect(await flagOf(app)).toBe('flagged');
      await star.click();
      await expect(star).toHaveAttribute('title', 'Star (S) · Synced', { timeout: 30_000 });
      expect(await flagOf(app)).toBe('notFlagged');
      expect(await flagWrites(app)).toBe(2);
      expect(starRow(profile, record)).toMatchObject({ sync: 'synced', starred: 0 });
    } finally {
      await app.close();
    }
  });
});
