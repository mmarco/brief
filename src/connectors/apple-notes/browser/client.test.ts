/**
 * iCloud Notes through the browser client (add-browser-session-sources task 11.4): the client on the fixture iCloud
 * app, and the Notes driver's zone walk, its sync token and its deletion authority through it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db';
import { appleNotesControlGeneration } from '../../../db/apple/appleNotes';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { createIcloudSessionFixture } from '../../../shared/node/browser-session/testing/icloudFixture';
import { runAppleNotesSource } from '../../../main/appleNotesSourceDriver';
import { createIcloudNotesBrowserClient, ICLOUD_NOTES_CALLS } from './client';
import { createNotesWebFixture, type NotesWebFixture } from './__fixtures__/notesWeb';

const ME = 'ada@icloud.example';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let notes: NotesWebFixture;
let signedIn: string | null;
let page: Page;
let dir: string;
let db: Db;

beforeAll(async () => {
  const session = createIcloudSessionFixture({ account: () => signedIn });
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: async (request) => (await session.route(request)) ?? notes.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-icloud-notes-'));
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
  signedIn = ME;
  notes = createNotesWebFixture();
  notes.folder('folder-1', 'Projects');
  notes.note({ key: 'note-1', title: 'First', text: 'First body', folder: 'folder-1' });
  notes.note({ key: 'note-2', title: 'Second', text: 'Second body' });
  page = (await browser.newPage()).page;
  dir = mkdtempSync(join(tmpdir(), 'brief-icloud-notes-db-'));
  db = open(join(dir, 'brief.db'));
  return async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    await page.close().catch(() => undefined);
  };
});

const client = (account = ME) =>
  createIcloudNotesBrowserClient(page, {
    origins: server.origins('apple'),
    pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
    signal: new AbortController().signal,
    account,
  });
const run = (activate: boolean, extra: object = {}) =>
  runAppleNotesSource(db, {
    client: client(),
    activate,
    controlGeneration: appleNotesControlGeneration(db),
    signal: new AbortController().signal,
    ...extra,
  });
const rows = () =>
  db
    .prepare(
      "SELECT n.native_key key,n.title,n.body,n.body_status status FROM apple_notes_notes n JOIN source_records r ON r.id=n.record_id WHERE r.state='live' ORDER BY n.native_key",
    )
    .all() as Array<{
    key: string;
    title: string;
    body: string;
    status: string;
  }>;

describe('iCloud Notes browser client', () => {
  it('reads every note of the zone with its body and folder, and makes only its read calls', async () => {
    const result = await run(true);
    expect(result.accountOutcomes?.map((o) => o.state)).toEqual(['completed']);
    expect(rows()).toEqual([
      { key: 'note-1', title: 'First', body: 'First body', status: 'ok' },
      { key: 'note-2', title: 'Second', body: 'Second body', status: 'ok' },
    ]);
    expect(db.prepare('SELECT name FROM apple_notes_folders ORDER BY name').pluck().all()).toEqual([
      'Notes',
      'Projects',
    ]);
    for (const call of notes.calls()) expect(ICLOUD_NOTES_CALLS).toContain(call);
  });

  it('a second run reads only the changes after the committed sync token', async () => {
    await run(true);
    const before = notes.calls().length;
    notes.note({ key: 'note-3', title: 'Third', text: 'Third body' });
    await run(false);
    expect(rows().map((r) => r.key)).toEqual(['note-1', 'note-2', 'note-3']);
    // 1 changes call after the token gives the 1 new note; no full walk again.
    expect(
      notes
        .calls()
        .slice(before)
        .filter((c) => c.endsWith('/changes/zone')),
    ).toHaveLength(1);
  });

  it('removes a note only on the zone sync proof, and a note absent from a page stays', async () => {
    await run(true);
    // note-2 is simply not named by the next page: it stays.
    notes.note({ key: 'note-1', title: 'First', text: 'First body changed', folder: 'folder-1' });
    await run(false);
    expect(rows().map((r) => r.key)).toEqual(['note-1', 'note-2']);
    // A tombstone and a note moved to Recently Deleted remove their notes.
    notes.remove('note-1');
    notes.note({ key: 'note-2', title: 'Second', text: 'Second body', deleted: true });
    await run(false);
    expect(rows()).toEqual([]);
  });

  it('reads a body that CloudKit keeps as an asset from its signed address', async () => {
    notes.note({ key: 'note-8', title: 'Large', text: 'Large body', asset: true });
    await run(true);
    expect(rows().find((r) => r.key === 'note-8')).toEqual({
      key: 'note-8',
      title: 'Large',
      body: 'Large body',
      status: 'ok',
    });
  });

  it('marks a locked note as encrypted and keeps reading', async () => {
    notes.note({ key: 'note-9', title: 'Locked', text: 'secret', locked: true });
    await run(true);
    expect(rows().find((r) => r.key === 'note-9')?.status).toBe('encrypted');
  });

  it('starts the walk again when the provider no longer knows the token, and deletes nothing for it', async () => {
    await run(true);
    notes.expireToken();
    await run(false);
    expect(rows().map((r) => r.key)).toEqual(['note-1', 'note-2']);
  });

  it('commits 1 page at a time and resumes after the committed page', async () => {
    for (let i = 10; i < 130; i++) notes.note({ key: `note-${i}`, title: `N${i}`, text: `B${i}` });
    const first = await run(true, { maxCommittedPages: 1 });
    expect(first.yielded).toBe(true);
    expect(rows().length).toBe(99);
    await run(false);
    expect(rows().length).toBe(122);
  });

  it('refuses another signed-in Apple Account as a lost session and stores nothing', async () => {
    signedIn = 'other@icloud.example';
    await expect(run(true)).rejects.toBeInstanceOf(BrowserSignInNeededError);
    expect(rows()).toEqual([]);
  });
});
