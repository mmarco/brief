import { emailActions } from './helpers/inbox';
/**
 * Outlook message stars end to end (complete-uat-ws03-chat-threads-stars 5.4) over the Outlook fixture
 * (BRIEF_OUTLOOK_MAIL_FIXTURE, src/connectors/outlook-mail/test-fixtures.ts) on owned temporary profiles. The star
 * writer (GraphStarWriter) runs for real in main against the fixture's fake Graph, whose flag PATCH changes the
 * message and queues a change for the folder's next delta. The fixture's sign-in grants mail reading only, so star
 * sync starts not allowed (Outlook's mirror of Gmail's `oauth-no-star`) and Allow star sync asks for Mail.ReadWrite.
 *
 * The corpus lives in each process's memory, so the tests that read a check's result run their walks in main
 * (BRIEF_BACKFILL_IN_PROCESS=1) and share main's fixture; the worker-mode test runs acquisition through the backfill
 * utilityProcess and asserts only what main's fixture saw (its star writes) and the star's state. A relaunch starts
 * from the corpus' default flags. A check is asked for by connecting the held account again, which starts its run
 * without a consent. The dev-only hook `globalThis.__briefOutlookFixture` (src/main/devFixtures.ts) reads the star
 * writes, sets a flag as an external change, and reads a flag.
 *
 * Covered: Allow star sync from the message, then star → Synced with the flag set; a later check adopting it; an
 * external unflag after Synced adopted with no write back; rapid toggles ending starred; `…_STARS=offline`, an
 * external change while Not synced keeping the local choice, relaunch sending nothing and Retry sending once;
 * `…_STARS=hang` with a quit mid-write coming back Not synced (interrupted) with nothing sent; admin-approval consent
 * leaving the star Not synced; and the same star write from worker mode.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const PERSONAL = 'fixture-user@outlook.com';
const PKEY = `9188040d-6c67-4c5b-b112-36a304b66dad:${PERSONAL}`;
/** "Weekly build notes": an Inbox message of its own conversation, unflagged in the fixture. */
const MESSAGE = 'fx-p-in-2';

type FixtureApplication = Pick<ElectronApplication, 'firstWindow' | 'evaluate' | 'close'>;

interface Session {
  app: FixtureApplication;
  page: Page;
}
type FlagStatus = 'flagged' | 'notFlagged' | 'complete';
type Hook = {
  starWrites(): string[];
  setFlag(id: string, status: FlagStatus): boolean;
  flagOf(id: string): FlagStatus | null;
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
      ? await launchServices(profile, { ...process.env, ...env, BRIEF_NOTESTORE_PATH: join(profile, 'absent') })
      : await electron.launch({
          args: ['.', '--user-data-dir=' + profile],
          env: { ...process.env, ...env, BRIEF_NOTESTORE_PATH: join(profile, 'absent') },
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

/** Add Microsoft account (the personal mailbox first) and wait until its import is complete. */
async function addPersonal(profile: string, page: Page): Promise<void> {
  await page.evaluate(() => window.brief.connectConnector('outlook-mail'));
  await expect
    .poll(() => sql(profile, 'SELECT 1 FROM outlook_mail_messages WHERE message_id=?', MESSAGE).length, {
      timeout: 60_000,
    })
    .toBe(1);
  await expect
    .poll(
      () =>
        page.evaluate(
          async () =>
            (await window.brief.inspectionSummaries()).find((r) => r.source === 'outlook-mail' && r.accountId)?.phase,
        ),
      { timeout: 60_000 },
    )
    .toBe('complete');
}

const hook = <K extends keyof Hook>(app: FixtureApplication, name: K, ...args: Parameters<Hook[K]>) =>
  app.evaluate(
    (_electron, [k, a]) => {
      const h = (globalThis as { __briefOutlookFixture?: Record<string, (...x: unknown[]) => unknown> })
        .__briefOutlookFixture!;
      return h[k as string]!(...(a as unknown[]));
    },
    [name, args] as const,
  ) as Promise<ReturnType<Hook[K]>>;
const starWrites = (app: FixtureApplication) => hook(app, 'starWrites');
const setFlag = (app: FixtureApplication, status: FlagStatus) => hook(app, 'setFlag', MESSAGE, status);
const flagOf = (app: FixtureApplication) => hook(app, 'flagOf', MESSAGE);

const accountId = (profile: string): string =>
  sql<{ id: string }>(profile, "SELECT id FROM source_accounts WHERE source='outlook-mail' AND account_key=?", PKEY)[0]!
    .id;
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
/** The personal account's Settings row: whether it allows star sync. */
const starSync = async (page: Page) =>
  (await page.evaluate(() => window.brief.listConnectorStatus()))
    .find((s) => s.id === 'outlook-mail')
    ?.accounts?.find((a) => a.label === 'fixture-user@outlook.com')?.microsoft?.starSync;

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
      { timeout: 60_000, intervals: [500] },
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

test('Allow star sync from the message, star syncs to the flag, a later check adopts external changes, rapid toggles end starred', async ({}, info) => {
  test.setTimeout(240_000);
  await withProfile('synced', info, async (profile, logs) => {
    const { app, page } = await launch(profile, IN_PROCESS, logs);
    try {
      await addPersonal(profile, page);
      const record = recordOf(profile);
      expect(await starSync(page)).toBe('not-enabled');
      const { message, star } = await starOf(page, record);
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      // Star sync is not allowed yet: the star is kept in Brief, Not synced, and nothing reaches Outlook.
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Allow star sync in Outlook');
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', failure: 'consent' });
      expect(await starWrites(app)).toEqual([]);
      await message.hover();
      await message.getByRole('button', { name: 'Allow star sync in Outlook' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('Stars you set in Brief appear in Outlook');
      await dialog.getByRole('button', { name: 'Allow star sync' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 20_000 });
      expect(starRow(profile, record)).toMatchObject({ sync: 'synced', starred: 1 });
      expect(await flagOf(app)).toBe('flagged');
      expect(await starWrites(app)).toEqual([`flagged ${MESSAGE}`]);
      expect(await starSync(page)).toBe('allowed');

      // The next check reads the flag: the provider is the truth again, and it is starred.
      await checkUntil(page, () => providerStarred(profile, record) && starRow(profile, record) === null);
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced');

      // Unflagged in Outlook after Synced: the next check adopts it and nothing is written back.
      expect(await setFlag(app, 'notFlagged')).toBe(true);
      await checkUntil(page, () => !providerStarred(profile, record));
      await expect(star).toHaveAttribute('aria-pressed', 'false', { timeout: 20_000 });
      expect(starRow(profile, record)).toBeNull();
      expect(await starWrites(app)).toEqual([`flagged ${MESSAGE}`]);

      // Star, unstar, star again quickly: one write at a time, the newest choice last, ending starred and Synced.
      // An unstarred star shows on hover only, and the check re-drew the reader.
      await message.hover();
      await star.click();
      await star.click();
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 20_000 });
      const writes = (await starWrites(app)).slice(1);
      expect(writes.length).toBeGreaterThan(0);
      expect(writes.length).toBeLessThanOrEqual(3);
      expect(writes.at(-1)).toBe(`flagged ${MESSAGE}`);
      expect(await flagOf(app)).toBe('flagged');
      expect(starRow(profile, record)).toMatchObject({ sync: 'synced', starred: 1 });
    } finally {
      await app.close();
    }
  });
});

test('offline: the local choice stays through an external change and a relaunch; Retry sends it once', async ({}, info) => {
  test.setTimeout(300_000);
  await withProfile('offline', info, async (profile, logs) => {
    let session = await launch(profile, { ...IN_PROCESS, BRIEF_OUTLOOK_MAIL_FIXTURE_STARS: 'offline' }, logs);
    let record = '';
    try {
      await addPersonal(profile, session.page);
      record = recordOf(profile);
      // Allow star sync from Settings (by account).
      expect(
        await session.page.evaluate((id) => window.brief.allowStarSync({ accountId: id }), accountId(profile)),
      ).toEqual({ allowed: true });
      // Flagged in Outlook first; the check brings it in as the message's own star.
      expect(await setFlag(session.app, 'flagged')).toBe(true);
      await checkUntil(session.page, () => providerStarred(profile, record));
      const { star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      // Unstar in Brief: Outlook cannot be reached, so the choice stays local and Not synced.
      await star.click();
      await expect(star).toHaveAttribute('title', "Star (S) · Couldn't reach Outlook", { timeout: 20_000 });
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 0, failure: 'network' });
      // An external change while Not synced: the checks observe it, and the local unstar is kept.
      expect(await setFlag(session.app, 'notFlagged')).toBe(true);
      await checkUntil(session.page, () => !providerStarred(profile, record));
      expect(await setFlag(session.app, 'flagged')).toBe(true);
      await checkUntil(session.page, () => providerStarred(profile, record));
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 0, failure: 'network' });
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      expect(await starWrites(session.app)).toEqual([`notFlagged ${MESSAGE}`]);
    } finally {
      await session.app.close();
    }
    // Relaunch, online: the star is still Not synced and nothing is sent by itself.
    session = await launch(profile, IN_PROCESS, logs);
    try {
      const { message, star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('title', "Star (S) · Couldn't reach Outlook");
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      expect(await starWrites(session.app)).toEqual([]);
      await message.hover();
      await message.getByRole('button', { name: "Couldn't reach Outlook" }).click();
      await expect(star).toHaveAttribute('title', 'Star (S) · Synced', { timeout: 20_000 });
      await expect.poll(() => starWrites(session.app)).toEqual([`notFlagged ${MESSAGE}`]);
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
    let session = await launch(profile, { ...IN_PROCESS, BRIEF_OUTLOOK_MAIL_FIXTURE_STARS: 'hang' }, logs);
    let record = '';
    try {
      await addPersonal(profile, session.page);
      record = recordOf(profile);
      expect(
        await session.page.evaluate((id) => window.brief.allowStarSync({ accountId: id }), accountId(profile)),
      ).toEqual({ allowed: true });
      const { star } = await starOf(session.page, record);
      await star.click();
      await expect(star).toHaveAttribute('title', 'Starred (S) · Saving…', { timeout: 20_000 });
      await expect.poll(() => starWrites(session.app)).toEqual([`flagged ${MESSAGE}`]);
      expect(starRow(profile, record)).toMatchObject({ sync: 'saving', starred: 1 });
    } finally {
      // Quit while the write hangs.
      await session.app.close();
    }
    session = await launch(profile, IN_PROCESS, logs);
    try {
      const { star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('title', 'Starred (S) · Not synced · Retry');
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 1, failure: 'interrupted' });
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(await starWrites(session.app)).toEqual([]);
      expect(providerStarred(profile, record)).toBe(false);
    } finally {
      await session.app.close();
    }
  });
});

test('admin-approval consent leaves the star Not synced', async ({}, info) => {
  test.setTimeout(180_000);
  await withProfile('admin', info, async (profile, logs) => {
    // The admin-approval mode refuses write grants for every account (src/main/microsoft/testing/fixtureAuth.ts);
    // the personal account still reads, so it has a message to star.
    const { app, page } = await launch(
      profile,
      { BRIEF_OUTLOOK_MAIL_FIXTURE: 'admin-approval', BRIEF_BACKFILL_IN_PROCESS: '1' },
      logs,
    );
    try {
      await addPersonal(profile, page);
      const record = recordOf(profile);
      const { message, star } = await starOf(page, record);
      await star.click();
      await expect(star).toHaveAttribute('title', 'Starred (S) · Allow star sync in Outlook');
      await message.hover();
      await message.getByRole('button', { name: 'Allow star sync in Outlook' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Allow star sync' }).click();
      await expect(dialog.getByRole('status')).toHaveText('An administrator must approve star sync for this account.');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toHaveCount(0);
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Allow star sync in Outlook');
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 1, failure: 'consent' });
      expect(sql(profile, 'SELECT state FROM microsoft_star_write_consent')).toEqual([
        { state: 'admin-approval-needed' },
      ]);
      // Settings' Allow star sync gets the same answer, and the account still reads.
      expect(await page.evaluate((id) => window.brief.allowStarSync({ accountId: id }), accountId(profile))).toEqual({
        allowed: false,
        needsAdminApproval: true,
      });
      expect(await starSync(page)).toBe('not-enabled');
      expect(await starWrites(app)).toEqual([]);
      expect(await flagOf(app)).toBe('notFlagged');
    } finally {
      await app.close();
    }
  });
});

test('worker mode: the star write runs in main while acquisition runs in the backfill worker', async ({}, info) => {
  test.setTimeout(180_000);
  await withProfile('worker', info, async (profile, logs) => {
    const { app, page } = await launch(profile, { BRIEF_OUTLOOK_MAIL_FIXTURE: '1' }, logs);
    try {
      await addPersonal(profile, page);
      const record = recordOf(profile);
      expect(await page.evaluate((id) => window.brief.allowStarSync({ accountId: id }), accountId(profile))).toEqual({
        allowed: true,
      });
      const { star } = await starOf(page, record);
      await star.click();
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 20_000 });
      await star.click();
      await expect(star).toHaveAttribute('title', 'Star (S) · Synced', { timeout: 20_000 });
      expect(await starWrites(app)).toEqual([`flagged ${MESSAGE}`, `notFlagged ${MESSAGE}`]);
      expect(starRow(profile, record)).toMatchObject({ sync: 'synced', starred: 0 });
    } finally {
      await app.close();
    }
  });
});
