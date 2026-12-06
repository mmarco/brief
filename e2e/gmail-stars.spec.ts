import { emailActions, openInboxFilter, setInboxFilter } from './helpers/inbox';
/**
 * Gmail message stars end to end (complete-uat-ws03-chat-threads-stars 4.7) over the Gmail fixture on owned temporary
 * profiles. The star writer (GogStarWriter) runs for real against main's in-process Gmail fake, whose labels live with
 * its draft model in the profile's gog home, so the next Gmail check (a fresh fake in the backfill worker) reads what
 * the writer or an external change (`__briefGmailFixture.setStarred`) did. A check is asked for by connecting the held
 * account again, which starts its run without a consent.
 *
 * Covered: star → Synced with STARRED in the fixture; a later check adopting it; an external unstar after Synced
 * adopted with no write back; rapid toggles ending starred; `oauth-no-star`'s Allow star sync; `…_STARS=offline`, an
 * external change while Not synced keeping the local choice, relaunch sending nothing and Retry sending once; and
 * `…_STARS=hang` with a quit mid-write coming back Not synced (interrupted) with nothing sent; the conversation star of a
 * thread row (unify-inbox-stars 5.2): Remove star unstars each starred message, Star stars the latest message only.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  accountConsentRevision,
  identityCipher,
  loadAccountTokens,
  saveAccountTokens,
} from '../src/connectors/gmail/auth';

const ME = 'fixture-user@gmail.com';
/** Bob's "Lunch?": a message of its own thread, unstarred in the fixture. */
const MESSAGE = 'fx000003';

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

type Hook = {
  setStarred(id: string, on: boolean): boolean;
  labelIds(id: string): string[] | null;
  starWrites(): string[];
};

/** The star writes main's Gmail fake answered in this launch ([] before the fake exists). */
async function starWrites(app: FixtureApplication): Promise<string[]> {
  return app.evaluate(() => {
    const hook = (globalThis as { __briefGmailFixture?: Hook }).__briefGmailFixture;
    try {
      return hook ? hook.starWrites() : [];
    } catch {
      return [];
    }
  });
}
/** An external star change in the fixture's Gmail (the next check reads it). */
const setStarred = (app: FixtureApplication, on: boolean, id: string = MESSAGE): Promise<boolean> =>
  app.evaluate(
    (_electron, [message, value]) =>
      (globalThis as { __briefGmailFixture?: Hook }).__briefGmailFixture!.setStarred(
        message as string,
        value as boolean,
      ),
    [id, on] as const,
  );
/** The message's labels in the fixture's Gmail. */
const labelIds = (app: FixtureApplication, id: string = MESSAGE): Promise<string[] | null> =>
  app.evaluate(
    (_electron, message) => (globalThis as { __briefGmailFixture?: Hook }).__briefGmailFixture!.labelIds(message),
    id,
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
    const { app, page } = await launch(profile, { BRIEF_GMAIL_FIXTURE: '1' }, logs);
    try {
      await page.evaluate(() => window.brief.connectConnector('gmail'));
      await importComplete(page);
      const record = recordOf(profile);
      const { star } = await starOf(page, record);
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 20_000 });
      expect(starRow(profile, record)).toMatchObject({ sync: 'synced', starred: 1 });
      // The fixture's mailbox holds STARRED on that message only.
      expect(await labelIds(app)).toEqual(['INBOX', 'STARRED']);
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
      await expect(star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 20_000 });
      const writes = (await starWrites(app)).slice(1);
      expect(writes.length).toBeGreaterThan(0);
      expect(writes.length).toBeLessThanOrEqual(3);
      expect(writes.at(-1)).toBe(`add ${MESSAGE}`);
      expect(await labelIds(app)).toEqual(['INBOX', 'STARRED']);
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
  test.setTimeout(240_000);
  await withProfile('row-star', info, async (profile, logs) => {
    const { app, page } = await launch(profile, { BRIEF_GMAIL_FIXTURE: '1' }, logs);
    try {
      await page.evaluate(() => window.brief.connectConnector('gmail'));
      await importComplete(page);
      // "Q3 launch sync": fx000001 (the latest message) and its reply fx000002, both starred in Gmail.
      const [latest, reply] = ['fx000001', 'fx000002'] as const;
      const records = [recordOf(profile, latest), recordOf(profile, reply)];
      for (const id of [latest, reply]) expect(await setStarred(app, true, id)).toBe(true);
      await checkUntil(page, () => records.every((record) => providerStarred(profile, record)));
      expect(await starWrites(app)).toEqual([]);

      await page.evaluate(() => {
        location.hash = '/inbox?source=gmail&mode=standard';
      });
      await openInboxFilter(page, 'Starred');
      const starredRow = page
        .getByTestId('inbox-starred-list')
        .locator('.brief-inbox__item')
        .filter({ hasText: 'Q3 launch sync' });
      await expect(starredRow).toHaveCount(1, { timeout: 30_000 });
      await expect(starredRow).toContainText('2 starred messages');
      // A set star stays visible at rest; Remove star is the row's one control.
      const setStar = starredRow.getByTestId('inbox-row-star');
      await expect(setStar).toBeVisible();
      await expect(setStar).toHaveAttribute('aria-pressed', 'true');
      await starredRow.hover();
      await setStar.click();
      // One unstar write per starred message, and the thread leaves Starred.
      await expect.poll(async () => (await starWrites(app)).sort()).toEqual([`remove ${latest}`, `remove ${reply}`]);
      await expect(starredRow).toHaveCount(0, { timeout: 20_000 });
      for (const id of [latest, reply]) expect(await labelIds(app, id)).not.toContain('STARRED');
      // The next Gmail check finds neither message starred.
      await checkUntil(page, () => records.every((record) => !providerStarred(profile, record)));
      expect(await starWrites(app)).toHaveLength(2);

      // Star on the unstarred row stars the thread's latest held message only.
      await setInboxFilter(page, 'Starred', false);
      const row = page.getByTestId('inbox-list').locator('.brief-inbox__item').filter({ hasText: 'Q3 launch sync' });
      await expect(row).toHaveCount(1, { timeout: 30_000 });
      await row.hover();
      const star = row.getByTestId('inbox-row-star');
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => (await starWrites(app)).slice(2)).toEqual([`add ${latest}`]);
      expect(await labelIds(app, latest)).toContain('STARRED');
      expect(await labelIds(app, reply)).not.toContain('STARRED');
      await expect.poll(() => starRow(profile, records[0]!)).toMatchObject({ sync: 'synced', starred: 1 });
      // No other message is changed: the reply keeps no local star.
      expect(starRow(profile, records[1]!)?.starred ?? 0).toBe(0);
      expect(await starWrites(app)).toHaveLength(3);
    } finally {
      await app.close();
    }
  });
});

test('oauth-no-star: shared Google permissions grant stars, then explicit Retry syncs the message', async ({}, info) => {
  test.setTimeout(180_000);
  await withProfile('allow', info, async (profile, logs) => {
    const { app, page } = await launch(profile, { BRIEF_GMAIL_FIXTURE: 'oauth-no-star' }, logs);
    try {
      await page.evaluate(() => window.brief.connectConnector('gmail'));
      await importComplete(page);
      const record = recordOf(profile);
      const gmailRow = async () =>
        (await page.evaluate(() => window.brief.listConnectorStatus())).find((s) => s.id === 'gmail')?.accounts?.[0];
      expect(await gmailRow()).toMatchObject({ gmailSending: 'allowed', gmailStarSync: 'not-enabled' });
      const { message, star } = await starOf(page, record);
      await star.click();
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      await expect(star).toHaveAttribute('title', 'Starred (S) · Review Google permissions');
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', failure: 'consent' });
      expect(await starWrites(app)).toEqual([]);
      await message.hover();
      await message.getByRole('link', { name: 'Review Google permissions' }).click();
      await expect(page.getByTestId(`google-account-${ME}`)).toBeFocused();
      await page.getByTestId(`grant-google-${ME}`).click();
      await expect.poll(async () => (await gmailRow())?.gmailStarSync).toBe('allowed');
      expect(await starWrites(app)).toEqual([]);
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', failure: 'consent' });
      const returned = await starOf(page, record);
      // The local choice still needs the user's explicit retry after account consent.
      await returned.message.getByRole('button', { name: 'Retry star sync' }).click();
      await expect(returned.star).toHaveAttribute('title', 'Starred (S) · Synced', { timeout: 20_000 });
      expect(await starWrites(app)).toEqual([`add ${MESSAGE}`]);
      // The grant was added: reading and sending are unchanged, and the account now syncs stars.
      expect(await gmailRow()).toMatchObject({ state: 'connected', gmailSending: 'allowed', gmailStarSync: 'allowed' });
    } finally {
      await app.close();
    }
  });
});

test('older Google credentials require review per account, preserve data, and remember completion after restart', async ({}, info) => {
  test.setTimeout(300_000);
  await withProfile('permission-review', info, async (profile, logs) => {
    const env = { BRIEF_GMAIL_FIXTURE: '1' };
    let session = await launch(profile, env, logs);
    const rows = () =>
      session.page.evaluate(
        async () => (await window.brief.listConnectorStatus()).find((s) => s.id === 'gmail')?.accounts,
      );
    let record = '';
    try {
      await session.page.evaluate(() => window.brief.connectConnector('gmail'));
      await importComplete(session.page);
      record = recordOf(profile);
      await session.page.evaluate(() => window.brief.connectConnector('gmail'));
      await expect.poll(async () => (await rows())?.length).toBe(2);
      await session.app.close();
      const stateDir = join(profile, 'connector-state');
      for (const key of [ME, 'fixture-work@example.com']) {
        const tokens = loadAccountTokens(stateDir, identityCipher, key);
        expect(tokens).not.toBeNull();
        saveAccountTokens(stateDir, identityCipher, key, tokens!, 0);
      }
      session = await launch(profile, { BRIEF_GMAIL_FIXTURE: 'oauth-pending' }, logs);
      await expect.poll(async () => (await rows())?.filter((r) => r.googleConsentReview).length).toBe(2);
      await session.page.evaluate(() => {
        location.hash = '/settings/google';
      });
      await expect(session.page.getByTestId(`allow-star-sync-gmail-${ME}`)).toHaveCount(0);
      await session.page.getByTestId(`grant-google-${ME}`).click();
      await session.page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
      await expect.poll(async () => (await rows())?.find((r) => r.key === ME)?.googleConsentReview).toBe(true);
      expect(recordOf(profile)).toBe(record);
      await session.app.close();
      session = await launch(profile, env, logs);
      await session.page.evaluate(() => {
        location.hash = '/settings/google';
      });
      await session.page.getByTestId(`grant-google-${ME}`).click();
      await expect.poll(async () => (await rows())?.find((r) => r.key === ME)?.googleConsentReview).toBe(false);
      expect((await rows())?.find((r) => r.key === 'fixture-work@example.com')?.googleConsentReview).toBe(true);
      expect(recordOf(profile)).toBe(record);
      expect(await starWrites(session.app)).toEqual([]);
      await session.app.close();
      expect(accountConsentRevision(stateDir, identityCipher, ME)).toBe(1);
      session = await launch(profile, env, logs);
      await expect.poll(async () => (await rows())?.find((r) => r.key === ME)?.googleConsentReview).toBe(false);
      expect((await rows())?.find((r) => r.key === 'fixture-work@example.com')?.googleConsentReview).toBe(true);
      expect(recordOf(profile)).toBe(record);
    } finally {
      await session.app.close();
    }
  });
});

test('offline: the local choice stays through an external change and a relaunch; Retry sends it once', async ({}, info) => {
  test.setTimeout(300_000);
  await withProfile('offline', info, async (profile, logs) => {
    let session = await launch(profile, { BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_STARS: 'offline' }, logs);
    let record = '';
    try {
      await session.page.evaluate(() => window.brief.connectConnector('gmail'));
      await importComplete(session.page);
      record = recordOf(profile);
      // Starred in Gmail first; the check brings it in as the message's own star.
      expect(await setStarred(session.app, true)).toBe(true);
      await checkUntil(session.page, () => providerStarred(profile, record));
      const { star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('aria-pressed', 'true');
      // Unstar in Brief: Gmail cannot be reached, so the choice stays local and Not synced.
      await star.click();
      await expect(star).toHaveAttribute('title', "Star (S) · Couldn't reach Gmail", { timeout: 20_000 });
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 0, failure: 'network' });
      // An external change while Not synced: the checks observe it, and the local unstar is kept.
      expect(await setStarred(session.app, false)).toBe(true);
      await checkUntil(session.page, () => !providerStarred(profile, record));
      expect(await setStarred(session.app, true)).toBe(true);
      await checkUntil(session.page, () => providerStarred(profile, record));
      expect(starRow(profile, record)).toMatchObject({ sync: 'not-synced', starred: 0, failure: 'network' });
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      expect(await starWrites(session.app)).toEqual([`remove ${MESSAGE}`]);
    } finally {
      await session.app.close();
    }
    // Relaunch, online: the star is still Not synced and nothing is sent by itself.
    session = await launch(profile, { BRIEF_GMAIL_FIXTURE: '1' }, logs);
    try {
      const { message, star } = await starOf(session.page, record);
      await expect(star).toHaveAttribute('title', "Star (S) · Couldn't reach Gmail");
      await expect(star).toHaveAttribute('aria-pressed', 'false');
      expect(await starWrites(session.app)).toEqual([]);
      await message.hover();
      await message.getByRole('button', { name: "Couldn't reach Gmail" }).click();
      await expect(star).toHaveAttribute('title', 'Star (S) · Synced', { timeout: 20_000 });
      await expect.poll(() => starWrites(session.app)).toEqual([`remove ${MESSAGE}`]);
      expect(await labelIds(session.app)).toEqual(['INBOX']);
      await expect(star).toHaveAttribute('aria-pressed', 'false');
    } finally {
      await session.app.close();
    }
  });
});

test('hang: a quit mid-write comes back Not synced (interrupted), and nothing is sent until Retry', async ({}, info) => {
  test.setTimeout(240_000);
  await withProfile('hang', info, async (profile, logs) => {
    let session = await launch(profile, { BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_STARS: 'hang' }, logs);
    let record = '';
    try {
      await session.page.evaluate(() => window.brief.connectConnector('gmail'));
      await importComplete(session.page);
      record = recordOf(profile);
      const { star } = await starOf(session.page, record);
      await star.click();
      await expect(star).toHaveAttribute('title', 'Starred (S) · Saving…', { timeout: 20_000 });
      await expect.poll(() => starWrites(session.app)).toEqual([`add ${MESSAGE}`]);
      expect(starRow(profile, record)).toMatchObject({ sync: 'saving', starred: 1 });
    } finally {
      // Quit while the write hangs.
      await session.app.close();
    }
    session = await launch(profile, { BRIEF_GMAIL_FIXTURE: '1' }, logs);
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
