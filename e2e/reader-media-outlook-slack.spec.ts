/**
 * Outlook Mail and Slack local reader media (complete-uat-ws07 task 2.2; the content-media and content-inspection
 * deltas name both): a fixture-acquired copy republished with corpus bytes (e2e/helpers/mediaFixtures.ts, owned
 * temporary profiles only) is viewable through a live detail grant and revealed exactly, and an Outlook cloud link
 * has no file action.
 */
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { openSettings } from './helpers/settings';
import { captureFinder, finderPaths } from './helpers/attachmentNames';
import { acquiredMediaRecord, publishMediaFixture, type FixtureMediaSource } from './helpers/mediaFixtures';
import { signInMicrosoft } from './helpers/outlookBrowserFixture';
import {
  SLACK_ACME,
  chooseSlackConversations,
  connectSlackFixture,
  slackAccountId,
  slackFixture,
} from './helpers/slackBrowserFixture';

const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const PHOTO = resolve('src/connectors/testing/media/photo.png');

const imageWidth = (page: Page, url: string) =>
  page.evaluate(
    (src) =>
      new Promise<number>((done) => {
        const image = new Image();
        image.onload = () => done(image.naturalWidth);
        image.onerror = () => done(0);
        image.src = src;
      }),
    url,
  );

async function viewAndReveal(app: ElectronApplication, page: Page, profile: string, source: FixtureMediaSource) {
  const record = acquiredMediaRecord(profile, source);
  publishMediaFixture(profile, source, record, 'photo.png', 'image/png');
  const manifest = await page.evaluate((id) => window.brief.contentMedia(id), record.id);
  expect(manifest?.recordId).toBe(record.id);
  const image = manifest!.attachments.find((a) => a.kind === 'image' && a.url);
  expect(image, `${source} image grant`).toBeDefined();
  expect(await imageWidth(page, image!.url!)).toBe(128);
  await page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), record.attachment);
  expect(sha(readFileSync((await finderPaths(app)).at(-1)!))).toBe(sha(readFileSync(PHOTO)));
  // Save a copy through main's own chooser, answered here instead of a native sheet.
  const destination = join(profile, `saved-${source}.png`);
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = (async () => ({
      canceled: false,
      filePath: path,
    })) as unknown as typeof dialog.showSaveDialog;
  }, destination);
  await page.evaluate((id) => window.brief.saveSourceFileCopy(id), record.attachment);
  expect(sha(readFileSync(destination))).toBe(sha(readFileSync(PHOTO)));
  await page.evaluate((grant) => window.brief.releaseContentMedia(grant), manifest!.grantId);
  return record;
}

test('Outlook Mail: a downloaded file is viewable and revealed exactly; a cloud link has no file action', async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-outlook-media-')));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, BRIEF_OUTLOOK_MAIL_FIXTURE: '1' },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await captureFinder(app);
    await openSettings(page, 'microsoft');
    await page.getByTestId('add-microsoft').click();
    await signInMicrosoft(app, dir);
    const downloaded = () => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return (
          db
            .prepare(
              "SELECT count(*) n FROM outlook_mail_attachment_downloads d JOIN outlook_mail_attachments a ON a.id=d.attachment_id WHERE a.kind='file' AND d.state='downloaded'",
            )
            .get() as { n: number }
        ).n;
      } finally {
        db.close();
      }
    };
    await expect.poll(downloaded, { timeout: 90_000, message: 'an Outlook file copy' }).toBeGreaterThan(0);
    await viewAndReveal(app, page, dir, 'outlook-mail');
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const link = db
      .prepare("SELECT id, record_id record FROM outlook_mail_attachments WHERE kind='reference' LIMIT 1")
      .get() as { id: string; record: string } | undefined;
    db.close();
    expect(link, 'the fixture holds a cloud link').toBeDefined();
    const before = (await finderPaths(app)).length;
    await expect(page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), link!.id)).rejects.toThrow();
    expect((await finderPaths(app)).length).toBe(before);
    // The cloud link gets no media capability in its record's manifest.
    const manifest = await page.evaluate((id) => window.brief.contentMedia(id), link!.record);
    expect(manifest?.attachments.filter((a) => a.id === link!.id && a.url) ?? []).toEqual([]);
    if (manifest) await page.evaluate((grant) => window.brief.releaseContentMedia(grant), manifest.grantId);
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Slack: a downloaded file is viewable through its live detail grant and revealed exactly', async () => {
  test.setTimeout(180_000);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-slack-media-')));
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      args: ['.', `--user-data-dir=${dir}`],
      env: { ...process.env, BRIEF_SLACK_FIXTURE: '1' },
      timeout: 30_000,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    await captureFinder(app);
    // The browser path with fixture pages (add-browser-session-sources task 17.5). #general holds 1 file that Slack
    // serves, and the test adds 1 file that Slack no longer serves.
    await connectSlackFixture(app, page, dir, SLACK_ACME);
    await slackFixture(app).add('T0001', 'C1001', {
      ts: `${Math.floor(Date.now() / 1000) - 3_600}.000500`,
      user: 'U0002',
      text: 'The old plan',
      files: [{ id: 'F3GONE', name: 'gone.txt', title: 'Gone', mimetype: 'text/plain', size: 12 }],
    });
    await chooseSlackConversations(page, slackAccountId(dir, SLACK_ACME), ['C1001']);
    const downloaded = () => {
      const db = new Database(join(dir, 'brief.db'), { readonly: true });
      try {
        return (
          db.prepare("SELECT count(*) n FROM slack_attachment_downloads WHERE state='downloaded'").get() as {
            n: number;
          }
        ).n;
      } finally {
        db.close();
      }
    };
    await expect.poll(downloaded, { timeout: 90_000, message: 'a Slack file copy' }).toBeGreaterThan(0);
    await viewAndReveal(app, page, dir, 'slack');
    // A file Slack no longer serves stays unavailable with no file action.
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const gone = db
      .prepare(
        "SELECT a.id, d.state FROM slack_attachments a JOIN slack_attachment_downloads d ON d.attachment_id=a.id WHERE a.attachment_key='F3GONE'",
      )
      .get() as { id: string; state: string } | undefined;
    db.close();
    expect(gone, 'the fixture lists F3GONE').toBeDefined();
    expect(gone!.state).not.toBe('downloaded');
    await expect(page.evaluate((id) => window.brief.attachmentAction(id, 'reveal'), gone!.id)).rejects.toThrow();
  } finally {
    await app?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
