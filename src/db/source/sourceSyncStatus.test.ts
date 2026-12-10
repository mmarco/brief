import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from './sourceAccounts';
import { markSourceCommitted } from './sourceSync';
import { initializeSourceSyncSchedule, recordSourceSyncAttempt, recordSourceSyncOutcome } from './sourceSyncSchedule';
import { listSourceSyncSnapshots } from './sourceSyncStatus';
import { seedRecord } from '../rag/testing';
import { accountImporting } from './accountImporting';
import { recordSetAside } from './sourceSetAside';
import { readSourceStatusFacts } from './sourceStatusMetadata';

describe('source sync snapshots', () => {
  it('keeps per-account check, file and projection progress independent', () => {
    const db = open(':memory:');
    try {
      const first = ensureSourceAccount(db, 'gmail', 'one@example.test');
      const second = ensureSourceAccount(db, 'gmail', 'two@example.test');
      const a = setSourceEnabled(db, first.id, true),
        b = setSourceEnabled(db, second.id, true);
      initializeSourceSyncSchedule(db);
      recordSourceSyncAttempt(db, a.account_id, a.generation, 10);
      recordSourceSyncOutcome(db, a.account_id, a.generation, {
        state: 'completed',
        checkedAt: 20,
        nextEligibleAt: 100,
      });
      recordSourceSyncAttempt(db, b.account_id, b.generation, 10);
      recordSourceSyncOutcome(db, b.account_id, b.generation, {
        state: 'failed',
        nextEligibleAt: 100,
        errorCode: 'source-check-failed',
        failureCount: 1,
      });
      db.prepare(
        `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
        VALUES('record',?,'native','message',1,'hash',1,'payload','live')`,
      ).run(first.id);
      db.prepare(`INSERT INTO source_projection_targets(id,recipe) VALUES('test','test')`).run();
      db.prepare(
        `INSERT INTO source_projection_work(id,record_id,revision,action,connection_generation,target_id,index_generation,recipe)
        VALUES('work','record',1,'upsert',?,'test',1,'test')`,
      ).run(a.generation);
      db.prepare(
        `INSERT INTO gmail_messages(record_id,account_id,message_id,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
        VALUES('record',?,'native','personal','body','text','ok','body','','ok')`,
      ).run(first.id);
      db.prepare(
        `INSERT INTO gmail_attachments(id,record_id,part_key,filename,mime_type,fingerprint)
        VALUES('file','record','part','file.txt','text/plain','fingerprint')`,
      ).run();
      db.prepare(
        `INSERT INTO gmail_attachment_downloads(attachment_id,account_id,fingerprint,generation,updated_at)
        VALUES('file',?,'fingerprint',?,1)`,
      ).run(first.id, a.generation);
      expect(listSourceSyncSnapshots(db, 30).find((row) => row.accountId === first.id)?.filePending).toBe(0);
      db.prepare('UPDATE gmail_attachments SET declared_size=1 WHERE id=?').run('file');
      const rows = listSourceSyncSnapshots(db, 30);
      expect(rows.find((row) => row.accountId === first.id)).toMatchObject({
        lastSuccessAt: 20,
        status: 'idle',
        filePending: 1,
        projectionPending: 1,
      });
      expect(rows.find((row) => row.accountId === second.id)).toMatchObject({
        lastSuccessAt: null,
        status: 'waiting-to-retry',
        filePending: 0,
        projectionPending: 0,
      });
      db.prepare('UPDATE gmail_attachments SET declared_size=25000000 WHERE id=?').run('file');
      expect(listSourceSyncSnapshots(db, 30).find((row) => row.accountId === first.id)?.filePending).toBe(0);
      db.prepare('UPDATE gmail_attachment_downloads SET requested_at=1 WHERE attachment_id=?').run('file');
      expect(listSourceSyncSnapshots(db, 30).find((row) => row.accountId === first.id)?.filePending).toBe(1);
      setSourceEnabled(db, first.id, false);
      expect(listSourceSyncSnapshots(db, 30).find((row) => row.accountId === first.id)).toMatchObject({
        status: 'disconnected',
        lastSuccessAt: 20,
      });
    } finally {
      db.close();
    }
  });
  it('shows an account mid-Disconnect as queued, a blocked account by its reason, and failed file/projection work', () => {
    const db = open(':memory:');
    try {
      const busy = ensureSourceAccount(db, 'imessage', 'messages-store:/a');
      const blocked = ensureSourceAccount(db, 'gmail', 'blocked@example.test');
      setSourceEnabled(db, busy.id, true);
      const b = setSourceEnabled(db, blocked.id, true);
      initializeSourceSyncSchedule(db);
      recordSourceSyncOutcome(db, blocked.id, b.generation, {
        state: 'blocked',
        reason: 'permission-required',
        errorCode: 'EACCES',
      });
      db.prepare(`UPDATE source_connections SET phase='deleting' WHERE account_id=?`).run(busy.id);
      db.prepare(
        `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
        VALUES('record',?,'native','message',1,'hash',1,'payload','live')`,
      ).run(blocked.id);
      db.prepare(`INSERT INTO source_projection_targets(id,recipe) VALUES('test','test')`).run();
      db.prepare(
        `INSERT INTO source_projection_work(id,record_id,revision,action,connection_generation,target_id,index_generation,recipe,state)
        VALUES('work','record',1,'upsert',?,'test',1,'test','error')`,
      ).run(b.generation);
      db.prepare(
        `INSERT INTO gmail_messages(record_id,account_id,message_id,context,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
        VALUES('record',?,'native','personal','body','text','ok','body','','ok')`,
      ).run(blocked.id);
      db.prepare(
        `INSERT INTO gmail_attachments(id,record_id,part_key,filename,mime_type,fingerprint)
        VALUES('file','record','part','file.txt','text/plain','fingerprint')`,
      ).run();
      db.prepare(
        `INSERT INTO gmail_attachment_downloads(attachment_id,account_id,fingerprint,generation,updated_at,state)
        VALUES('file',?,'fingerprint',?,1,'failed')`,
      ).run(blocked.id, b.generation);
      const rows = listSourceSyncSnapshots(db, 30);
      expect(rows.find((row) => row.accountId === busy.id)).toMatchObject({ status: 'queued', enabled: true });
      expect(rows.find((row) => row.accountId === blocked.id)).toMatchObject({
        status: 'permission-required',
        errorCode: 'EACCES',
        filePending: 0,
        fileFailed: 1,
        projectionPending: 0,
        projectionFailed: 1,
      });
    } finally {
      db.close();
    }
  });

  it('gives a failure only while no page was committed after it (make-source-imports-resilient D10)', () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'google-contacts', 'contacts@example.test');
      const { generation } = setSourceEnabled(db, account.id, true);
      initializeSourceSyncSchedule(db);
      const row = () => listSourceSyncSnapshots(db, 300, account.id)[0];
      markSourceCommitted(db, account.id, 100);
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'failed',
        nextEligibleAt: 1_000,
        errorCode: 'google-contacts-unavailable',
        failureCount: 1,
        failedAt: 200,
      });
      expect(row()).toMatchObject({ status: 'waiting-to-retry', errorCode: 'google-contacts-unavailable' });
      // A commit at the same time as the failure does not hide it.
      markSourceCommitted(db, account.id, 200);
      expect(row()).toMatchObject({ errorCode: 'google-contacts-unavailable' });
      // A later commit hides it, with no new outcome recorded.
      markSourceCommitted(db, account.id, 250);
      expect(row()).toMatchObject({ status: 'idle', errorCode: null });
      // A new operation resets last_sequence but not the commit time: the failure stays hidden.
      beginSourceOperation(db, account.id, 'contacts');
      expect(row()).toMatchObject({ status: 'idle', errorCode: null });
    } finally {
      db.close();
    }
  });

  it('gives a failure when no page was ever committed', () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'imessage', 'messages-store:/chat.db');
      const { generation } = setSourceEnabled(db, account.id, true);
      initializeSourceSyncSchedule(db);
      recordSourceSyncOutcome(db, account.id, generation, {
        state: 'failed',
        nextEligibleAt: 1_000,
        errorCode: 'source-check-failed',
        failureCount: 1,
        failedAt: 200,
      });
      expect(listSourceSyncSnapshots(db, 300, account.id)[0]).toMatchObject({ errorCode: 'source-check-failed' });
    } finally {
      db.close();
    }
  });

  // Value: protects=Settings counts Slack's pending and failed downloads like every other source's (add-slack-source); fails_when=slack_attachment_downloads is left out of the file counts; why_new=Slack is a new source; seam=none
  it('counts pending and failed Slack downloads for their workspace', () => {
    const db = open(':memory:');
    try {
      const r = seedRecord(db, 'slack', 'files', {
        edit: (p) => {
          if (p.source === 'slack' && p.type === 'message')
            p.attachments = [
              {
                key: 'F1',
                name: 'a.pdf',
                title: null,
                mimeType: 'application/pdf',
                size: 1,
                mode: 'hosted',
                downloadable: true,
                externalUrl: null,
              },
              {
                key: 'F2',
                name: 'b.pdf',
                title: null,
                mimeType: 'application/pdf',
                size: 1,
                mode: 'hosted',
                downloadable: true,
                externalUrl: null,
              },
            ];
        },
      });
      db.prepare(
        "UPDATE slack_attachment_downloads SET state='failed' WHERE attachment_id IN (SELECT id FROM slack_attachments WHERE attachment_key='F2')",
      ).run();
      expect(listSourceSyncSnapshots(db, 30, r.account_id)).toEqual([
        expect.objectContaining({ source: 'slack', filePending: 1, fileFailed: 1 }),
      ]);
    } finally {
      db.close();
    }
  });

  // Value: protects=the Outlook Mail row shows its waiting and failed files apart, as every other source does;
  // fails_when=Outlook Mail gives no file counts; why_new=make-source-imports-resilient 16.3; seam=none
  it('counts pending and failed Outlook Mail downloads apart, and never a cloud link', () => {
    const db = open(':memory:');
    try {
      const attachment = (attachmentId: string, kind: 'file' | 'reference' = 'file') => ({
        attachmentId,
        kind,
        filename: `${attachmentId}.pdf`,
        mimeType: 'application/pdf',
        size: 1,
        isInline: false,
        contentId: null,
        link: kind === 'reference' ? 'https://contoso.sharepoint.com/plan' : null,
      });
      const r = seedRecord(db, 'outlook-mail', 'files', {
        edit: (p) => {
          if (p.source === 'outlook-mail')
            p.attachments = [
              ...['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'].map((id) => attachment(id)),
              attachment('link', 'reference'),
            ];
        },
      });
      db.prepare(
        `UPDATE outlook_mail_attachment_downloads SET state='failed',error_code='download-failed'
         WHERE attachment_id IN (SELECT id FROM outlook_mail_attachments WHERE filename IN ('a1.pdf','a2.pdf','a3.pdf'))`,
      ).run();
      expect(listSourceSyncSnapshots(db, 30, r.account_id)).toEqual([
        expect.objectContaining({ source: 'outlook-mail', filePending: 5, fileFailed: 3 }),
      ]);
    } finally {
      db.close();
    }
  });

  // Value: protects=a set-aside part never keeps a source in Importing nor moves its window edge, and the count is
  // given (make-source-imports-resilient spec source-sync "A walk completes with set-aside parts"); fails_when=a
  // set-aside row reopens the walk, changes the oldest date in the window, or is left out of the status facts;
  // why_new=task 17.1; seam=none
  it('reports a complete walk with 1 set-aside conversation, its count, and the same window edge', async () => {
    const db = open(':memory:');
    try {
      const DAY = 86_400_000;
      const W = Date.UTC(2025, 9, 28);
      const r = seedRecord(db, 'outlook-mail', 'held');
      setSourceEnabled(db, r.account_id, true);
      db.prepare('UPDATE outlook_mail_messages SET timestamp=? WHERE record_id=?').run(W + 3 * DAY, r.id);
      db.prepare(
        "INSERT INTO outlook_mail_account_state(account_id,phase,lower_bound,last_success_at) VALUES(?,'complete',?,?)",
      ).run(r.account_id, W, W + 10 * DAY);
      const row = () => listSourceSyncSnapshots(db, W + 10 * DAY, r.account_id)[0];
      const before = row()?.oldestInWindow;
      expect(before).toBe(W + 3 * DAY);

      recordSetAside(
        db,
        r.account_id,
        [{ kind: 'thread', key: 'conversation-1', code: 'outlook-mail-conversation-unavailable' }],
        W + 10 * DAY,
      );

      expect(accountImporting(db, 'outlook-mail', r.account_id)).toBe(false);
      expect(row()).toMatchObject({ status: 'idle', errorCode: null, oldestInWindow: before });
      // The sync snapshot has no set-aside field: the status facts carry the count (task 2.5).
      const facts = await readSourceStatusFacts(db, async () => {});
      expect(facts[r.account_id]?.setAside).toEqual({ thread: 1 });
    } finally {
      db.close();
    }
  });
});
