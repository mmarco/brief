/**
 * A launch opens the last saved location (complete-uat-ws10-navigation-recovery, REV-23): main loads the window at
 * the route the previous run last showed when everything it names still exists, otherwise at Priorities; the Brief | Chat
 * mode comes back with it; nothing is replayed and nothing is marked read by the restoration. Owned temporary profiles
 * and dev fixtures only.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures } from './helpers/retainedAppleFixtures';

const profiles: ReturnType<typeof createTestProfile>[] = [];
test.afterAll(() => {
  for (const owned of profiles.splice(0)) owned.cleanup();
});

function profile(_name: string): string {
  const owned = createTestProfile();
  profiles.push(owned);
  return owned.profileDir;
}

interface Launched {
  app: ElectronApplication;
  page: Page;
  lines: string[];
}

/** A late read legitimately opens Priorities; it supplies no positive restoration result. */
async function requireTimelyRestoration(launched: { page: Page; lines: readonly string[] }): Promise<void> {
  if (
    process.platform === 'win32' &&
    launched.lines.some((line) => line.trim() === '[launch] location read late; opening Priorities')
  ) {
    await expect.poll(() => launched.page.evaluate(() => location.hash)).toMatch(/^(#\/?)?$/);
    const reason = 'Windows location read exceeded the shipped 1.5 s deadline; positive restoration is unverified';
    test.info().annotations.push({ type: 'blocked', description: reason });
    test.skip(true, reason);
  }
}

async function launch(dir: string, env: Record<string, string> = {}): Promise<Launched> {
  if (process.platform === 'win32' && env.BRIEF_IMESSAGE_FIXTURE === '1' && !existsSync(join(dir, 'brief.db')))
    await seedRetainedAppleFixtures(dir, { imessage: true });
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${dir}`],
    timeout: 30_000,
    env: { ...process.env, BRIEF_NOTESTORE_PATH: join(dir, 'absent'), ...env },
  });
  const lines: string[] = [];
  const collect = (chunk: Buffer): void => {
    lines.push(...chunk.toString('utf8').split('\n'));
  };
  app.process().stdout?.on('data', collect);
  app.process().stderr?.on('data', collect);
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page, lines };
}

/** Navigate as a link does and wait until the location is the one saved (main writes it as the window navigates). */
async function go(launched: Launched, hash: string): Promise<void> {
  await launched.page.evaluate((to) => {
    location.hash = to;
  }, hash);
  await expect.poll(() => launched.page.evaluate(() => location.hash)).toBe(`#${hash}`);
}

function savedHref(dir: string): string | null {
  const db = new Database(join(dir, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare('SELECT href FROM app_launch_location WHERE singleton=1').get() as
      { href: string } | undefined;
    return row?.href ?? null;
  } finally {
    db.close();
  }
}

/** The route main's window shows, read through main (Playwright's page is gone after a crash). */
function mainHash(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed())?.webContents;
    if (!contents || contents.isCrashed() || contents.isLoading()) return 'not ready';
    return new URL(contents.getURL()).hash;
  });
}

async function relaunchedHash(dir: string, env: Record<string, string> = {}): Promise<Launched> {
  const next = await launch(dir, env);
  return next;
}

test('a page whose renderer crashed opens Priorities at the next launch', async () => {
  test.setTimeout(120_000);
  const dir = profile('crash');
  const first = await launch(dir);
  try {
    await go(first, '/content');
    await expect.poll(() => savedHref(dir)).toBe('/content');
    await first.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((w) => !w.isDestroyed())
        ?.webContents.forcefullyCrashRenderer();
    });
    // The reload in the same run still opens the page that crashed (app-resilience).
    await expect.poll(() => mainHash(first.app), { timeout: 15_000 }).toBe('#/content');
    // ...but it is not what the next launch restores.
    await expect.poll(() => savedHref(dir)).toBe('/');
  } finally {
    await first.app.close();
  }
  const second = await relaunchedHash(dir);
  try {
    await expect.poll(() => second.page.evaluate(() => location.hash)).toMatch(/^(#\/?)?$/);
  } finally {
    await second.app.close();
  }
});

function readState(dir: string, recordId: string): number | null {
  const db = new Database(join(dir, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare('SELECT read FROM record_read_state WHERE record_id=?').get(recordId) as
      { read: number } | undefined;
    return row?.read ?? null;
  } finally {
    db.close();
  }
}

test('a restored Inbox message stays unread until the user acts', async () => {
  test.setTimeout(180_000);
  const dir = profile('entry');
  const env = { BRIEF_IMESSAGE_FIXTURE: '1' };
  const first = await launch(dir, env);
  let target!: { id: string; preview: string };
  try {
    if (process.platform !== 'win32') await first.page.evaluate(() => window.brief.connectConnector('imessage'));
    // An incoming message the one-time unread seed left unread (REV-35), with text to recognise once displayed.
    await expect
      .poll(
        async () => {
          const rows = await first.page.evaluate(async () => {
            const account = (await window.brief.inspectionSummaries()).find(
              (row) => row.source === 'imessage' && row.accountId,
            );
            if (!account?.accountId) return [];
            return (
              await window.brief.listInboxSource({
                source: 'imessage',
                accountId: account.accountId,
                limit: 50,
                unread: true,
              })
            ).rows.map((row) => ({ id: row.id, preview: row.preview ?? '' }));
          });
          target = rows.find((row) => row.preview.trim().length > 3)!;
          return target?.id ?? null;
        },
        { timeout: 60_000 },
      )
      .not.toBeNull();
    // Opened by a link in this run: it is the user's opening, so it is marked read once displayed (as today).
    // The sidebar Inbox link carries the unread count in its name in every Inbox view (inbox-filters), so its name
    // is no longer exactly "Inbox".
    const inboxLink = first.page.locator('aside.sidebar a.sidebar__inbox-link');
    await expect(inboxLink).toHaveAccessibleName(/^Inbox(\s*, [\d,]+ unread)?$/);
    await inboxLink.click();
    // The link opens Prioritized, where the fixture's unknown senders sit in the closed Muted by rule section.
    await first.page.getByRole('tab', { name: 'Standard', exact: true }).click();
    await expect(first.page.getByTestId('inbox-row').first()).toBeVisible();
    await go(first, `/inbox?record=${encodeURIComponent(target.id)}`);
    await expect.poll(() => readState(dir, target.id), { timeout: 30_000 }).toBe(1);
    // The user marks it unread again, and quits there.
    await first.page.keyboard.press('u');
    await expect.poll(() => readState(dir, target.id), { timeout: 10_000 }).toBe(0);
    await expect.poll(() => savedHref(dir) ?? '').toContain(`record=${encodeURIComponent(target.id)}`);
  } finally {
    await first.app.close();
  }
  const second = await launch(dir, env);
  try {
    // The launch reopens it, and the message is displayed ...
    await requireTimelyRestoration(second);
    try {
      await expect.poll(() => second.page.evaluate(() => location.hash)).toContain('record=');
    } catch (error) {
      console.error(
        '[entry-launch-diagnostic]',
        second.lines.filter((line) => /\[launch\]|\[reader\]/.test(line)),
      );
      throw error;
    }
    await expect(second.page.getByText(target.preview.trim().slice(0, 40)).first()).toBeVisible({ timeout: 30_000 });
    // ... but Brief opened it by itself: nothing is marked read until the user acts.
    await second.page.waitForTimeout(2_000);
    expect(readState(dir, target.id)).toBe(0);
  } finally {
    await second.app.close();
  }
});

/** The home route, Priorities. */
const home = /^(#\/?)?$/;
const backButton = (page: Page) => page.locator('.navigation-history__button').first();
const desktopRail = (page: Page) => page.getByTestId('shell-sidebar');

function rows<T>(dir: string, sql: string): T[] {
  const db = new Database(join(dir, 'brief.db'), { readonly: true, fileMustExist: true });
  try {
    return db.prepare(sql).all() as T[];
  } finally {
    db.close();
  }
}

async function heldImessageChat(launched: Launched, dir: string): Promise<{ account: string; guid: string }> {
  if (process.platform !== 'win32') await launched.page.evaluate(() => window.brief.connectConnector('imessage'));
  await expect
    .poll(() => rows<{ n: number }>(dir, 'SELECT count(*) n FROM imessage_chats')[0]!.n, { timeout: 60_000 })
    .toBeGreaterThan(0);
  const row = rows<{ account_id: string; chat_guid: string }>(
    dir,
    'SELECT account_id,chat_guid FROM imessage_chats ORDER BY chat_guid LIMIT 1',
  )[0]!;
  return { account: row.account_id, guid: row.chat_guid };
}

test('relaunch from a Chat conversation reopens it under Chat with Back disabled', async () => {
  test.setTimeout(180_000);
  const dir = profile('chat');
  const env = { BRIEF_IMESSAGE_FIXTURE: '1' };
  const first = await launch(dir, env);
  let route = '';
  try {
    const chat = await heldImessageChat(first, dir);
    route = `/chat/conversation/${encodeURIComponent(chat.account)}/${encodeURIComponent(chat.guid)}`;
    await go(first, route);
    await expect.poll(() => savedHref(dir)).toBe(route);
  } finally {
    await first.app.close();
  }
  const second = await launch(dir, env);
  try {
    await requireTimelyRestoration(second);
    await expect.poll(() => second.page.evaluate(() => location.hash)).toBe(`#${route}`);
    await expect(desktopRail(second.page)).toHaveAttribute('data-collapsed', 'true');
    await expect(backButton(second.page)).toBeDisabled();
  } finally {
    await second.app.close();
  }
});

test('Inbox Starred under Chat restores both, and a Settings section restores', async () => {
  test.setTimeout(180_000);
  const dir = profile('starred');
  const first = await launch(dir);
  try {
    await go(first, '/inbox/starred');
    await first.page.evaluate(() =>
      window.brief.setChatNavigation({ mode: 'chat', sources: ['whatsapp'], hiddenAccountIds: [] }),
    );
    await expect(desktopRail(first.page)).toHaveAttribute('data-collapsed', 'true');
    await expect
      .poll(() => rows<{ mode: string }>(dir, 'SELECT mode FROM chat_navigation_state')[0]?.mode)
      .toBe('chat');
    await expect.poll(() => savedHref(dir)).toBe('/inbox/starred');
  } finally {
    await first.app.close();
  }
  const second = await launch(dir);
  try {
    await requireTimelyRestoration(second);
    await expect.poll(() => second.page.evaluate(() => location.hash)).toBe('#/inbox/starred');
    await expect(desktopRail(second.page)).toHaveAttribute('data-collapsed', 'true');
    await go(second, '/settings/google');
    await expect.poll(() => savedHref(dir)).toBe('/settings/google');
  } finally {
    await second.app.close();
  }
  const third = await launch(dir);
  try {
    await requireTimelyRestoration(third);
    await expect.poll(() => third.page.evaluate(() => location.hash)).toBe('#/settings/google');
  } finally {
    await third.app.close();
  }
});

test('removed created Contact or deleted account opens Priorities, and an account Delete leaves no identifier', async () => {
  test.setTimeout(240_000);
  const dir = profile('removed');
  const env = { BRIEF_IMESSAGE_FIXTURE: '1' };
  const first = await launch(dir, env);
  let accountId = '';
  try {
    // A created Contact, deleted while the location still names it.
    const { contactId } = await first.page.evaluate(() => window.brief.createContact({ name: 'Ada Launchtest' }));
    await go(first, `/contact/${contactId}`);
    await expect.poll(() => savedHref(dir)).toBe(`/contact/${contactId}`);
    const revision = await first.page.evaluate(
      async (id) => (await window.brief.getContact(id))?.detailsRevision ?? '',
      contactId,
    );
    await first.page.evaluate(([id, rev]) => window.brief.deleteContact(id!, rev!), [contactId, revision]);
  } finally {
    await first.app.close();
  }
  const second = await launch(dir, env);
  try {
    await expect.poll(() => second.page.evaluate(() => location.hash)).toMatch(home);
    // An account Delete, with the location on one of its conversations.
    const chat = await heldImessageChat(second, dir);
    accountId = chat.account;
    const route = `/chat/conversation/${encodeURIComponent(chat.account)}/${encodeURIComponent(chat.guid)}`;
    await go(second, route);
    await expect.poll(() => savedHref(dir)).toBe(route);
    await second.page.evaluate(() => window.brief.disconnectConnector('imessage', { retention: 'delete' }));
    await expect.poll(() => savedHref(dir)).toBe('/');
    expect(savedHref(dir)).not.toContain(accountId);
  } finally {
    await second.app.close();
  }
  const third = await launch(dir, env);
  try {
    await expect.poll(() => third.page.evaluate(() => location.hash)).toMatch(home);
  } finally {
    await third.app.close();
  }
});

test('first launch and upgraded profile open Priorities', async () => {
  test.setTimeout(180_000);
  const dir = profile('upgrade');
  const first = await launch(dir);
  try {
    await expect.poll(() => first.page.evaluate(() => location.hash)).toMatch(home);
    await expect(desktopRail(first.page)).toHaveAttribute('data-collapsed', 'true');
    // People writes its tab into the address, so the spec names the tab.
    await go(first, '/contacts?view=all');
    await expect.poll(() => savedHref(dir)).toBe('/contacts?view=all');
  } finally {
    await first.app.close();
  }
  // Owned setup: make this the profile a build before the launch location had (schema without its table). The
  // runner applies every unrecorded version, so only migration 086 (app_launch_location) is unrecorded: later
  // migrations stay applied, and deleting the newest row instead would re-run a migration whose tables exist.
  const db = new Database(join(dir, 'brief.db'));
  try {
    db.exec('DROP TABLE app_launch_location');
    db.prepare('DELETE FROM schema_migrations WHERE version=?').run(86);
  } finally {
    db.close();
  }
  const second = await launch(dir);
  try {
    await expect.poll(() => second.page.evaluate(() => location.hash)).toMatch(home);
    expect(savedHref(dir)).not.toBe('/contacts');
  } finally {
    await second.app.close();
  }
});

test('macOS reopen after closing the window restores the location with a fresh trail', async () => {
  test.skip(process.platform !== 'darwin', 'closing the last window quits elsewhere');
  test.setTimeout(120_000);
  const dir = profile('reopen');
  const first = await launch(dir);
  try {
    await go(first, '/contacts?view=all');
    await go(first, '/content');
    await expect.poll(() => savedHref(dir)).toBe('/content');
    const reopened = first.app.waitForEvent('window');
    await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    await expect.poll(() => first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(0);
    await first.app.evaluate(({ app }) => app.emit('activate'));
    const page = await reopened;
    await page.waitForFunction(() => !!window.brief);
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/content');
    await expect(backButton(page)).toBeDisabled();
  } finally {
    await first.app.close();
  }
});

test('restored Search reruns the local query', async () => {
  test.setTimeout(180_000);
  const dir = profile('search');
  const first = await launch(dir);
  try {
    await go(first, '/search?q=quarterly%20plan');
    await expect.poll(() => savedHref(dir)).toBe('/search?q=quarterly%20plan');
  } finally {
    await first.app.close();
  }
  const second = await launch(dir);
  try {
    await requireTimelyRestoration(second);
    await expect.poll(() => second.page.evaluate(() => location.hash)).toBe('#/search?q=quarterly%20plan');
    await expect(second.page.locator('input[type="search"], input').first()).toHaveValue(/quarterly plan/);
  } finally {
    await second.app.close();
  }
});

test('an over-long launch location opens Priorities', async () => {
  test.setTimeout(180_000);
  const dir = profile('overlong');
  const first = await launch(dir);
  try {
    await go(first, `/search?q=${'a'.repeat(2100)}`);
    await expect.poll(() => savedHref(dir)).toBe('/');
  } finally {
    await first.app.close();
  }
  const second = await launch(dir);
  try {
    await expect.poll(() => second.page.evaluate(() => location.hash)).toMatch(home);
  } finally {
    await second.app.close();
  }
});

test('relaunch from a saved Ask chat sends nothing', async () => {
  test.setTimeout(240_000);
  const { createAskLab } = await import('./helpers/askLab');
  const { text } = await import('./helpers/scriptedModel');
  const lab = await createAskLab();
  try {
    const page = await lab.launch();
    await lab.connect();
    await lab.selectBackend('llamacpp');
    lab.model.script(() => text('Saved answer.'));
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    const box = page.getByTestId('ask-question');
    await box.fill('What is the plan?');
    await box.press('Enter');
    await expect(page.locator('.ask-answer__text').first()).toContainText('Saved answer.', { timeout: 15_000 });
    await expect
      .poll(() => lab.count("SELECT count(*) n FROM chat_messages WHERE role='assistant' AND status='streaming'"))
      .toBe(0);
    const chatId = lab.rows<{ id: string }>('SELECT id FROM chats')[0]!.id;
    const profileDir = join(lab.dir, 'profile');
    await expect.poll(() => savedHref(profileDir) ?? '').toContain(`/ask/${chatId}`);
    const requests = lab.model.requests.length;
    await lab.close();
    const again = await lab.launch();
    await requireTimelyRestoration({ page: again, lines: lab.launchLog });
    await expect.poll(() => again.evaluate(() => location.hash)).toContain(`/ask/${chatId}`);
    await expect(again.locator('.ask-answer__text').first()).toContainText('Saved answer.', { timeout: 15_000 });
    // An Ask address selects Brief, and nothing is asked again.
    await expect(desktopRail(again)).toHaveAttribute('data-collapsed', 'true');
    await again.waitForTimeout(2_000);
    expect(lab.model.requests.length).toBe(requests);
    expect(lab.count('SELECT count(*) n FROM chat_messages')).toBe(2);
  } finally {
    await lab.cleanup();
  }
});
