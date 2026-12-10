/**
 * Google Drive through the browser client (add-browser-session-sources task 6.3): the client on the fixture Drive web
 * app, the Doc export and the file download by the page's browser download, and the existing Drive driver through it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db';
import { activateGoogleDrive } from '../../../db/google/googleDriveAccounts';
import { sourceCheckpoint } from '../../../db/source/sourceSync';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import type { GoogleFixtureAccount } from '../../../shared/node/browser-session/testing/googleAppFixture';
import { runGoogleDriveSource } from '../../../main/googleDriveSourceDriver';
import { GoogleDriveError } from '../source-client';
import { GOOGLE_DRIVE_STREAM, parseDriveCheckpoint } from '../source-connector';
import { assertGoogleDriveReadCall, createGoogleDriveBrowserClient, isGoogleDriveReadCall } from './client';
import { createDriveWebFixture, type DriveWebFile, type DriveWebFixture } from './__fixtures__/driveWeb';

const ME = 'me@example.com';
const DOC = 'application/vnd.google-apps.document';
const file = (id: string, name: string, extra: Partial<DriveWebFile> = {}): DriveWebFile => ({
  id,
  name,
  mimeType: DOC,
  modifiedTime: '2026-09-29T12:00:00.000Z',
  ownedByMe: true,
  version: '1',
  ...extra,
});

let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: DriveWebFixture;
let accounts: GoogleFixtureAccount[];
let page: Page;
let clock = Date.UTC(2026, 9, 1);

/** A path whose requests the server never answers: they end only when the page gives them up. */
let stuck: string | null = null;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) =>
      stuck && request.path.includes(stuck)
        ? new Promise<undefined>((resolve) => request.closed?.addEventListener('abort', () => resolve(undefined)))
        : fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gdrive-browser-'));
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
  stuck = null;
  clock = Date.UTC(2026, 9, 1);
  accounts = [{ email: ME }];
  fixture = createDriveWebFixture({
    accounts: () => accounts,
    files: () => [
      file('doc', 'Plan', { text: 'The plan: ship the browser session. ✓' }),
      file('notes', 'Notes.txt', { mimeType: 'text/plain', text: 'plain notes' }),
      file('sheet', 'Budget', { mimeType: 'application/vnd.google-apps.spreadsheet', csv: 'a,b\n1,2\n' }),
    ],
  });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

function client(account = ME, pacer = createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock })) {
  return createGoogleDriveBrowserClient(page, {
    origins: server.origins('google'),
    pacer,
    signal: new AbortController().signal,
    account,
    now: () => clock,
  });
}

const run = (db: Db, account: { id: string; key: string; generation: number }) =>
  runGoogleDriveSource(db, client(), account, { signal: new AbortController().signal });
const states = (db: Db, accountId: string) =>
  Object.fromEntries(
    (
      db.prepare('SELECT native_key, state FROM source_records WHERE account_id=?').all(accountId) as Array<{
        native_key: string;
        state: string;
      }>
    ).map((r) => [r.native_key, r.state]),
  );
const title = (db: Db, id: string) =>
  (db.prepare('SELECT title FROM google_drive_files WHERE file_id=?').get(id) as { title: string } | undefined)?.title;

describe('Google Drive browser client (D5, D7, D14)', () => {
  // Value: protects=a file that still exists: a quota 403 is a rate limit to retry, not lost access, so a removal
  // change does not make the account's own file "Deleted at source"; fails_when=every 403 reads as permission-denied;
  // why_new=second review pass 2026-12-07 (the REST path reads the 403 reasons); seam=fixture pages
  it('reads a 403 with a quota reason as rate-limited, not as permission-denied', async () => {
    fixture.setMalformed('file-quota');
    await expect(client().getFile('doc')).rejects.toMatchObject({ code: 'rate-limited' });
  });

  it('lists files and drives and reads a file through the page, with read calls only', async () => {
    fixture.setDrives(ME, [{ id: 'd1', name: 'Team' }]);
    const c = client();
    const page1 = await c.listFiles({ corpus: 'user', q: 'trashed = false' });
    expect(page1.files.map((f) => f.id)).toEqual(['doc', 'notes', 'sheet']);
    expect((await c.listDrives()).drives).toEqual([{ id: 'd1', name: 'Team' }]);
    expect(await c.getFile('doc')).toMatchObject({ id: 'doc', name: 'Plan', mimeType: DOC });
    await expect(c.getFile('missing')).rejects.toMatchObject({ code: 'not-found' });
    // The client's own calls: the app page, then GETs of the Drive API with the page's session header.
    const api = server.origins('google').app.api;
    const own = fixture.calls().filter((call) => !call.includes('/v1/items:list') && !call.startsWith('OPTIONS '));
    expect(own).toContain('GET /drive/u/0/my-drive');
    expect(own.filter((call) => call.startsWith('GET /drive/v3/')).length).toBeGreaterThanOrEqual(4);
    for (const call of own) {
      const [method, path] = call.split(' ') as [string, string];
      expect(isGoogleDriveReadCall(method, path, path.startsWith('/drive/v3/') ? api : undefined)).toBe(true);
    }
    const files = '/drive/v3/files';
    expect(() => assertGoogleDriveReadCall('GET', '/drive/my-drive?authuser=me%40example.com')).not.toThrow();
    expect(() => assertGoogleDriveReadCall('GET', `${files}?corpora=user&pageToken=2`, api)).not.toThrow();
    expect(() => assertGoogleDriveReadCall('GET', '/drive/v3/changes?pageToken=5', api)).not.toThrow();
    // Writes, media reads and other calls.
    expect(() => assertGoogleDriveReadCall('POST', files, api)).toThrow();
    expect(() => assertGoogleDriveReadCall('DELETE', `${files}/doc`, api)).toThrow();
    expect(() => assertGoogleDriveReadCall('GET', `${files}/doc?alt=media`, api)).toThrow();
    expect(() => assertGoogleDriveReadCall('GET', `${files}/doc/export?mimeType=text%2Fplain`, api)).toThrow();
    expect(() => assertGoogleDriveReadCall('GET', files)).toThrow();
  });

  it('reads a thumbnail', async () => {
    fixture.put(ME, file('pic', 'Picture', { thumbnail: { type: 'image/png', bytes: Buffer.from([1, 2, 3]) } }));
    const c = client();
    expect(await c.thumbnailBytes('pic')).toMatchObject({
      status: 200,
      type: 'image/png',
      bytes: Buffer.from([1, 2, 3]),
    });
    expect(await c.thumbnailBytes('doc')).toBeNull();
  });

  it('keeps the account usable when a thumbnail is throttled or temporarily unavailable', async () => {
    fixture.put(ME, file('pic', 'Picture', { thumbnail: { type: 'image/png', bytes: Buffer.from([1]) } }));
    const pacer = createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock });
    const throttled = vi.spyOn(pacer, 'throttled');
    const c = client(ME, pacer);
    let status = 429;
    await page.route('**/thumbnail**', (route) => route.fulfill({ status }));
    await expect(c.thumbnailBytes('pic')).rejects.toMatchObject({ code: 'rate-limited' });
    expect(throttled).toHaveBeenCalledOnce();
    status = 500;
    await expect(c.thumbnailBytes('pic')).rejects.toMatchObject({ code: 'unavailable' });
  });

  // Value: protects=a thumbnail read that never completes ends as Drive unavailable (a retryable error, not needs-update) at its time limit, so the account's page lease is released; fails_when=the thumbnail read waits for ever; why_new=second review pass 2026-12-07 (the Drive thumbnail read has no timeout); seam=fixture pages
  it('ends a thumbnail read that never answers as unavailable', async () => {
    fixture.put(ME, file('pic', 'Picture', { thumbnail: { type: 'image/png', bytes: Buffer.from([1, 2, 3]) } }));
    const c = createGoogleDriveBrowserClient(page, {
      origins: server.origins('google'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: new AbortController().signal,
      account: ME,
      now: () => clock,
      callTimeoutMs: 400,
    });
    stuck = '/thumbnail';
    const started = Date.now();
    await expect(c.thumbnailBytes('pic')).rejects.toMatchObject({ code: 'unavailable' });
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 30_000);

  it('exports Docs, Sheets and Slides and downloads a file by browser download, and the page keeps the app', async () => {
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(4096, 0xa7)]);
    fixture.put(ME, file('deck', 'Deck', { mimeType: 'application/vnd.google-apps.presentation', text: 'Slide 1' }));
    fixture.put(
      ME,
      file('report', 'Report.pdf', { mimeType: 'application/pdf', size: String(pdf.length), bytes: pdf }),
    );
    const c = client();
    // The format of the REST path; the byte order mark of the real text export is not part of the text.
    expect(await c.exportText('doc', 'text/plain', 1_000)).toEqual({
      text: 'The plan: ship the browser session. ✓',
      truncated: false,
    });
    expect(await c.exportText('sheet', 'text/csv', 1_000)).toEqual({ text: 'a,b\n1,2\n', truncated: false });
    expect(await c.exportText('deck', 'text/plain', 1_000)).toEqual({ text: 'Slide 1', truncated: false });
    expect(await c.downloadText('notes', 1_000)).toEqual({ text: 'plain notes', truncated: false });
    expect(await c.downloadBytes('report', 1_000_000)).toEqual({
      bytes: pdf,
      type: 'application/pdf',
      truncated: false,
    });
    // Only the export addresses of the file's own type, by the account's address.
    const media = fixture.calls().filter((call) => /export|download/.test(call));
    expect(media).toEqual([
      'GET /document/d/doc/export',
      'GET /document/u/0/d/doc/export',
      'GET /spreadsheets/d/sheet/export',
      'GET /spreadsheets/u/0/d/sheet/export',
      'GET /presentation/d/deck/export/txt',
      'GET /presentation/u/0/d/deck/export/txt',
      'GET /download',
      'GET /download',
    ]);
    // The page keeps the Drive app: the next API read needs no new app load.
    const loads = () => fixture.calls().filter((call) => call === 'GET /drive/u/0/my-drive').length;
    const before = loads();
    expect((await c.listFiles({ corpus: 'user' })).files.length).toBeGreaterThan(0);
    expect(loads()).toBe(before);
    expect(new URL(page.url()).pathname).toBe('/drive/u/0/my-drive');
    // A Doc in another format, or another type, has no export.
    await expect(c.exportText('doc', 'text/csv', 1_000)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(c.exportText('notes', 'text/plain', 1_000)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('bounds a read, and maps a refused, missing or warned file as the REST path does', async () => {
    fixture.put(ME, file('long', 'Long', { text: 'x'.repeat(5_000) }));
    fixture.put(ME, file('locked', 'Locked', { downloadRestricted: true }));
    fixture.put(
      ME,
      file('huge', 'Huge.zip', { mimeType: 'application/zip', bytes: Buffer.alloc(10), scanWarning: true }),
    );
    const c = client();
    // The bound counts bytes, the 3 bytes of the byte order mark too, as on the REST path.
    expect(await c.exportText('long', 'text/plain', 100)).toEqual({ text: 'x'.repeat(97), truncated: true });
    fixture.put(ME, file('blob', 'Blob', { mimeType: 'application/octet-stream', bytes: Buffer.alloc(64, 1) }));
    expect(await c.downloadBytes('blob', 10)).toEqual({
      bytes: Buffer.alloc(10, 1),
      type: 'application/octet-stream',
      truncated: true,
    });
    await expect(c.exportText('locked', 'text/plain', 1_000)).rejects.toMatchObject({ code: 'permission-denied' });
    // Google's warning page for a file it cannot scan is not the file.
    await expect(c.downloadBytes('huge', 1_000)).rejects.toMatchObject({ code: 'unavailable' });
    await expect(c.downloadText('missing', 1_000)).rejects.toMatchObject({ code: 'not-found' });
    // A media address off the call list never starts.
    await expect(c.downloadText('bad/id', 1_000)).rejects.toThrow('google-drive-call-not-allowed');
  });

  it('stops a read at the signal, and gives Sign-in needed when the download host signs the account out', async () => {
    const controller = new AbortController();
    const c = createGoogleDriveBrowserClient(page, {
      origins: server.origins('google'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: controller.signal,
      account: ME,
    });
    await c.listDrives();
    accounts = [{ email: 'other@example.com' }, { email: 'third@example.com' }];
    await expect(c.downloadText('notes', 1_000)).rejects.toBeInstanceOf(BrowserSignInNeededError);
    accounts = [{ email: ME }];
    controller.abort();
    await expect(c.downloadText('notes', 1_000)).rejects.toThrow();
    expect(fixture.calls().filter((call) => call === 'GET /download')).toHaveLength(1);
  });

  it('throws BrowserSignInNeededError for a signed-out session or another account', async () => {
    accounts = [];
    await expect(client().listDrives()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    accounts = [{ email: 'other@example.com' }];
    await expect(client().listDrives()).rejects.toBeInstanceOf(BrowserSignInNeededError);
  });

  it('answers page-expired for a change token of the earlier browser form', async () => {
    const error = await client()
      .listChanges('browser:1700000000000')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GoogleDriveError);
    expect((error as GoogleDriveError).code).toBe('page-expired');
  });
});

describe('Google Drive driver through the browser client (task 6.3)', () => {
  it('walks every corpus, then imports the change list with its removals, as the REST path', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, ME);
      fixture.setDrives(ME, [{ id: 'd1', name: 'Team' }]);
      fixture.put(ME, { ...file('shared', 'Shared plan', { driveId: 'd1' }), ownedByMe: false });
      fixture.setPageSize(2);
      await run(db, account);
      expect(states(db, account.id)).toEqual({ doc: 'live', notes: 'live', sheet: 'live', shared: 'live' });
      expect(parseDriveCheckpoint(sourceCheckpoint(db, account.id, GOOGLE_DRIVE_STREAM()))).toMatchObject({
        phase: 'complete',
      });
      expect(parseDriveCheckpoint(sourceCheckpoint(db, account.id, GOOGLE_DRIVE_STREAM()))?.changeToken).toMatch(
        /^\d+$/,
      );
      // Later: 1 file renamed, 1 file removed, 1 file trashed.
      fixture.put(ME, file('doc', 'Plan v2', { version: '2' }));
      fixture.drop(ME, 'notes');
      fixture.put(ME, file('sheet', 'Budget', { trashed: true }));
      await run(db, account);
      expect(title(db, 'doc')).toBe('Plan v2');
      // The change list's removal and an explicit trash are evidence, as on the REST path.
      expect(states(db, account.id)).toMatchObject({ doc: 'live', shared: 'live', sheet: 'deleted', notes: 'deleted' });
    } finally {
      db.close();
    }
  });

  it('walks a corpus again once after a change token that the change list refuses', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, ME);
      await run(db, account);
      db.prepare('UPDATE source_checkpoints SET checkpoint_json=? WHERE account_id=? AND stream_id=?').run(
        JSON.stringify({ version: 1, phase: 'complete', startToken: '987', pageToken: null, changeToken: '987' }),
        account.id,
        GOOGLE_DRIVE_STREAM(),
      );
      fixture.put(ME, file('new', 'New file'));
      await run(db, account);
      expect(states(db, account.id)).toMatchObject({ doc: 'live', new: 'live' });
      expect(parseDriveCheckpoint(sourceCheckpoint(db, account.id, GOOGLE_DRIVE_STREAM()))?.changeToken).toMatch(
        /^\d+$/,
      );
    } finally {
      db.close();
    }
  });

  it('commits nothing of a malformed list', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleDrive(db, ME);
      fixture.setMalformed('files');
      await expect(run(db, account)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      expect(states(db, account.id)).toEqual({});
    } finally {
      db.close();
    }
  });
});
