import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { ensureSourceAccount, setSourceEnabled } from './sourceAccounts';
import { initializeSourceSyncSchedule, recordSourceSyncAttempt, recordSourceSyncOutcome } from './sourceSyncSchedule';
import { listSourceSyncSnapshots } from './sourceSyncStatus';
import { seedRecord } from '../rag/testing';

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
});
