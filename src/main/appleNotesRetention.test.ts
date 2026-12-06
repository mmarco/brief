import { retentionOperations } from '../db/source/sourceRetentionOperations';
import { retrySourceRetention } from './sourceRetention';
/**
 * Apple Notes Disconnect on the shared keep/delete path (task 11.8):
 * beginSourceDisconnect delegates to startAppleNotesDisconnect, records go
 * page by page through removeSourceRecords, and finishSourceAccountDeletion
 * clears the older build's apple_notes_disconnect_pending journal once no
 * Notes account is deleting. Boot runs replaySourceRetention.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { open } from '../db';
import {
  appleNotesAccounts,
  appleNotesControlGeneration,
  appleNotesRepository,
  keepAppleNotesData,
} from '../db/apple/appleNotes';
import { beginSourceDisconnect, deletingAccounts } from '../db/source/sourceRetention';
import { beginSourceOperation, ensureSourceAccount, getSourceConnection } from '../db/source/sourceAccounts';
import { getSourceRecord } from '../db/source/sourceRecords';
import { inspectionSummaries, inspectContent } from '../db/source/sourceInspection';
import { makeSourceNoteStore } from '../connectors/apple-notes/source-fixtures';
import { SourceIngestion } from '../index/sourceIngestion';
import { runAppleNotesSource } from './appleNotesSourceDriver';
import {
  deleteRetainedSourceData,
  disconnectSource,
  replaySourceRetention,
  runSourceDeletion,
} from './sourceRetention';
import { inProcessRetentionPorts } from './testing/inProcessRetention';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'brief-note-cleanup-'));
  dirs.push(dir);
  const path = join(dir, 'NoteStore.sqlite');
  makeSourceNoteStore(path).close();
  return { path, db: open(join(dir, 'brief.db')) };
}
const journalPending = (db: ReturnType<typeof open>): boolean =>
  !!db.prepare('SELECT 1 FROM apple_notes_disconnect_pending WHERE singleton=1').get();
const liveNotes = (db: ReturnType<typeof open>): unknown =>
  db
    .prepare(
      "SELECT count(*) n FROM source_records r JOIN source_accounts a ON a.id=r.account_id WHERE a.source='apple-notes' AND r.state='live'",
    )
    .get();
/** Boot replay's ports; `release` is recorded so a replay with nothing to finish can be shown to do nothing. */
function bootPorts(db: ReturnType<typeof open>) {
  return { ...inProcessRetentionPorts(db), release: vi.fn() };
}
function addProtectedData(db: ReturnType<typeof open>) {
  db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('saved','Saved chat',1,1)").run();
  const gmail = ensureSourceAccount(db, 'gmail', 'other@example.test');
  return gmail.id;
}

describe('Apple Notes durable cleanup', () => {
  it('completes the import of every selected account with nothing left to retire', async () => {
    const { path, db } = fixture();
    try {
      addProtectedData(db);
      const broken = new Database(path);
      broken.prepare('UPDATE ZICCLOUDSYNCINGOBJECT SET ZACCOUNT8=1 WHERE Z_PK=20').run();
      broken.close();
      await expect(
        runAppleNotesSource(db, {
          path,
          activate: true,
          controlGeneration: appleNotesControlGeneration(db),
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow('ambiguous-note-folder');
      const accounts = appleNotesAccounts(db);
      expect(db.prepare('SELECT phase FROM apple_notes_cutover_state WHERE account_id=?').get(accounts[0]!.id)).toEqual(
        { phase: 'complete' },
      );
      expect(db.prepare('SELECT phase FROM apple_notes_cutover_state WHERE account_id=?').get(accounts[1]!.id)).toEqual(
        { phase: 'error' },
      );
      const before = liveNotes(db);
      const boot = bootPorts(db);
      expect(await replaySourceRetention(db, boot)).toMatchObject({ 'apple-notes': { cleanup: 'complete' } });
      expect(boot.release).not.toHaveBeenCalled();
      expect(deletingAccounts(db, 'apple-notes')).toEqual([]);
      expect(journalPending(db)).toBe(false);
      expect(liveNotes(db)).toEqual(before);
      const repaired = new Database(path);
      repaired.prepare('UPDATE ZICCLOUDSYNCINGOBJECT SET ZACCOUNT8=2 WHERE Z_PK=20').run();
      repaired.close();
      await runAppleNotesSource(db, {
        path,
        activate: false,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
      });
      expect(db.prepare('SELECT phase FROM apple_notes_cutover_state WHERE account_id=?').get(accounts[1]!.id)).toEqual(
        { phase: 'complete' },
      );
      const again = bootPorts(db);
      expect(await replaySourceRetention(db, again)).toMatchObject({ 'apple-notes': { cleanup: 'complete' } });
      expect(again.release).not.toHaveBeenCalled();
      expect(deletingAccounts(db, 'apple-notes')).toEqual([]);
      expect(journalPending(db)).toBe(false);
      expect(db.prepare('SELECT id FROM chats WHERE id=?').get('saved')).toEqual({ id: 'saved' });
    } finally {
      db.close();
    }
  });

  it('fences late writes, hides deleting rows and retries source-scoped Disconnect', async () => {
    const { path, db } = fixture();
    try {
      const other = addProtectedData(db);
      await runAppleNotesSource(db, {
        path,
        activate: true,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
      });
      const account = appleNotesAccounts(db)[0]!;
      const recordId = (
        db.prepare('SELECT id FROM source_records WHERE account_id=?').get(account.id) as { id: string }
      ).id;
      const record = getSourceRecord(db, recordId)!;
      const payload = appleNotesRepository.readStored(db, record)!.payload;
      const c = beginSourceOperation(db, account.id, 'late');
      const stale = {
        contractVersion: 1 as const,
        source: 'apple-notes' as const,
        accountId: account.id,
        streamId: 'late',
        ingestionOperationId: c.ingestion_operation_id!,
        generation: c.generation,
        batchId: 'late',
        sequence: 0,
        checkpoint: null,
        type: 'batch' as const,
        terminal: true,
        mutations: [{ type: 'upsert' as const, payload }],
      };
      expect(beginSourceDisconnect(db, 'apple-notes', 'delete').sort()).toEqual(
        appleNotesAccounts(db)
          .map((a) => a.id)
          .sort(),
      );
      expect(journalPending(db)).toBe(true);
      expect(getSourceConnection(db, account.id).phase).toBe('deleting');
      expect(getSourceConnection(db, account.id).enabled).toBe(0);
      expect(inspectContent(db, recordId)).toBeNull();
      expect(inspectionSummaries(db).find((s) => s.source === 'apple-notes')?.count).toBe(0);
      const ingest = new SourceIngestion(
        db,
        { 'apple-notes': appleNotesRepository },
        { limits: { records: 20, bytes: 1_000_000 } },
      );
      expect(() => ingest.accept(stale, 'available')).toThrow();
      expect(journalPending(db)).toBe(true);
      // A failed stage is reported, not thrown, and the Disconnect is retried.
      const failing = {
        ...inProcessRetentionPorts(db),
        deleteRecords: vi.fn(async () => {
          throw new Error('worker exited');
        }),
      };
      expect(await runSourceDeletion(db, 'apple-notes', failing)).toEqual({
        cleanup: 'pending',
        error: 'delete-failed',
      });
      expect(journalPending(db)).toBe(true);
      expect(deletingAccounts(db, 'apple-notes').length).toBe(2);
      expect(await runSourceDeletion(db, 'apple-notes', inProcessRetentionPorts(db))).toEqual({ cleanup: 'complete' });
      expect(journalPending(db)).toBe(false);
      expect(deletingAccounts(db, 'apple-notes')).toEqual([]);
      for (const a of appleNotesAccounts(db))
        expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'idle' });
      expect(db.prepare("SELECT count(*) n FROM source_accounts WHERE source='apple-notes'").get()).toEqual({ n: 2 });
      expect(liveNotes(db)).toEqual({ n: 0 });
      expect(db.prepare('SELECT id FROM source_accounts WHERE id=?').get(other)).toEqual({ id: other });
      expect(db.prepare('SELECT id FROM chats WHERE id=?').get('saved')).toEqual({ id: 'saved' });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('a failed deletion stage is resumed in the same session by operation identity, and keep still refuses it', async () => {
    const { path, db } = fixture();
    try {
      await runAppleNotesSource(db, {
        path,
        activate: true,
        controlGeneration: appleNotesControlGeneration(db),
        signal: new AbortController().signal,
      });
      const [account, sibling] = appleNotesAccounts(db);
      const count = (id: string) =>
        (
          db.prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'").get(id) as {
            n: number;
          }
        ).n;
      const siblingNotes = count(sibling!.id);
      const failing = {
        ...inProcessRetentionPorts(db),
        deleteRecords: vi.fn(async () => {
          throw new Error('worker exited');
        }),
      };
      expect(await disconnectSource(db, 'apple-notes', 'delete', failing, account!.id)).toEqual({
        cleanup: 'pending',
        error: 'retention-pending',
      });
      expect(getSourceConnection(db, account!.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
      expect(count(account!.id)).toBeGreaterThan(0);
      expect(() => keepAppleNotesData(db, account!.id)).toThrow('notes-cleanup-pending');
      await expect(
        disconnectSource(db, 'apple-notes', 'keep', inProcessRetentionPorts(db), account!.id),
      ).rejects.toThrow('disconnect-pending');
      expect(getSourceConnection(db, account!.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
      await expect(
        deleteRetainedSourceData(db, 'apple-notes', inProcessRetentionPorts(db), account!.id),
      ).rejects.toThrow('disconnect-pending');
      expect(
        await retrySourceRetention(db, retentionOperations(db)[0]!.operationId, inProcessRetentionPorts(db)),
      ).toEqual({ cleanup: 'complete' });
      expect(getSourceConnection(db, account!.id)).toMatchObject({ enabled: 0, phase: 'idle' });
      expect(count(account!.id)).toBe(0);
      expect(journalPending(db)).toBe(false);
      expect(getSourceConnection(db, sibling!.id)).toMatchObject({ enabled: 1, phase: 'idle' });
      expect(count(sibling!.id)).toBe(siblingNotes);
    } finally {
      db.close();
    }
  });
});
