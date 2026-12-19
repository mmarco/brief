/**
 * Two Google accounts side by side in the one Brief-owned browser profile (add-browser-session-sources task 6.7), end to
 * end with fixtures: the test Chromium, the fixture sign-in page and the fixture Gmail, Calendar, Contacts and Drive web
 * apps on loopback hosts. No Google, no OAuth and no gog.
 *
 *   - BRIEF_GMAIL_FIXTURE=1 selects fixture mode: main starts the test Chromium and the fixture page server.
 *
 * The test plays the user through `globalThis.__briefBrowserFixture` in main. Spec: google-accounts "Google accounts
 * import side by side".
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { createTestProfile } from './helpers/profileOwnership';
import { expectFeaturePages, signInInWindow } from './helpers/browserSessionWindow';
import { isGmailReadCall } from '../src/connectors/gmail/browser/client';
import { isGoogleCalendarReadCall } from '../src/connectors/google-calendar/browser/client';
import { isGoogleContactsReadCall } from '../src/connectors/google-contacts/browser/client';
import { isGoogleDriveReadCall } from '../src/connectors/google-drive/browser/client';

const FIRST = 'fixture-user@gmail.com';
const SECOND = 'me@work.example';
const SOURCES = ['gmail', 'google-calendar', 'google-contacts', 'google-drive'] as const;
type Source = (typeof SOURCES)[number];

interface FixtureControl {
  complete(provider: string, who: { email: string; name?: string }, o?: { tab?: string }): void;
  signInPagesServed(provider: string): number;
  requests(): Array<{ provider: string | null; app: string | null; method: string; path: string }>;
  addGmailMessage(email: string, o: { id: string; subject: string }): void;
}
declare global {
  // eslint-disable-next-line no-var -- the dev-only fixture control that main installs in fixture mode
  var __briefBrowserFixture: FixtureControl | undefined;
}

async function launch(profileDir: string): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`],
    timeout: 30_000,
    env: {
      ...process.env,
      BRIEF_GMAIL_FIXTURE: '1',
    },
  });
  const page = await app.firstWindow();
  await page.waitForFunction(() => !!window.brief);
  return { app, page };
}

/** Each account of `source`: its key, state and count. */
const rows = (page: Page, source: Source) =>
  page.evaluate(
    async (id) =>
      ((await window.brief.listConnectorStatus()).find((s) => s.id === id)?.accounts ?? []).map((a) => ({
        id: a.id,
        key: a.key,
        state: a.state,
        count: a.count,
      })),
    source,
  );
const counts = async (page: Page, source: Source) =>
  Object.fromEntries((await rows(page, source)).map((row) => [row.key, row.count]));
const titles = (page: Page, source: Source, accountId: string) =>
  page.evaluate(
    async ({ source: s, accountId: id }) =>
      (await window.brief.listInspectedContent({ source: s, accountId: id, limit: 50 })).rows.map((r) => r.title ?? ''),
    { source, accountId },
  );

/**
 * Add Google account as `email`. The user signs in in the visible window after it opened, then
 * closes the window: the visible Chrome has no DevTools endpoint.
 */
async function addAccount(app: ElectronApplication, page: Page, email: string, profileDir: string): Promise<void> {
  const complete = () =>
    app.evaluate(
      (_electron, address) => globalThis.__briefBrowserFixture!.complete('google', { email: address }),
      email,
    );
  const connected = page.evaluate(() => window.brief.connectConnector('gmail'));
  // The user signs in in the visible window, then closes it.
  await signInInWindow(profileDir, complete);
  await connected;
}

test('2 Google accounts connect and import side by side in the one profile', async () => {
  test.setTimeout(300_000);
  const profile = createTestProfile();
  let app: ElectronApplication | undefined;
  try {
    let page: Page;
    ({ app, page } = await launch(profile.profileDir));
    const running = app;

    // 1 sign-in for each account connects its four apps (D13).
    await addAccount(running, page, FIRST, profile.profileDir);
    await addAccount(running, page, SECOND, profile.profileDir);
    const expected: Record<Source, Record<string, number>> = {
      gmail: { [FIRST]: 4, [SECOND]: 2 },
      'google-calendar': { [FIRST]: 2, [SECOND]: 2 },
      'google-contacts': { [FIRST]: 2, [SECOND]: 2 },
      'google-drive': { [FIRST]: 2, [SECOND]: 2 },
    };
    for (const source of SOURCES)
      await expect.poll(() => counts(page, source), { timeout: 120_000, message: source }).toEqual(expected[source]);
    for (const source of SOURCES)
      await expect
        .poll(async () => (await rows(page, source)).map((row) => row.state), { timeout: 60_000, message: source })
        .toEqual(['connected', 'connected']);

    await expectFeaturePages(profile.profileDir, 14);
    // Each Gmail list shows only its own messages.
    const gmail = Object.fromEntries((await rows(page, 'gmail')).map((row) => [row.key, row.id]));
    const second = await titles(page, 'gmail', gmail[SECOND]!);
    expect(second.sort()).toEqual([`Budget review for ${SECOND}`, `Standup notes for ${SECOND}`]);
    const first = await titles(page, 'gmail', gmail[FIRST]!);
    expect(first).toHaveLength(4);
    expect(first.some((title) => title.includes(SECOND))).toBe(false);
    const calendar = Object.fromEntries((await rows(page, 'google-calendar')).map((row) => [row.key, row.id]));
    expect(await titles(page, 'google-calendar', calendar[SECOND]!)).toContain(`Standup ${SECOND}`);
    expect(await titles(page, 'google-calendar', calendar[FIRST]!)).toContain(`Standup ${FIRST}`);

    // Every request was a read call of a fixture Google app, and both accounts' pages were used.
    const requests = await running.evaluate(() => globalThis.__briefBrowserFixture!.requests());
    for (const request of requests) expect(request.provider).toBe('google');
    const reads: Record<string, (method: string, path: string) => boolean> = {
      mail: isGmailReadCall,
      calendar: isGoogleCalendarReadCall,
      contacts: isGoogleContactsReadCall,
      drive: isGoogleDriveReadCall,
    };
    for (const request of requests) {
      const isRead = request.app ? reads[request.app] : undefined;
      if (isRead) expect(isRead(request.method, request.path), `${request.app} ${request.path}`).toBe(true);
    }
    for (const user of ['0', '1'])
      expect(requests.some((r) => r.app === 'mail' && r.path.startsWith(`/sync/u/${user}/i/bv`))).toBe(true);

    // Disconnect of the first account keeps the second importing.
    await page.evaluate(
      (id) => window.brief.disconnectConnector('gmail', { retention: 'keep', accountId: id }),
      gmail[FIRST]!,
    );
    await expect
      .poll(async () => (await rows(page, 'gmail')).find((row) => row.key === FIRST)?.state, { timeout: 30_000 })
      .toBe('disconnected-retained');
    await running.evaluate(
      (_electron, email) =>
        globalThis.__briefBrowserFixture!.addGmailMessage(email, {
          id: '18e0000000000009',
          subject: 'After disconnect',
        }),
      SECOND,
    );
    await page.evaluate((key) => window.brief.connectConnector('gmail', { accountKey: key }), SECOND);
    await expect.poll(async () => (await counts(page, 'gmail'))[SECOND], { timeout: 60_000 }).toBe(3);
    // A row reads `importing` until its source's walk is complete, so each row is polled.
    for (const source of SOURCES)
      await expect
        .poll(async () => (await rows(page, source)).find((row) => row.key === SECOND)?.state, {
          timeout: 60_000,
          message: source,
        })
        .toBe('connected');
  } finally {
    await app?.close();
    profile.cleanup();
  }
});
