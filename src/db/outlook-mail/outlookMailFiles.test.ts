import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { seedRecord } from '../rag/testing';
import { SourceIngestion } from '../../index/sourceIngestion';
import { open, type Db } from '../index';
import { beginSourceOperation, ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import type { OutlookMailAttachment, OutlookMailPayload } from '../../source/payloads/outlook-mail';
import { outlookMailRepository } from './outlookMail';
import {
  changeOutlookMailFile,
  claimOutlookMailFile,
  failOutlookMailFile,
  finishOutlookMailFile,
  outlookMailRemainingFiles,
} from './outlookMailFiles';

const ATTACHMENTS: OutlookMailAttachment[] = [
  {
    attachmentId: 'att-file',
    kind: 'file',
    filename: 'deck.pdf',
    mimeType: 'application/pdf',
    size: 8,
    isInline: false,
    contentId: null,
    link: null,
  },
  {
    attachmentId: 'att-item',
    kind: 'item',
    filename: 'Forwarded note',
    mimeType: 'message/rfc822',
    size: 999,
    isInline: false,
    contentId: null,
    link: null,
  },
  {
    attachmentId: 'att-link',
    kind: 'reference',
    filename: 'Plan',
    mimeType: 'application/octet-stream',
    size: null,
    isInline: false,
    contentId: null,
    link: 'https://contoso.sharepoint.com/plan',
  },
];

function ingest(db: Db): { accountId: string; generation: number } {
  const account = ensureSourceAccount(db, 'outlook-mail', 'fixture');
  setSourceEnabled(db, account.id, true);
  const op = beginSourceOperation(db, account.id, 'outlook-mail-v1');
  const base = fixturePayload('m-files', 'outlook-mail');
  if (base.source !== 'outlook-mail') throw new Error('fixture-source');
  const payload: OutlookMailPayload = { ...base, attachments: ATTACHMENTS };
  new SourceIngestion(
    db,
    { 'outlook-mail': outlookMailRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  ).accept(
    {
      contractVersion: 1,
      source: 'outlook-mail',
      accountId: account.id,
      streamId: 'outlook-mail-v1',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'page-0',
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: [{ type: 'upsert', payload }],
    },
    'available',
  );
  return { accountId: account.id, generation: op.generation };
}

describe('Outlook Mail file jobs', () => {
  it('keeps a Download request after the provider revises attachment size', () => {
    const db = open(':memory:');
    try {
      const edit = (size: number) => (payload: OutlookMailPayload) => {
        payload.attachments = [{ ...ATTACHMENTS[0]!, size }];
      };
      const first = seedRecord(db, 'outlook-mail', 'revised-file', {
        edit: (p) => {
          if (p.source === 'outlook-mail') edit(10)(p);
        },
      });
      setSourceEnabled(db, first.account_id, true);
      const id = db
        .prepare('SELECT id FROM outlook_mail_attachments WHERE record_id=?')
        .pluck()
        .get(first.id) as string;
      changeOutlookMailFile(db, id, 'fetch');
      seedRecord(db, 'outlook-mail', 'revised-file', {
        accountId: first.account_id,
        revision: 2,
        edit: (p) => {
          if (p.source === 'outlook-mail') edit(25_000_000)(p);
        },
      });
      expect(
        db.prepare('SELECT state,requested_at FROM outlook_mail_attachment_downloads WHERE attachment_id=?').get(id),
      ).toMatchObject({ state: 'pending', requested_at: expect.any(Number) });
      expect(outlookMailRemainingFiles(db, first.account_id)).toBe('1');
    } finally {
      db.close();
    }
  });
  it('keeps a CID image available to the mail body when Graph omits the inline flag', () => {
    const db = open(':memory:');
    try {
      const { accountId } = ingest(db);
      db.prepare('UPDATE outlook_mail_attachments SET declared_size=NULL').run();
      db.prepare(
        "UPDATE outlook_mail_attachments SET mime_type='image/png',content_id='signature',is_inline=0 WHERE kind='file'",
      ).run();
      expect(outlookMailRemainingFiles(db, accountId)).toBe('1');
    } finally {
      db.close();
    }
  });
  it('counts only automatic and explicitly requested work', () => {
    const db = open(':memory:');
    try {
      const { accountId } = ingest(db);
      db.prepare("UPDATE outlook_mail_attachments SET declared_size=25000000 WHERE kind<>'reference'").run();
      expect(outlookMailRemainingFiles(db, accountId)).toBe('');
      db.prepare(
        "UPDATE outlook_mail_attachment_downloads SET requested_at=1 WHERE attachment_id IN (SELECT id FROM outlook_mail_attachments WHERE kind='file')",
      ).run();
      expect(outlookMailRemainingFiles(db, accountId)).toBe('1');
    } finally {
      db.close();
    }
  });
  it('queues a file and an item, settles a cloud link as missing, and counts what remains', () => {
    const db = open(':memory:');
    const { accountId, generation } = ingest(db);
    const rows = db
      .prepare(
        `SELECT a.kind,d.state,d.error_code FROM outlook_mail_attachment_downloads d
         JOIN outlook_mail_attachments a ON a.id=d.attachment_id ORDER BY a.kind`,
      )
      .all();
    expect(rows).toEqual([
      { kind: 'file', state: 'pending', error_code: null },
      { kind: 'item', state: 'pending', error_code: null },
      { kind: 'reference', state: 'missing', error_code: 'outlook-cloud-link' },
    ]);
    expect(outlookMailRemainingFiles(db, accountId)).toBe('2');
    const pending = db
      .prepare("SELECT attachment_id id FROM outlook_mail_attachment_downloads WHERE state='pending'")
      .all() as { id: string }[];
    for (const { id } of pending) {
      const claimed = claimOutlookMailFile(db, id, generation, `${accountId}/${id}.tmp`, `${accountId}/${id}`);
      finishOutlookMailFile(db, claimed);
    }
    expect(outlookMailRemainingFiles(db, accountId)).toBe('');
    db.close();
  });
  // Value: protects=the Outlook drain starts for a failed file whose next try came (make-source-imports-resilient D9);
  // fails_when=the drain's count leaves out a due failed file, so it is never tried again; why_new=16.1; seam=none
  it('counts a file that failed with an item code once its next try came', () => {
    const db = open(':memory:');
    try {
      const { accountId, generation } = ingest(db);
      db.prepare("UPDATE outlook_mail_attachment_downloads SET state='cancelled' WHERE state='pending'").run();
      const id = db.prepare("SELECT id FROM outlook_mail_attachments WHERE kind='file'").pluck().get() as string;
      changeOutlookMailFile(db, id, 'retry');
      failOutlookMailFile(
        db,
        claimOutlookMailFile(db, id, generation, `${accountId}/x.tmp`, `${accountId}/x`),
        'apple-mail-part-missing',
      );
      const failedAt = (
        db.prepare('SELECT updated_at FROM outlook_mail_attachment_downloads WHERE attachment_id=?').get(id) as {
          updated_at: number;
        }
      ).updated_at;
      expect(outlookMailRemainingFiles(db, accountId, failedAt + 3_600_000 - 1)).toBe('');
      expect(outlookMailRemainingFiles(db, accountId, failedAt + 3_600_000)).toBe('1');
    } finally {
      db.close();
    }
  });
});
