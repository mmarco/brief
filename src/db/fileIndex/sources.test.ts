import { expect, it } from 'vitest';
import { open } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { setDefaultLevels } from '../contacts/contactGroups';
import { INBOX_NATIVE_COLUMN, INBOX_TABLE } from '../inbox/inboxIdentity';
import { setConversationAttention } from '../inbox/attentionConversationRules';
import { FILE_SOURCES } from '../../shared/web/fileIndex';
import { claimPage, discoverFiles, savePage, coverageBySource, configure } from './queue';
import { readFileEvidence } from './read';
const doc = { mimeType: 'application/pdf', size: 1024, filename: 'Guide.pdf' };
const mail = { ...doc, partKey: '1', disposition: 'attachment', contentId: null, bodyFormat: null, charset: null };
it.each(FILE_SOURCES.filter((s) => s !== 'added'))(
  'reindexes held %s copies on transition from Never',
  async (source) => {
    const db = open(':memory:');
    try {
      setDefaultLevels(db, { unknown: 'usual' }, 0);
      const record = seedRecord(db, source, 'guide', {
        edit: (p) => {
          switch (p.source) {
            case 'gmail':
              p.attachments = [{ ...mail, attachmentId: 'a', inlineData: null }];
              break;
            case 'outlook-mail':
              p.attachments = [
                { ...doc, kind: 'file', attachmentId: 'a', isInline: false, contentId: null, link: null },
              ];
              break;
            case 'apple-mail':
              p.attachments = [{ ...mail, locator: null }];
              break;
            case 'imessage':
              p.attachments = [
                {
                  ...doc,
                  key: 'path:1',
                  transferName: doc.filename,
                  uti: 'com.adobe.pdf',
                  sticker: false,
                  originalPath: '/fixture/Guide.pdf',
                  missing: false,
                },
              ];
              break;
            case 'whatsapp':
              p.attachments = [
                { ...doc, key: '1', mediaType: 'document', caption: null, downloadable: true, unavailableAt: null },
              ];
              break;
            case 'slack':
              if (p.type === 'message')
                p.attachments = [
                  {
                    ...doc,
                    key: 'F1',
                    name: doc.filename,
                    title: null,
                    mode: 'hosted',
                    downloadable: true,
                    externalUrl: null,
                  },
                ];
              break;
            default:
              throw Error('The source has no local attachment fixture');
          }
        },
      });
      db.exec('UPDATE source_connections SET enabled=1');
      await indexAll(db);
      const jobs =
        source === 'imessage' ? 'imessage_attachment_copies' : source.replace('-', '_') + '_attachment_downloads';
      expect(
        db
          .prepare(`UPDATE ${jobs} SET state=?,digest=?,byte_count=1024`)
          .run(source === 'imessage' ? 'copied' : 'downloaded', 'a'.repeat(64)).changes,
      ).toBe(1);
      const native = db
        .prepare(`SELECT ${INBOX_NATIVE_COLUMN[source]} FROM ${INBOX_TABLE[source]} WHERE record_id=?`)
        .pluck()
        .get(record.id) as string | null;
      const ref = {
        source,
        accountId: record.account_id,
        identity: native ? { kind: 'native' as const, id: native } : { kind: 'record' as const, id: record.id },
      };
      discoverFiles(db, [], {});
      const job = claimPage(db)!;
      expect(job?.source).toBe(source);
      savePage(db, job, {
        nativeText: 'Brooklyn',
        description: 'Building',
        ocr: '',
        model: 'test',
        pageCount: 1,
        status: 'ready',
        vector: null,
      });
      expect(readFileEvidence(db, job.id, job.revision, 1)?.nativeText).toBe('Brooklyn');
      const policy = { vendor: null, model: '', paused: false, allowance: null, excluded: [] };
      const account = { source, accountId: record.account_id, enabled: false };
      configure(db, { ...policy, accounts: [{ ...account, accountId: 'different' }] }, {}, 'test');
      expect(readFileEvidence(db, job.id, job.revision, 1)?.nativeText).toBe('Brooklyn');
      configure(db, { ...policy, accounts: [account] }, {}, 'test');
      expect(readFileEvidence(db, job.id, job.revision, 1)).toBeNull();
      discoverFiles(db, [], {});
      expect(claimPage(db)).toBeUndefined();
      configure(db, { ...policy, excluded: [source], accounts: [{ ...account, enabled: true }] }, {}, 'test');
      discoverFiles(db, [source], {});
      const restored = claimPage(db)!;
      expect(restored?.account_id).toBe(record.account_id);
      expect(
        savePage(db, restored, {
          nativeText: 'Brooklyn',
          description: '',
          ocr: '',
          model: 'test',
          pageCount: 1,
          status: 'ready',
          vector: null,
        }),
      ).toBe(true);
      configure(db, policy, {}, 'test');
      setConversationAttention(db, ref, 'never', 2);
      expect(readFileEvidence(db, job.id, job.revision, 1)).toBeNull();
      discoverFiles(db, [], {});
      expect(coverageBySource(db)).toEqual([]);
      setConversationAttention(db, ref, 'priorities', 3);
      discoverFiles(db, [], {});
      expect(claimPage(db)).toMatchObject({ source, next_page: 1 });
    } finally {
      db.close();
    }
  },
);
