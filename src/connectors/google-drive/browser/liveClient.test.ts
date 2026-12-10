/**
 * Drive calls outside acquisition on the browser path (add-browser-session-sources task 6.5): online search, the file
 * read for Ask and the preview through the browser live client on the fixture Drive web app, under a fake page lease.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db';
import { activateGoogleDrive } from '../../../db/google/googleDriveAccounts';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import type { GoogleFixtureAccount } from '../../../shared/node/browser-session/testing/googleAppFixture';
import { runGoogleDriveSource } from '../../../main/googleDriveSourceDriver';
import { searchGoogleDriveOnline } from '../../../main/google/googleDriveOnlineSearch';
import { readDriveFile } from '../../../main/google/googleDriveReadFile';
import { createDrivePreview } from '../../../main/google/googleDrivePreview';
import { googleDriveBrowserLiveClient } from '../../../main/google/googleDriveBrowserLive';
import type { GoogleBrowserPort } from '../../../main/sources/google/browserGmail';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import { createGoogleDriveBrowserClient } from './client';
import { createDriveWebFixture, type DriveWebFixture } from './__fixtures__/driveWeb';

const ME = 'me@example.com';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: DriveWebFixture;
let accounts: GoogleFixtureAccount[];
let page: Page;
let db: Db;
let state: BrowserAccountState;
let failures: string[];
let leases: number;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gdrive-live-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  accounts = [{ email: ME }];
  state = 'connected';
  failures = [];
  leases = 0;
  fixture = createDriveWebFixture({
    accounts: () => accounts,
    files: () => [
      {
        id: 'doc',
        name: 'Plan',
        mimeType: 'application/vnd.google-apps.document',
        modifiedTime: '2026-11-30T10:00:00.000Z',
        ownedByMe: true,
        version: '3',
        webViewLink: 'https://docs.google.com/document/d/doc/edit',
        text: 'The plan: ship it.',
      },
      {
        id: 'pdf',
        name: 'Report.pdf',
        mimeType: 'application/pdf',
        modifiedTime: '2026-11-29T10:00:00.000Z',
        ownedByMe: true,
        version: '1',
        thumbnail: { type: 'image/png', bytes: PNG },
      },
    ],
  });
  page = (await browser.newPage()).page;
  db = open(':memory:');
  return async () => {
    db.close();
    await page.close().catch(() => undefined);
  };
});

const port: GoogleBrowserPort = {
  signIn: async () => ({ kind: 'closed' }),
  spec: async () => {
    throw new Error('not used');
  },
  withAccountPage: async (_key, run) => {
    leases += 1;
    return run(page, server.origins('google'));
  },
  state: () => state,
  runFailed: (_key, error) => void failures.push((error as Error).name),
};
const live = (key: string, signal: AbortSignal) => googleDriveBrowserLiveClient(port, key, signal);

/** Imports the account's Drive metadata through the browser acquisition client. */
async function imported() {
  const account = activateGoogleDrive(db, ME);
  await runGoogleDriveSource(
    db,
    createGoogleDriveBrowserClient(page, {
      origins: server.origins('google'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: new AbortController().signal,
      account: ME,
    }),
    account,
    { signal: new AbortController().signal },
  );
  const recordId = (fileId: string) =>
    (
      db.prepare('SELECT id FROM source_records WHERE account_id=? AND native_key=?').get(account.id, fileId) as {
        id: string;
      }
    ).id;
  return { account, recordId };
}

const recordRows = () =>
  db.prepare('SELECT id, revision, state FROM source_records ORDER BY id').all() as Array<Record<string, unknown>>;

describe('Google Drive live calls on the browser path (task 6.5)', () => {
  it('answers an online search with the REST shapes, each call under the account page lease', async () => {
    const { account } = await imported();
    const result = await searchGoogleDriveOnline(db, 'plan', live, new AbortController().signal);
    expect(result.status).toBe('ok');
    expect(result.hits).toEqual([
      {
        accountId: account.id,
        fileId: 'doc',
        recordId: expect.any(String),
        title: 'Plan',
        mimeType: 'application/vnd.google-apps.document',
        webViewLink: 'https://docs.google.com/document/d/doc/edit',
        ownerNames: [],
        modifiedAt: Date.parse('2026-11-30T10:00:00.000Z'),
      },
    ]);
    expect(leases).toBeGreaterThanOrEqual(2);
    expect(fixture.calls()).toContain('GET /drive/v3/files');
  });

  it('reads a Doc for Ask by the page’s browser download and commits its text, under the account page lease', async () => {
    const { recordId } = await imported();
    leases = 0;
    const result = await readDriveFile(db, recordId('doc'), live, new AbortController().signal);
    expect(result.outcome).toBe('complete');
    expect(
      db.prepare('SELECT read_body body, read_body_status status FROM google_drive_files WHERE file_id=?').get('doc'),
    ).toEqual({ body: 'The plan: ship it.', status: 'ok' });
    // The file before the export, the export, and the file again: each call holds the lease.
    expect(leases).toBe(3);
    expect(fixture.calls()).toContain('GET /document/u/0/d/doc/export');
  }, 15_000);

  it('fails a read for Ask without a record change when the owner turned off downloads', async () => {
    fixture.put(ME, {
      id: 'locked',
      name: 'Locked',
      mimeType: 'application/vnd.google-apps.document',
      modifiedTime: '2026-11-30T10:00:00.000Z',
      version: '1',
      text: 'secret',
      downloadRestricted: true,
    });
    const { recordId } = await imported();
    const before = recordRows();
    const result = await readDriveFile(db, recordId('locked'), live, new AbortController().signal);
    expect(result.outcome).toBe('failed');
    expect(recordRows()).toEqual(before);
  }, 15_000);

  it('keeps a preview transient: bytes only in the in-memory grant, no record change', async () => {
    const { recordId } = await imported();
    const before = recordRows();
    const preview = createDrivePreview({ db: () => db, client: live });
    const owner = { window: 1, frame: 1 } as never;
    const shown = await preview.prepare(owner, recordId('pdf'), () => true);
    expect(shown).toMatchObject({ kind: 'image', url: expect.stringMatching(/^brief-drive-preview:\/\/image\//) });
    const url = (shown as { url: string; grantId: string }).url;
    expect(preview.resource(url)).toEqual({ bytes: new Uint8Array(PNG), mimeType: 'image/png' });
    expect(recordRows()).toEqual(before);
    preview.release(owner, (shown as { grantId: string }).grantId);
    expect(preview.resource(url)).toBeNull();
  }, 15_000);

  it('gives Sign-in needed and no partial result when the session is lost', async () => {
    const { recordId } = await imported();
    accounts = [];
    const result = await searchGoogleDriveOnline(db, 'plan', live, new AbortController().signal);
    expect(result).toEqual({ status: 'unavailable', hits: [] });
    expect(failures).toContain('BrowserSignInNeededError');
    const before = recordRows();
    expect((await readDriveFile(db, recordId('doc'), live, new AbortController().signal)).outcome).toBe('failed');
    expect(recordRows()).toEqual(before);
    // An account that already shows Sign-in needed uses no page at all.
    state = 'sign-in-needed';
    leases = 0;
    await expect(live(ME, new AbortController().signal).listDrives()).rejects.toThrow('drive-unavailable');
    expect(leases).toBe(0);
  });
});
