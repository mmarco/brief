import { openContent } from './helpers/settings';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';
import { closeInboxViews, openInboxViews, inboxViewMenu } from './helpers/inbox';
import { connectGmailDefaultSix } from './helpers/fixtureMailSources';
/**
 * move-list-reads-off-main: Content, Inbox, People and a Contact page are
 * answered by the reader utilityProcess, none of their requests holds the
 * main thread, and a reader that dies is replaced by the next read.
 *
 * Stock Electron (not the LaunchServices bundle) so the main process's
 * output, where the registry logs a slow handler, reaches the test. The
 * Gmail and iMessage fixtures' participants are the People and Contacts.
 */
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import Database from 'better-sqlite3';
import { join, resolve } from 'node:path';

/**
 * Connects the fixture sources: Gmail signs in to the fixture Gmail web app over the removed gog fixture's default six
 * (browser session), and iMessage connects its local fixture (not on Windows). Returns the connected sources.
 */
async function connectFixtureSources(
  app: ElectronApplication,
  page: Page,
  dir: string,
): Promise<('gmail' | 'imessage')[]> {
  await connectGmailDefaultSix(app, page, dir);
  if (process.platform === 'win32') return ['gmail'];
  const state = await page.evaluate(() => window.brief.connectConnector('imessage'));
  expect(state.status, `imessage: ${state.error ?? ''}`).toBe('connected');
  return ['gmail', 'imessage'];
}

const MOVED = [
  'inspectionSummaries',
  'listInspectedContent',
  'listContactsPage',
  'getContact',
  'getContactComposition',
  'listContactInteractions',
];

test("the window's Content and Contacts reads run in the reader, and a dead reader is replaced", async () => {
  test.setTimeout(120_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(dir, { imessage: true });
  let app: ElectronApplication | undefined;
  const output: string[] = [];
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_IMESSAGE_FIXTURE: '1',
        BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
        BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
      },
    });
    app.process().stdout?.on('data', (chunk) => output.push(String(chunk)));
    app.process().stderr?.on('data', (chunk) => output.push(String(chunk)));
    const readers = (): Promise<number[]> =>
      app!.evaluate(({ app: electronApp }) =>
        electronApp
          .getAppMetrics()
          .filter((m) => m.type === 'Utility' && m.name === 'Brief reader-foreground')
          .map((m) => m.pid),
      );
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await connectFixtureSources(app, page, dir);

    await openContent(page);
    await expect(page.locator('[data-testid="content-list"] > li').first()).toBeVisible();
    await expect(page.getByTestId('page-label')).toContainText('Page 1 of 1');
    await expect.poll(readers).toHaveLength(1);
    const first = (await readers())[0]!;

    await page.evaluate(() => {
      location.hash = '/inbox?source=imessage&mode=standard';
    });
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();

    // The Contact projection runs a few seconds after the imports.
    await expect
      .poll(
        () => page.evaluate(async () => (await window.brief.listContactsPage({ limit: 50, filter: 'all' })).total),
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
    // Navigation starts as the icon rail; the People link is in the wide sidebar (dock-assistant-beside-search).
    await page.getByRole('button', { name: 'Expand navigation', exact: true }).click();
    await page
      .getByRole('link', { name: /^People\b/ })
      .first()
      .click();
    // All contacts lists the people the user knows; the fixture's senders are Unknown, so open their scope
    // (restructure-people-three-tabs).
    await page.getByRole('tab', { name: 'All contacts', exact: true }).click();
    await page.getByTestId('people-group-picker').click();
    await page.getByRole('menuitemradio', { name: 'Unknown senders', exact: true }).click();
    await expect.poll(async () => page.locator('.contact-list__link').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    for (const filter of ['Services', 'People']) {
      await page
        .locator('.contact-list__filter')
        .getByRole('button', { name: new RegExp(`^${filter}`) })
        .click();
      await expect(page.getByTestId('people-list-page')).toBeVisible();
    }
    await expect.poll(async () => page.locator('.contact-list__link').count(), { timeout: 30_000 }).toBeGreaterThan(0);
    await page.locator('.contact-list__link').first().click();
    await expect(page.getByTestId('people-detail-page')).toBeVisible();
    await expect(page.getByTestId('contact-content')).toBeVisible();
    expect(await readers()).toEqual([first]);

    // A reader that dies fails only its own reads; the next read starts a new one.
    // The Contact page may read again right away (its conversation's thumbnail
    // leases, a source change), so a replacement can already be running.
    process.kill(first, 'SIGKILL');
    await expect.poll(readers).not.toContain(first);
    await openContent(page);
    await expect(page.locator('[data-testid="content-list"] > li').first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(readers).toHaveLength(1);
    expect((await readers())[0]).not.toBe(first);

    const held = output
      .join('')
      .split('\n')
      .filter((line) => line.includes('held the main thread'));
    expect(held.filter((line) => MOVED.some((name) => line.includes(`[ipc] ${name} `)))).toEqual([]);
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});

/*
 * complete-uat-ws10-navigation-recovery F02 (task 2.7): the foreground and
 * background reader lanes fail independently. Each lane's pid comes from
 * `app.getAppMetrics()` (`Brief reader-foreground`, `Brief reader-background`);
 * signals go only to this owned instance's processes.
 */
type Lane = 'foreground' | 'background';

async function launchLanes(dir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${dir}`],
    env: {
      ...process.env,
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_IMESSAGE_FIXTURE: '1',
      BRIEF_IMSG_BINARY: resolve('seeds/imsg-fixture/imsg-stub.sh'),
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  await page.setViewportSize({ width: 1440, height: 900 });
  const sources = await connectFixtureSources(app, page, dir);
  // Imports finished, so the rows a lane failure must not move are settled.
  await expect
    .poll(
      () =>
        page.evaluate(async (wanted) => {
          const summaries = await window.brief.inspectionSummaries();
          return wanted.every((source) =>
            summaries.some((s) => s.source === source && s.accountId && s.phase === 'complete'),
          );
        }, sources),
      { timeout: 60_000 },
    )
    .toBe(true);
  return { app, page };
}

const lanePids = (app: ElectronApplication, lane: Lane): Promise<number[]> =>
  app.evaluate(
    ({ app: electronApp }, name) =>
      electronApp
        .getAppMetrics()
        .filter((m) => m.type === 'Utility' && m.name === name)
        .map((m) => m.pid),
    `Brief reader-${lane}`,
  );

async function lanePid(app: ElectronApplication, lane: Lane): Promise<number> {
  await expect.poll(() => lanePids(app, lane), { timeout: 20_000 }).toHaveLength(1);
  return (await lanePids(app, lane))[0]!;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const contentRows = (page: Page): Promise<string[]> =>
  page.locator('[data-testid="content-list"] > li').allInnerTexts();
const inboxRows = (page: Page): Promise<string[]> => page.getByTestId('inbox-row').allInnerTexts();
/**
 * The Inbox counts the window holds: the unread count on Inbox in the sidebar and each option of the Inbox View
 * selector, whose accessible name carries its count (compact-inbox-density-and-controls D2). The menu opens for the
 * read and closes again.
 */
const inboxFilterCounts = async (page: Page): Promise<string> => {
  const inbox = await page.locator('a.sidebar__inbox-link').innerText();
  await openInboxViews(page);
  const views = await inboxViewMenu(page)
    .getByRole('menuitemradio')
    .evaluateAll((items) => items.map((item) => item.getAttribute('aria-label')).join('\n'));
  await closeInboxViews(page);
  return `${inbox}\n${views}`;
};

/** Aggregates only: how many records and read choices the owned profile holds. */
const auditCounts = (dir: string): { records: number; readState: number } => {
  const db = new Database(join(dir, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    const count = (sql: string): number => (db.prepare(sql).pluck().get() as number) ?? 0;
    return {
      records: count('SELECT COUNT(*) FROM rag_documents'),
      readState: count('SELECT COUNT(*) FROM record_read_state'),
    };
  } finally {
    db.close();
  }
};

/**
 * The held list keeps every row: the same number, none blank. Row text is not compared, because the Contact projection
 * still renames senders (a formatted phone number, a Contact's name) after the import completes.
 */
const expectSameRows = (now: string[], before: string[]): void => {
  expect(now).toHaveLength(before.length);
  for (const row of now) expect(row.trim().length).toBeGreaterThan(0);
};

test('SIGKILL the background lane: foreground navigation unaffected, held rows and counts stay', async () => {
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(dir, { imessage: true });
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launchLanes(dir));
    await openContent(page);
    await expect(page.locator('[data-testid="content-list"] > li').first()).toBeVisible();
    // All sources: the fixtures' unread messages give the Inbox counts a number to hold.
    await page.evaluate(() => {
      location.hash = '/inbox?mode=standard';
    });
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    await expect(page.getByTestId('sidebar-inbox-unread')).toContainText(/\d/);
    // Projection and the count re-reads still move the numbers after the import completes; capture them once two
    // reads three seconds apart agree (rows too), so only the lane failure is left to move them.
    let counts = '';
    let rows: Awaited<ReturnType<typeof inboxRows>> = [] as never;
    await expect
      .poll(
        async () => {
          const before = JSON.stringify([await inboxFilterCounts(page), await inboxRows(page)]);
          await page.waitForTimeout(3_000);
          counts = await inboxFilterCounts(page);
          rows = await inboxRows(page);
          return before === JSON.stringify([counts, rows]);
        },
        { timeout: 90_000, intervals: [0] },
      )
      .toBe(true);
    const foreground = await lanePid(app, 'foreground');

    await page.evaluate(() => window.brief.backgroundReads.inspectionSummaries());
    const background = await lanePid(app, 'background');
    expect(background).not.toBe(foreground);

    // Quiet reads are in flight on the background lane when it dies.
    await page.evaluate(() => {
      const owner = window as typeof window & { __ws10Quiet?: Promise<string[]> };
      owner.__ws10Quiet = Promise.allSettled([
        window.brief.backgroundReads.inspectionSummaries(),
        window.brief.backgroundReads.inspectionSummaries(),
        window.brief.backgroundReads.inspectionSummaries(),
      ]).then((results) => results.map((r) => r.status));
    });
    process.kill(background, 'SIGKILL');
    await expect.poll(() => lanePids(app!, 'background')).not.toContain(background);
    await page.evaluate(() => (window as typeof window & { __ws10Quiet?: Promise<string[]> }).__ws10Quiet);

    // The held Inbox keeps its rows and its numbers: no false zero, no blank list.
    await page.waitForTimeout(3_000);
    expectSameRows(await inboxRows(page), rows);
    expect(await inboxFilterCounts(page)).toBe(counts);

    // Foreground navigation is unaffected and stays on the same foreground lane.
    await openContent(page);
    await expect(page.locator('[data-testid="content-list"] > li').first()).toBeVisible();
    await page.evaluate(() => {
      location.hash = '/inbox?mode=standard';
    });
    await expect(page.getByTestId('inbox-row').first()).toBeVisible();
    expectSameRows(await inboxRows(page), rows);
    await expect.poll(() => inboxFilterCounts(page)).toBe(counts);
    expect(await lanePids(app, 'foreground')).toEqual([foreground]);

    // The next quiet read forks a new background lane.
    await page.evaluate(() => window.brief.backgroundReads.inspectionSummaries());
    const replacement = await lanePid(app, 'background');
    expect(replacement).not.toBe(background);
    expect(await lanePids(app, 'foreground')).toEqual([foreground]);
  } finally {
    await app?.close();
    ownedProfile.cleanup();
  }
});

test('SIGSTOP the foreground lane: the read fails at 30 s with Retry and the background lane is untouched', async () => {
  test.skip(process.platform === 'win32', 'SIGSTOP is unavailable on Windows');
  test.setTimeout(240_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(dir, { imessage: true });
  let app: ElectronApplication | undefined;
  let stopped: number | undefined;
  try {
    let page: Page;
    ({ app, page } = await launchLanes(dir));
    await openContent(page);
    await expect(page.locator('[data-testid="content-list"] > li').first()).toBeVisible();
    await expect(page.getByTestId('page-label')).toContainText('Page 1 of 1');
    const rows = await contentRows(page);
    const foreground = await lanePid(app, 'foreground');
    await page.evaluate(() => window.brief.backgroundReads.inspectionSummaries());
    const background = await lanePid(app, 'background');

    // Refresh is an explicit foreground read of the list on screen.
    process.kill(foreground, 'SIGSTOP');
    stopped = foreground;
    const started = Date.now();
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();

    // While the foreground lane hangs, the background lane still answers.
    const quiet = await page.evaluate(async () => (await window.brief.backgroundReads.inspectionSummaries()).length);
    expect(quiet).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(25_000);

    const retry = page.getByRole('alert').getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible({ timeout: 60_000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(29_000);
    // The hung lane is ended; the background lane is the same process.
    await expect.poll(() => alive(foreground), { timeout: 15_000 }).toBe(false);
    stopped = undefined;
    expect(await lanePids(app, 'background')).toEqual([background]);

    await retry.click();
    await expect(page.locator('[data-testid="content-list"] > li').first()).toBeVisible({ timeout: 30_000 });
    expect(await contentRows(page)).toEqual(rows);
    const replacement = await lanePid(app, 'foreground');
    expect(replacement).not.toBe(foreground);
    expect(await lanePids(app, 'background')).toEqual([background]);
  } finally {
    if (stopped !== undefined && alive(stopped)) process.kill(stopped, 'SIGKILL');
    await app?.close();
    ownedProfile.cleanup();
  }
});

test('Retry after a reader death returns the same rows', async () => {
  test.skip(process.platform === 'win32', 'This in-flight read control requires POSIX SIGSTOP');
  test.setTimeout(180_000);
  const ownedProfile = createTestProfile();
  const dir = ownedProfile.profileDir;
  if (process.platform === 'win32') await seedRetainedAppleFixtures(dir, { imessage: true });
  let app: ElectronApplication | undefined;
  let stopped: number | undefined;
  try {
    let page: Page;
    ({ app, page } = await launchLanes(dir));
    await openContent(page);
    await expect(page.locator('[data-testid="content-list"] > li').first()).toBeVisible();
    await expect(page.getByTestId('page-label')).toContainText('Page 1 of 1');
    const rows = await contentRows(page);
    const before = auditCounts(dir);
    const foreground = await lanePid(app, 'foreground');

    // The lane dies while it holds the Content read (F02-a): the hang makes sure
    // the Refresh read is dispatched before the kill.
    process.kill(foreground, 'SIGSTOP');
    stopped = foreground;
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await page.waitForTimeout(1_000);
    process.kill(foreground, 'SIGKILL');
    stopped = undefined;

    const retry = page.getByRole('alert').getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible({ timeout: 20_000 });
    await retry.click();
    await expect(page.locator('[data-testid="content-list"] > li').first()).toBeVisible({ timeout: 30_000 });
    expect(await contentRows(page)).toEqual(rows);
    expect(await lanePid(app, 'foreground')).not.toBe(foreground);
    // Read-only audit: no record and no read choice was added or removed.
    expect(auditCounts(dir)).toEqual(before);
  } finally {
    if (stopped !== undefined && alive(stopped)) process.kill(stopped, 'SIGKILL');
    await app?.close();
    ownedProfile.cleanup();
  }
});
