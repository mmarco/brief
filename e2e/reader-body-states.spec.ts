/**
 * UAT R01 body states in the live reader (complete-uat-ws07 task 2.1), from fixture acquisition: the Gmail media
 * corpus (a deferred body whose part 404s, a source-empty message, an inert HTML body) and the Apple Notes `states`
 * store (ok with a list and a table, partial, table-only, password-protected, empty). Each state shows its own notice,
 * partial text renders, and the inert HTML runs nothing and loads nothing remote. A note is plain text
 * (preserve-source-formatting): its list and table lines show as typed, one stored line per line.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

type ReaderFixture = {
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
        BRIEF_GMAIL_FIXTURE_CORPUS: 'media',
        BRIEF_APPLE_NOTES_FIXTURE: 'states',
      },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const remote: string[] = [];
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) remote.push(r.url());
    });
    await check({ page, one, open, remote });
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('Gmail body states show their notices, and the inert HTML body runs nothing', async () => {
  test.setTimeout(180_000);
  await withReaderFixture(async ({ page, one, open, remote }) => {
    await page.evaluate(() => window.brief.connectConnector('gmail'));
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
      .toEqual([12, 0]);

    const gmailRecord = (provider: string) =>
      one<{ r: string }>('SELECT record_id r FROM gmail_attachments WHERE provider_id=?', provider)!.r;
    await open(page, gmailRecord('fxmd0006-file-0'));
    await expect(page.getByTestId('content-body-notice-not-downloaded')).toBeVisible();
    const empty = one<{ r: string }>(
      "SELECT record_id r FROM gmail_messages WHERE body_status='source-empty' LIMIT 1",
    )!.r;
    await open(page, empty);
    await expect(page.getByTestId('content-body-notice-source-empty')).toBeVisible();
    await open(page, gmailRecord('fxmd0004-file-0'));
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
  await withReaderFixture(async ({ page, one, open, remote }) => {
    expect((await page.evaluate(() => window.brief.connectConnector('apple-notes'))).status).toBe('connected');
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
      .toBe(7);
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
