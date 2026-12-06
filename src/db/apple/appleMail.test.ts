import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { appleMailRepository } from './appleMail';
sourceAcceptanceSuite({
  source: 'apple-mail',
  repository: () => appleMailRepository,
  payload: (key) => fixturePayload(key, 'apple-mail'),
});
import { describe, it, expect } from 'vitest';
import { open } from '../index';
import { ensureSourceAccount, setSourceEnabled, beginSourceOperation } from '../source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { readSourceRecords } from '../source/sourceRecords';
import { appleMailAttachments } from './appleMail';
import type { SourceEnvelope, SourcePayloads } from '../../source/contract';
import { changeAppleMailFile, claimAppleMailFile, currentAppleMailFile, failAppleMailFile } from './appleMailFiles';
describe('Apple Mail repository/file lifecycle', () => {
  it('round trips fidelity, fences conflicting identity and journals cleanup across replacement/deletion', () => {
    const db = open(':memory:');
    try {
      const a = ensureSourceAccount(db, 'apple-mail', 'epoch:account');
      expect(db.prepare('SELECT enabled FROM source_connections WHERE account_id=?').get(a.id)).toEqual({ enabled: 0 });
      setSourceEnabled(db, a.id, true);
      const op = beginSourceOperation(db, a.id, 'mail');
      const p = fixturePayload('1', 'apple-mail') as SourcePayloads['apple-mail'];
      p.headers = [
        { name: 'X', value: '1' },
        { name: 'X', value: '2' },
      ];
      p.participants = [
        { role: 'to', kind: 'email', value: 'same@example.com' },
        { role: 'cc', kind: 'email', value: 'same@example.com' },
      ];
      p.attachments = [1, 2].map((i) => ({
        partKey: String(i),
        filename: 'same.pdf',
        mimeType: 'application/pdf',
        disposition: 'attachment',
        contentId: null,
        size: 9 * 1024 ** 3,
        bodyFormat: null,
        charset: null,
        locator: null,
      }));
      const ingest = new SourceIngestion(
        db,
        { 'apple-mail': appleMailRepository },
        { limits: { records: 100, bytes: 1000000 } },
      );
      const event = (
        n: number,
      ): Extract<
        SourceEnvelope,
        {
          type: 'batch';
        }
      > => ({
        contractVersion: 1,
        source: 'apple-mail',
        accountId: a.id,
        streamId: 'mail',
        ingestionOperationId: op.ingestion_operation_id!,
        generation: op.generation,
        batchId: String(n),
        sequence: n,
        checkpoint: n,
        type: 'batch',
        terminal: false,
        mutations: [{ type: 'upsert', payload: p }],
      });
      ingest.accept(event(0), 'available');
      const record = readSourceRecords(db, a.id, ['1']).get('1')!;
      expect(appleMailRepository.readStored(db, record)?.payload).toEqual(p);
      const files = appleMailAttachments(db, record.id);
      expect(new Set(files.map((f) => f.id)).size).toBe(2);
      const job = claimAppleMailFile(db, files[0]!.id, op.generation, a.id + '/temp', a.id + '/ready');
      expect(currentAppleMailFile(db, job)).toBe(true);
      failAppleMailFile(db, job, 'mail-file-not-downloaded');
      expect(db.prepare('SELECT state FROM apple_mail_attachment_downloads WHERE attachment_id=?').get(job.id)).toEqual(
        { state: 'not-downloaded' },
      );
      changeAppleMailFile(db, job.id, 'retry');
      p.sourceMessageId = '999';
      expect(() => ingest.accept(event(1), 'available')).toThrow('mail-native-identity-conflict');
      p.sourceMessageId = '1';
      db.exec(
        "CREATE TEMP TRIGGER fail BEFORE INSERT ON apple_mail_message_headers BEGIN SELECT RAISE(ABORT,'header-failure'); END",
      );
      p.title = 'new';
      expect(() => ingest.accept(event(1), 'available')).toThrow('header-failure');
      expect(appleMailRepository.readStored(db, record)?.payload.title).toBe('Subject');
      db.exec('DROP TRIGGER fail');
      const journaled = () => db.prepare('SELECT count(*) n FROM apple_mail_file_cleanup').get();
      const before = journaled();
      ingest.accept({ ...event(1), mutations: [{ type: 'delete', nativeKey: '1' }] }, 'available');
      // A verified deletion is retained (retain-deleted-source-records); only local purge removes and journals.
      expect(appleMailAttachments(db, record.id)).toHaveLength(2);
      expect(journaled()).toEqual(before);
      db.transaction(() => appleMailRepository.remove(db, readSourceRecords(db, a.id, ['1']).get('1')!))();
      expect(appleMailAttachments(db, record.id)).toEqual([]);
      expect(db.prepare('SELECT count(*) n FROM apple_mail_file_cleanup').get()).toEqual({ n: 2 });
      expect(() => appleMailRepository.validateScope({ kind: 'unknown' } as never)).toThrow();
    } finally {
      db.close();
    }
  });
});
