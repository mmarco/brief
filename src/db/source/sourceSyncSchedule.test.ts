import { describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS, open } from '../index';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from './sourceAccounts';
import { sourceSyncBase } from './sourceSyncStatus';
import {
  clearSourceSyncBlock,
  recordSourceNeedsUpdate,
  clearSourceSyncWarningIfUnchanged,
  currentSourceSyncReconnectWarning,
  initializeSourceSyncSchedule,
  listSourceSyncHealth,
  recordSourceSyncAttempt,
  recordSourceSyncOutcome,
} from './sourceSyncSchedule';

describe('source sync schedule', () => {
  it('retains safe failure evidence after recovery, only for the current generation', () => {
    const db = open(':memory:');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { id } = ensureSourceAccount(db, 'gmail', 'private@example.test');
      const { generation } = setSourceEnabled(db, id, true);
      initializeSourceSyncSchedule(db);
      const failed = {
        state: 'failed',
        nextEligibleAt: 100,
        failureCount: 1,
        errorCode: 'private@example.test',
      } as const;
      recordSourceSyncOutcome(db, id, generation + 1, failed);
      recordSourceSyncOutcome(db, id, generation, failed);
      recordSourceSyncOutcome(db, id, generation, { state: 'completed', checkedAt: 110, nextEligibleAt: 200 });
      expect(listSourceSyncHealth(db)[0]?.error_code).toBeNull();
      expect(warn.mock.calls).toEqual([['[source-import] source=gmail stage=sync code=source-check-failed']]);
    } finally {
      warn.mockRestore();
      db.close();
    }
  });
  it('holds a source warning until its failed operation is verified in the current generation', () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'mail@example.test');
      const { generation } = setSourceEnabled(db, account.id, true);
      expect(recordSourceNeedsUpdate(db, account.id, generation, 'gmail.thread', 100, 30_100)).toBe(true);
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        error_code: 'source-needs-update',
        recovery_operation: 'gmail.thread',
        next_eligible_at: 30_100,
      });
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'failed',
        errorCode: 'gmail-rate-limited',
        nextEligibleAt: 40_100,
        failureCount: 2,
        failedAt: 101,
      });
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        error_code: 'source-needs-update',
        recovery_operation: 'gmail.thread',
        failure_count: 2,
      });
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'sign-in-needed',
        failedAt: 102,
      });
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        error_code: 'sign-in-needed',
        recovery_operation: 'gmail.thread',
      });
      expect(clearSourceSyncWarningIfUnchanged(db, listSourceSyncHealth(db)[0]!)).toBe(true);
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        error_code: 'source-needs-update',
        recovery_operation: 'gmail.thread',
      });
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'sign-in-needed',
        failedAt: 103,
      });
      expect(clearSourceSyncBlock(db, account.id, 'sign-in-needed')).toBe(true);
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        error_code: 'source-needs-update',
        recovery_operation: 'gmail.thread',
      });
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'completed',
        checkedAt: 110,
        nextEligibleAt: 60_110,
      });
      expect(listSourceSyncHealth(db)[0]?.error_code).toBe('source-needs-update');
      db.prepare('UPDATE source_connections SET last_committed_at=? WHERE account_id=?').run(111, account.id);
      expect(sourceSyncBase(db, 115, account.id)[0]?.errorCode).toBe('source-needs-update');
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'completed',
        checkedAt: 120,
        nextEligibleAt: 60_120,
        recoveryOperation: 'gmail.thread',
        recoveryFailedAt: 103,
        verifiedAt: 120,
      });
      expect(listSourceSyncHealth(db)[0]).toMatchObject({ error_code: null, recovery_operation: null });
    } finally {
      db.close();
    }
  });
  it('clears a warning on a verified yield without advancing last success, and fences a newer warning', () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'yield@example.test');
      const { generation } = setSourceEnabled(db, account.id, true);
      recordSourceNeedsUpdate(db, account.id, generation, 'gmail.listSourcePage', 100, 30_100);
      recordSourceSyncOutcome(db, account.id, generation, { state: 'yielded', nextEligibleAt: 101 });
      expect(listSourceSyncHealth(db)[0]).toMatchObject({ error_code: 'source-needs-update', last_success_at: null });
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'yielded',
        nextEligibleAt: 102,
        recoveryOperation: 'gmail.listSourcePage',
        recoveryFailedAt: 100,
        verifiedAt: 100,
      });
      expect(listSourceSyncHealth(db)[0]?.error_code).toBe('source-needs-update');
      recordSourceNeedsUpdate(db, account.id, generation, 'gmail.listSourcePage', 103, 30_103);
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'yielded',
        nextEligibleAt: 104,
        recoveryOperation: 'gmail.listSourcePage',
        recoveryFailedAt: 100,
        verifiedAt: 104,
      });
      expect(listSourceSyncHealth(db)[0]?.failed_at).toBe(103);
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'yielded',
        nextEligibleAt: 105,
        recoveryOperation: 'gmail.listSourcePage',
        recoveryFailedAt: 103,
        verifiedAt: 105,
      });
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        error_code: null,
        recovery_operation: null,
        last_success_at: null,
      });
      setSourceEnabled(db, account.id, false);
      const next = setSourceEnabled(db, account.id, true);
      expect(
        recordSourceSyncOutcome(db, account.id, generation, {
          state: 'yielded',
          nextEligibleAt: 106,
          recoveryOperation: 'gmail.listSourcePage',
          recoveryFailedAt: 103,
          verifiedAt: 106,
        }),
      ).toBe(false);
      expect(next.generation).not.toBe(generation);
    } finally {
      db.close();
    }
  });
  it('clears only the captured authentication warning in the same generation', () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'mail@example.test');
      const { generation } = setSourceEnabled(db, account.id, true);
      initializeSourceSyncSchedule(db);
      recordSourceSyncAttempt(db, account.id, generation, 100);
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'sign-in-needed',
        failedAt: 101,
      });
      const captured = listSourceSyncHealth(db)[0]!;
      expect(currentSourceSyncReconnectWarning(db, account.id)).toMatchObject({ failed_at: 101 });
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'sign-in-needed',
        failedAt: 102,
      });
      expect(clearSourceSyncWarningIfUnchanged(db, captured)).toBe(false);
      expect(listSourceSyncHealth(db)[0]?.failed_at).toBe(102);
      expect(clearSourceSyncWarningIfUnchanged(db, listSourceSyncHealth(db)[0]!)).toBe(true);
      expect(currentSourceSyncReconnectWarning(db, account.id)).toBeNull();
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        error_code: null,
        blocked_reason: null,
        next_eligible_at: 0,
      });
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'reconnect-required',
        errorCode: 'source-check-failed',
        failedAt: 103,
      });
      expect(currentSourceSyncReconnectWarning(db, account.id)).toBeNull();
      expect(clearSourceSyncWarningIfUnchanged(db, listSourceSyncHealth(db)[0]!)).toBe(false);
      expect(listSourceSyncHealth(db)[0]?.error_code).toBe('source-check-failed');
      setSourceEnabled(db, account.id, false);
      expect(clearSourceSyncWarningIfUnchanged(db, captured)).toBe(false);
    } finally {
      db.close();
    }
  });
  it('seeds only enabled accounts and fences health on connection generation', () => {
    const db = open(':memory:');
    try {
      const active = ensureSourceAccount(db, 'gmail', 'enabled@example.test');
      ensureSourceAccount(db, 'gmail', 'retained@example.test');
      const first = setSourceEnabled(db, active.id, true);
      initializeSourceSyncSchedule(db);
      initializeSourceSyncSchedule(db);
      expect(listSourceSyncHealth(db)).toHaveLength(1);
      expect(recordSourceSyncAttempt(db, active.id, first.generation, 100)).toBe(true);
      expect(recordSourceSyncOutcome(db, active.id, first.generation, { state: 'yielded', nextEligibleAt: 101 })).toBe(
        true,
      );
      expect(listSourceSyncHealth(db)[0]?.last_success_at).toBeNull();
      expect(
        recordSourceSyncOutcome(db, active.id, first.generation, {
          state: 'completed',
          checkedAt: 120,
          nextEligibleAt: 180,
        }),
      ).toBe(true);
      expect(listSourceSyncHealth(db)[0]?.last_success_at).toBe(120);
      setSourceEnabled(db, active.id, false);
      expect(
        recordSourceSyncOutcome(db, active.id, first.generation, {
          state: 'completed',
          checkedAt: 999,
          nextEligibleAt: 999,
        }),
      ).toBe(false);
      expect(listSourceSyncHealth(db)).toHaveLength(0);
      const next = setSourceEnabled(db, active.id, true);
      initializeSourceSyncSchedule(db);
      expect(next.generation).not.toBe(first.generation);
      expect(recordSourceSyncAttempt(db, active.id, first.generation, 999)).toBe(false);
      expect(getSourceConnection(db, active.id).enabled).toBe(1);
      // A reconnected account starts a new history: no "Checked … ago" from the old generation.
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        generation: next.generation,
        last_success_at: null,
        last_attempt_at: null,
        reconciliation_due_at: null,
        recovery_operation: null,
        next_eligible_at: 0,
      });
    } finally {
      db.close();
    }
  });

  it("clears the previous generation's check times, errors and reconciliation on a generation change", () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'imessage', 'messages-store:/chat.db');
      const first = setSourceEnabled(db, account.id, true);
      initializeSourceSyncSchedule(db);
      recordSourceSyncAttempt(db, account.id, first.generation, 100);
      recordSourceSyncOutcome(db, account.id, first.generation, {
        state: 'completed',
        checkedAt: 120,
        nextEligibleAt: 500,
        reconciliationDueAt: 900,
      });
      recordSourceSyncOutcome(db, account.id, first.generation, {
        state: 'failed',
        nextEligibleAt: 600,
        errorCode: 'source-check-failed',
        failureCount: 3,
        failedAt: 130,
      });
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        last_success_at: 120,
        last_attempt_at: 100,
        reconciliation_due_at: 900,
        failure_count: 3,
        failed_at: 130,
      });
      setSourceEnabled(db, account.id, false);
      const next = setSourceEnabled(db, account.id, true);
      initializeSourceSyncSchedule(db);
      expect(listSourceSyncHealth(db)[0]).toEqual({
        account_id: account.id,
        generation: next.generation,
        last_attempt_at: null,
        last_success_at: null,
        next_eligible_at: 0,
        failure_count: 0,
        error_code: null,
        failed_at: null,
        blocked_reason: null,
        reconciliation_due_at: null,
        recovery_operation: null,
      });
    } finally {
      db.close();
    }
  });

  it('keeps a failure on yield until a later page commits or the check completes', () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'google-contacts', 'contacts@example.test');
      const { generation } = setSourceEnabled(db, account.id, true);
      initializeSourceSyncSchedule(db);
      const row = () => listSourceSyncHealth(db)[0];
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'failed',
        nextEligibleAt: 600,
        errorCode: 'source-check-failed',
        failureCount: 1,
        failedAt: 500,
      });
      expect(row()).toMatchObject({ error_code: 'source-check-failed', failed_at: 500, blocked_reason: null });
      recordSourceSyncOutcome(db, account.id, generation, { state: 'yielded', nextEligibleAt: 700 });
      expect(row()).toMatchObject({ error_code: 'source-check-failed', failed_at: 500, next_eligible_at: 700 });
      db.prepare('UPDATE source_connections SET last_committed_at=? WHERE account_id=?').run(650, account.id);
      recordSourceSyncOutcome(db, account.id, generation, { state: 'yielded', nextEligibleAt: 750 });
      expect(row()).toMatchObject({ error_code: null, failed_at: null });
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'blocked',
        reason: 'unavailable',
        errorCode: 'needs-update',
        failedAt: 800,
      });
      expect(row()).toMatchObject({ error_code: 'needs-update', failed_at: 800, blocked_reason: 'unavailable' });
      recordSourceSyncOutcome(db, account.id, generation, { state: 'completed', checkedAt: 900, nextEligibleAt: 950 });
      expect(row()).toMatchObject({ error_code: null, failed_at: null, blocked_reason: null });
    } finally {
      db.close();
    }
  });

  it('upgrades a populated profile without resetting records, file jobs, checkpoints or chat copies', () => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys=ON');
      applyMigrations(
        db,
        MIGRATIONS.filter((migration) => migration.version <= 25),
      );
      const account = ensureSourceAccount(db, 'gmail', 'mail@example.test');
      setSourceEnabled(db, account.id, true);
      db.prepare(
        `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
        VALUES('record',?,'native','message',1,'input',1,'payload','live')`,
      ).run(account.id);
      db.prepare(
        `INSERT INTO gmail_messages(record_id,account_id,message_id,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
        VALUES('record',?,'native','personal','body','text','ok','body','','ok')`,
      ).run(account.id);
      db.prepare(
        `INSERT INTO gmail_attachments(id,record_id,part_key,filename,mime_type,fingerprint)
        VALUES('file','record','part','file.txt','text/plain','fingerprint')`,
      ).run();
      db.prepare(
        `INSERT INTO gmail_attachment_downloads(attachment_id,account_id,fingerprint,generation,updated_at)
        VALUES('file',?,'fingerprint',1,1)`,
      ).run(account.id);
      db.prepare(
        `INSERT INTO source_checkpoints(account_id,stream_id,checkpoint_json) VALUES(?,'mail','{"cursor":"kept"}')`,
      ).run(account.id);
      db.prepare(
        `INSERT INTO chats(id,title,created_at,last_active_at,routing_context)
        VALUES('chat','saved',1,1,'personal')`,
      ).run();
      db.prepare(
        `INSERT INTO chat_messages(id,chat_id,depth,role,content,status,created_at,updated_at)
        VALUES('turn','chat',0,'user','question','complete',1,1)`,
      ).run();
      db.prepare(
        `INSERT INTO chat_context_items(id,chat_id,message_id,content_id,source,context,content_timestamp,entry_json,body_snapshot,origin,included,attached_at)
        VALUES('copy','chat','turn','record','gmail','personal',1,'{}','private copy','retrieval',1,1)`,
      ).run();
      const names = [
        'source_records',
        'gmail_messages',
        'gmail_attachments',
        'gmail_attachment_downloads',
        'source_checkpoints',
        'chats',
        'chat_messages',
        'chat_context_items',
      ];
      const before = names.map((name) => db.prepare(`SELECT * FROM ${name}`).all());
      expect(
        applyMigrations(
          db,
          MIGRATIONS.filter((migration) => migration.version <= 30),
        ),
      ).toEqual([26, 27, 28, 29, 30]);
      expect(names.map((name) => db.prepare(`SELECT * FROM ${name}`).all())).toEqual(before);
      expect(db.pragma('foreign_key_check')).toEqual([]);
      expect(db.prepare('SELECT count(*) n FROM source_sync_schedule').get()).toEqual({ n: 0 });
      // The schedule owner writes the columns of the latest schema (failed_at, migration 107).
      applyMigrations(db, MIGRATIONS);
      initializeSourceSyncSchedule(db);
      expect(listSourceSyncHealth(db)).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
