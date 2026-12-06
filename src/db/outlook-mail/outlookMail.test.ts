import { describe, expect, it } from 'vitest';
import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { open } from '../index';
import { ensureSourceAccount, setSourceEnabled, beginSourceOperation } from '../source/sourceAccounts';
import { SourceIngestion } from '../../index/sourceIngestion';
import { outlookMailRepository } from './outlookMail';
import type { SourcePayload } from '../../source/contract';
import type { OutlookMailPayload } from '../../source/payloads/outlook-mail';
import { beginStarDispatch, finishStarDispatch, setMessageStar } from '../stars/messageStars';

sourceAcceptanceSuite({
  source: 'outlook-mail',
  repository: () => outlookMailRepository,
  payload: (key) => fixturePayload(key, 'outlook-mail'),
});

function ingestOne(db: ReturnType<typeof open>, payload: SourcePayload): void {
  const account = ensureSourceAccount(db, 'outlook-mail', 'fixture');
  setSourceEnabled(db, account.id, true);
  const op = beginSourceOperation(db, account.id, 'outlook-mail-v1');
  const ingest = new SourceIngestion(
    db,
    { 'outlook-mail': outlookMailRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  );
  ingest.accept(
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
}

describe('outlookMailRepository', () => {
  it('reads every field of a fully populated message back exactly, and starts a cloud link settled as missing', () => {
    const db = open(':memory:');
    const base = fixturePayload('m-full', 'outlook-mail');
    if (base.source !== 'outlook-mail') throw new Error('fixture-source');
    const payload: OutlookMailPayload = {
      ...base,
      threadId: 'conv-1',
      internetMessageId: '<m-full@example.test>',
      folder: { id: 'f-old', role: null, name: 'Old', held: false },
      isRead: false,
      flagged: true,
      isDraft: true,
      participants: [
        { role: 'sender' as const, kind: 'email' as const, value: 'ana@example.test', name: 'Ana' },
        { role: 'to' as const, kind: 'email' as const, value: 'bo@example.test' },
      ],
      categories: ['Blue', 'Clients'],
      headers: [
        { name: 'Received', value: 'from a' },
        { name: 'Received', value: 'from b' },
        { name: 'X-Mailer', value: 'Outlook' },
      ],
      onBehalfOf: { address: 'assistant@example.test', name: null },
      replyTo: [
        { address: 'replies@example.test', name: 'Replies' },
        { address: 'other@example.test', name: null },
      ],
      preview: 'Preview text',
      deepLink: 'https://outlook.office.com/mail/m-full',
      providerRevision: 'ck-2',
      attachments: [
        {
          attachmentId: 'att-file',
          kind: 'file' as const,
          filename: 'plan.pdf',
          mimeType: 'application/pdf',
          size: 1234,
          isInline: false,
          contentId: null,
          link: null,
        },
        {
          attachmentId: 'att-link',
          kind: 'reference' as const,
          filename: 'Plan',
          mimeType: 'application/octet-stream',
          size: null,
          isInline: false,
          contentId: null,
          link: 'https://contoso.sharepoint.com/plan',
        },
        {
          attachmentId: 'att-inline',
          kind: 'file' as const,
          filename: 'logo.png',
          mimeType: 'image/png',
          size: 10,
          isInline: true,
          contentId: 'logo@cid',
          link: null,
        },
      ],
    };
    ingestOne(db, payload);
    const record = db.prepare('SELECT * FROM source_records').get() as Parameters<
      typeof outlookMailRepository.readStored
    >[1];
    expect(outlookMailRepository.readStored(db, record)?.payload).toEqual(payload);
    expect(db.prepare('SELECT held, provider_inbox, provider_draft FROM outlook_mail_messages').get()).toEqual({
      held: 0,
      provider_inbox: 0,
      provider_draft: 1,
    });
    expect(
      db
        .prepare(
          `SELECT a.attachment_key key, d.state, d.error_code FROM outlook_mail_attachments a
           JOIN outlook_mail_attachment_downloads d ON d.attachment_id=a.id ORDER BY a.attachment_key`,
        )
        .all(),
    ).toEqual([
      { key: 'att-file', state: 'pending', error_code: null },
      { key: 'att-inline', state: 'pending', error_code: null },
      { key: 'att-link', state: 'missing', error_code: 'outlook-cloud-link' },
    ]);
    db.close();
  });

  it('derives the provider columns and reads its payload back exactly', () => {
    const db = open(':memory:');
    const account = ensureSourceAccount(db, 'outlook-mail', 'fixture');
    setSourceEnabled(db, account.id, true);
    const op = beginSourceOperation(db, account.id, 'outlook-mail-v1');
    const ingest = new SourceIngestion(
      db,
      { 'outlook-mail': outlookMailRepository },
      { limits: { records: 100, bytes: 1_000_000 } },
    );
    const payload = { ...fixturePayload('m1', 'outlook-mail'), isRead: false, flagged: true, isDraft: false };
    ingest.accept(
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
    const row = db
      .prepare(
        'SELECT held, provider_inbox, provider_unread, provider_starred, provider_sent, provider_draft FROM outlook_mail_messages',
      )
      .get();
    expect(row).toEqual({
      held: 1,
      provider_inbox: 1,
      provider_unread: 1,
      provider_starred: 1,
      provider_sent: 0,
      provider_draft: 0,
    });
    const record = db.prepare('SELECT * FROM source_records').get() as Parameters<
      typeof outlookMailRepository.readStored
    >[1];
    expect(outlookMailRepository.readStored(db, record)?.payload).toEqual(payload);
    db.close();
  });
});

// Value: protects=D6's fence on Outlook's flag: a check that started before a confirmed star write never undoes it, a
// write no check is behind observes nothing, and a later check makes the provider's flag the truth again;
// fails_when=the repository ignores the check's start or observes without one; why_new=complete-uat-ws03-chat-threads-stars
// 5.3; seam=SourceIngestion
describe('Outlook star observation (complete-uat-ws03-chat-threads-stars D6)', () => {
  it('flag observation passes checkStartedAt', () => {
    const NOW = 1_800_000_000_000;
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'outlook-mail', 'fixture');
      setSourceEnabled(db, account.id, true);
      const op = beginSourceOperation(db, account.id, 'outlook-mail-v1');
      const ingestAt = (checkStartedAt?: number) =>
        new SourceIngestion(
          db,
          { 'outlook-mail': outlookMailRepository },
          { limits: { records: 100, bytes: 1_000_000 }, ...(checkStartedAt === undefined ? {} : { checkStartedAt }) },
        );
      let sequence = 0;
      const deliver = (ingest: SourceIngestion, flagged: boolean, title: string) =>
        ingest.accept(
          {
            contractVersion: 1,
            source: 'outlook-mail',
            accountId: account.id,
            streamId: 'outlook-mail-v1',
            ingestionOperationId: op.ingestion_operation_id!,
            generation: op.generation,
            batchId: String(sequence),
            sequence: sequence++,
            checkpoint: null,
            type: 'batch',
            terminal: false,
            mutations: [
              {
                type: 'upsert',
                payload: { ...(fixturePayload('m1', 'outlook-mail') as OutlookMailPayload), flagged, title },
              },
            ],
          },
          'available',
        );
      deliver(ingestAt(NOW - 1000), false, 'first');
      const recordId = db.prepare('SELECT record_id FROM outlook_mail_messages').pluck().get() as string;
      const star = () =>
        db.prepare('SELECT sync,starred FROM message_stars WHERE record_id=?').get(recordId) as
          { sync: string; starred: number } | undefined;
      // The user's star, sent and confirmed at NOW + 100.
      setMessageStar(db, recordId, true, true, NOW, true);
      beginStarDispatch(db, recordId, NOW);
      finishStarDispatch(db, recordId, 1, NOW + 100);
      // A check that started before the confirmation writes the message unflagged: the star stays.
      deliver(ingestAt(NOW + 50), false, 'stale');
      expect(star()).toEqual({ sync: 'synced', starred: 1 });
      // A write with no check behind it observes nothing.
      deliver(ingestAt(), false, 'hydrated');
      expect(star()).toEqual({ sync: 'synced', starred: 1 });
      // A check that started after it adopts Outlook's flag: the row goes, the column decides.
      deliver(ingestAt(NOW + 200), false, 'later');
      expect(star()).toBeUndefined();
      expect(
        db.prepare('SELECT provider_starred FROM outlook_mail_messages WHERE record_id=?').pluck().get(recordId),
      ).toBe(0);
    } finally {
      db.close();
    }
  });
});
