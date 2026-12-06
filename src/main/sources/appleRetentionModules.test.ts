import { acceptSourceRetention } from '../../db/source/sourceRetention';
import { replaySourceRetention } from '../sourceRetention';
/**
 * Review fixes F1/F5/F7 at module level: the Apple Mail, Notes and Contacts
 * source modules' retention parts, over a real temp database and a temp
 * userData (electron is mocked). No real store is read: the Mail index and
 * NoteStore paths point at temp fixtures, and ctx.backfill is a spy.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-modules-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US' },
  shell: { openExternal: vi.fn(async () => undefined) },
}));

import { open, type Db } from '../../db/index';
import { appleMailAccounts, mailControlGeneration } from '../../db/apple/appleMailAccounts';
import { appleMailCleanupPage, queueAppleMailPathCleanup } from '../../db/apple/appleMailFiles';
import { appleNotesAccounts, appleNotesControlGeneration } from '../../db/apple/appleNotes';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import { makeSourceNoteStore } from '../../connectors/apple-notes/source-fixtures';
import { verifiedAppleMailFile } from '../storage/appleMailFileStore';
import { runAppleMailSource } from '../appleMailSourceDriver';
import { runAppleNotesSource } from '../appleNotesSourceDriver';
import { prefsPath } from '../env';
import { readPrefs, updatePrefs } from '../prefs-store';
import type { BackfillSpec } from '../workers/backfill-protocol';
import { appleMailDriverFixture } from '../testing/appleMailDriverFixture';
import { backfillExecutionKey, storeExecutionKey } from '../sourceSyncCoordinator';
import { APPLE_CONTACTS_FIXTURE_ACCOUNT } from '../appleContactsSourceDriver';
import { createDevFixtures } from '../devFixtures';
import { installDevFixtures } from '../devFixturePort';
import { createAppleContactsSource } from './apple-contacts/module';
import { createAppleMailSource } from './apple-mail/module';
import { createAppleNotesSource } from './apple-notes/module';
import type { SourceContext } from './context';
import { RunSlots } from './runSlots';

/** Apple sources release by their own accounts; the Google-only scope is irrelevant here. */
const NO_SCOPE = { accountIds: [], allAccounts: true, accountKeys: [] } as const;

const roots: string[] = [];
let db: Db | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  vi.unstubAllEnvs();
});
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});
beforeEach(() => {
  // A packaged build with no dev flag: no fixture paths, and nothing resolves under ~/Library.
  vi.stubEnv('BRIEF_DEV_PROJECT_DIR', '');
  vi.stubEnv('BRIEF_APPLE_MAIL_FIXTURE', '');
  vi.stubEnv('BRIEF_APPLE_NOTES_FIXTURE', '');
  vi.stubEnv('BRIEF_CONTACTS_FIXTURE', '');
  rmSync(prefsPath(), { force: true });
});

function context(database: Db | undefined) {
  const backfill = vi.fn(async (_spec: BackfillSpec) => ({
    batchesProcessed: 0,
    contentSeen: 0,
    contactsSeen: 0,
    durationMs: 0,
  }));
  const setStatus = vi.fn((id: string, status: string) => ({ id, status }));
  const ctx = {
    db: database,
    runs: new RunSlots(),
    connectorStatus: new Map(),
    setStatus,
    backfill,
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
  } as unknown as SourceContext;
  return { ctx, backfill, setStatus };
}

/** A real Mail import into a temp db, copies under the mocked userData, the index path pointed at the fixture. */
async function mailDb(): Promise<{ db: Db; filesRoot: string }> {
  const { root, db: mail, options } = await appleMailDriverFixture();
  roots.push(root);
  const filesRoot = join(userData, 'source-files', 'apple-mail');
  await runAppleMailSource(mail, { ...options, filesRoot });
  vi.stubEnv('BRIEF_APPLE_MAIL_INDEX_PATH', options.indexPath);
  return { db: mail, filesRoot };
}

async function notesDb(): Promise<Db> {
  const root = mkdtempSync(join(tmpdir(), 'brief-modules-notes-'));
  roots.push(root);
  const path = join(root, 'NoteStore.sqlite');
  makeSourceNoteStore(path).close();
  vi.stubEnv('BRIEF_NOTESTORE_PATH', path);
  const notes = open(join(root, 'brief.db'));
  await runAppleNotesSource(notes, {
    path,
    activate: true,
    controlGeneration: appleNotesControlGeneration(notes),
    signal: new AbortController().signal,
  });
  return notes;
}

describe('afterDisconnect restarts an import only while an account stays enabled (F1)', () => {
  it('Apple Mail: an enabled sibling restarts the store import', async () => {
    ({ db } = await mailDb());
    const { ctx, backfill, setStatus } = context(db);
    const { module } = createAppleMailSource(ctx);
    module.retention.afterDisconnect!();
    await vi.waitFor(() => expect(setStatus).toHaveBeenCalledWith('apple-mail', 'connected'));
    await ctx.runs.settle('apple-mail:files');
    expect(backfill.mock.calls[0]![0]).toMatchObject({
      kind: 'apple-mail',
      mailIndexPath: process.env.BRIEF_APPLE_MAIL_INDEX_PATH,
      sourceModel: { activate: false, controlGeneration: mailControlGeneration(db), step: 'metadata' },
    });
    await module.stop?.();
  });

  it('Apple Mail: nothing restarts when no account is enabled', async () => {
    ({ db } = await mailDb());
    for (const a of appleMailAccounts(db)) setSourceEnabled(db, a.id, false);
    const { ctx, backfill, setStatus } = context(db);
    createAppleMailSource(ctx).module.retention.afterDisconnect!();
    await new Promise((r) => setTimeout(r, 20));
    expect(backfill).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
  });

  it('Apple Notes: an enabled sibling restarts the store import', async () => {
    db = await notesDb();
    const [first] = appleNotesAccounts(db);
    setSourceEnabled(db, first!.id, false);
    const { ctx, backfill, setStatus } = context(db);
    createAppleNotesSource(ctx).module.retention.afterDisconnect!();
    await vi.waitFor(() => expect(setStatus).toHaveBeenCalledWith('apple-notes', 'connected'));
    expect(backfill).toHaveBeenCalledTimes(1);
    expect(backfill.mock.calls[0]![0]).toMatchObject({
      kind: 'apple-notes',
      noteStorePath: process.env.BRIEF_NOTESTORE_PATH,
      sourceModel: { activate: false, controlGeneration: appleNotesControlGeneration(db) },
    });
  });

  it('Apple Notes: nothing restarts when no account is enabled', async () => {
    db = await notesDb();
    for (const a of appleNotesAccounts(db)) setSourceEnabled(db, a.id, false);
    const { ctx, backfill, setStatus } = context(db);
    createAppleNotesSource(ctx).module.retention.afterDisconnect!();
    await new Promise((r) => setTimeout(r, 20));
    expect(backfill).not.toHaveBeenCalled();
    expect(setStatus).not.toHaveBeenCalled();
  });
});

describe('release on a boot replay leaves the saved permission alone (F5)', () => {
  it('Apple Notes: a replay keeps it; a user Disconnect with no account left resets it', async () => {
    db = await notesDb();
    for (const a of appleNotesAccounts(db)) setSourceEnabled(db, a.id, false);
    const { module } = createAppleNotesSource(context(db).ctx);
    updatePrefs(prefsPath(), { permissions: { full_disk_access: 'granted' } });
    await module.retention.release('delete', true, NO_SCOPE);
    expect(readPrefs(prefsPath()).permissions.full_disk_access).toBe('granted');
    await module.retention.release('delete', false, NO_SCOPE);
    expect(readPrefs(prefsPath()).permissions.full_disk_access).toBe('unprompted');
  });

  it('Apple Notes: a user Disconnect keeps the shared grant while another Notes account imports', async () => {
    db = await notesDb();
    const { module } = createAppleNotesSource(context(db).ctx);
    updatePrefs(prefsPath(), { permissions: { full_disk_access: 'granted' } });
    await module.retention.release('delete', false, NO_SCOPE);
    expect(readPrefs(prefsPath()).permissions.full_disk_access).toBe('granted');
  });

  it('Apple Contacts: a replay keeps it; a user Disconnect resets it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-modules-contacts-'));
    roots.push(root);
    db = open(join(root, 'brief.db'));
    ensureSourceAccount(db, 'apple-contacts', 'contacts-store');
    const { module } = createAppleContactsSource(context(db).ctx, {
      projectContacts: async () => ({ status: 'current' }),
    });
    updatePrefs(prefsPath(), { permissions: { contacts: 'granted' } });
    await module.retention.release('delete', true, NO_SCOPE);
    expect(readPrefs(prefsPath()).permissions.contacts).toBe('granted');
    await module.retention.release('delete', false, NO_SCOPE);
    expect(readPrefs(prefsPath()).permissions.contacts).toBe('unprompted');
  });
});

describe('Apple Mail afterReplay (F7)', () => {
  it('removes a private copy queued for cleanup, even while Mail stays disconnected', async () => {
    let filesRoot: string;
    ({ db, filesRoot } = await mailDb());
    const a = appleMailAccounts(db)[0]!;
    const file = db
      .prepare(
        "SELECT d.attachment_id id,d.relative_path FROM apple_mail_attachment_downloads d JOIN apple_mail_attachments m ON m.id=d.attachment_id WHERE m.filename='report.pdf'",
      )
      .get() as { id: string; relative_path: string };
    const path = (await verifiedAppleMailFile(db, filesRoot, file.id))!;
    expect(path.startsWith(filesRoot)).toBe(true);
    expect(existsSync(path)).toBe(true);
    // An earlier removal that did not finish (a record a narrowed window dropped) left it journaled.
    queueAppleMailPathCleanup(db, a.id, file.relative_path);
    db.prepare('DELETE FROM source_records WHERE id=(SELECT record_id FROM apple_mail_attachments WHERE id=?)').run(
      file.id,
    );
    setSourceEnabled(db, a.id, false);
    expect(getSourceConnection(db, a.id).enabled).toBe(0);
    const { module } = createAppleMailSource(context(db).ctx);
    await module.afterReplay!();
    expect(existsSync(path)).toBe(false);
    expect(appleMailCleanupPage(db)).toEqual([]);
  });
});

describe('one store key for Apple Mail and Notes (14.6)', () => {
  it.each(['apple-mail', 'apple-notes'] as const)(
    '%s: the scheduled check, the coordinator run and quiesce share one key',
    async (kind) => {
      if (kind === 'apple-mail') ({ db } = await mailDb());
      else db = await notesDb();
      const { ctx, backfill } = context(db);
      const stopScheduled = vi.fn(async (_key: string): Promise<void> => undefined);
      ctx.stopScheduled = stopScheduled;
      const { module } = kind === 'apple-mail' ? createAppleMailSource(ctx) : createAppleNotesSource(ctx);
      const account = (kind === 'apple-mail' ? appleMailAccounts(db) : appleNotesAccounts(db))[0]!.id;
      const key = module.scheduledKey!(account);
      expect(key).toBe(storeExecutionKey(kind));
      await module.runScheduled!(account, 1, key);
      expect(backfillExecutionKey(backfill.mock.calls[0]![0]).key).toBe(key);
      await module.retention.quiesce();
      expect(stopScheduled.mock.calls.map(([k]) => k)).toEqual([key]);
      await module.stop?.();
      await ctx.runs.settle('apple-mail:files');
    },
  );
});

describe('the Contacts fixture scenario reaches every check', () => {
  afterEach(() => installDevFixtures(null));

  it('a scheduled check reads the same fixture address book as the import (groups)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-modules-contacts-'));
    roots.push(root);
    db = open(join(root, 'brief.db'));
    installDevFixtures(createDevFixtures({ BRIEF_CONTACTS_FIXTURE: 'groups' }));
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const { ctx, backfill } = context(db);
    const { module } = createAppleContactsSource(ctx, { projectContacts: async () => ({ status: 'current' }) });
    await module.runScheduled!(account.id, 1, module.scheduledKey?.(account.id) ?? 'apple-contacts');
    expect(backfill.mock.calls[0]![0]).toMatchObject({
      kind: 'apple-contacts',
      sourceModel: { accountId: account.id, fixture: true, fixtureScenario: 'groups' },
    });
  });
});

describe('journaled release and delayed activation', () => {
  it('boot finishes the local preference release of a keep operation, idempotently', async () => {
    db = await notesDb();
    const { module } = createAppleNotesSource(context(db).ctx);
    updatePrefs(prefsPath(), { permissions: { full_disk_access: 'granted' } });
    acceptSourceRetention(db, ['apple-notes'], 'keep');
    const before = db.prepare('SELECT count(*) n FROM apple_notes_notes').get();
    const ports = {
      quiesce: async () => {},
      release: (_source: unknown, mode: 'keep' | 'delete', replay = false) =>
        module.retention.release(mode, replay, NO_SCOPE),
      deleteRecords: vi.fn(async () => {}),
      cleanupFiles: vi.fn(async () => {}),
    };
    await replaySourceRetention(db, ports);
    await replaySourceRetention(db, ports);
    expect(readPrefs(prefsPath()).permissions.full_disk_access).toBe('unprompted');
    expect(db.prepare('SELECT count(*) n FROM apple_notes_notes').get()).toEqual(before);
    expect(ports.deleteRecords).not.toHaveBeenCalled();
  });
  it('a Notes reimport waiting behind a run cannot activate after Disconnect cancels its intent', async () => {
    db = await notesDb();
    const { ctx, backfill } = context(db);
    let finish!: () => void;
    void ctx.runs.track(
      'apple-notes',
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const { module } = createAppleNotesSource(ctx);
    let current = true;
    const connect = module.connect({ isCurrent: () => current });
    current = false;
    finish();
    await connect;
    expect(backfill).not.toHaveBeenCalled();
  });
});
