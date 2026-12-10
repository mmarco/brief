/**
 * UAT R01 body states in the live reader (complete-uat-ws07 task 2.1), from fixture acquisition: Gmail through the
 * browser session and the fixture Gmail web app (add-browser-session-sources task 17.1), with 2 messages of the removed
 * gog media corpus added before the Google sign-in (a source-empty message, an inert HTML body with files), and Apple
 * Notes through the fixture iCloud, with 5 notes added before the Apple sign-in (ok with a list and a table, partial,
 * table-only, password-protected, empty). Each state shows its own notice, partial text renders, and the inert HTML
 * runs nothing and loads nothing remote. A note is plain text (preserve-source-formatting): its list and table lines
 * show as typed, one stored line per line.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { connectGoogleFixture } from './helpers/googleBrowserFixture';
import { addGmailMessages, fixtureFile } from './helpers/gmailFixtureMail';
import { APPLE_FIXTURE_EMAIL, holdAppleCalendarBack } from './helpers/appleBrowserFixture';
import { signInInWindow } from './helpers/browserSessionWindow';

/** A note of the fixture iCloud Notes service (`FixtureNote`); U+FFFC marks where an attachment or a table sat. */
type FixtureNote = { key: string; title: string; text: string; locked?: boolean; modifiedAt?: number };
const OBJECT = '\uFFFC';
/** The 5 notes of the removed `states` NoteStore, in the fixture iCloud. */
const STATE_NOTES = (now: number): FixtureNote[] => [
  {
    key: 'uat-ok',
    title: 'UAT ok note',
    text: 'UAT ok note\nShopping\n- Milk\n- Eggs\n| Item | Qty |\n| Milk | 2 |',
    modifiedAt: now - 60_000,
  },
  {
    key: 'uat-partial',
    title: 'UAT partial note',
    text: `UAT partial note\nBefore the photo\n${OBJECT}\nAfter the photo`,
    modifiedAt: now - 120_000,
  },
  { key: 'uat-table', title: 'UAT table note', text: `UAT table note\n${OBJECT}`, modifiedAt: now - 180_000 },
  { key: 'uat-locked', title: 'UAT locked note', text: 'Secret', locked: true, modifiedAt: now - 240_000 },
  { key: 'uat-empty', title: 'UAT empty note', text: '', modifiedAt: now - 300_000 },
];

const MEDIA = join(process.cwd(), 'src', 'connectors', 'testing', 'media');
const media = (file: string): Buffer => readFileSync(join(MEDIA, file));

type ReaderFixture = {
  app: ElectronApplication;
  dir: string;
  page: Page;
  one<T>(sql: string, ...args: unknown[]): T | undefined;
  open(page: Page, id: string): Promise<void>;
  remote: string[];
};

async function withReaderFixture(check: (fixture: ReaderFixture) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'brief-body-states-'));
  let app: ElectronApplication | undefined;
  const one = <T>(sql: string, ...args: unknown[]): T | undefined => {
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    try {
      return db.prepare(sql).get(...args) as T | undefined;
    } finally {
      db.close();
    }
  };
  const open = async (page: Page, id: string) => {
    await page.evaluate((recordId) => {
      location.hash = '/content/' + encodeURIComponent(recordId);
    }, id);
    // A text body shows as Markdown, an HTML body in its original view (native-email-rendering).
    await expect(page.getByTestId('content-body').or(page.getByTestId('email-original')).first()).toBeVisible();
  };
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: {
        ...process.env,
        BRIEF_GMAIL_FIXTURE: '1',
        BRIEF_APPLE_NOTES_FIXTURE: '1',
      },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const remote: string[] = [];
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) remote.push(r.url());
    });
    await check({ app, dir, page, one, open, remote });
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('Gmail body states show their notices, and the inert HTML body runs nothing', async () => {
  test.setTimeout(180_000);
  await withReaderFixture(async ({ app, dir, page, one, open, remote }) => {
    await connectGoogleFixture(app, page, dir, undefined, {
      beforeSignIn: async () => {
        const from = '"Fixture Media" <media@fixture.example>';
        await addGmailMessages(app, [
          {
            id: '18c00000000004a4',
            from,
            subject: 'UAT inert',
            html:
              "<p>Owned inert fixture.</p><script>document.title = 'ran'</script>" +
              '<img src="https://tracker.invalid/pixel.png" alt=""><p><a href="javascript:alert(1)">Unsafe link</a></p>',
            minutesAgo: 4,
            files: [
              fixtureFile('notes.txt', 'text/plain', media('formats/inert-notes.txt')),
              fixtureFile('page.html', 'text/html', media('formats/inert-page.html')),
              fixtureFile('run.command', 'application/octet-stream', media('formats/inert-run.command')),
              fixtureFile('actions.pdf', 'application/pdf', media('formats/actions.pdf')),
            ],
          },
          { id: '18c00000000004a5', from: 'dave@gmail.com', subject: '', text: '', minutesAgo: 5 },
        ]);
      },
    });
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const all = await window.brief.inspectionSummaries();
            const gmail = all.find((s) => s.source === 'gmail');
            return [gmail?.count, gmail?.pendingAttachments];
          }),
        { timeout: 90_000 },
      )
      .toEqual([6, 0]);

    const gmailRecord = (title: string) =>
      one<{ r: string }>('SELECT record_id r FROM gmail_messages WHERE title=?', title)!.r;
    // The gog fake's deferred body whose part answered 404 (not-downloaded) has no browser counterpart: the browser path
    // reads the body from the raw message, and a message whose raw message Gmail does not serve is not imported.
    const empty = one<{ r: string }>(
      "SELECT record_id r FROM gmail_messages WHERE body_status='source-empty' LIMIT 1",
    )!.r;
    await open(page, empty);
    await expect(page.getByTestId('content-body-notice-source-empty')).toBeVisible();
    await open(page, gmailRecord('UAT inert'));
    // The inert HTML body shows in its original view: its script is gone and never ran, its javascript: link is
    // inert, and every image it keeps is a brief-email-image slot, never a remote URL in the renderer.
    const frame = page.frameLocator('iframe.email-original__frame');
    await expect(frame.getByText('Owned inert fixture.')).toBeVisible();
    await expect(frame.locator('script')).toHaveCount(0);
    expect(await page.title()).not.toBe('ran');
    await expect(frame.locator('a[href^="javascript:"]')).toHaveCount(0);
    const sources = await frame.locator('img[src]').evaluateAll((imgs) => imgs.map((i) => i.getAttribute('src') ?? ''));
    expect(sources.every((src) => src.startsWith('brief-email-image://'))).toBe(true);
    expect(remote).toEqual([]);
  });
});

test('Apple Notes body states show text as typed, partial text and distinct notices', async () => {
  test.skip(process.platform !== 'darwin', 'Apple Notes acquisition is macOS-only');
  test.setTimeout(180_000);
  await withReaderFixture(async ({ app, dir, page, one, open, remote }) => {
    // The user signs in to the fixture Apple Account; its iCloud Notes holds the 5 state notes beside its own note.
    const connected = page.evaluate(() => window.brief.connectConnector('apple-notes'));
    await signInInWindow(realpathSync(dir), () =>
      app.evaluate(
        (_electron, o) => {
          const fixture = (
            globalThis as unknown as {
              __briefBrowserFixture: {
                complete(provider: string, who: { email: string }): void;
                icloud: { notes: { note(n: FixtureNote): void } };
              };
            }
          ).__briefBrowserFixture;
          for (const n of o.notes) fixture.icloud.notes.note(n);
          fixture.complete('apple', { email: o.email });
        },
        { notes: STATE_NOTES(Date.now()), email: APPLE_FIXTURE_EMAIL },
      ),
    );
    expect((await connected).status).toBe('connected');
    await holdAppleCalendarBack(page, dir, 'apple-notes');
    await expect
      .poll(
        () =>
          page.evaluate(async () =>
            (await window.brief.inspectionSummaries())
              .filter((s) => s.source === 'apple-notes')
              .reduce((n, s) => n + (s.count ?? 0), 0),
          ),
        { timeout: 90_000 },
      )
      .toBe(6);
    const note = (title: string) =>
      one<{ r: string }>('SELECT record_id r FROM apple_notes_notes WHERE title=?', title)!.r;
    const okNote = note('UAT ok note');
    await open(page, okNote);
    // Plain text: the list and table lines show as typed, one stored line per line, with no list or table element.
    const okBody = page.getByTestId('content-body-md').locator('.markdown-viewer');
    await expect(okBody).toHaveAttribute('data-dialect', 'literal');
    await expect(okBody).toContainText('| Item | Qty |');
    await expect(okBody.locator('ul,ol,li,table')).toHaveCount(0);
    const stored = one<{ b: string }>('SELECT normalized_body b FROM apple_notes_notes WHERE record_id=?', okNote)!.b;
    expect((await okBody.innerText()).split('\n').filter(Boolean)).toEqual(stored.split('\n').filter(Boolean));
    await open(page, note('UAT partial note'));
    await expect(page.getByTestId('content-body-notice-partial')).toBeVisible();
    await expect(page.getByTestId('content-body-md')).toContainText('After the photo');
    await open(page, note('UAT table note'));
    await expect(page.getByTestId('content-body-notice-partial')).toBeVisible();
    await open(page, note('UAT locked note'));
    await expect(page.getByTestId('content-body-notice-encrypted')).toBeVisible();
    await expect(page.getByTestId('content-body-md')).toHaveCount(0);
    await open(page, note('UAT empty note'));
    await expect(page.getByTestId('content-body-notice-source-empty')).toBeVisible();
    expect(remote).toEqual([]);
  });
});
