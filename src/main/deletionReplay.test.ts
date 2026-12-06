/**
 * Invariant E (refactor-reliability-foundation task 11.5): for each deletion
 * path, a crash between its stages is finished by boot replay. Since task
 * 11.8 every source, Apple Mail, Notes and Contacts included, is on the one
 * shared keep/delete path, and boot replay is replaySourceRetention.
 *
 * A crash is simulated by running a stage, then closing the connection (or
 * throwing) before the next stage, then reopening the same database file with
 * a NEW connection and running replaySourceRetention on it. Each test asserts the
 * deletion completed (records tombstoned, journal cleared, account idle) and
 * that other accounts, other sources and saved chats were left alone.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { denyOwnedDirectoryDeletion } from '../../tests/fixtures/file-read-denial';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('electron', () => ({
  shell: { openExternal: vi.fn() },
  app: { getLocaleCountryCode: () => 'US', isPackaged: false, getPath: () => '/nonexistent-brief-test-profile' },
}));

import { open, type Db } from '../db';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../db/source/sourceAccounts';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { activateImessage, IMESSAGE_FIXTURE_STORE } from '../db/imessage/imessageAccounts';
import { gmailRepository } from '../db/gmail/gmail';
import { imessageRepository } from '../db/imessage/imessage';
import {
  beginSourceDisconnect,
  deletingAccounts,
  finishSourceAccountDeletion,
  removeSourceRecords,
  sourceDeletionPending,
  removeSourceRecordsPage,
  type MigratedSource,
} from '../db/source/sourceRetention';
import { SourceIngestion } from '../index/sourceIngestion';
import { fixturePayload } from '../index/testing/sourceFixture';
import { disconnectSource, replaySourceRetention, type RetentionPorts } from './sourceRetention';
import { inProcessRetentionPorts } from './testing/inProcessRetention';
import { appleMailDriverFixture } from './testing/appleMailDriverFixture';
import { runAppleMailSource } from './appleMailSourceDriver';
import { appleMailAccounts } from '../db/apple/appleMailAccounts';
import { makeSourceNoteStore } from '../connectors/apple-notes/source-fixtures';
import { appleNotesAccounts, appleNotesControlGeneration } from '../db/apple/appleNotes';
import { runAppleNotesSource } from './appleNotesSourceDriver';
import { APPLE_CONTACTS_FIXTURE_ACCOUNT, runAppleContactsSource } from './appleContactsSourceDriver';
import { createContactsFixture } from '../connectors/apple-contacts/test-fixtures';
import { appleContactsAccounts, beginAppleContactsDeletion } from '../db/apple/appleContactsLifecycle';
import { CONTACT_TARGET, stepContactProjection } from '../db/contacts/contactProjection';
import { projectionStatus } from '../db/source/sourceProjection';
import { createAppleContactsSource, type ContactsWorker } from './sources/apple-contacts/module';
import { RunSlots } from './sources/runSlots';
import type { SourceContext } from './sources/context';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
const n = (db: Db, sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
const live = (db: Db, accountId: string): number =>
  n(db, "SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'", accountId);
const tombstoned = (db: Db, accountId: string): number =>
  n(db, "SELECT count(*) n FROM source_records WHERE account_id=? AND state='deleted'", accountId);
function saveChat(db: Db): void {
  db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('saved','Saved chat',1,1)").run();
}
const chatKept = (db: Db): boolean => !!db.prepare("SELECT 1 FROM chats WHERE id='saved'").get();

/**
 * Wrap a connection so that the transaction chosen by `crashAt` throws before
 * it starts, as a process killed between two committed stages would.
 */
function crashingDb(db: Db, crashAt: (call: number) => boolean): Db {
  let calls = 0;
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'transaction')
        return (fn: (...args: never[]) => unknown) => {
          calls++;
          if (crashAt(calls)) throw new Error('simulated-crash');
          return target.transaction(fn);
        };
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

// ─── 1. shared keep/delete (sourceRetention) ─────────────────────────────────

function ingest(db: Db, source: MigratedSource, accountId: string, keys: string[]): void {
  const op = beginSourceOperation(db, accountId, 'test');
  new SourceIngestion(
    db,
    { gmail: gmailRepository, imessage: imessageRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  ).accept(
    {
      contractVersion: 1,
      source,
      accountId,
      streamId: 'test',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'b',
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: keys.map((k) => ({ type: 'upsert' as const, payload: fixturePayload(k, source) })),
    },
    'available',
  );
}
/** Real record removal in-process; every call recorded. */
function ports(db: Db, overrides: Partial<RetentionPorts> = {}): RetentionPorts & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    quiesce: vi.fn(async () => {
      calls.push('quiesce');
    }),
    release: vi.fn(async () => {
      calls.push('release');
    }),
    deleteRecords: vi.fn(async (source: MigratedSource, account: string) => {
      calls.push('deleteRecords');
      removeSourceRecords(db, source, account);
    }),
    cleanupFiles: vi.fn(async () => {
      calls.push('cleanupFiles');
    }),
    ...overrides,
  };
}

describe('shared keep/delete Disconnect (sourceRetention): boot replay finishes a crashed deletion', () => {
  function setup(): { path: string; db: Db; imessage: string; gmail: string } {
    const path = join(tempDir('brief-replay-shared-'), 'brief.db');
    const db = open(path);
    const imessage = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0).id;
    ingest(db, 'imessage', imessage, ['m1', 'm2', 'm3', 'm4']);
    const gmail = activateGmail(db, 'me@example.test', 0).id;
    ingest(db, 'gmail', gmail, ['g1', 'g2']);
    saveChat(db);
    return { path, db, imessage, gmail };
  }
  function expectOthersUntouched(db: Db, gmail: string): void {
    expect(live(db, gmail)).toBe(2);
    expect(n(db, 'SELECT count(*) n FROM gmail_messages')).toBe(2);
    expect(getSourceConnection(db, gmail)).toMatchObject({ enabled: 1, phase: 'idle' });
    expect(chatKept(db)).toBe(true);
  }

  it('a crash partway through record removal is finished on a new connection', async () => {
    const { path, db, imessage, gmail } = setup();
    // The worker commits one page of one record, then the process dies.
    const crashing = ports(db, {
      deleteRecords: vi.fn(async (source: MigratedSource, account: string) => {
        expect(removeSourceRecordsPage(db, source, account, 1)).toBe(1);
        db.close();
        throw new Error('worker-crashed');
      }),
    });
    await expect(disconnectSource(db, 'imessage', 'delete', crashing)).rejects.toThrow('connection is not open');
    expect(crashing.cleanupFiles).not.toHaveBeenCalled();

    const second = open(path);
    try {
      expect(live(second, imessage)).toBe(3);
      expect(tombstoned(second, imessage)).toBe(1);
      expect(getSourceConnection(second, imessage)).toMatchObject({ enabled: 0, phase: 'deleting' });
      const boot = ports(second);
      expect(await replaySourceRetention(second, boot)).toMatchObject({
        imessage: { cleanup: 'complete' },
        gmail: { cleanup: 'complete' },
      });
      expect(boot.calls).toEqual(['quiesce', 'deleteRecords', 'cleanupFiles']);
      expect(live(second, imessage)).toBe(0);
      expect(tombstoned(second, imessage)).toBe(4);
      expect(n(second, 'SELECT count(*) n FROM imessage_messages')).toBe(0);
      expect(n(second, 'SELECT count(*) n FROM source_checkpoints WHERE account_id=?', imessage)).toBe(0);
      expect(getSourceConnection(second, imessage)).toMatchObject({ enabled: 0, phase: 'idle' });
      expectOthersUntouched(second, gmail);
      // Nothing is left for the next boot.
      expect(await replaySourceRetention(second, ports(second))).toMatchObject({ imessage: { cleanup: 'complete' } });
      expect(second.pragma('foreign_key_check')).toEqual([]);
    } finally {
      second.close();
    }
  });

  it('a crash after file cleanup but before the account returns to idle is finished, and file cleanup runs twice safely', async () => {
    const { path, db, imessage, gmail } = setup();
    const filesRoot = join(tempDir('brief-replay-files-'), imessage);
    writeFileSync(filesRoot, 'private copy');
    // Idempotent like the real stage: removing an already-removed file succeeds.
    const cleanupFiles = vi.fn(async () => {
      rmSync(filesRoot, { force: true });
    });
    const crashing = ports(db, {
      cleanupFiles: vi.fn(async () => {
        await cleanupFiles();
        db.close(); // finishSourceAccountDeletion never commits.
      }),
    });
    await expect(disconnectSource(db, 'imessage', 'delete', crashing)).rejects.toThrow('connection is not open');
    expect(crashing.deleteRecords).toHaveBeenCalledOnce();
    expect(existsSync(filesRoot)).toBe(false);

    const second = open(path);
    try {
      expect(live(second, imessage)).toBe(0);
      expect(getSourceConnection(second, imessage)).toMatchObject({ enabled: 0, phase: 'deleting' });
      expect(n(second, 'SELECT count(*) n FROM source_checkpoints WHERE account_id=?', imessage)).toBeGreaterThan(0);
      const boot = ports(second, {
        cleanupFiles: vi.fn(async () => {
          await cleanupFiles();
        }),
      });
      expect(await replaySourceRetention(second, boot)).toMatchObject({ imessage: { cleanup: 'complete' } });
      expect(cleanupFiles).toHaveBeenCalledTimes(2);
      expect(boot.deleteRecords).toHaveBeenCalledOnce();
      expect(tombstoned(second, imessage)).toBe(4);
      expect(n(second, 'SELECT count(*) n FROM source_checkpoints WHERE account_id=?', imessage)).toBe(0);
      expect(n(second, 'SELECT count(*) n FROM imessage_cutover_state WHERE account_id=?', imessage)).toBe(0);
      expect(getSourceConnection(second, imessage)).toMatchObject({ enabled: 0, phase: 'idle' });
      expectOthersUntouched(second, gmail);
    } finally {
      second.close();
    }
  });
});

// ─── 2. Apple Mail (shared path + its journaled file cleanup) ────────────────

describe('Apple Mail Disconnect: replaySourceRetention finishes a crashed deletion', () => {
  async function setup() {
    const { root, db, options } = await appleMailDriverFixture();
    dirs.push(root);
    await runAppleMailSource(db, options);
    const account = appleMailAccounts(db)[0]!;
    const sibling = ensureSourceAccount(db, 'apple-mail', JSON.stringify([account.epoch, 'local://sibling/Inbox']));
    db.prepare('INSERT INTO apple_mail_accounts(account_id,epoch,authority) VALUES(?,?,?)').run(
      sibling.id,
      account.epoch,
      'local://sibling/Inbox',
    );
    setSourceEnabled(db, sibling.id, true);
    const gmail = ensureSourceAccount(db, 'gmail', 'other@example.test');
    db.prepare(
      `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
      VALUES('other',?,'m-1','gmail',1,'input',1,'payload','live')`,
    ).run(gmail.id);
    saveChat(db);
    const accountFiles = join(options.filesRoot, account.id);
    const files = (): string[] => (existsSync(accountFiles) ? readdirSync(accountFiles) : []);
    expect(live(db, account.id)).toBeGreaterThan(0);
    expect(files().length).toBeGreaterThan(0);
    return { path: join(root, 'brief.db'), db, options, account, sibling, gmail, accountFiles, files };
  }
  function expectFinished(db: Db, account: string, sibling: string, gmail: string, files: () => string[]): void {
    expect(live(db, account)).toBe(0);
    expect(tombstoned(db, account)).toBeGreaterThan(0);
    expect(files()).toEqual([]);
    expect(n(db, 'SELECT count(*) n FROM apple_mail_file_cleanup')).toBe(0);
    expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeUndefined();
    expect(n(db, 'SELECT count(*) n FROM apple_mail_cutover_state WHERE account_id=?', account)).toBe(0);
    expect(getSourceConnection(db, account)).toMatchObject({ enabled: 0, phase: 'idle' });
    expect(getSourceConnection(db, sibling)).toMatchObject({ enabled: 1, phase: 'idle' });
    expect(db.prepare("SELECT state FROM source_records WHERE id='other'").get()).toEqual({ state: 'live' });
    expect(getSourceConnection(db, gmail).phase).toBe('idle');
    expect(chatKept(db)).toBe(true);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  }

  it('a crash after the journal is written, before any record is removed', async () => {
    const { path, db, options, account, sibling, gmail, files } = await setup();
    expect(beginSourceDisconnect(db, 'apple-mail', 'delete', account.id)).toEqual([account.id]);
    db.close();

    const second = open(path);
    try {
      expect(second.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeDefined();
      expect(getSourceConnection(second, account.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
      expect(live(second, account.id)).toBeGreaterThan(0);
      expect(
        await replaySourceRetention(second, inProcessRetentionPorts(second, { mailFilesRoot: options.filesRoot })),
      ).toMatchObject({ 'apple-mail': { cleanup: 'complete' } });
      expectFinished(second, account.id, sibling.id, gmail.id, files);
    } finally {
      second.close();
    }
  });

  it('a crash after the records are removed, with file cleanup still pending, is retried until it finishes', async () => {
    const { path, db, options, account, sibling, gmail, accountFiles, files } = await setup();
    const recordCount = live(db, account.id);
    beginSourceDisconnect(db, 'apple-mail', 'delete', account.id);
    expect(removeSourceRecords(db, 'apple-mail', account.id)).toBe(recordCount);
    expect(live(db, account.id)).toBe(0);
    expect(n(db, 'SELECT count(*) n FROM apple_mail_file_cleanup WHERE account_id=?', account.id)).toBeGreaterThan(0);
    db.close(); // Crash before the files stage.

    // The next boot cannot remove the files yet (the directory refuses unlink).
    const restoreDeletion = denyOwnedDirectoryDeletion(accountFiles);
    const second = open(path);
    try {
      // Never thrown: reported as pending, and the next boot retries it.
      expect(
        await replaySourceRetention(second, inProcessRetentionPorts(second, { mailFilesRoot: options.filesRoot })),
      ).toMatchObject({ 'apple-mail': { cleanup: 'pending', error: 'retention-pending' } });
      expect(second.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeDefined();
      expect(getSourceConnection(second, account.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
      expect(files().length).toBeGreaterThan(0);
    } finally {
      second.close();
      restoreDeletion();
    }

    const third = open(path);
    try {
      expect(
        await replaySourceRetention(third, inProcessRetentionPorts(third, { mailFilesRoot: options.filesRoot })),
      ).toMatchObject({ 'apple-mail': { cleanup: 'complete' } });
      expectFinished(third, account.id, sibling.id, gmail.id, files);
      expect(tombstoned(third, account.id)).toBe(recordCount);
    } finally {
      third.close();
    }
  });
});

// ─── 3. Apple Notes (shared path) ────────────────────────────────────────────

describe('Apple Notes Disconnect: replaySourceRetention finishes a crashed deletion', () => {
  const journalPending = (db: Db): boolean =>
    !!db.prepare('SELECT 1 FROM apple_notes_disconnect_pending WHERE singleton=1').get();
  async function setup() {
    const root = tempDir('brief-replay-notes-');
    const store = join(root, 'NoteStore.sqlite');
    makeSourceNoteStore(store).close();
    const path = join(root, 'brief.db');
    const db = open(path);
    await runAppleNotesSource(db, {
      path: store,
      activate: true,
      controlGeneration: appleNotesControlGeneration(db),
      signal: new AbortController().signal,
    });
    const [first, second] = appleNotesAccounts(db);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    const gmail = ensureSourceAccount(db, 'gmail', 'other@example.test');
    db.prepare(
      `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
      VALUES('other',?,'m-1','gmail',1,'input',1,'payload','live')`,
    ).run(gmail.id);
    saveChat(db);
    const counts = { first: live(db, first!.id), second: live(db, second!.id) };
    expect(counts.first).toBeGreaterThan(0);
    expect(counts.second).toBeGreaterThan(0);
    return { path, db, first: first!.id, second: second!.id, counts };
  }
  function expectFinished(db: Db, deleted: Record<string, number>): void {
    for (const [id, count] of Object.entries(deleted)) {
      expect(live(db, id)).toBe(0);
      expect(tombstoned(db, id)).toBe(count);
      expect(n(db, 'SELECT count(*) n FROM source_checkpoints WHERE account_id=?', id)).toBe(0);
      expect(n(db, 'SELECT count(*) n FROM apple_notes_cutover_state WHERE account_id=?', id)).toBe(0);
      expect(getSourceConnection(db, id)).toMatchObject({ enabled: 0, phase: 'idle' });
    }
    expect(journalPending(db)).toBe(false);
    expect(db.prepare("SELECT state FROM source_records WHERE id='other'").get()).toEqual({ state: 'live' });
    expect(chatKept(db)).toBe(true);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  }

  it('a crash partway through record removal (one account done, the next not started)', async () => {
    const { path, db, first, second, counts } = await setup();
    // The shared path removes accounts in id order; die as soon as the first
    // account's records are all gone, before the second account's removal.
    const ordered = [first, second].sort();
    const crashing = crashingDb(db, () => live(db, ordered[0]!) === 0);
    const run = {
      ...inProcessRetentionPorts(crashing),
      deleteRecords: vi.fn(async (source: MigratedSource, account: string) => {
        removeSourceRecords(crashing, source, account);
      }),
    };
    await expect(disconnectSource(crashing, 'apple-notes', 'delete', run)).rejects.toThrow('simulated-crash');
    expect(run.deleteRecords).toHaveBeenCalledOnce();
    expect(live(db, ordered[0]!)).toBe(0);
    expect(live(db, ordered[1]!)).toBeGreaterThan(0);
    db.close();

    const next = open(path);
    try {
      expect(journalPending(next)).toBe(true);
      expect(deletingAccounts(next, 'apple-notes')).toEqual(ordered);
      expect(await replaySourceRetention(next, inProcessRetentionPorts(next))).toMatchObject({
        'apple-notes': { cleanup: 'complete' },
      });
      expectFinished(next, { [first]: counts.first, [second]: counts.second });
    } finally {
      next.close();
    }
  });

  it('a crash after every record is removed, before the journal is cleared; the sibling account is untouched', async () => {
    const { path, db, first, second, counts } = await setup();
    // Records are removed on the real connection; the crash hits the final
    // transaction (reset progress, clear the journal, back to idle).
    const crashing = crashingDb(db, () => live(db, first) === 0);
    await expect(
      disconnectSource(crashing, 'apple-notes', 'delete', inProcessRetentionPorts(db), first),
    ).rejects.toThrow('simulated-crash');
    expect(live(db, first)).toBe(0);
    db.close();

    const next = open(path);
    try {
      expect(journalPending(next)).toBe(true);
      expect(getSourceConnection(next, first)).toMatchObject({ enabled: 0, phase: 'deleting' });
      expect(n(next, 'SELECT count(*) n FROM source_checkpoints WHERE account_id=?', first)).toBeGreaterThan(0);
      expect(await replaySourceRetention(next, inProcessRetentionPorts(next))).toMatchObject({
        'apple-notes': { cleanup: 'complete' },
      });
      expectFinished(next, { [first]: counts.first });
      expect(live(next, second)).toBe(counts.second);
      expect(getSourceConnection(next, second)).toMatchObject({ enabled: 1, phase: 'idle' });
      // Nothing is left for the next boot, and the sibling is still untouched.
      const again = { ...inProcessRetentionPorts(next), release: vi.fn() };
      expect(await replaySourceRetention(next, again)).toMatchObject({ 'apple-notes': { cleanup: 'complete' } });
      expect(again.release).not.toHaveBeenCalled();
      expect(live(next, second)).toBe(counts.second);
    } finally {
      next.close();
    }
  });
});

// ─── 4. Apple Contacts (shared path + the Contact projection) ────────────────

/**
 * Order per account: records -> files -> finish (phase back to idle; the
 * Contacts journal, apple_contacts_account_state.cleanup_phase, stays
 * pending) -> settle (the Contact projection, which takes work only from idle
 * accounts, then the journal is cleared). A pending journal with phase idle is
 * adopted as 'deleting' by the next replay, which re-runs every stage.
 */
describe('Apple Contacts Disconnect: replaySourceRetention finishes a crashed deletion', () => {
  const cards = (db: Db): number => n(db, "SELECT count(*) n FROM contact_source_cards WHERE source='apple-contacts'");
  async function setup() {
    const path = join(tempDir('brief-replay-contacts-'), 'brief.db');
    const db = open(path);
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('legacy','Legacy',1,1)").run();
    saveChat(db);
    const gmail = ensureSourceAccount(db, 'gmail', 'mail@example.test');
    db.prepare(
      `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
      VALUES('other',?,'m-1','gmail',1,'input',1,'payload','live')`,
    ).run(gmail.id);
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    await runAppleContactsSource(db, {
      accountId: account.id,
      generation: connection.generation,
      fixture: true,
      native: createContactsFixture(),
      phoneRegion: 'US',
      signal: new AbortController().signal,
    });
    for (let pass = 0; pass < 5; pass++) await stepContactProjection(db, 'US');
    expect(cards(db)).toBe(5);
    return { path, db, account: account.id };
  }
  /**
   * A new boot over the reopened connection: the Apple Contacts module's own
   * settle stage (through its worker's projectContacts), records removed in
   * process as the worker would, and replaySourceRetention as the entry point.
   */
  function boot(
    db: Db,
    overrides: {
      deleteRecords?: RetentionPorts['deleteRecords'];
      projectContacts?: ContactsWorker['projectContacts'];
    } = {},
  ) {
    const setStatus = vi.fn((id: string, status: string) => ({ id, status }));
    const ctx = {
      db,
      runs: new RunSlots(),
      connectorStatus: new Map(),
      setStatus,
      backfill: () => Promise.reject(new Error('unused')),
      scheduledAborts: new Map(),
      scheduledSettlements: new Map(),
      stopScheduled: async () => undefined,
    } as unknown as SourceContext;
    const worker: ContactsWorker = {
      projectContacts: vi.fn(
        overrides.projectContacts ??
          (async (region: string) => {
            await stepContactProjection(db, region);
            return { status: projectionStatus(db, CONTACT_TARGET) };
          }),
      ),
    };
    const { module } = createAppleContactsSource(ctx, worker);
    const deleteRecords = vi.fn(
      overrides.deleteRecords ??
        (async (source: MigratedSource, accountId: string) => {
          removeSourceRecords(db, source, accountId);
        }),
    );
    const ports: RetentionPorts = {
      ...inProcessRetentionPorts(db),
      deleteRecords,
      settle: async (source, accountId) => {
        if (source === 'apple-contacts') await module.retention.settle!(accountId);
      },
    };
    return { replay: () => replaySourceRetention(db, ports), setStatus, worker, deleteRecords };
  }
  function expectFinished(db: Db, account: string): void {
    expect(appleContactsAccounts(db)).toMatchObject([{ id: account, enabled: 0, cleanup_phase: 'idle' }]);
    expect(getSourceConnection(db, account).phase).toBe('idle');
    expect(live(db, account)).toBe(0);
    expect(tombstoned(db, account)).toBe(5);
    expect(cards(db)).toBe(0);
    expect(n(db, 'SELECT count(*) n FROM apple_contacts_cards')).toBe(0);
    expect(n(db, 'SELECT count(*) n FROM source_checkpoints WHERE account_id=?', account)).toBe(0);
    expect(db.prepare("SELECT 1 FROM contacts WHERE id='legacy'").get()).toBeDefined();
    expect(db.prepare("SELECT state FROM source_records WHERE id='other'").get()).toEqual({ state: 'live' });
    expect(chatKept(db)).toBe(true);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  }
  const env = process.env.BRIEF_BACKFILL_IN_PROCESS;
  afterEach(() => {
    if (env === undefined) delete process.env.BRIEF_BACKFILL_IN_PROCESS;
    else process.env.BRIEF_BACKFILL_IN_PROCESS = env;
  });

  it('a crash right after the deletion began', async () => {
    delete process.env.BRIEF_BACKFILL_IN_PROCESS;
    const { path, db, account } = await setup();
    expect(beginSourceDisconnect(db, 'apple-contacts', 'delete')).toEqual([account]);
    db.close();

    const next = open(path);
    try {
      expect(appleContactsAccounts(next)).toMatchObject([{ id: account, enabled: 0, cleanup_phase: 'pending' }]);
      const { replay, setStatus, deleteRecords } = boot(next);
      expect(await replay()).toMatchObject({ 'apple-contacts': { cleanup: 'complete' } });
      expect(setStatus).not.toHaveBeenCalled();
      expect(deleteRecords).toHaveBeenCalledWith('apple-contacts', account);
      expectFinished(next, account);
    } finally {
      next.close();
    }
  });

  it('a crash after the records were removed, before the projection ran and the deletion was finished', async () => {
    delete process.env.BRIEF_BACKFILL_IN_PROCESS;
    const { path, db, account } = await setup();
    beginSourceDisconnect(db, 'apple-contacts', 'delete');
    expect(removeSourceRecords(db, 'apple-contacts', account)).toBe(5);
    db.close();

    const next = open(path);
    try {
      expect(live(next, account)).toBe(0);
      expect(cards(next)).toBe(5); // Ghost people until the projection runs.
      expect(appleContactsAccounts(next)).toMatchObject([{ id: account, cleanup_phase: 'pending' }]);
      expect(getSourceConnection(next, account).phase).toBe('deleting');
      const { replay, setStatus, worker } = boot(next);
      expect(await replay()).toMatchObject({ 'apple-contacts': { cleanup: 'complete' } });
      expect(setStatus).not.toHaveBeenCalled();
      expect(worker.projectContacts).toHaveBeenCalled();
      expectFinished(next, account);
    } finally {
      next.close();
    }
  });

  it('a crash after the deletion finished, before the settle stage ran', async () => {
    delete process.env.BRIEF_BACKFILL_IN_PROCESS;
    const { path, db, account } = await setup();
    beginSourceDisconnect(db, 'apple-contacts', 'delete');
    removeSourceRecords(db, 'apple-contacts', account);
    finishSourceAccountDeletion(db, 'apple-contacts', account);
    db.close();

    const next = open(path);
    try {
      // Idle, but the journal is pending and the ghost people are still there.
      expect(getSourceConnection(next, account)).toMatchObject({ enabled: 0, phase: 'idle' });
      expect(appleContactsAccounts(next)).toMatchObject([{ id: account, cleanup_phase: 'pending' }]);
      expect(deletingAccounts(next, 'apple-contacts')).toEqual([]);
      expect(sourceDeletionPending(next, 'apple-contacts')).toBe(true);
      expect(cards(next)).toBe(5);
      const { replay, setStatus, deleteRecords, worker } = boot(next);
      expect(await replay()).toMatchObject({ 'apple-contacts': { cleanup: 'complete' } });
      expect(deleteRecords).toHaveBeenCalledWith('apple-contacts', account);
      expect(worker.projectContacts).toHaveBeenCalled();
      expect(setStatus).not.toHaveBeenCalled();
      expectFinished(next, account);
      expect(sourceDeletionPending(next, 'apple-contacts')).toBe(false);
    } finally {
      next.close();
    }
  });

  it('never throws: an unavailable projection or a dead worker is reported as pending and the deletion stays pending for the next boot', async () => {
    delete process.env.BRIEF_BACKFILL_IN_PROCESS;
    const { path, db, account } = await setup();
    beginSourceDisconnect(db, 'apple-contacts', 'delete');
    db.close();

    const next = open(path);
    try {
      const unavailable = boot(next, { projectContacts: async () => ({ status: 'unavailable' }) });
      expect(await unavailable.replay()).toMatchObject({
        'apple-contacts': { cleanup: 'pending', error: 'retention-pending' },
      });
      expect(unavailable.worker.projectContacts).toHaveBeenCalled();
      // Records are gone and the account finished (idle), but the journal
      // stays pending: the source still reports cleanup, and a keep (like a
      // reconnect, which checks the same journal) is refused.
      expect(live(next, account)).toBe(0);
      expect(appleContactsAccounts(next)).toMatchObject([{ id: account, enabled: 0, cleanup_phase: 'pending' }]);
      expect(getSourceConnection(next, account).phase).toBe('idle');
      expect(sourceDeletionPending(next, 'apple-contacts')).toBe(true);
      expect(() => beginSourceDisconnect(next, 'apple-contacts', 'keep')).toThrow('contacts-cleanup-pending');
      expect(cards(next)).toBe(5);

      const dead = boot(next, {
        deleteRecords: async () => {
          throw new Error('worker exited');
        },
      });
      expect(await dead.replay()).toMatchObject({
        'apple-contacts': { cleanup: 'pending', error: 'retention-pending' },
      });
      expect(dead.worker.projectContacts).not.toHaveBeenCalled();
      // The replay adopted the pending journal before its stages failed.
      expect(appleContactsAccounts(next)).toMatchObject([{ id: account, cleanup_phase: 'pending' }]);
      expect(getSourceConnection(next, account).phase).toBe('deleting');
      expect(sourceDeletionPending(next, 'apple-contacts')).toBe(true);
    } finally {
      next.close();
    }
  });

  it('a later boot finishes a deletion an unavailable projection or a dead worker left pending', async () => {
    delete process.env.BRIEF_BACKFILL_IN_PROCESS;
    const { path, db, account } = await setup();
    beginSourceDisconnect(db, 'apple-contacts', 'delete');
    db.close();

    const next = open(path);
    try {
      expect(await boot(next, { projectContacts: async () => ({ status: 'unavailable' }) }).replay()).toMatchObject({
        'apple-contacts': { cleanup: 'pending' },
      });
      expect(
        await boot(next, {
          deleteRecords: async () => {
            throw new Error('worker exited');
          },
        }).replay(),
      ).toMatchObject({ 'apple-contacts': { cleanup: 'pending' } });
    } finally {
      next.close();
    }

    const recovered = open(path);
    try {
      expect(await boot(recovered).replay()).toMatchObject({ 'apple-contacts': { cleanup: 'complete' } });
      expectFinished(recovered, account);
    } finally {
      recovered.close();
    }
  });

  /** An older build removed the records, set the phase back to idle and kept only the Contacts journal pending. */
  function olderBuildRemoval(db: Db, account: string): void {
    beginAppleContactsDeletion(db);
    removeSourceRecords(db, 'apple-contacts', account);
    db.prepare("UPDATE source_connections SET phase='idle' WHERE account_id=?").run(account);
  }

  it("an older build's journal (cleanup pending, phase idle) whose projection had run is adopted and finished", async () => {
    delete process.env.BRIEF_BACKFILL_IN_PROCESS;
    const { path, db, account } = await setup();
    olderBuildRemoval(db, account);
    for (let pass = 0; pass < 5; pass++) await stepContactProjection(db, 'US');
    expect(cards(db)).toBe(0);
    db.close();

    const next = open(path);
    try {
      expect(appleContactsAccounts(next)).toMatchObject([{ id: account, enabled: 0, cleanup_phase: 'pending' }]);
      expect(getSourceConnection(next, account).phase).toBe('idle');
      expect(deletingAccounts(next, 'apple-contacts')).toEqual([]);
      const { replay, setStatus, deleteRecords } = boot(next);
      expect(await replay()).toMatchObject({ 'apple-contacts': { cleanup: 'complete' } });
      expect(deleteRecords).toHaveBeenCalledWith('apple-contacts', account);
      expect(setStatus).not.toHaveBeenCalled();
      expectFinished(next, account);
      expect(await replaySourceRetention(next, inProcessRetentionPorts(next))).toMatchObject({
        'apple-contacts': { cleanup: 'complete' },
      });
    } finally {
      next.close();
    }
  });

  it("an older build's journal (cleanup pending, phase idle) whose projection had not run is adopted and finished", async () => {
    delete process.env.BRIEF_BACKFILL_IN_PROCESS;
    const { path, db, account } = await setup();
    olderBuildRemoval(db, account);
    expect(cards(db)).toBe(5);
    db.close();

    const next = open(path);
    try {
      expect(appleContactsAccounts(next)).toMatchObject([{ id: account, enabled: 0, cleanup_phase: 'pending' }]);
      expect(getSourceConnection(next, account).phase).toBe('idle');
      const { replay } = boot(next);
      expect(await replay()).toMatchObject({ 'apple-contacts': { cleanup: 'complete' } });
      expectFinished(next, account);
    } finally {
      next.close();
    }
  });
});
